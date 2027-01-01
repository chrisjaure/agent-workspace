# 0024. Task status lives in the coordination space

Status: accepted Date: 2027-01-01 (PR #66)

Provenance: 01a2ce07-e3ca-74b0-a1b4-818c3649f395

## Context

Task status is the most volatile part of a task list, and recording each flip as a repository commit is cumbersome out of proportion to the change. The previous convention deleted completed tasks from the list, so the record of what was resolved, and by what change, survives only in commit-message archaeology. Trial in the coordination space kept the full list (open and historical completed tasks) as individually addressed pages with stable identifiers, and the space clone's git history (SilverBullet page revisions are disabled in setup) provided diffs and a demonstrated revert of a bad edit. See [PR #66](https://github.com/chrisjaure/agent-workspace/pull/66).

## Decision

Canonical task state lives in the coordination space: one page per task, identifiers stable and never reused, flipping status is a page edit, and completion sets a done status with a resolved date, records the discharging change on the page, and keeps the page as the record instead of deleting it. The repository keeps only a pointer to that home, and in-repo citations of task identifiers resolve there.

## Alternatives considered

- Keep the repository list canonical and mirror it into the space read-only: rejected because status flips remain commits, which defeats the purpose, and any second writable copy eventually drifts.
- Delete pages on completion: rejected because it destroys the record and returns to commit-message archaeology.
- Keep the repository list canonical with no mirror: rejected because it forfeits live filtered and charted views over tasks, which are part of the point of the surface.

## Consequences

When the server is unavailable, task identifiers cited in repository documents cannot be resolved locally; that linkage cost is accepted and mitigated by the opt-in fallback. Two writable task lists must never coexist: the repository list retires in the same change that makes the space canonical. Reversal trigger: the space clone's git history fails to preserve a trustworthy record of a task's life. That history depends on the clone and its sync setup, which tracked files and the lifecycle script do not recreate; a fresh instance has no task pages or history until the space is populated from that repo.
