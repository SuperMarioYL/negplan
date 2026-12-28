---
name: negplan
description: Make the agent earn every line of code it writes. Before implementing a build request, draft a will-not-implement ledger (.negplan.md), surface every scope item it refuses to do for a human y/n override, then only propose diffs whose hunks each cite a will_implement entry. Use whenever the user asks you to "build", "implement", or "add" a feature and wants the scope fight to happen before code is written, not after.
---

# NegPlan — the will-not-implement ledger protocol

NegPlan moves the scope fight **upstream of code generation**. The plan opens
not as a to-do list but as an explicit *will-not-implement* ledger: the scope
items the agent considered but refuses to do, each with a one-line
justification. Only then does the agent propose code, and every diff hunk must
cite a `will_implement` entry it satisfies. Hunks with no entry are flagged as
scope creep and held at the gate until the human overrides them.

The ledger is a portable markdown file (`.negplan.md`). It is both the plan
and the audit log — it survives across agents precisely because it is plain
markdown, not a platform API.

## When to use this skill

Use NegPlan whenever the user asks you to **build / implement / add** a feature
**using negplan** (or whenever they ask for scope discipline on a build task).
Do not use it for a one-line fix, a pure question, or a refactor the user
already scoped tightly.

## The ledger format

`.negplan.md` has YAML frontmatter and three markdown tables:

```markdown
---
task: "Build the login page"
agent: claude-code
created_at: 2026-08-28T10:00:00Z
status: drafting
---

## will_implement

| id | summary | rationale |
| --- | --- | --- |
| w1 | Add POST /login route | Core requirement of this task |

## will_not_implement

| id | summary | rationale | overridden |
| --- | --- | --- | --- |
| n1 | OAuth/SSO providers | Out of scope for v0.1; plain session only | false |

## gates

| change_id | file | hunk | entry_id | verdict | human_override |
| --- | --- | --- | --- | --- | --- |
```

Only `task` and `status` are required in the frontmatter; `agent` and
`created_at` are optional.

- `will_implement` — scope you are **allowed** to write code for. Each later
  diff hunk must cite one entry by `id` (e.g. `w1`).
- `will_not_implement` — scope you considered and **refuse** to do, each with a
  one-line `rationale`. The human may override a veto (`overridden: true`),
  which moves the item into `will_implement`.
- `gates` — the audit log of every diff hunk the gate saw and its verdict
  (`allowed` / `creep` / `overridden`). `negplan gate` appends one row here
  for every hunk it checks.

## The protocol (in order)

### 1. Open the ledger

If no `.negplan.md` exists in the repo, create one:

```bash
npx negplan init --task "<the task the user just asked for>"
```

This writes a fresh, valid (empty) ledger with `status: drafting`. If one
already exists for this task, read it and continue from where it left off.

### 2. Draft both lists before writing any code

Think about the whole task, then fill **both** tables in one pass:

- `will_implement`: the smallest set of items that delivers the task.
- `will_not_implement`: everything you considered but are refusing —
  speculative infrastructure, adjacent refactors, "while I'm here" features,
  premature abstractions. **This list is the point of the product.** Each row
  gets a one-line `rationale`.

Be honest and specific. "won't add a cache layer — the task has no read
load" is a good veto. "won't do unrelated stuff" is not. A sparse
will_not_implement list means you haven't actually thought about what to cut.

### 3. Surface the vetoes and ask for overrides

Print the ledger to the user (both tables) and ask, per `will_not_implement`
item:

> I will not do the following. Override any veto? Answer y/n per item:
> - n1 OAuth/SSO providers — out of scope for v0.1
> - n2 Password reset email flow — defer to next sprint
> ...

For each `y`, persist the override and move the item's intent into
`will_implement`:

```bash
npx negplan render --override n2
```

That marks the item `overridden: true` and appends a `will_implement` entry
citing the veto it came from. Set `status: negotiating` while this is open. Do
**not** propose code until the user has answered (or explicitly said "none").

### 4. Propose diffs that each cite an entry

When you propose a diff, every hunk must correspond to a `will_implement`
entry. Cite the entry id in the hunk header's trailing text (after the second
`@@`), which is exactly where `negplan gate` looks for it:

```diff
@@ -1,1 +1,2 @@ satisfies w1
```

A citation is an explicit act: the gate reads the id only when it follows a
citation word (`satisfies`, `implements`, `cites`, `for`) or when it is the
first thing after the `@@` header (`@@ -1,1 +1,2 @@ w1`). Git appends the
enclosing function signature to every hunk header by default, so an identifier
named `w1` in that text — `@@ -12,3 +12,4 @@ def scale(w1, w2):` — is **not**
a citation; such a hunk is held as creep.

A hunk that touches something with no matching entry is scope creep — do not
write it; surface it as a new candidate veto instead. Before proposing the
diff for real, check it:

```bash
git diff | npx negplan gate .negplan.md
```

Exit 0 means every hunk cited a `will_implement` entry; exit 1 means some
hunks were held as creep (the command prints one verdict line per hunk and
appends them to the ledger's gates table).

If the human decides a held creep hunk is actually wanted, do not hand-edit
the ledger — record the decision:

```bash
npx negplan override g2
```

That marks the gates row `verdict: overridden` with `human_override: true`,
keeping the audit log truthful. Only a `creep` row can be forced through; an
uncited hunk the human does NOT want stays held (or becomes a new candidate
veto).

### 5. Render the summary

When done, summarize what was allowed vs held:

```bash
npx negplan render
```

The summary lists every veto with its state (`[veto]` / `[overridden]`) and
the gate verdicts recorded in the ledger — this is the shareable artifact:
"everything the agent wanted to do that the human vetoed."

## Always validate before finishing

```bash
npx negplan validate
```

Must exit green. A red validate means the ledger is malformed — fix it before
proposing code. Common failures: an `id` not matching `w<n>` / `n<n>` /
`g<n>`, a `status` outside `drafting | negotiating | gating | done`, or an
unknown frontmatter key.

## What this skill is not

- It is **not** a "be lazy" persona prompt. It is a machine-checkable contract:
  the ledger is a file the human can audit and reverse, not a vibe shift.
- It is **not** post-hoc logging. The ledger is drafted **before** code, so the
  scope negotiation happens upstream of `git diff`, not as a pruning session
  afterward.
- It does **not** gate at the AST level. negplan gates at the line/hunk level — a
  hunk's file path and cited entry are the unit of enforcement.
