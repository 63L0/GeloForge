# AGENTS.md — Project Agent Entrypoint

> Use this guide in each connected coding assistant. Set up MCP clients separately with `geloforge mcp init --help`.

## Start Here (Do Not Duplicate the Second Brain)

Read shared project memory in priority order before proposing or implementing changes:

1. **Global Harness Policies (`A0`):** Refer to `<harness-root>/policies/approval-boundaries.md`, `memory-policy.md`, and `token-efficiency.md`.
2. **Project Navigation:** [brain/INDEX.md](./brain/INDEX.md) and [brain/manifest.yaml](./brain/manifest.yaml).
3. **Current Operational State:** [brain/state/current.yaml](./brain/state/current.yaml) (check `active_tasks`, `blocked_tasks`, `pending_approvals`, and `open_conflicts`).
4. **Authoritative Requirements (`A1`):** [brain/requirements/prd.md](./brain/requirements/prd.md) and [brain/requirements/constraints.md](./brain/requirements/constraints.md).
5. **Architecture (`A2`):** [brain/architecture/overview.md](./brain/architecture/overview.md) and accepted records in `brain/decisions/`.

## Governance Summary

- Never treat draft/template documents or `is_example: true` records as owner-approved authority.
- Never silently ignore contradicting evidence (`A3`/`A5`); log a `CONF-NNNN` conflict in `brain/conflicts/` or `proposals/`.
- Owner approval (`APPR-NNNN`) is required for requirement changes, architecture decisions, security boundaries, spend/paid APIs, and destructive or external mutations.
- Never commit secrets (`.env*`, keys, tokens) to this repository.

## Working on a task

1. **Resume.** Run `geloforge resume`. Choose `--task TASK-NNNN` if needed. Check blockers and file changes before following a handoff.
2. **Load context.** Call `geloforge_context` with `skills: true` and a task ID or query. CLI fallback is `geloforge context --task TASK-NNNN --skills --profile quick`. Follow relevant skills or the project rules if none match. For bugs, see the [bug fix checklist](./brain/workflows/bugfix.md).
3. **Coordinate.** Use `geloforge recommend` for pending approvals. Present trade-offs for product or architecture decisions. Claim a task lease before concurrent edits and release it afterward.
4. **Finish or hand off.** For tasks created with `start --criteria`, map each tested behavior with `--covers N`. Use `geloforge evidence capture` for intermediate checks and `geloforge finish` to close. Before switching sessions, save a checkpoint and hand off the next action, evidence and skills used (or none).

For recurring mistakes, prefer a shared validation rule or regression check that catches an earlier failure. Preview judgment calls with `geloforge remember "…"`. Save with `--save` only after user review. Lessons are advisory.
