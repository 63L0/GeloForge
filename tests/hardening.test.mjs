import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { handleMcpMessage } from "../core/mcp-server.mjs";
import { initProjectHooks } from "../core/hooks-init.mjs";
import { atomicWriteFile } from "../core/path-safety.mjs";
import { parseYaml } from "../core/yaml-subset.mjs";
import { bootstrapProject } from "../scripts/bootstrap-project.mjs";

test("yaml-subset preserves #, blank lines, and odd apostrophes inside literal (|) block scalars", () => {
  const doc = [
    "title: Block Scalar Regression",
    "notes: |",
    "  # Heading that isn't a YAML comment",
    "  Don't throw Unclosed string quote on odd apostrophes.",
    "  Line with inline # hash and \"quote",
    "",
    "  Second paragraph after blank line.",
    "    Indented code line",
    "stripped: |-",
    "  # Keep hash",
    "  It's fine without trailing newline",
    "after: ok",
  ].join("\n");

  const parsed = parseYaml(doc, "regression.yaml");
  assert.equal(parsed.title, "Block Scalar Regression");
  assert.equal(
    parsed.notes,
    [
      "# Heading that isn't a YAML comment",
      "Don't throw Unclosed string quote on odd apostrophes.",
      "Line with inline # hash and \"quote",
      "",
      "Second paragraph after blank line.",
      "  Indented code line",
    ].join("\n") + "\n"
  );
  assert.equal(parsed.stripped, "# Keep hash\nIt's fine without trailing newline");
  assert.equal(parsed.after, "ok");
});

test("yaml-subset preserves #, blank lines, and odd apostrophes inside folded (>) and sequence block scalars", () => {
  const doc = [
    "summary: >",
    "  # Not a comment",
    "  We don't strip hashes or fail on apostrophes.",
    "",
    "  Paragraph two stays separated.",
    "items:",
    "  - name: first",
    "    body: |-",
    "      # Inside sequence mapping",
    "      Can't break here.",
    "",
    "      Blank line preserved.",
    "  - |-",
    "    # Direct sequence block scalar",
    "    Won't fail either.",
    "tail: 42",
  ].join("\n");

  const parsed = parseYaml(doc, "folded.yaml");
  assert.equal(
    parsed.summary,
    "# Not a comment We don't strip hashes or fail on apostrophes.\n\nParagraph two stays separated.\n"
  );
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].name, "first");
  assert.equal(
    parsed.items[0].body,
    "# Inside sequence mapping\nCan't break here.\n\nBlank line preserved."
  );
  assert.equal(parsed.items[1], "# Direct sequence block scalar\nWon't fail either.");
  assert.equal(parsed.tail, 42);
});

test("yaml-subset still rejects unclosed quotes on regular lines outside block scalars", () => {
  assert.throws(
    () => parseYaml("bad: 'unclosed string\n", "bad.yaml"),
    /Unclosed string quote/
  );
});

test("atomicWriteFile retries transient Windows EPERM/EBUSY/EACCES rename errors and succeeds", (t) => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "geloforge-atomic-retry-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const target = path.join(temp, "state.json");

  const transientCodes = ["EPERM", "EBUSY", "EACCES"];
  let calls = 0;
  atomicWriteFile(target, '{"ok":true}\n', {
    _platform: "win32",
    renameRetryDelayMs: 1,
    maxRenameAttempts: 5,
    _renameFn(src, dst) {
      calls += 1;
      if (calls <= transientCodes.length) {
        const err = new Error(`simulated ${transientCodes[calls - 1]}`);
        err.code = transientCodes[calls - 1];
        throw err;
      }
      fs.renameSync(src, dst);
    },
  });

  assert.equal(calls, 4);
  assert.equal(fs.readFileSync(target, "utf8"), '{"ok":true}\n');
  const leftoverTemps = fs.readdirSync(temp).filter((f) => f.startsWith(".geloforge-tmp-"));
  assert.deepEqual(leftoverTemps, []);
});

test("atomicWriteFile cleans up temp file after exhausting bounded retries or on non-transient errors", (t) => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "geloforge-atomic-fail-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const target = path.join(temp, "state.json");

  let busyCalls = 0;
  assert.throws(
    () =>
      atomicWriteFile(target, "data", {
        _platform: "win32",
        renameRetryDelayMs: 1,
        maxRenameAttempts: 5,
        _renameFn() {
          busyCalls += 1;
          const err = new Error("persistent EBUSY");
          err.code = "EBUSY";
          throw err;
        },
      }),
    (err) => err.code === "EBUSY"
  );
  assert.equal(busyCalls, 5);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(
    fs.readdirSync(temp).filter((f) => f.startsWith(".geloforge-tmp-")),
    []
  );

  let enoentCalls = 0;
  assert.throws(
    () =>
      atomicWriteFile(target, "data", {
        _platform: "win32",
        renameRetryDelayMs: 1,
        maxRenameAttempts: 5,
        _renameFn() {
          enoentCalls += 1;
          const err = new Error("non-transient ENOENT");
          err.code = "ENOENT";
          throw err;
        },
      }),
    (err) => err.code === "ENOENT"
  );
  assert.equal(enoentCalls, 1);
  assert.deepEqual(
    fs.readdirSync(temp).filter((f) => f.startsWith(".geloforge-tmp-")),
    []
  );
});

test("MCP server tools/call validates arguments against inputSchema and returns -32602 on failure", (t) => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "geloforge-mcp-schema-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(temp, "proj");
  bootstrapProject({ name: "MCP Schema Validation", dest: project, git: false });

  // 1. Unexpected property (additionalProperties: false)
  const extraProp = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "geloforge_status", arguments: { unknownField: true } },
    },
    { defaultProjectDir: project }
  );
  assert.equal(extraProp.error?.code, -32602);
  assert.match(extraProp.error?.message, /unexpected property "unknownField"/);

  // 2. Missing required property ("action")
  const missingReq = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "geloforge_task", arguments: {} },
    },
    { defaultProjectDir: project }
  );
  assert.equal(missingReq.error?.code, -32602);
  assert.match(missingReq.error?.message, /missing required property "action"/);

  // 3. Invalid enum + type + minimum constraint
  const badTypes = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "geloforge_context",
        arguments: { profile: "ultra", budget: 50, map: "yes" },
      },
    },
    { defaultProjectDir: project }
  );
  assert.equal(badTypes.error?.code, -32602);
  assert.match(badTypes.error?.message, /not in enum/);
  assert.match(badTypes.error?.message, /50 < minimum 100/);
  assert.match(badTypes.error?.message, /expected type boolean/);

  // 4. Blocked privileged skill actions still return explicit security refusal
  const blockedSkill = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "geloforge_skills", arguments: { action: "promote", name: "demo" } },
    },
    { defaultProjectDir: project }
  );
  assert.equal(blockedSkill.result?.isError, true);
  assert.match(blockedSkill.result?.content?.[0]?.text, /Refusing privileged skill/i);

  // 5. Valid schema-conforming call succeeds (including case-normalized action & checkpoint role)
  const validCall = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "geloforge_status", arguments: {} },
    },
    { defaultProjectDir: project }
  );
  assert.equal(validCall.error, undefined);
  assert.equal(validCall.result?.isError, false);

  const upperAction = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "geloforge_task", arguments: { action: "LIST" } },
    },
    { defaultProjectDir: project }
  );
  assert.equal(upperAction.error, undefined);
  assert.equal(upperAction.result?.isError, false);

  const checkpointWithRole = handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "geloforge_checkpoint",
        arguments: { action: "create", summary: "Verify role schema support", role: "developer", dryRun: true },
      },
    },
    { defaultProjectDir: project }
  );
  assert.equal(checkpointWithRole.error, undefined);
  assert.equal(checkpointWithRole.result?.isError, false);
});

test("yaml-subset keep-chomp (|+ and >+) does not emit extra trailing newline at EOF", () => {
  const eofLiteral = parseYaml("text: |+\n  hello\n", "eof-literal.yaml");
  assert.equal(eofLiteral.text, "hello\n");

  const midLiteral = parseYaml("text: |+\n  hello\nnext: 1\n", "mid-literal.yaml");
  assert.equal(midLiteral.text, "hello\n");
  assert.equal(midLiteral.next, 1);

  const eofKeepBlank = parseYaml("text: |+\n  hello\n\n", "eof-blank.yaml");
  assert.equal(eofKeepBlank.text, "hello\n\n");

  const eofFolded = parseYaml("text: >+\n  hello\n  world\n", "eof-folded.yaml");
  assert.equal(eofFolded.text, "hello world\n");
});

test("hooks init pre-commit stays passive by default and opts into --trust-stdio when requested", (t) => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "geloforge-hooks-trust-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(temp, "proj");
  bootstrapProject({ name: "Hooks Trust Gate", dest: project, git: true });

  initProjectHooks({ projectDir: project, targets: ["git"] });
  const hookPath = path.join(project, ".git", "hooks", "pre-commit");
  const defaultHook = fs.readFileSync(hookPath, "utf8");
  assert.doesNotMatch(defaultHook, /mcp lock --check \|\| exit 1/);
  assert.match(defaultHook, /geloforge hooks init --trust-stdio/);

  initProjectHooks({ projectDir: project, targets: ["git"], trustStdio: true });
  const trustedHook = fs.readFileSync(hookPath, "utf8");
  assert.match(trustedHook, /mcp lock --check --trust-stdio \|\| exit 1/);
});
