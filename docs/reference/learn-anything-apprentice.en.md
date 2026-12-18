# Learn Anything: teach-back apprentice (`learn_apprentice`)

**English** | [简体中文](learn-anything-apprentice.md)

> Status: M2 released in `0.4.0-alpha.10`. Evidence is in [HANDOFF](../HANDOFF.md).

## What it does

After the learner explains a knowledge point in their own words, the tutor calls `learn_apprentice`. A DSH `spawn` child acts as an "apprentice". It knows every prerequisite but not this point, and it attempts a **new** task using only the learner's explanation. Each step is labelled with its basis: a verbatim quote from the explanation (`note`), a prerequisite (`prerequisite`), or a guess (`guess`). When the explanation is missing a rule that changes the answer, the apprentice asks "老师没教我：…？" ("the teacher didn't teach me: …?").

An expert child then audits the attempt and lists what the explanation must add (must) and optional depth (consider). The learner sees where the apprentice got stuck, not an answer key, and repairs the explanation themselves. This builds on the protégé effect and self-explanation: it exposes gaps in the explanation without grading the learner.

## Pipeline

| Course domain | Children | Why |
|---|---|---|
| `procedural`, `conceptual` (also `mixed` or none) | apprentice → note-aware expert audit | Crisp rules, so the audit can check each one against the explanation |
| `interpretive`, `craft` | apprentice ∥ blind expert (never sees the note) → audit | A note-aware expert gets anchored by the note. The blind expert answers first, then gaps are tiered into must/consider |

- **Entry points:**
  - The notes "教给学徒" button. It is disabled when the note is empty, unsaved, or the composer is busy, and it sends a prompt to the tutor.
  - A direct tutor call. Params are `kpId` and `task`, plus optional `explanation` (defaults to the live note) and optional `domain`.
- **Child lifecycle:** each child follows the F5 rules:
  - Runs only from a top-level tutor session, with bounded `maxDepth`.
  - Times out after 60 s by default and is always disposed.
  - A parent abort propagates up. Any other failure degrades to "apprentice unavailable", and the tutor runs an in-person teach-back instead.
- **Chat card:** shows the task, the steps with their basis, the answer and confidence, the apprentice's questions, must items, and collapsed consider items. **The expert answer appears only in the tutor-facing tool text**, marked "do not tell the learner".

## Boundaries

- **Not evidence.** An apprentice success shows only that the explanation was sufficient, not that the learner can work independently or transfer. The tool is read-only and writes no learning records.
- **Soft isolation.** DSH `0.3.0-rc.1` cannot restrict a child's tools. Three layers back the "knows only the explanation" rule:
  - the prompt;
  - a host-side verbatim quote check, which flags any `note` step whose quote is not in the explanation;
  - the expert audit.

  Children cannot call `learn_*` tools, because the host rejects subagent-origin sessions.
- At most one round per node per session. See "教给学徒（教回）" in `prompts/pedagogy.md`.

## Evidence (synthetic cases, DeepSeek V4.1 Flash)

Offline spike (20 synthetic cases):

| Domain | Variant | Gap detected | Silent leak | False alarm |
|---|---|---|---|---|
| Procedural (3 reps) | v3 | 100% | 0% | 9% (all `js-sort`, whose full note really lacks the prefix rule) |
| Conceptual (3 reps) | v3 | 100% | 0% | 0% |
| Craft | v3 | 60% | 27% | — |
| Craft (2 reps) | v4 blind expert | 80% | — | 40% (mostly optional extensions), hence the must/consider tiers |

`npm run eval:apprentice` on the product prompts (each case runs with a one-rule-deleted note and a full note, 1 rep):

- **Procedural (n=11) and conceptual (n=4):**
  - 100% detection, 0% silent leak, and every task was solved with the full note.
  - Must false alarms: 2/11 procedural and 0/4 conceptual. Of the two, `js-sort` is a real gap and `py-float` is borderline.
- **Craft (n=5):**
  - The first run had 3/5 must false alarms: the blind audit marked anything "richer than the expert answer" as must.
  - The prompt was tightened: must now applies only when the missing rule made the apprentice's answer wrong, off, or uncertain.
  - The rerun gave 1/5 must false alarms, with 3/5 must detection, 5/5 must+consider detection, and 0 silent leaks.
- **Latency:** p50 about 7–11 s and p90 about 14–27 s, including the blind expert. The Pro model (about 65 s) is too slow for interactive use.

The samples are small, so these numbers show direction only. Nothing has been validated with real learners.
