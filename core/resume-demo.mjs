import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function runDemo(args) {
  if (args.length) {
    console.log("Usage: geloforge demo");
    return args.every(a => ["--help", "-h"].includes(a)) ? 0 : 1;
  }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "geloforge-checkout-"));
  const cli = fileURLToPath(new URL("../scripts/geloforge.mjs", import.meta.url));
  function run(argv, expected = 0) {
    const result = spawnSync(process.execPath, [cli, ...argv], { cwd, encoding: "utf8", windowsHide: true });
    if (result.status !== expected) throw new Error(result.stderr || result.stdout || "Demo command failed");
    return result.stdout;
  }
  try {
    run(["adopt", "--name", "Checkout demo"]);
    fs.writeFileSync(path.join(cwd, "checkout.mjs"), "export const valid = email => true;\n");
    fs.writeFileSync(path.join(cwd, "checkout.test.mjs"), "import assert from 'node:assert/strict';\nimport {valid} from './checkout.mjs';\nassert.equal(valid(''), false);\n");
    run(["task", "new", "--title", "Reject empty checkout email", "--activate"]);
    const verify = ["verify", "--file", "checkout.mjs", "--file", "checkout.test.mjs", "--", "node", "checkout.test.mjs"];
    run(verify, 1);
    run(["handoff", "--task", "TASK-0001", "--file", "checkout.mjs", "--completed", "Added a failing checkout test", "--next-action", "Fix checkout.mjs and run node checkout.test.mjs"]);
    const stripDeadDetails = (out) =>
      out
        .split(/\r?\n/)
        .filter((line) => !/^Details:\s+geloforge resume\b/.test(line.trim()))
        .join("\n")
        .trimEnd();
    console.log(stripDeadDetails(run(["resume"])));
    fs.writeFileSync(path.join(cwd, "checkout.mjs"), "export const valid = email => email.trim().length > 0;\n");
    console.log("\nApplied the sample fix. Before retesting:");
    console.log(stripDeadDetails(run(["resume"])));
    console.log("\n" + run(verify).trimEnd());
    console.log("\nDemo complete (disposable temp workspace cleaned up).");
    console.log('Next: run "geloforge adopt --dry-run" inside your repo to preview setup.');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
  return 0;
}
