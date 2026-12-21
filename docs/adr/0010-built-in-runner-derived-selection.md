# 0010. Keep the built-in test runner and derive affected tests from imports

Status: accepted Date: 2026-12-21 (PR #18)

Provenance: 01a29a24-f573-747f-8c24-e37fc474eb42

## Context

The verification loop was slow, flaky, and hand-selected. Typechecking dominated the cost because it ran the JavaScript implementation of the compiler over a large dependency type surface; the native compiler does the same work several times faster. Test selection was a hand-maintained map from source to test that had already drifted: a shared module reached by three tests mapped to none. Repeated runs exposed three timing-dependent failures (a deadline race against the real clock, an abort that could orphan a running task before its id was known, and a file rewrite that kept the same size), plus a test asserting against stale shared state. Nothing ran on CI. Link: PR #18.

## Decision

- Keep the runtime's built-in test runner. No test framework dependency; tests run through the same TypeScript pipeline as production code.
- Derive affected tests from the import graph instead of a maintained map. Selection is conservative: when the graph cannot attribute a change (configuration inputs, unresolved or opaque imports, non-imported test inputs, or sources no test reaches), it escalates to a full run rather than skipping.
- One entry point with a fast mode and a full mode, quiet on success and actionable on failure, with the full mode running on CI.

## Alternatives considered

- A full test framework (Vitest or Jest): rejected at this size. It buys watch mode, snapshots, module mocking, and related-test selection, at the cost of a dependency tree, a migration, and a TypeScript transform different from the one production uses.
- A separate-runtime runner (Bun): rejected. It would validate a runtime the workspace does not deploy.
- Keeping the static source-to-test map: rejected. It is cheap but already incomplete, and every new file needs a human edit.
- Hand-rolled import parsing: rejected in favor of a focused lexer dependency. Parsing is a stable problem, not a repository-specific one.
- Splitting slow integration tests into a separate tier: deferred, not rejected. Selection already avoids unrelated tests, and the suite is small enough that tiering has not been needed.

## Consequences

- Fast mode is conservative, not minimal: a shared module can pull in several test files, and a test with an opaque dynamic import runs whenever any TypeScript file changes. This is the accepted cost of never silently skipping.
- Selection covers static relative imports. Non-imported fixtures, package or configuration changes, and unresolved imports escalate to a full run by design.
- New test files are discovered automatically; no index is maintained.
- The selector is repository tooling that depends on a package installed in the Pi dependency tree. Its location is temporary until the package manifest moves to the repository root.
- The full gate runs on every pull request and on main, with no sharding at the current suite size.
- Coverage is not collected; it was not part of the motivating problem.

## Reversal triggers

- The suite grows enough that the full gate is slow: sharding or tiering becomes worth re-litigating.
- A need for snapshots, module mocking, or a watch UI: that is the point to reconsider a full framework.
- Maintaining the import graph costs more than the static map it replaced.
