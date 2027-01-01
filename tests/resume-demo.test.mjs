import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const cli = fileURLToPath(new URL("../scripts/geloforge.mjs", import.meta.url));

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gf-resume-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { cwd, run };
}

test("checkout demo resumes failed verification, detects scoped drift, and completes", () => {
  const output = execFileSync(process.execPath, [cli, "demo"], { encoding: "utf8" });
  assert.match(output, /Last check: .*failed/);
  assert.match(output, /checkout.mjs changed, checkout.test.mjs unchanged/);
  assert.match(output, /Warning: Handoff file changed: checkout.mjs/);
  const [before, after] = output.split("Applied the sample fix. Before retesting:");
  assert.match(before, /^Next: Fix checkout\.mjs and run node checkout\.test\.mjs$/m);
  assert.match(after, /^Handoff suggested: Fix checkout\.mjs/m);
  assert.match(after, /^Next: Review the changes and rerun the last check/m);
  assert.doesNotMatch(after, /^Next: Fix checkout/m);
  assert.match(output, /TASK-0001 completed with verified evidence/);
  assert.doesNotMatch(output, /Details: geloforge resume --task TASK-0001 --details/);
  assert.match(output, /geloforge adopt --dry-run/);
});

test("resume keeps receipts historical, respects blockers and uses the latest task check", (t) => {
  const { cwd, run } = workspace(t);
  run("adopt", "--name", "Resume", "--with-agent-guides");
  assert.ok(fs.existsSync(path.join(cwd, "brain/workflows/bugfix.md")));
  run("task", "new", "--title", "Review changes", "--activate");
  const file = path.join(cwd, "check.mjs");
  fs.writeFileSync(file, "// original");
  const capture = () => run("evidence", "capture", "--task", "TASK-0001", "--file", "check.mjs", "--", "node", "check.mjs");
  capture();
  run("handoff", "--task", "TASK-0001", "--next-action", "Share the result");
  assert.match(run("resume"), /^Next: Share the result$/m);
  fs.writeFileSync(file, "// changed");
  const stale = run("resume", "--details");
  assert.match(stale, /Last check: node check\.mjs — passed/);
  assert.match(stale, /^Next: Review the changes and rerun the last check/m);
  assert.match(stale, /Handoff suggested: Share the result/);
  fs.truncateSync(file, 8 * 1024 * 1024 + 1);
  assert.match(run("resume"), /^Next: Inspect the check inputs whose freshness is unknown/m);
  fs.unlinkSync(file);
  assert.match(run("resume"), /^Next: Review the missing/m);
  fs.writeFileSync(file, "// changed");
  capture();
  // A higher ID can belong to a historical import.
  run("evidence", "capture", "--task", "TASK-0001", "--id", "EVID-0010",
    "--created-at", "2020-01-01T00:00:00Z", "--", "node", "--version");
  const fresh = run("resume");
  assert.match(fresh, /check\.mjs unchanged/);
  assert.match(fresh, /^Next: Review the newer check/m);
  assert.doesNotMatch(fresh, /rerun the last check/);
  run("handoff", "--task", "TASK-0001", "--blocker", "Approval pending", "--next-action", "Wait for approval");
  fs.writeFileSync(file, "// edited again");
  const blocked = run("resume");
  assert.match(blocked, /^Blockers: Approval pending$/m);
  assert.match(blocked, /^Next: Wait for approval$/m);
});

test("resume follows the completed task's checkpoint instead of its old handoff or another session", t => {
  const { cwd, run } = workspace(t);
  run("adopt", "--name", "Completion");
  run("start", "Fix parsing", "--criteria", "Accept valid names");
  fs.writeFileSync(path.join(cwd, "parser.mjs"), "// before");
  run("handoff", "--file", "parser.mjs", "--next-action", "Fix the parser");
  run("checkpoint", "create", "--summary", "Reproduced");
  assert.match(run("resume", "--details"), /Recovery checkpoint: CHKPT-0001/);
  fs.writeFileSync(path.join(cwd, "parser.mjs"), "// fixed");
  run("finish", "--covers", "1", "--file", "parser.mjs", "--", "node", "parser.mjs");
  // A later ordinary checkpoint inherits the last evidence ID.
  run("checkpoint", "create", "--summary", "Planning");
  run("start", "Another task");
  run("finish", "--", "node", "--version");
  const resume = () => run("resume", "--task", "TASK-0001", "--details");
  const done = resume();
  assert.match(done, /Completion checkpoint: CHKPT-0002/);
  assert.match(done, /Last step: Completed TASK-0001/);
  assert.doesNotMatch(done, /CHKPT-000[134]|Fix the parser|Handoff file changed|following the handoff/);
  const completion = path.join(cwd, "handoffs", "CHKPT-0002-checkpoint.yaml");
  const saved = fs.readFileSync(completion, "utf8");
  assert.match(saved, /completed_task_id: "TASK-0001"/);
  // Replay an existing project whose completion checkpoint predates the explicit task field.
  fs.writeFileSync(completion, saved.replace(/^completed_task_id: .*\r?\n/m, ""));
  assert.match(run("resume", "--task", "TASK-0001"), /Completion checkpoint: CHKPT-0002/);
  fs.writeFileSync(path.join(cwd, "parser.mjs"), "// edited again");
  const stale = resume();
  assert.match(stale, /Completion checkpoint: CHKPT-0002/);
  assert.match(stale, /Next: Review the changes and rerun/);
  assert.match(stale, /#1 stale/);
});

test("resume catches handoff edits without a check or a workflow guide", (t) => {
  const { cwd, run } = workspace(t);
  run("adopt", "--name", "Handoff only");
  assert.equal(fs.existsSync(path.join(cwd, "brain/workflows/bugfix.md")), false);
  run("task", "new", "--title", "Review a draft", "--activate");
  const file = path.join(cwd, "draft.md");
  fs.writeFileSync(file, "Draft");
  run("handoff", "--task", "TASK-0001", "--file", "draft.md", "--next-action", "Share the draft");
  fs.writeFileSync(file, "Revised draft");
  const output = run("resume");
  assert.match(output, /No recorded run/);
  assert.match(output, /^Next: Review the tracked handoff files/m);
  fs.writeFileSync(file, "Draft");
  assert.match(run("resume"), /^Next: Share the draft$/m);
});

test("resume limits long summaries and links to full records on demand", (t) => {
  const { run } = workspace(t);
  run("adopt", "--name", "Details test");
  run("task", "new", "--title", "Check summary limits", "--activate");
  const action = "Read the relevant project files. ".repeat(12).trim();
  run("handoff", "--task", "TASK-0001", "--next-action", action);
  const compact = run("resume");
  assert.match(compact, /Details: geloforge resume --task TASK-0001 --details/);
  assert.ok(!compact.includes(action));
  const full = run("resume", "--details");
  assert.ok(full.includes(action));
  assert.match(full, /Source: handoffs\/HANDOFF-/);
});
