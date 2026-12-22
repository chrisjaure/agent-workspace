# 0011. Single formatter: oxfmt for TypeScript and Markdown

Status: accepted Date: 2026-12-22 (PR #21)

Provenance: 01a29b09-898d-706e-8b54-df279863cf2a

## Context

TypeScript had no formatter, while Markdown formatting was owned by a separate, lazily installed tool outside the standard install and check gates. Adopting a TypeScript formatter forced a choice of formatter ownership, and trialing the linter vendor's formatter against the tree measured the trade-offs: it formats Markdown with output matching the incumbent policy except for emphasis markers, which it always renders with underscores and offers no configuration to change; and it drops raw column alignment padding from tables wider than the configured line width. The decision landed in [PR #21](https://github.com/chrisjaure/agent-workspace/pull/21); this record is retroactive.

## Decision

- One formatter (oxfmt, pinned with the other development tools) formats both TypeScript and Markdown from a single configuration, installed by the standard install path and enforced by the form check.
- Line width is 80, prose is kept unwrapped, and indentation uses tabs.
- Underscore emphasis is the accepted house style, replacing the previous asterisk style.

## Alternatives considered

- Incumbent formatter for Markdown plus oxfmt for TypeScript: preserves asterisk emphasis, but keeps two formatter tools, two configurations, and two install paths.
- Formatting TypeScript through the incumbent formatter's plugin: keeps one tool for Markdown, but adds a plugin dependency and a separate install path from the linter toolchain.
- Line width 320: preserves alignment padding in wide tables up to that width, but wide padded tables are hard to read in raw text, and 80 matches the prevailing TypeScript width.

## Consequences

- Emphasis markers are underscores repo-wide; a future formatter change must preserve this style or supersede this record.
- Tables wider than the line width lose raw alignment padding while rendered output stays unchanged.
- Adoption carried a one-time normalization pass over the tree (line wrapping, quote unification, emphasis conversion, table compaction) with no semantic changes.
- Reversal trigger: the formatter gains emphasis-style configuration, drops Markdown support, or proves unable to hold the unwrapped-prose policy.
