# ![GeloForge — Pick up where you left off.](https://raw.githubusercontent.com/63L0/GeloForge/5d97353e15aef7d45e8141504fff55e5f614183a/docs/media/geloforge-banner.webp)

**Proof-backed cross-agent handoffs, PR verification, and zero-network MCP tool pinning.**

GeloForge is an open-source, local-first CLI and stdio MCP server that keeps scoped tasks, real command evidence, and audited handoffs in your Git repo. Start a fix in Claude Code, hand it off to Codex or Cursor with verified test receipts, resume with file-freshness checks, and paste a Markdown verification report into your PR.

[![CI on main](https://github.com/63L0/GeloForge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/63L0/GeloForge/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/geloforge?label=npm)](https://www.npmjs.com/package/geloforge)
[![Node 20+](https://img.shields.io/badge/node-20%2B-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

## Why GeloForge?

AI coding sessions lose context across chats, switch tools mid-task, and claim "tests pass" without proof. Meanwhile, MCP servers can silently mutate tool schemas between runs.

- **Proof-backed handoffs (`verify` → `handoff` → `resume`):** Runs your real test command (`shell: false`), redacts secrets, and writes `EVID-NNNN` receipts. Handoffs separate `verified_evidence` from `unverified_claims`, and `resume` flags Git `HEAD` or tracked-file drift.
- **Shareable PR verification (`report`):** Generates a GitHub-Flavored Markdown (or `--json`) summary of tasks, exact commands run, exit codes, checkpoints, and `doctor` health checks.
- **Zero-network MCP tool-surface pinning (`mcp lock --check`):** Hashes canonical JSON-RPC `tools/list` schemas into `.geloforge/mcp-lock.json` to catch added, removed, or mutated MCP tools before an agent calls them. Fail-closed: live stdio probing requires explicit `--trust-stdio` opt-in.
- **Zero runtime dependencies:** Pure Node.js `>=20`, comprehensive cross-platform test suite (Linux/macOS/Windows), and a crash-safe pre-image transaction journal (`.geloforge/.tx-journal.json`).

## Quick start

Try a disposable end-to-end handoff with no API key or repo changes:

```bash
npx geloforge demo
```

Or adopt an existing Git repository in 3 steps:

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
npx geloforge resume --details
npx geloforge report --task TASK-0001
```

When `--file` is omitted, `handoff` auto-detects modified Git files; pass repeatable `--file <path>` to track specific files explicitly.

## See it in action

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

Need bounded coding loops (`loop`), autonomous n8n staging audits (`autonomous`), Ed25519 cryptographic signing, `L1–L4` memory layers, `A0–A6` authority tiers, Git worktrees, or the full 23-command reference? See the **[Advanced Guide & Full Command Reference](./docs/advanced/README.md)**.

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
- [Advanced features & full CLI reference](./docs/advanced/README.md) — `autonomous`, `loop`, Ed25519 signing, `L1–L4` / `A0–A6`, worktrees, and all 23 commands
- [CLI and MCP guide](./docs/advanced-usage.md) — detailed flags and operational workflows
- [Portable Agent Skills](./docs/portable-skills.md) — progressive disclosure, static linting, starter templates, and Ed25519 promotion
- [Creating a new project](./docs/new-projects.md) — greenfield setup and domain profiles
- [Handoff benchmark](./docs/resume-benchmark.md) & [Known limitations](./docs/known-limitations.md) — honest scope, threat model, and boundaries
- [Security policy](./SECURITY.md) & [Changelog](./CHANGELOG.md)

## Contributing

Issues, bug reports, and pull requests are welcome via [GitHub Issues](https://github.com/63L0/GeloForge/issues). For local tests, benchmarks, and PR checks, read [CONTRIBUTING.md](./CONTRIBUTING.md).
