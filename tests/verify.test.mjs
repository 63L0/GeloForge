import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bootstrapProject } from "../scripts/bootstrap-project.mjs";
import { completeWithCheckpoint } from "../core/checkpoint.mjs";

const CLI = fileURLToPath(new URL("../scripts/geloforge.mjs", import.meta.url));

function makeProject(t) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "geloforge-verify-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(temp, "verification trial");
  bootstrapProject({ name: "Verification Trial", dest: project });
  return project;
}

function cli(cwd, args, expectedStatus = 0) {
  const out = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 20_000 });
  assert.equal(out.error, undefined);
  assert.equal(out.status, expectedStatus, out.stderr || out.stdout);
  return out;
}

test("explicit lockfile checks preserve freshness above 256 KiB and reject oversized or sensitive inputs before running", t => {
  const root = makeProject(t);
  cli(root, ["start", "Check dependencies", "--criteria", "Read the lockfile"]);
  const file = path.join(root, "package-lock.json");
  const body = JSON.stringify({ name: "fixture", padding: "x".repeat(300 * 1024) });
  fs.writeFileSync(file, body);
  const args = ["finish", "--file", "package-lock.json", "--covers", "1", "--json", "--", process.execPath,
    "-e", "JSON.parse(require('fs').readFileSync('package-lock.json'));require('fs').writeFileSync('ran','yes')"];
  fs.truncateSync(file, 8 * 1024 * 1024 + 1);
  assert.match(cli(root, args, 1).stderr, /package-lock\.json.*8388609.*8388608/);
  fs.writeFileSync(file, body + " ghp_" + "A".repeat(36));
  assert.match(cli(root, args, 1).stderr, /unsafe/i);
  assert.ok(!fs.existsSync(path.join(root, "ran")));
  fs.writeFileSync(file, body);
  cli(root, ["handoff", "--file", "package-lock.json", "--next-action", "Check dependencies"]);
  const passed = JSON.parse(cli(root, args).stdout);
  assert.equal(passed.status, "completed");
  const resume = () => cli(root, ["resume", "--task", passed.taskId]).stdout;
  assert.match(resume(), /package-lock\.json unchanged/);
  fs.appendFileSync(file, "\n");
  assert.match(resume(), /#1 stale/);
});

test("explicit tracking refuses 8 MiB and one byte, and accepts exactly 8 MiB", t => {
  const root = makeProject(t);
  cli(root, ["start", "Check dependencies", "--criteria", "Read the lockfile"]);
  const file = path.join(root, "package-lock.json");
  // Valid JSON, padded with spaces inside a string, so the length is what the test says it is.
  const head = '{"name":"fixture","pad":"';
  const tail = '"}';
  const limit = 8 * 1024 * 1024;
  const fill = " ".repeat(limit - Buffer.byteLength(head + tail));
  assert.equal(Buffer.byteLength(head + fill + tail), limit);

  const args = ["finish", "--file", "package-lock.json", "--covers", "1", "--json", "--", process.execPath,
    "-e", "JSON.parse(require('fs').readFileSync('package-lock.json'));require('fs').writeFileSync('ran','yes')"];

  fs.writeFileSync(file, head + fill + " " + tail);
  assert.equal(fs.statSync(file).size, limit + 1);
  assert.match(cli(root, args, 1).stderr, /package-lock\.json.*8388609.*8388608/);
  assert.ok(!fs.existsSync(path.join(root, "ran")), "the check must not run for a file over the limit");

  fs.writeFileSync(file, head + fill + tail);
  assert.equal(fs.statSync(file).size, limit);
  const passed = JSON.parse(cli(root, args).stdout);
  assert.equal(passed.status, "completed");
  assert.equal(passed.evidence.status, "verified");
  assert.equal(fs.readFileSync(path.join(root, "ran"), "utf8"), "yes");
});

test("failure before checkpoint commit rolls back task and state, retaining the passing receipt", t => {
  const projectDir = makeProject(t);
  const taskId = "TASK-0001";
  cli(projectDir, ["start", "Check recovery"]);
  const evidence = JSON.parse(cli(projectDir, ["evidence", "capture", "--task", taskId, "--json", "--", process.execPath, "--version"]).stdout);
  const snapshots = () => JSON.parse(cli(projectDir, ["checkpoint", "list", "--json"]).stdout).checkpoints;
  const state = () => fs.readFileSync(path.join(projectDir, "brain/state/current.yaml"), "utf8");
  const before = state();
  for (const stage of ["after:state", "after:checkpoint"]) {
    assert.throws(() => completeWithCheckpoint({ projectDir, taskId, evidence, _faultHook(label) {
      if (label === stage) throw new Error("Interrupted completion");
    }}), /Interrupted completion/);
    assert.equal(state(), before);
    assert.equal(snapshots().length, 0);
    const task = JSON.parse(cli(projectDir, ["task", "show", taskId, "--json"]).stdout);
    assert.equal(task.record.status, "active");
    assert.deepEqual(task.record.evidence_refs, [evidence.id]);
  }
  const result = completeWithCheckpoint({ projectDir, taskId, evidence });
  assert.equal(snapshots().length, 1);
  assert.deepEqual(snapshots()[0].active_tasks, []);
  assert.equal(result.checkpoint.stateRevision, result.completion.stateRevision);
});

test("checkout regression fails on whitespace, passes after fixing and tolerates a refactor", t => {
  const root = makeProject(t);
  cli(root, ["start", "Fix checkout", "--criteria", "Reject whitespace", "--criteria", "Keep valid email"]);
  const source = path.join(root, "checkout.mjs");
  const check = path.join(root, "check.mjs");
  fs.writeFileSync(source, "export const valid = email => email.length > 0;");
  const weak = "import assert from 'node:assert/strict'; import { valid } from './checkout.mjs'; assert.equal(valid(''),false); assert.equal(valid('a@b.org'),true);";
  fs.writeFileSync(check, weak);
  assert.equal(spawnSync(process.execPath, [check]).status, 0);
  fs.writeFileSync(check, weak + "assert.equal(valid('   '),false,'whitespace accepted');");
  const args = ["finish", "--file", "checkout.mjs", "--file", "check.mjs", "--covers", "1", "--covers", "2", "--json", "--", process.execPath, "check.mjs"];
  const failed = JSON.parse(cli(root, args, 1).stdout);
  assert.match(failed.evidence.outputExcerpt, /whitespace accepted/);
  assert.equal(failed.status, "check_failed");
  fs.writeFileSync(source, "export const valid = email => email.trim().length > 0;");
  const passed = JSON.parse(cli(root, args).stdout);
  assert.equal(passed.status, "completed");
  const report = () => JSON.parse(cli(root, ["report", "--task", passed.taskId, "--json"]).stdout);
  const fresh = report();
  assert.equal(fresh.tasks[0].coverage[0].priorFailure, failed.evidence.id);
  assert.match(fresh.markdown, /caller-declared/);
  assert.match(fresh.markdown, /\| Required criteria \| 2\/2 linked to passing checks/);
  fs.writeFileSync(source, "export function valid(value) { return Boolean(value.trim()); }");
  assert.equal(spawnSync(process.execPath, [check]).status, 0);
  cli(root, ["start", "New work", "--criteria", "Unrelated behavior"]);
  const stale = report();
  assert.equal(stale.tasks[0].coverage[0].status, "stale");
  assert.equal(stale.valid, true);
  assert.deepEqual(stale.summary.criteria, { total: 2, covered: 0, stale: 2, failed: 0, pending: 0 });
  assert.match(stale.markdown, /\| Required criteria \| 0\/2 linked to passing checks .*2 stale/);
  assert.match(stale.markdown, /\| Project structure \| PASS/);
  assert.doesNotMatch(stale.markdown, /\| Project Status \| PASS/);
  const all = JSON.parse(cli(root, ["report", "--json"]).stdout);
  assert.deepEqual(all.summary.criteria, { total: 3, covered: 0, stale: 2, failed: 0, pending: 1 });
});

test("start and finish require explicit, current criterion evidence across commands", (t) => {
  const root = makeProject(t);
  const start = ["start", "Fix checkout", "--criteria", "Reject blanks", "--criteria", "Accept valid input"];
  const preview = JSON.parse(cli(root, [...start, "--dry-run", "--json"]).stdout);
  assert.equal(preview.dryRun, true);
  const task = JSON.parse(cli(root, [...start, "--json"]).stdout);
  assert.equal(task.id, "TASK-0001");
  assert.equal(task.record.require_criteria, true);
  assert.match(cli(root, start, 1).stderr, /Already active/);
  const cmd = ["--", process.execPath, "-e", "process.exit(0)"];
  const unmapped = cli(root, ["finish", ...cmd], 1);
  assert.match(unmapped.stderr, /0\/2/);
  assert.match(unmapped.stdout, /Fresh chat:/);
  const invalid = cli(root, ["finish", "--covers", "3", "--", process.execPath, "-e", "require('fs').writeFileSync('ran', 'x')"], 1);
  assert.match(invalid.stderr, /Invalid --covers/);
  assert.equal(fs.existsSync(path.join(root, "ran")), false);
  const input = path.join(root, "checkout.mjs");
  fs.writeFileSync(input, "// v1");
  cli(root, ["evidence", "capture", "--task", task.id, "--covers", "1", "--file", "checkout.mjs", ...cmd]);
  assert.match(cli(root, ["task", "done", task.id], 1).stderr, /1\/2/);
  fs.writeFileSync(input, "// v2");
  const partial = JSON.parse(cli(root, ["finish", "--covers", "2", "--json", ...cmd], 1).stdout);
  assert.equal(partial.checkpoint, null);
  assert.equal(partial.status, "completion_blocked");
  assert.match(partial.error, /#1 stale/);
  const active = cli(root, ["resume"]).stdout;
  assert.match(active, /#1 stale EVID-0002/);
  assert.match(active, /compact --task TASK-0001/);
  const passed = JSON.parse(cli(root, ["finish", "--file", "checkout.mjs", "--covers", "1", "--json", ...cmd]).stdout);
  assert.equal(passed.status, "completed");
  assert.deepEqual(passed.evidence.record.covered_criteria, ["Reject blanks"]);
  const report = JSON.parse(cli(root, ["report", "--task", task.id, "--json"]).stdout);
  assert.match(report.markdown, /2\/2 linked to passing checks/);
  assert.doesNotMatch(report.markdown, /previously failed/);
  assert.match(report.markdown, /#2 Accept valid input — covered \(EVID-0003\)/);
  assert.equal(JSON.parse(cli(root, ["validate", "--json"]).stdout).valid, true);
});

test("a new failure invalidates a criterion even when an unrelated check passes", (t) => {
  const root = makeProject(t);
  cli(root, ["start", "Test retry", "--criteria", "Reject invalid data", "--criteria", "Accept valid data"]);
  const check = ["--", process.execPath, "-e", "process.exit(0)"];
  cli(root, ["finish", "--covers", "1", ...check], 1);
  cli(root, ["finish", "--covers", "1", "--", process.execPath, "-e", "process.exit(1)"], 1);
  assert.match(cli(root, ["verify", "--covers", "2", ...check], 1).stderr, /#1 failed/);
  assert.match(cli(root, ["finish", "--covers", "1", "--covers", "2", ...check]).stdout, /completed with verified evidence/);
});

test("corrections require an explicit save, deduplicate and route only to relevant context", (t) => {
  const root = makeProject(t);
  const correction = ["remember", "Trim checkout values before validation."];
  const lessons = path.join(root, "brain/lessons");
  assert.match(cli(root, correction).stdout, /Preview only/);
  assert.equal(fs.existsSync(lessons), false);
  cli(root, [...correction, "--save"]);
  assert.match(cli(root, [...correction, "--save"]).stdout, /Already saved/);
  assert.equal(fs.readdirSync(lessons).length, 1);
  const started = JSON.parse(cli(root, ["start", "Fix checkout", "--json"]).stdout);
  assert.ok(started.context.includes("brain/workflows/bugfix.md"));
  assert.ok(started.context.some(p => p.startsWith("brain/lessons/correction-")));
  const context = (...args) => JSON.parse(cli(root, ["context", "--json", "--query", ...args]).stdout).manifest.included_documents.map(d => d.path);
  assert.ok(!context("Document navbar").some(p => /correction-|bugfix/.test(p)));
  assert.ok(!context("Fix checkout", "--exclude-unverified").some(p => /correction-|bugfix/.test(p)));
  const guide = "brain/workflows/bugfix.md";
  assert.ok(context("Fix checkout", "--cache").includes(guide));
  fs.unlinkSync(path.join(root, guide));
  assert.ok(!context("Fix checkout", "--cache").includes(guide));
});

test("verify preserves a failed attempt and finishes a retried task with fresh evidence and a checkpoint", (t) => {
  const root = makeProject(t);
  cli(root, ["task", "new", "--title", "Check project", "--activate"]);
  const preview = JSON.parse(cli(root, [
    "verify", "--dry-run", "--json", "--", process.execPath, "-e", "throw new Error('should not run')",
  ]).stdout);
  assert.equal(preview.followUp, undefined);
  assert.equal(preview.status, "dry_run");
  assert.equal(fs.existsSync(path.join(root, "evidence")), false);

  const failed = JSON.parse(cli(root, [
    "verify", "--json", "--", process.execPath, "-e", "process.exit(7)",
  ], 1).stdout);
  assert.equal(failed.followUp, undefined);
  assert.equal(failed.status, "check_failed");
  assert.equal(failed.evidence.id, "EVID-0001");
  assert.equal(failed.evidence.exitCode, 7);
  assert.equal(failed.evidence.status, "draft");
  assert.equal(failed.evidence.linkedToTask, false);
  assert.ok(fs.existsSync(path.join(root, failed.evidence.relPath)));
  assert.equal(failed.checkpoint, null);
  const open = JSON.parse(cli(root, ["task", "show", "TASK-0001", "--json"]).stdout);
  assert.equal(open.record.status, "active");

  const passed = JSON.parse(cli(path.join(root, "src"), [
    "verify", "--json", "--", process.execPath, "-e",
    "if (process.argv[1] !== 'two words' || process.argv[2] !== '--check') process.exit(8)",
    "--", "two words", "--check",
  ]).stdout);
  assert.deepEqual(passed.followUp, { status: "none" });
  assert.equal(passed.status, "completed");
  assert.equal(passed.evidence.id, "EVID-0002");
  assert.equal(passed.checkpoint.record.verification_evidence_ref, "EVID-0002");
  assert.deepEqual(passed.completion.record.evidence_refs, ["EVID-0002"]);
  assert.equal(passed.completion.verificationStatus, "verified");
  assert.equal(JSON.parse(cli(root, ["validate", "--json"]).stdout).valid, true);
});

test("verify completes a task after failed standalone captures and reports their exit codes", (t) => {
  const root = makeProject(t);
  const task = JSON.parse(cli(root, ["task", "new", "--title", "Verify project", "--activate", "--json"]).stdout);
  const capture = (code, status) => JSON.parse(cli(root, [
    "evidence", "capture", "--task", task.id, "--json", "--",
    process.execPath, "-e", `process.exit(${code})`,
  ], status).stdout);

  const originalPass = capture(0, 0);
  const failed = capture(7, 1);
  assert.equal(failed.linkedToTask, true);
  assert.equal(failed.record.checks[0].exit_code, 7);
  const blocked = cli(root, ["task", "done", task.id, "--require-evidence"], 1);
  assert.match(blocked.stderr, /lacks verified EVID-\* evidence/);

  // Simulate a previously saved receipt without the optional exit code.
  const originalPath = path.join(root, originalPass.relPath);
  fs.writeFileSync(originalPath, fs.readFileSync(originalPath, "utf8").replace(/^ +exit_code: 0\r?\n/m, ""));

  const passed = JSON.parse(cli(root, [
    "verify", "--task", task.id, "--json", "--", process.execPath, "-e", "process.exit(0)",
  ]).stdout);
  assert.equal(passed.status, "completed");
  assert.deepEqual(passed.completion.record.evidence_refs, [originalPass.id, failed.id, passed.evidence.id]);
  assert.deepEqual(passed.completion.verifiedEvidenceRefs, [originalPass.id, passed.evidence.id]);
  assert.equal(passed.checkpoint.record.verification_evidence_ref, passed.evidence.id);
  assert.equal(JSON.parse(cli(root, ["validate", "--json"]).stdout).valid, true);

  const report = JSON.parse(cli(root, ["report", "--task", task.id, "--json"]).stdout);
  assert.deepEqual(report.evidence.map(({ checks }) => checks[0].exitCode), [null, 7, 0]);
  assert.match(report.markdown, /^\| EVID-0001 .* \| — \| passed \|$/m);
  assert.match(report.markdown, /^\| EVID-0002 .* \| 7 \| failed \|$/m);
  assert.match(report.markdown, /^\| EVID-0003 .* \| 0 \| passed \|$/m);
});

test("verify requires an exact task when several are active and runs the check outside the project lock", (t) => {
  const root = makeProject(t);
  cli(root, ["task", "new", "--title", "First task", "--activate"]);
  cli(root, ["task", "new", "--title", "Second task", "--activate"]);
  const ambiguous = cli(root, ["verify", "--", process.execPath, "--version"], 1);
  assert.match(ambiguous.stderr, /Pass --task TASK-NNNN/);

  const passed = JSON.parse(cli(root, [
    "verify", "--task", "TASK-0001", "--json", "--", process.execPath, CLI,
    "task", "new", "--title", "Created by the command", "--activate",
  ]).stdout);
  assert.equal(passed.status, "completed");
  assert.deepEqual(passed.completion.activeTasks, ["TASK-0002", "TASK-0003"]);
  const finished = cli(root, ["verify", "--task", "TASK-0001", "--", process.execPath, "--version"], 1);
  assert.match(finished.stderr, /TASK-0001 is completed/);
});

test("verified completion suggests one queued task without activating it", (t) => {
  const root = makeProject(t);
  cli(root, ["task", "new", "--title", "Validate checkout", "--activate"]);
  cli(root, ["task", "new", "--title", "Show checkout error"]);
  const output = cli(root, ["verify", "--", process.execPath, "--version"]).stdout;
  assert.match(output, /Suggested next step: .*TASK-0002.*Show checkout error/);
  assert.match(output, /Source: .*TASK-0002/);
  assert.match(output, /Would you like to do that next/);
  const queued = JSON.parse(cli(root, ["task", "show", "TASK-0002", "--json"]).stdout);
  assert.notEqual(queued.record.status, "active");
});
