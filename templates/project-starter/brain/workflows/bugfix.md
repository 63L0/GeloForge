# Bug fix checklist

1. **Understand.** Run `geloforge resume --task TASK-NNNN` with the actual task ID. Check the expected behavior, blockers and last result.
2. **Reproduce.** When practical, run a focused assertion against the broken version. Confirm the failure shows the reported behavior. If reproduction is impractical, record that limitation and use the closest meaningful check.
3. **Fix.** Make the smallest change that addresses the cause. Rerun the same assertion and a nearby case that should still work. If two attempts fail, test the shared assumption before trying again.
4. **Verify.** Track the source and test with repeated `--file` flags. Use `geloforge evidence capture` for intermediate checks. For numbered criteria, add `--covers N` for each behavior actually tested. Use `geloforge finish` when ready to close the task.
5. **Hand off.** Reference the evidence, list remaining uncertainties and give one next action. Keep approvals and blockers visible.
