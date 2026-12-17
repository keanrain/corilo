# Learn Anything × DSH native capabilities: learning experience design

[简体中文](learn-anything-native-learning-design.md) | **English**

> [!NOTE]
> Status: **design draft, not implemented**. The DSH native capabilities below were confirmed only from the READMEs and type declarations of the locally installed DSH `0.3.0-rc.1` packages. None has been loaded in Cordis/Harness yet. Implementation follows real loading and browser flows; where they disagree with this document, the measured behavior wins and this document is updated.

This document uses the [pedagogy & learning-science references](learn-anything-pedagogy-references.en.md) (`#n` below is the rank in that list) and the explain → hook → try → resolve → harvest → bridge → pause rhythm of the [tutor pedagogy prompt](../../packages/learn-anything/prompts/pedagogy.md) to design how Learn Anything can use DSH native capabilities to improve the learning experience. Current delivery scope is still defined by [Product](../PRODUCT.en.md), [Technical design](../TECHNICAL_DESIGN.en.md) and [Interaction design](../DESIGN.en.md).

## Ground rules

- **Evidence model unchanged**: `capability` / `evidence` / `recall` / `statusSource` stay decoupled; `已证实` (verified) still requires independent or transfer evidence. Cards, panels and sidebar reading never produce mastery evidence.
- **Reuse the host**: no new agent loop, model manager, permission or scheduling infrastructure; stay plugin-only, without changing host default presets, logging or CSP.
- **Learning-topic boundary unchanged**: only an authorized, bound SuperAgent Main Session may use the learning-topic integration.
- **Degrade when missing**: probe every native capability before use; if unavailable, fall back to the current experience without errors or blocking.
- **No voice**: voice input, spoken explanations and read-aloud are out of scope.

## 1. Diagnosis against the references

| Reference | Expected experience | Current gap |
|---|---|---|
| #7 ICAP (Interactive > Constructive > Active > Passive) | Learners mostly construct and interact: explain in their own words, build things | Mostly clicking question cards (Active); entry points for explaining and doing are not smooth enough |
| #3 Flow + #10 Zeigarnik effect / Tiny Habits | Clear goals, an obvious next step, easy restart after leaving | The next step relies on one tutor sentence; `resume` is only visible after opening the route |
| #20 How to Read a Book + #5 Cognitive load (split attention) | Read the source next to the explanation | Citations now show 《Title》 · Section but are not clickable |
| #11 Embedded formative assessment | Evidence collected silently from real actions | Cannot tell what the learner typed from what the tutor ran, except through the tutor's `summary` |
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

## 3. Feature designs

### F1 Source side-by-side reading (P0)

- **References**: #20 analytical reading; #5 split-attention effect; #19 signaling principle.
- **Native capability**: `ctx.sidebarRight.openResource(address, { params: { line } })` with an address built by `fileAddressFor` (see the Navigation section of the `dsh-client-ui-sidebar-documentpreview` README).
- **Design**: 《Title》 · Section labels in replies, live notes and the route's Resources become clickable chips that open the material in the right sidebar and jump to the matching line (with the host's highlight band).
- **Limits**: only plain-text and code renderers declare source-line anchors; Markdown does not, and PDF uses bytes mode, so neither can jump to a line. Ingested materials are stored as `blocks.json` + `meta.json`, and the original file may live outside the workspace. Options:
  1. Generate a read-only plain-text reading view per material (blocks in order, recording each block's start line) and open it at that line;
  2. If the original is a plain-text or code file inside the workspace, open it directly; otherwise open without jumping.
- **Evidence**: reading aid only; produces no evidence.

### F2 “Next step” action card (P0)

- **References**: #3 flow (clear goals); #6 scaffolding and fading; #10 low friction.
- **Native capability**: register a kind with `ctx.actionCards.register(kind)` and its Skill with `ctx.skills.registerProvider(ctx.actionCards.skillProvider(...))`; the model writes one `action-card` fenced block at the end of its answer and the card appears below the answer after the turn.
- **Design**: kind `learn-next`, one card with 2–4 actions: `Continue: <next small step>` / `Another everyday example` / `Let me explain it in my words` / `Stop here`. `Stop here` enters the pause step and saves `resume`.
- **Limits**:
  - Only the first card block in a turn counts;
  - If the user turns off Settings → General → Personalized recommendations, the Skill is no longer listed and the tutor falls back to the current text bridge sentence;
  - After a click the host records the choice and reports it in the model's next request. **Whether that starts a new turn automatically needs testing.** If not, the client inserts the matching prompt into the composer (reusing the insertion logic in [native-integrations.jsx](../../packages/learn-anything/src/client/native-integrations.jsx)).
- **Constraints**: no card while a question card awaits an answer; cards write no progress and are not evidence.

### F3 Session panel “learning island” (P0)

- **References**: #10 Zeigarnik effect (unfinished work stays salient) + low-friction restart; #25 minimal refresh entry; #4 spacing.
- **Native capability**: a session panel section plus the `sessionPanelActivities` service (`dsh-client-ui-session-panel`; Todos 0.13.4 already uses it).
- **Design**: the section shows “Learning: <node>”, the one-line `resume` scenario and a `Resume` button. When items are due it shows only “Something is ready to refresh” and a `30-second review` entry.
- **Constraints**: per the pedagogy rules, **never show due counts, test points or answers**, and resume cards never leak solutions; appears only in learn-tutor sessions or sessions bound to a learning topic.

### F4 Hands-on terminal (P1)

- **References**: #9 Papert constructionism; #2 deliberate practice; #16 directness.
- **Native capability**: `dsh-terminal-panel`, where learners type commands themselves.
- **Design**: for programming and skill topics, guide learners to run commands in the terminal panel while the tutor only reads the results. What the learner did and what the tutor ran are then separated by source, matching `source: learner_action`.
- **To confirm**: whether a plugin can read terminal panel output and the operator identity. If not, this is an experience improvement only, not an evidence source.

### F5 Long-material pre-reading (P1)

- **References**: #20 inspectional reading; #5 build the frame before details.
- **Native capability**: `ctx.subagents` (`dsh-subagent` / `dsh-tool-subagent`).
- **Design**: after a large PDF or long text is ingested, a subagent produces a chapter outline and key concepts, used only as the draft of the rolling route's first chapter. Citations still always read the source through `material_read`; summaries are never quoted as source text.

### F6 Stage goal (P2, behavior to confirm)

- **References**: #1 backward design (define the end capability and evidence first); #3 autonomy.
- **Native capability**: `dsh-goal` + `dsh-client-ui-goal` (the GoalBar above the composer).
- **Design**: show only the current rolling-route chapter goal on the GoalBar, never the whole topic.
- **Risk**: `dsh-goal-round-driver` appears to advance agent rounds toward the goal automatically, while only the learner can achieve a learning goal; the agent must not “finish” it for them. **Do not integrate until the GoalBar can be used for display with auto-advance disabled.**

## 4. Phases

| Phase | Scope | Prerequisites |
|---|---|---|
| A | F1 source reading, F2 next-step card, F3 learning island | F1 reading-view option; whether an F2 click starts a turn |
| B | F4 hands-on terminal, F5 long-material pre-reading | Whether F4 can read terminal output and operator |
| C | F6 stage goal | Whether auto-advance can be disabled |

## 5. Verification requirements

- Targeted package tests: degradation when capabilities are missing, no `resume` hint leakage, cards and panels write no progress.
- Real Cordis/Harness loading and browser flows (extending `tutor_flow_browser.py`) with synthetic materials and credentials only.
- Record results separately for plugin functions, real Cordis tools, Harness startup, browsers, real models and physical phones. Never mark unexecuted checks as passed; record verification in [Handoff](../HANDOFF.md) tied to commits.
