# Learn Anything × DSH native capabilities: learning experience design

[简体中文](learn-anything-native-learning-design.md) | **English**

> [!NOTE]
> Status: **implemented in source and verified F1–F6 in real DSH `0.3.0-rc.1` Web + Chromium (synthetic data, loopback mock model)**. This update reflects audited DSH `0.3.0-rc.1` source/type contracts for F1–F6; commands and evidence types are in [Handoff](../HANDOFF.md). Not yet verified with a real model, physical phone or remote deployment.

This document uses the [pedagogy & learning-science references](learn-anything-pedagogy-references.en.md) (`#n` below is the rank in that list) and the explain → hook → try → resolve → harvest → bridge → pause rhythm of the [tutor pedagogy prompt](../../packages/learn-anything/prompts/pedagogy.md) to design how Learn Anything can use DSH native capabilities to improve the learning experience. Current delivery scope is still defined by [Product](../PRODUCT.en.md), [Technical design](../TECHNICAL_DESIGN.en.md) and [Interaction design](../DESIGN.en.md).

## Ground rules

- **Evidence model unchanged**: `capability` / `evidence` / `recall` / `statusSource` stay decoupled; `已证实` (verified) still requires independent or transfer evidence. Cards, panels, sidebar reading and the stage goal bar never produce mastery evidence.
- **Reuse the host**: no new agent loop, model manager, permission or scheduling infrastructure; stay plugin-only, without changing host default presets, logging or CSP.
- **Learning-topic boundary unchanged**: only an authorized, bound SuperAgent Main Session may use the learning-topic integration.
- **Degrade when missing**: probe every native capability before use; if unavailable, fall back to the current experience without errors or blocking.
- **No voice**: voice input, spoken explanations and read-aloud are out of scope.

## 1. Diagnosis against the references

| Reference | Expected experience | Original gap |
|---|---|---|
| #7 ICAP (Interactive > Constructive > Active > Passive) | Learners mostly construct and interact: explain in their own words, build things | Mostly clicking question cards (Active); entry points for explaining and doing are not smooth enough |
| #3 Flow + #10 Zeigarnik effect / Tiny Habits | Clear goals, an obvious next step, easy restart after leaving | The next step relies on one tutor sentence; `resume` is only visible after opening the route |
| #20 How to Read a Book + #5 Cognitive load (split attention) | Read the source next to the explanation | Citations showed 《Title》 · Section but were not clickable |
| #11 Embedded formative assessment | Evidence collected silently from real actions | Could not tell what the learner typed from what the tutor ran, except through the tutor's `summary` |
| #4 Spacing + #25 Small Teaching | Light, 30-second, non-interrupting refresh entry | Only `remind` schedules or an explicit `/review`; no lightweight everyday entry |

## 2. Native capabilities across the learning rhythm

```mermaid
flowchart LR
  A["Enter / return<br/>Session panel learning island"] --> B["Explain<br/>Sidebar source reading"]
  B --> C["Hook / try<br/>learn_visual · terminal panel"]
  C --> D["Resolve / harvest<br/>Own-words reflection"]
  D --> E["Bridge<br/>Action card"]
  E --> B
  E --> F["Pause<br/>resume · schedule · learning island"]
  F --> A
```

## 3. Feature implementations (calibrated against DSH `0.3.0-rc.1`)

### F1 Source side-by-side reading (P0)

- **References**: #20 analytical reading; #5 split-attention effect; #19 signaling principle.
- **Native capability**: `tab.actions.openResource(address, { params: { line } })` or `ctx.sidebarRight.openResourceIn(sessionId, address, { params: { line } })`, with addresses matching `@deepseek-ai/dsh-util-workspace-path`'s `fileAddressFor`.
- **Implementation**:
  - `ingest.js` writes `.learn/materials/<id>/reader.txt` during `persistMaterial` and records 1-based `readerLine` offsets in `meta.blocks`;
  - Pre-existing materials use authenticated `POST /api/learn-anything/material/prepare-reader` (`learn-tutor` authorized, workspace write-locked, symlink/hardlink rejected) while snapshot reads remain strictly read-only;
  - `material_read` attaches `learnSources` metadata so citations in the chat stream, live notes and route resources become clickable chips opening plain-text preview with line highlighting, falling back gracefully when unavailable.
- **Evidence**: reading aid only; produces no evidence.

### F2 “Next step” action card (P0)

- **References**: #3 flow (clear goals); #6 scaffolding and fading; #10 low friction.
- **Native capability**: Host-plane singleton `ctx.actionCards` (registered as kind `learn_next` in [ui.js](../../packages/learn-anything/src/host/ui.js)), paired with `@deepseek-ai/dsh-client-ui-action-cards` card body and an optional `actionCards.skillProvider` skill when `skills` is mounted.
- **Audited behavior**: Inspecting `dsh-action-cards` source showed clicks record `action-cards/decision` and report it at the *next* `agent/pre-step`, without auto-starting a turn. After `act('choose', ...)` settles, the card body sends the chosen prompt via scoped `conversation.send(prompt)` when the composer draft is empty, or warns without clobbering an active draft.
- **Constraints**: Host `act` verifies an active non-subagent `learn-tutor` session; omitted when a `learn_question` card awaits an answer (enforced by the prompt and on-demand skill, not by code; `learn_question` blocks the turn until answered, so overlap needs an interrupted turn); cards write no progress and are not evidence.

### F3 Session panel “learning island” (P0)

- **References**: #10 Zeigarnik effect (unfinished work stays salient) + low-friction restart; #25 minimal refresh entry; #4 spacing.
- **Native capability**: `@deepseek-ai/dsh-client-ui-session-panel`'s `sessionPanelActivities` (with native `uncounted: true`), paired with keyed `activity.icon` and `activity.item.actions` slots.
- **Constraints**:
  - Strictly scoped to `learn-tutor` sessions via `isTutorSessionId` (non-tutor sessions yield an empty list with zero API calls);
  - **Never exposes `resume.openQuestion`** anywhere;
  - When due items exist, displays only “Ready for a quick refresh” and a `30s review` action — **never due counts, test points, node names or answers**.

### F4 Hands-on terminal (P1)

- **References**: #9 Papert constructionism; #2 deliberate practice; #16 directness.
- **Native capability**: Default `dsh-web-app` ships `ctx.terminalController` and sidebar `terminal` tabs, distinguishing `control: 'user'` (learner) from `control: 'agent'`.
- **Implementation**: Dynamically registers read-only `learn_terminal_list` and `learn_terminal_read` only when both `tools` and `terminalController` exist; rejects subagents and `control !== 'user'`, marking screen text strictly as untrusted data (`operator=learner`); adds a toolbar Terminal launcher when the `terminal` sidebar tab type exists.

### F5 Long-material pre-reading (P1)

- **References**: #20 inspectional reading; #5 build the frame before details.
- **Native capability**: `ctx.subagents` (`spawn` provider) with `structured_output`.
- **Audited behavior**: `dsh-subagent` checks `childDepth = parentDepth + 1` against `maxDepth` (`1` for root), so `startActivation` passes `maxDepth: Math.max(1, parentDepth + 1)`, omits `agentPreset`, bounds input to `<= 18,000` chars, always calls `activation.dispose()` in `finally`, strips hallucinated block refs against `meta.blocks`, and falls back deterministically to a local TOC stage draft if unavailable or timed out. Output warns that `material_read` remains mandatory before citing.
- **Known limit**: DSH `0.3.0-rc.1` `startActivation` has no per-tool restriction, so the child keeps the tutor preset and current permission preset (no escalation, but shell/file-write tools are kept read-only only by the prompt). Local children always enter the parent catalog, so the bounded (`<= 18,000` chars) excerpts persist in that child session.

### F6 Stage goal bar (P2, implemented via public `input.dock` slot)

- **References**: #1 backward design (current stage only); #3 autonomy.
- **Audited finding**: Auditing `dsh-goal`, `dsh-goal-round-driver` and `dsh-client-ui-goal` confirmed `dsh-goal` always arms continuation and `goal-round-driver` automatically queues `<goal_round>` agent turns (blocking the goal if rejected), with **no display-only mode**. Per our design guardrail, Learn Anything does NOT call or mutate `ctx.goals`.
- **Implementation**: Computes `stats.stage` for the current rolling-route chapter only and renders `StageGoalDock` into the public `conversation.input.dock` list slot (`order: 12`) styled with DSH `GoalBar` tokens — click opens the map, locally collapsible, zero auto-advance, zero progress writes.

## 4. Phase status

| Phase | Scope | Status |
|---|---|---|
| A | F1 source reading, F2 next-step card, F3 learning island | Implemented in host + client |
| B | F4 hands-on terminal, F5 long-material pre-reading | Implemented with capability fallbacks |
| C | F6 stage goal bar (`conversation.input.dock`) | Implemented without `dsh-goal` auto-advance |

## 5. Verification requirements

- Targeted package tests: degradation when capabilities are missing, no `resume.openQuestion` or numeric due-count leakage, symlink rejection, subagent cleanup/fallback, zero `ctx.goals` mutations.
- Real Cordis/Harness loading and Playwright browser flows in DSH `0.3.0-rc.1` web profile with synthetic materials and credentials only.
- Record results separately for plugin functions, real Cordis tools, Harness startup, browsers, real models and physical phones; record verification in [Handoff](../HANDOFF.md) tied to commits.
