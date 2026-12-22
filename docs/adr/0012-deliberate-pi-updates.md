# 0012. Deliberate updates for Pi and its extensions

Status: accepted Date: 2026-12-22 (pending merge)

Provenance: 01a29fa5-c387-7416-9976-497f057f0b06

## Context

Pi announced its own new releases at startup while the pinned toolchain could not yet install them: with a 24-hour minimum release age on the Pi pin, the upgrade notice was displayed for a day before the version became available to install. Extension packages updated on their own schedule at startup and announced each move the same way, and at the observed release cadence (multiple major versions within days for one package) the notices were frequent enough to become noise. The underlying problem is channel timing, not updates themselves: an always-on startup notice is the wrong place for versions this workspace intentionally pins and adopts deliberately.

## Decision

- Updates arrive through review, not at startup. Workspace-launched Pi sessions do not check for a newer Pi or extension versions on launch.
- Pi and its extension packages are pinned to exact versions. Version moves happen only as deliberate, reviewed changes.
- A scheduled automation proposes combined Pi-plus-extension bumps on a daily cadence and opens them for human review and merge. There is no automatic merging.
- A proposed version must have been published at least 24 hours before it can be proposed, and a bump never proposes a downgrade. The gate matches the existing 24-hour minimum release age on the pinned toolchain, so a version is proposed only once it is installable here.
- The combined bump must pass the full verification gate inside the automation run before a pull request is opened, rather than relying on the pull-request checks that a token-created pull request cannot reliably trigger.
- If a combined bump fails verification, no pull request is opened.

## Alternatives considered

- Keep startup notices and act on them manually: rejected. The notices were frequent, and the Pi notice routinely predated installability under the age gate, so the signal cost attention without offering an action.
- Fully offline startup: rejected. It also freezes unrelated startup refreshes (such as the model catalog) that were not part of the complaint.
- Condense rather than suppress the extension changelog notice: rejected. One line per package still leaves the notice cadence unchanged.
- Managed dependency bots for the standard manifests only: rejected for now. They do not express this workspace's cross-surface pin synchronization or release-age invariants without substantial custom configuration, and the Pi pin spans more than one manifest.
- Separate pull requests for Pi and extensions: rejected. No invariant spans the two version sets, but one combined review unit keeps the daily cadence to a single decision; either piece can still be reverted or split if combined failures prove common.
- A personal-access or app token so pull-request checks run on bot pull requests: deferred. The ephemeral per-run token plus the in-automation gate covers verification without a long-lived credential; revisit if visible pull-request status becomes necessary.

## Consequences

- Versions between scheduled proposals are intentionally frozen, including for extension packages that release frequently. A stale pin is the accepted cost of no surprise changes.
- The combined pull request is the unit of failure attribution failure: when the gate fails, no pull request shows which bump caused it, and bisecting means re-running individual updaters locally.
- Verification does not install the new extension versions, so runtime compatibility is confirmed by launching Pi after merging, not by automation. A bad extension release can pass the gate.
- Silence at startup is now load-bearing behavior: re-enabling startup checks or unpinning packages reverses this decision and should supersede this record rather than land as routine maintenance.
- Reversal triggers: scheduled proposals are routinely ignored until pins are materially stale; a gated release breaks runtime despite passing verification repeatedly; or the automation's token posture becomes a practical problem (for example, approval friction if branch protection is later required).
