# ![GeloForge — Pick up where you left off.](https://raw.githubusercontent.com/63L0/GeloForge/5d97353e15aef7d45e8141504fff55e5f614183a/docs/media/geloforge-banner.webp)

**Pick up an AI coding task and see which tests still apply.**

You ran a test in one session. A teammate edited the code. Now a fresh agent says the task is done. **Would you trust the old result?**

GeloForge records the command, exit code and fingerprints of the files you select. Run `geloforge resume --details` to see what changed, which requirements still have passing checks and what to do next. It works locally in your Git repo through a CLI or an MCP server.

[![CI on main](https://github.com/63L0/GeloForge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/63L0/GeloForge/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/geloforge?label=npm)](https://www.npmjs.com/package/geloforge)
[![Node 20+](https://img.shields.io/badge/node-20%2B-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

## Try a handoff

With Node.js 20+ and npm, run the checkout example in a temporary project. No API key or global installation is needed.

```sh
npx --yes geloforge@0.11.0 demo
```

The first test fails. Another session changes the code. Look for the point where the previous check stops describing the current files.

[![30-second CLI replay showing a failed checkout test, a changed source file and a verified rerun](./docs/media/geloforge-0.11-handoff.gif)](https://github.com/63L0/GeloForge/releases/download/v0.11.0/GeloForge-30s.mp4)

The replay uses selected lines from a real run, edited for time. The demo runs locally without calling an AI model.

```text
Checked files: checkout.mjs changed, checkout.test.mjs unchanged
Next: Review the changes and rerun the last check before relying on its result.
TASK-0001 completed with verified evidence
```

[Share your demo feedback](https://github.com/63L0/GeloForge/issues/48) · [Read the field test](./docs/field-test.md) · [Find a first issue](https://github.com/63L0/GeloForge/issues?q=is%3Aopen%20is%3Aissue%20label%3A%22good%20first%20issue%22)

## Why GeloForge?

AI coding sessions lose context across chats, switch tools mid-task, and claim "tests pass" without proof. Meanwhile, MCP servers can silently mutate tool schemas between runs.

- **Proof-backed handoffs (`verify` → `handoff` → `resume`):** Runs your real test command (`shell: false`), redacts secrets, and writes `EVID-NNNN` receipts. Handoffs separate `verified_evidence` from `unverified_claims`, and `resume` flags Git `HEAD` or tracked-file drift.
- **Shareable PR verification (`report`):** Generates a GitHub-Flavored Markdown (or `--json`) summary of tasks, exact commands run, exit codes, checkpoints, and `doctor` health checks.
- **Zero-network MCP tool-surface pinning (`mcp lock --check`):** Hashes canonical JSON-RPC `tools/list` schemas into `.geloforge/mcp-lock.json` to catch added, removed, or mutated MCP tools before an agent calls them. Fail-closed: live stdio probing requires explicit `--trust-stdio` opt-in.
- **Zero runtime dependencies:** Pure Node.js `>=20`, comprehensive cross-platform test suite (Linux/macOS/Windows), and a crash-safe pre-image transaction journal (`.geloforge/.tx-journal.json`).

## Quick start

Run the following commands inside the project you want to adopt. The examples use the [published npm package](https://www.npmjs.com/package/geloforge). For an exact version, use `npx geloforge@0.11.0` in place of `npx geloforge`.

### 1. Preview and adopt

```bash
npx geloforge adopt --dry-run
npx geloforge adopt && npx geloforge status
```

`adopt --dry-run` prints the exact relative paths GeloForge will add without modifying your application files.

### 2. Scope a task and verify with real evidence

```bash
npx geloforge task new --title "Fix checkout validation" --activate \
  --criteria "Regression test confirms checkout rejects a missing email"
npx geloforge verify --task TASK-0001 --file checkout.mjs -- node --test
```

A failing command records `status: "draft"` evidence and keeps the task open. A passing command (`exit 0`) records `status: "verified"` `EVID-NNNN`, saves a checkpoint, and completes the task. To capture intermediate proof while keeping a task open, run `npx geloforge evidence capture --task TASK-0001 -- node --test`.

### 3. Hand off, resume, and generate a PR report

```bash
npx geloforge handoff --task TASK-0001 --from-tool claude-code --to-tool codex \
  --next-action "Review EVID-0001 and open PR"
npx geloforge resume --task TASK-0001 --details
npx geloforge report --task TASK-0001
```

Use `--file` for each input that can invalidate a check, including tests and lockfiles. Explicit inputs support up to 8 MiB each. When `--file` is omitted, `handoff` auto-detects modified Git files with a 256 KiB limit per file.

Use `resume` alone for a single active task. After a successful `verify` closes it, specify its ID as above. If a checked file changes, `Next:` recommends reviewing the diff and rerunning the check. `Handoff suggested:` preserves the earlier advice. Recorded blockers take priority. Resume never runs the check or changes a receipt.

New projects and `adopt --with-agent-guides` include an optional [bug fix checklist](./templates/project-starter/brain/workflows/bugfix.md). Plain `adopt` and existing projects need no extra files.

### Optional workflow for tasks with several requirements

Use the local CLI from this checkout during development. The examples below assume the CLI is on your PATH and the checkout tests exist.

```bash
geloforge start "Fix checkout" --criteria "Reject blank emails" --criteria "Accept valid emails"
geloforge resume
geloforge finish --file checkout.mjs --file checkout.test.mjs --covers 1 --covers 2 -- node --test checkout.test.mjs
```

- `start` creates one active task, shows relevant context paths, and lists active leases and open conflicts. For a matching bug fix, the context compiler can include the optional checklist within budget. Use `geloforge context --task TASK-0001 --skills` with the actual task ID to read the packet.
- `start --criteria` and `task new --require-criteria --criteria ...` enable required coverage. Other tasks keep the original verification behavior. Use this checkout for all tools working on a coverage-enabled project because older strict schema validators may reject the new fields.
- `--covers` is your assertion about which behaviors a command tests. GeloForge checks the receipt, task ID, exact criterion text and freshness of any tracked inputs. It cannot infer whether a test is sufficient or detect edits to inputs you omit from `--file`. For separate checks, use `evidence capture --task TASK-0001 --covers 1 -- ...` first and `finish --covers 2 -- ...` for the last one.
- `finish` uses the same verification path as `verify`. A passing check can still leave the task open with a nonzero exit if coverage is incomplete. Review `resume` or `report` for the evidence behind each criterion. A newer failed check for the same criterion or a change to tracked inputs requires another passing check.
- Human-readable failures show recovery advice. `resume --details` gives a prompt for a fresh chat. Run `compact --task TASK-0001` to save a checkpoint before switching. No background process watches your session.

Preview a correction with `geloforge remember "Trim checkout values before validation."`. Repeat with `--save` after reviewing it. Optionally add `--task TASK-0001` to record its source. Exact repeats leave the first file unchanged. Review or remove the Markdown file in `brain/lessons/` if the advice changes. Corrections and bug fix guides are advisory and excluded by `context --exclude-unverified`.

For a bug fix, first run the targeted check on the broken version. Confirm the failure demonstrates the bug, then run the same assertion after the fix. Track the test file as well as source. For numbered criteria, `report` highlights earlier nonzero failures with the same displayed command and at least one unchanged tracked input. Confirm the cause yourself. A green check alone cannot show that every edge case was tested.

Using a configured reviewer? See the [loop configuration and required review fields](./docs/advanced-usage.md#2-bounded-coding-loop-geloforge-loop) before upgrading. Legacy reviewer outputs that omit required checks now block completion.

## See it in action

Quick `geloforge_context` requests return up to five omitted documents and a total count. Pass `includeAllOmissions: true` for the [full omission list](docs/advanced-usage.md#quick-mcp-context).

Configure your editor's MCP client and pin tool schemas locally:

```bash
npx geloforge mcp init
npx geloforge mcp lock --trust-stdio
npx geloforge mcp lock --check --trust-stdio
npx geloforge doctor
```

> **Fail-closed MCP probing:** Probing stdio MCP servers executes commands from the repo's MCP config, so `mcp lock` and `mcp lock --check` require `--trust-stdio`. `geloforge doctor` never probes untrusted stdio servers passively.

<details>
<summary>Watch the 15-second terminal replay of two scripted MCP sessions</summary>

![Two scripted MCP sessions demonstrating file lease conflicts, verified test evidence, and a signed skill approval.](https://raw.githubusercontent.com/63L0/GeloForge/5d97353e15aef7d45e8141504fff55e5f614183a/docs/media/geloforge-v06-demo.gif)

[Case study and reproduction steps](./docs/dogfooding-v06.md)

</details>

## What you can do

### Core CLI

Every command supports `--project <dir>` (auto-detected up to your Git root) and `--json`:

| Command | What It Does |
| --- | --- |
| `geloforge demo` | Run a disposable checkout handoff without an API key |
| `geloforge adopt [--dry-run]` | Preview exact files or add GeloForge to an existing repo without touching app code |
| `geloforge task new` | Create and activate scoped `TASK-NNNN` contracts and cooperative file leases |
| `geloforge verify -- <cmd>` | Run a real check (`shell: false`), record `EVID-NNNN`, checkpoint, and close the task |
| `geloforge evidence capture -- <cmd>` | Capture intermediate secret-redacted `EVID-NNNN` proof while keeping the task open |
| `geloforge handoff` | Write or `--inspect` cross-agent `HANDOFF-NNNN` packets (`verified_evidence` vs `unverified_claims`) |
| `geloforge resume [--details]` | Show active task, last check, tracked-file freshness, and next action |
| `geloforge report [--task ID]` | Generate paste-ready Markdown/JSON PR verification tables |
| `geloforge context [--map --skills]` | Compile a deterministic, token-budgeted context packet (`--from-diff`, `--exclude-unverified`) |
| `geloforge compact` | Save a `CHKPT-NNNN` checkpoint, slim resume packet, and fresh-chat prompt |
| `geloforge mcp init \| lock [--check]` | Configure 5 IDE MCP clients (`cursor`, `vscode`, `claude`, `gemini`, `antigravity`) and pin SHA-256 tool schemas (`--trust-stdio` required for live probing) |
| `geloforge doctor \| status` | Run 9 deterministic health checks and inspect active tasks, leases, and Git state |
| `geloforge skills suggest` | Recommend and quarantine portable `SKILL.md` templates (`proposals/skills/`) |

Need bounded coding loops (`loop`), autonomous n8n staging audits (`autonomous`), Ed25519 cryptographic signing, `L1–L4` memory layers, `A0–A6` authority tiers, Git worktrees, or the full CLI reference? See the **[Advanced Guide & Full Command Reference](./docs/advanced/README.md)**.

## How it fits your project

Everything GeloForge adds lives in plain, Git-trackable folders — never modifying your application source code:

| Folder | Contents |
| --- | --- |
| `brain/` | Project manifest, constraints, architecture overview, ADRs, conflicts, and `state/current.yaml` |
| `tasks/` | Scoped `TASK-NNNN` YAML contracts with acceptance criteria and file scopes |
| `evidence/` | Secret-redacted `EVID-NNNN` command receipts (`shell: false`, exit codes, timestamps) |
| `handoffs/` | Cross-agent `HANDOFF-NNNN` transfers and `CHKPT-NNNN` session checkpoints |
| `.geloforge/` | Local coordination and security state (`task-leases.yaml`, `mcp-lock.json`, `.state.lock`, `.tx-journal.json`) |

## Documentation

- [5-minute quickstart](./docs/quickstart-5min.md) — hands-on CLI walkthrough
- [Beginner AI prompts](./docs/beginner-prompts.md) — copy-paste prompts for your coding agent
- [Advanced features & full CLI reference](./docs/advanced/README.md) — `autonomous`, `loop`, Ed25519 signing, `L1–L4` / `A0–A6`, worktrees, and the complete command list
- [CLI and MCP guide](./docs/advanced-usage.md) — detailed flags and operational workflows
- [Portable Agent Skills](./docs/portable-skills.md) — progressive disclosure, static linting, starter templates, and Ed25519 promotion
- [Creating a new project](./docs/new-projects.md) — greenfield setup and domain profiles
- [Handoff benchmark](./docs/resume-benchmark.md) & [Known limitations](./docs/known-limitations.md) — honest scope, threat model, and boundaries
- [Security policy](./SECURITY.md) & [Changelog](./CHANGELOG.md)

## Contributing

Issues, bug reports, and pull requests are welcome via [GitHub Issues](https://github.com/63L0/GeloForge/issues). For local tests, benchmarks, and PR checks, read [CONTRIBUTING.md](./CONTRIBUTING.md).
