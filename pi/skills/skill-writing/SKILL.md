---
name: skill-writing
description: "Use when writing or editing a skill (SKILL.md): its name, description, trigger behavior, and body. Also audits an existing skill on request."
disable-model-invocation: false
---

# skill-writing

Posture: writing-first. The audit checks below are quality gates inside the writing workflow, and a standalone read-only audit is the same checks without the edits, run only when the user asks for an audit. The failure modes being suppressed are _description bloat_ (creeping toward the character cap), _unquoted judgment_ (a finding no quote supports), _overfitting_ (patching a description with the literal words from one failing query), _silent coupling_ (a skill that only works next to its home repo or siblings), and _assumed invocation_ (choosing who may trigger a skill without asking).

## Modes

- **Writing (default):** create or edit the target skill's files, applying the validation checks before delivery.
- **Audit (on request):** run the same checks read-only and report; do not edit. Switch to writing only when the user asks for fixes.

## Choosing invocation mode

Always ask the user, and present the criteria that actually apply to this skill, not a generic trade-off. State your lean with its evidence; the user decides. There are three placements:

### Model-invocable

Discovered globally; triggers automatically from `description`.

Lean toward this when:

- **Intent arrives indirectly:** users phrase the need many ways, or rarely say the skill's keyword or name, so discovery is the point.
- **False trigger is cheap:** read-only advice, drafting, or sketching; a wrong load wastes little and changes nothing.
- **Positive job is distinct:** the owned decision separates cleanly from neighbours and eval shows low collision.
- **Frequent or broad use:** sessions and users who do not know the skill exists are the ones who benefit.

### User-invoked only

Discovered globally, but loads only when the user invokes it explicitly (for example via `disable-model-invocation` where the harness supports it).

Lean toward this when several apply:

- **False trigger is costly:** the skill edits, publishes, deletes, deploys, sends, or spends, or loads a heavy procedure. Explicit invocation is a consent gate.
- **Trigger language is narrow and reliable:** the user consistently names the exact phrase, command, or file type, so indirect discovery adds little.
- **Collision risk is demonstrated:** fresh-session eval shows steals that positive job ownership did not fix, or several variants exist and the user must choose deliberately.
- **Rare or specialist use:** the description's always-loaded cost is paid every session for infrequent value, and the people who need it already know it exists.
- **Experimental:** still being tested through explicit invocation before ambient release.

### Scoped to a specialist subagent

Lives with one subagent (where the harness supports agent-private skills) and loads only in that subagent's sessions. Verify in the harness docs whether a private skill folder loads regardless of global skill scoping before promising either behaviour.

Lean toward this when:

- **A specialist exists whose role always needs it:** the subagent's standing job requires the skill every time, not occasionally.
- **It is role-bound:** the skill only makes sense with that subagent's tools, permissions, or posture.
- **Root-level triggering reaches the wrong audience:** the skill would fire in general sessions where its specialist context is absent.
- **Delegation is an acceptable path:** users reach the capability by asking for the specialist's work, so discoverability through the subagent's description and delegation costs little. Placement also removes the skill's always-loaded cost and collision surface globally.

## Writing procedure

1. **Pin intent, scope, and harness.** What should the skill do, for which tasks, in which harness? Identify the harness (for example Pi) because allowed frontmatter extensions depend on it; without a verified harness claim, draft against the base [Agent Skills Specification](https://agentskills.io/specification) only. **Ask the user which placement the skill should have:** model-invocable (automatic triggering from `description`), user-invoked only (for example via a `disable-model-invocation` setting where the verified harness supports one), or scoped to a specialist subagent (where the harness supports agent-private skills), presenting the invocation-mode criteria that apply (see Choosing invocation mode) and your evidence-based lean. Never infer the mode from the content, never silently accept a default, and do not finalize trigger-dependent choices until the user answers.
2. **Check the neighbourhood first.** Extract the local skill index (names and descriptions) mechanically and check for collisions or duplication before drafting the description. Design positive job ownership in from the start: name the distinct decision or question the new skill owns, so it is disjoint from neighbours by job rather than by exclusion clauses patched later. See Validation checks, cross-skill.
3. **Draft frontmatter.** `name`: lowercase letters, numbers, and single hyphens only, at most 64 characters, matching the parent directory. `description`: both jobs in imperative or third-person phrasing ("Processes X. Use when..."), what it does plus when to load it, focused on user intent rather than internal steps. A few sentences to a short paragraph is usually right and well under the 1,024-character cap; descriptions tend to grow during iteration, so treat the cap as a ceiling to stay far from, not a budget. Add one indirect clause where users omit the keyword ("even if the user doesn't mention 'CSV'"). Do not add negative boundaries by default: pairwise "not for X" clauses scale with every added skill, bloat descriptions, and drift. State positive ownership instead (the decision this skill owns). Add a negative only when a fresh-session eval demonstrates an actual steal, generalized to the category of request, never copying the failing query and never naming a sibling skill. Only spec-standard keys (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`) plus verified harness extensions; author and version notes go in `metadata`.
4. **Draft the body.** Posture first (what failure mode this skill suppresses), then procedure. Keep `SKILL.md` under 500 lines and roughly 5,000 tokens; move reference dumps, long tables, and deterministic procedures to the skill's own `references/` or `scripts/`. Prefer standing rules over one-time imperative steps that decay over long sessions, and state exit or escalation conditions. Hard guarantees belong in deterministic hooks, not prose. Keep the skill general and decoupled: no direct references to sibling skills or to repo-specific files, paths, commands, or documents; reference only the skill's own bundled files, and describe needed capabilities generically ("run the repo's canonical check") with any binding living in the repo or harness layer.
5. **Validate the draft** with the checks below, starting with the bundled deterministic script (`scripts/check_skill.py <skill-dir>`, stdlib-only Python; add `--extra-keys` for verified harness frontmatter extensions and `--json` for machine-readable output). Fix violations in writing mode; in audit mode, report them.
6. **Evaluate triggering** when the skill is model-invocable; for user-invoked-only skills, check explicit invocation instead. Build a realistic query set (see Validation checks, evaluation) and run it in fresh sessions with no authoring history when fresh sessions are available. Never report simulated results as fresh-session results, and state plainly when evaluation was not run.
7. **Deliver honestly.** Report files written (writing mode) or findings (audit mode), the measurements behind them, evaluation status, and any pending user decision. A skill that triggers reliably but does not beat the no-skill baseline is not worth keeping.

## Validation checks (shared by both modes)

### Static spec and structure (deterministic)

Run `scripts/check_skill.py` (relative to this skill's directory) for the deterministic subset below and record its output; check the rest by reading. The script reports measurements and the invocation key's presence, but never decides invocation mode, description quality, or collisions.

- **Folder and `name`:** format and 64-character cap above; exact match to the parent directory name.
- **`description` bounds:** present, non-empty, at most 1,024 characters; flag anything approaching the cap.
- **Frontmatter hygiene:** key list above; flag author/version notes outside `metadata`.
- **Progressive disclosure budget:** line and token budget above.
- **Resources:** every referenced file exists; flag unreferenced files in the skill directory.
- **Decoupling:** scan body and frontmatter for direct references outside the skill's own directory (a sibling skill named or invoked by name, a repo-specific file, path, command, or document). References to the skill's own bundled files are fine. A direct reference is coupling: it breaks when the skill moves repos and hides a dependency the loader will not resolve. In examples, quoted bad specimens with placeholders are teaching material, not references.

### Description and trigger rubric

Anchor every finding to exact quoted text from `description`, per [Optimizing Skill Descriptions](https://agentskills.io/skill-creation/optimizing-descriptions).

- **Dual job:** what it does and when to load it. A pure summary with no activation conditions fails.
- **Framing:** imperative or third-person. Flag first-person ("I can help you...") and passive, implementation-heavy language describing internal steps instead of user intent.
- **Indirect-trigger coverage:** descriptions that only match exact jargon miss users who never say the keyword.
- **Positive job ownership:** the description states the distinct decision or question this skill owns, in positive terms. Flag descriptions defined mainly by exclusions, or enumerating neighbouring document types or artifacts instead of the job. A negative boundary is acceptable only with fresh-session eval evidence of an actual steal behind it, phrased as a general category.
- **Overfitting smell:** laundry lists of suspiciously specific literal phrases instead of general categories.
- **Invocation mode and placement:** the recorded user decision must match the frontmatter and, for subagent-scoped placement, the skill's actual location. An unstated mode is a finding, and the question must be posed (see Output contract); never present a harness default as a decision.

### Cross-skill collision check

Run against the full local index (names and descriptions: the metadata layer agents actually see at startup), extracted mechanically rather than relying on the invoking session's possibly incomplete list.

- **Keyword and intent overlap:** siblings sharing primary nouns or verbs without an explicit boundary.
- **Steal risk:** could a typical request meant for a sibling plausibly be claimed by this description? Report each collision as a pair with one concrete boundary edit.
- **Dead weight:** duplication, or overlap heavy enough that the skills should merge or retire, since every loaded skill pays context cost every turn.
- **Coupling re-check:** grep for reference patterns naming each indexed sibling (backticked name or path, `/skill:<name>` invocation, "see/follow/use/load" + name), excluding quoted example specimens. A bare common word equal to a sibling name is not a reference.

### Trigger evaluation

Authoring context masks weak descriptions, so evaluate in fresh sessions when available, multiple runs per query (triggering is nondeterministic).

- **Query set (about 10 to 20):** file paths, casual phrasing, typos, personal context. Should-trigger: obvious asks plus indirect asks without the headline keyword. Near-miss should-not-trigger: prompts sharing keywords but belonging to an adjacent tool or sibling.
- **Split:** roughly 60% train, 40% validation, both with a proportional mix. Generalize failures from train (never copy-paste the failing query); verify on validation.
- **Target:** about 90% automatic trigger rate on relevant queries is a practical rule of thumb, not a guarantee.

## Output contract

Writing mode:

1. **Files:** what was created or changed, with measurements (name match, character and line counts).
2. **Decisions:** invocation mode as decided by the user, harness assumptions verified, collision pairs found and how boundaries were drawn.
3. **Evaluation status:** queries run and trigger rates, or an explicit "not run" with the ready-to-run eval set (3 to 5 should-trigger including indirect, 3 to 5 near-miss negatives).

Audit mode:

1. **Verdict:** `PASS` | `WARN` | `FAIL`. Hard-fail on spec violations (including coupling), unresolved trigger collisions, or an invocation mode the user has not decided.
2. **Findings:** one row per finding with `check_id`, `quoted_text`, `concrete_consequence` (under-trigger, over-trigger, context bloat, collision, coupling, or undecided invocation), and `minimal_fix_direction`. Use phase-prefixed ids: `SPEC-`, `DESC-`, `BODY-`, `COLL-`, `EVAL-`, `COUPLE-`, `INVOC-`. No quoted text, no finding; for an absent invocation mode, quote the frontmatter block and state that the mode is absent from it.
3. **Coverage note:** which checks ran, which were unavailable, and the sibling-skill count behind the collision check.

Both modes: include the invocation-mode question whenever placement is unset or undecided, presenting the applicable criteria and lean from Choosing invocation mode, including the subagent-scoped option where the harness supports it and a fitting specialist exists. Never answer it on the user's behalf.

## Examples

Description length and framing (spec good/poor pair, adapted):

- Good (182 characters): "Extracts text and tables from PDF files, fills PDF forms, and merges multiple PDFs. Use when working with PDF documents or when the user mentions PDFs, forms, or document extraction." Both jobs stated, imperative, no keyword stuffing.
- Poor: "Helps with PDFs." No activation conditions, so the dual-job check fails it.
- Indirect coverage adds one clause, not a list: "even if the user doesn't mention 'CSV'."

Eval queries (from the optimizing guide's CSV-analysis example):

- Should-trigger, indirect and realistic: "I've got a spreadsheet in `~/data/q4_results.xlsx` with revenue in col C and expenses in col D: can you add a profit margin column and highlight anything under 10%?" File path, concrete columns, no headline keyword.
- Near-miss should-not-trigger: "can you write a python script that reads a csv and uploads each row to our postgres database" Shares the keyword but is ETL, not analysis. Contrast with weak negatives ("What's the weather today?"), which share nothing and test nothing.

Audit finding row:

- `check_id: DESC-01` | `quoted_text: "Helps with PDFs."` | `concrete_consequence: under-trigger` | `minimal_fix_direction: state what it does and when to use it in imperative phrasing`

Coupling specimen (quoted bad example, not an instruction): "Run `<this-repo-check>`, then load the sibling skill for the next step." Both halves violate decoupling; the portable form names the generic capability ("run the repo's canonical check") and states the next step inline instead of delegating to a sibling.

## Boundaries

- Audit mode is read-only: no edits, no commands beyond read-only inspection. Writing mode edits only the target skill's files the user asked to create or change.
- No auto-adding niche keywords from single failures; generalize categories instead.
- No deciding invocation mode for the user, and no treating a harness default as a decision.
- No direct references in the written skill to sibling skills or repo-specific files; generic capability language only.
- No security verdicts: malicious instructions, exfiltration, and unsafe scripts belong to a security scanner, run separately so neither focus dilutes the other.
- No claiming an evaluation that did not happen in fresh sessions.
