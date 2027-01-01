# What survived a handoff?

In a Windows pilot on an isolated mobile app copy, two tests passed but only one of two acceptance criteria had a passing receipt. An independent reviewer found a search result those tests missed. A fresh session correctly said the task was still open.

## Try the workflow

Run these from a checkout with Node.js 20 or newer.

```sh
node scripts/geloforge.mjs demo
npm test
npm run eval
npm run smoke:package
```

The demo uses a disposable checkout example. Selected output from the run follows.

```text
Last check: node checkout.test.mjs — failed
Checked files: checkout.mjs changed, checkout.test.mjs unchanged
Next: Review the changes and rerun the last check before relying on its result.
EVID-0002 verified for TASK-0001
CHKPT-0001 saved
TASK-0001 completed with verified evidence
Demo complete (disposable temp workspace cleaned up).
```

## What the field test checked

1. Codex implemented an exact search filter and linked the passing run to the first criterion. A second criterion still referenced a failed check.
2. Gemini in Antigravity received a short handoff with the relevant logic and synthetic examples. It spotted a fallback to substring search on entries missing structured data. Codex reproduced the false positive locally, fixed it and ran all three focused tests. The reviewer had no project attached and ran no commands.
3. In a separate conversation, Gemini received only the first eight lines of the historical resume output. It identified the task, partial coverage, both receipt states, the reason to keep the task open and the requested review. This was one recovery trial.
4. The final check linked both criteria to passing evidence. Adding one byte to a tracked 302,756-byte lockfile marked both stale. Restoring the original bytes restored both links. The automated lockfile regression lives in `tests/verify.test.mjs`.

## How much context did each option use?

The same pre-review source, tests and question used 1,212 tokens before adding context. The manual note was written for this comparison. Counts use `o200k_base` via `js-tiktoken` 1.0.21. They measure local input strings only. Provider billing, model output and hidden instructions are outside this measurement.

| Input added to the common request | Total tokens | Explicit coverage | Both receipt IDs | Review request | Conflict IDs |
| --- | ---: | --- | --- | --- | --- |
| Short manual note | 1,302 | Yes | No | Yes | No |
| Manual note, failure log and passing excerpt | 2,093 | Yes | No | Yes | No |
| `resume --details` | 1,551 | Yes | Yes | Yes | No |
| `context --profile quick --skills` Markdown | 8,126 | No | Yes | No | Yes |
| Resume and context together | 8,466 | Yes | Yes | Yes | Yes |

Start with `resume --details` to recover the next action. Load context before editing when you need project rules and unresolved conflicts. The table checks whether specific text was present. It cannot establish model accuracy across tasks.

## MCP response size

Two completed tasks were each read twice with `geloforge_context`, requesting `profile: "quick"` and `skills: true`. Both resolved to the working profile. The default returned five of 823 omitted candidates. Setting `includeAllOmissions: true` returned all 823.

| Task | Full response tokens | Default response tokens | Reduction |
| --- | ---: | ---: | ---: |
| A | 40,691 | 9,500 | 76.65% |
| B | 44,420 | 9,656 | 78.26% |

Counts cover the JSON text in the first MCP content block. The five returned entries matched the first five in the full list. After excluding the timestamp, omission list and truncation flag, the remaining payloads had identical hashes within each pair. The reduction applies only to this tool response. It depends on how many candidates were omitted.

To repeat the comparison on your project, save both responses from the same task without editing between calls. Count each raw text block with the same tokenizer. Compare the Markdown, coverage and next action separately. The private pilot inputs are excluded from this checkout.
