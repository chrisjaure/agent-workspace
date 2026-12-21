---
name: decompose-problem
description: "Use before writing custom procedural code for a solved problem. Decompose requirements into S-type (stable CS primitives) and E-type (volatile domain rules), then reuse stdlib/existing dependencies or search the package registry instead of hand-rolling. Triggers on: writing loops to sort/group/window/search/retry/parse/paginate/cache/validate/diff, 'implement X from scratch', retry/backoff, grouping, top-N selection."
---

# Skill: Stable-First Decomposition (S-Type vs. E-Type)

## Objective

Prevent hand-rolling custom procedural code for solved problems. Decompose novel requirements into immutable computer-science primitives (**S-type / Stable**) and volatile domain rules (**E-type / Evolutionary**), then **actively discover and reuse** trustworthy standard library features or established registry packages instead of reimplementing them.

---

## The Rule of Thumb

> **"If you are writing a custom loop to sort, group, window, search, retry, parse, paginate, cache, validate, or diff, you are likely hand-rolling an S-type problem. Stop and search before coding."**

---

## 1. Core Definitions (Treat as a Gradient)

- **S-type (Stable / Specified):** Anchored to a problem whose nature does not change over time (e.g., sorting, grouping, graph traversal, sliding windows, backoff math, parsing). It can be solved once and reused from a library.
- **E-type (Evolutionary / Embedded):** Anchored to the real world, where requirements change (e.g., tax rules, urgency formulas, eligibility policies, business workflows). Never permanently "done."

---

## 2. The Discovery & Decomposition Process

### Step 1: Translate the Domain Problem into Abstract CS Terms

Strip all business and domain jargon from the requirement to uncover the underlying S-type problem.

- *"Find high-value clients who haven't ordered in 6 months"* → **Set difference + date interval filtering**
- *"Keep calling a flaky API with longer waits between tries"* → **Bounded retry with exponential backoff + jitter**
- *"Batch incoming sensor events every 5 minutes or 100 entries"* → **Tumbling window / bounded chunking**

### Step 2: Check What Is Already Available Locally

Before searching externally or writing code, inspect:

1. **The target language's standard library** (and recent language additions).
2. **Existing project dependencies** (e.g., `pyproject.toml`, `Cargo.toml`, `package.json`, lockfiles). Often a utility package is already installed that solves the S-type sub-problem.

### Step 3: Search the Ecosystem Registry (If Not Found Locally)

If the S-type problem is non-trivial and missing from the standard library or current dependencies, **search the language's package registry** (e.g., PyPI, crates.io, npm) using the abstract CS terms from Step 1.

Vet candidate libraries using these criteria before proposing or adding one:

- **Exact Fit:** Does it solve the general S-type problem cleanly without dragging in a massive framework?
- **Trust & Adoption:** High download volume, active community usage, and clear maintenance signals (recent commits, responsive issue tracker).
- **Stability & Scope:** Focused API surface, minimal transitive dependencies, and a compatible license.
- **Security:** No known unpatched advisories or suspicious ownership changes.

*(If adding a new dependency is restricted in the current environment, surface the top vetted candidate to the user and explain the trade-off before hand-rolling.)*

### Step 4: Separate the Rule (E-type) from the Mechanism (S-type)

Once you have the S-type primitive:

- **Keep the E-type rule small, pure, and isolated** (e.g., a key extractor, comparator, predicate, config struct, or policy function).
- **Pass the rule into the S-type mechanism** rather than tangling domain logic inside custom loops or index tracking.

### Step 5: Audit Composition & ES-Ratio

Before finalizing your code or review:

- Can each piece be understood in isolation without reasoning about the whole system?
- Is the proportion of custom procedural E-type code minimized? If you see nested loops managing indices, timers, retries, or state cleanup, iterate once more.

---

## 3. Illustrative Examples (Anti-Pattern vs. Stable-First)

*Note: Examples are shown in Python solely to illustrate the separation of E-type rules from S-type mechanisms. Translate the **pattern**—never the exact library names—to the target language.*

### Example A: Extracting Top-N Items by Custom Score

*Requirement: "Get the top 3 urgent support tickets."*

- **❌ Anti-Pattern (Hand-rolled E-type):** Writing a custom insertion loop that computes the urgency score inline and slices the result.
- **✅ Stable-First:**
  1. Isolate the **E-type rule**: a pure function `urgency_score(ticket) -> number`.
  2. Delegate the **S-type mechanism**: use the target language's built-in bounded selection / top-K / priority queue primitive parameterized by `urgency_score`.

### Example B: Retries with Exponential Backoff

*Requirement: "Call a flaky third-party API up to 3 times with increasing delays."*

- **❌ Anti-Pattern (Hand-rolled E-type):** Writing a `while` loop with `attempts`, manual `delay *= 2` math, `try/except`, and `sleep()`.
- **✅ Stable-First:**
  1. Search the local dependencies or registry for a mature **retry / backoff** library.
  2. Configure it with the **E-type policy** (max 3 attempts, backoff strategy, which errors are retryable).
  3. Wrap only the API call itself.

### Example C: Grouping & Windowing Events

*Requirement: "Group transactions by calendar week."*

- **❌ Anti-Pattern (Hand-rolled E-type):** Manually initializing dictionaries, tracking indices, and hand-calculating calendar boundaries in a nested loop.
- **✅ Stable-First:**
  1. Isolate the **E-type key function**: `week_key(transaction) -> (year, week)` using the language's standard date/time library.
  2. Delegate the **S-type mechanism**: pass the key function into the language's standard `groupBy` / grouping primitive.

---

## 4. Agent Guardrails

- **Do not confuse "has a spec" with "is S-type."** You can specify today's tax rates, but they remain E-type because the world will change them.
- **Do not hand-roll out of habit.** Always pause at Step 2 and Step 3 before writing procedural loops for standard CS problems.
- **Do not add bloat.** For a one-line standard operation, prefer the stdlib or a tiny built-in expression over a heavy third-party package.

---

Source: https://www.georgefairbanks.com/ieee-software-v43-n3-may-jun-2026-stable-code-from-stable-problems
