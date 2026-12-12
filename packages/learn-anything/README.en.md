# Learn Anything

[简体中文](README.md) | **English**

`@corilo/learn-anything` is a DSH tutor. Ask a one-off question or work toward an independent task and test your understanding on a new one. Use it independently or [resume a topic from SuperAgent](#continue-learning-from-superagent).

[SQL lab](#sql-lab) · [Exercises](#interactive-exercises) · [Study notes and route](#editable-notes-and-route) · [Materials](#material-retrieval-and-citations) · [Storage and migration](#learner-storage-and-migration) · [Development](#development)

## Installation

Use an existing DSH `0.2.2-rc.5` Web profile with Node.js ≥24.9.0 and pnpm. To build this beta, run `npm run setup:learn-anything`, `npm run build:learn-anything` and `npm run pack:learn-anything` at the repository root. Published packages are on [GitHub Releases](https://github.com/keanrain/corilo/releases). Replace `web` and the absolute path with your own values.

```sh
dsh plugin --profile web add /absolute/path/corilo-learn-anything-0.3.0-beta.4.1.tgz
```

Restart that DSH instance, create a session in an existing workspace, and select the Learning Tutor (学习导师) preset. Learning records live in `.learn/` under the session workspace.

The plugin adds teaching presets, tools, and UI only. It does not create a dedicated profile, switch workspaces automatically, or change the host's default preset, session-log, or plugin-inventory settings. Use normal DSH startup, model configuration, and plugin-update workflows.

## Continue learning from Superagent

Install [SuperAgent](https://github.com/keanrain/corilo/tree/main/packages/superagent) in the same DSH Web profile and bind its Main Session. Ask it to create a topic, continue an existing topic, start a fresh tutor conversation, or summarize progress. Select **Enter learning** to open the tutor and **Open Main Session** in Superagent to return.

A host operator can register an existing workspace in the `learn-anything-ui` profile patch with `config.existingTopics`. Each entry takes a `name`, an absolute `cwd`, and an optional existing tutor `sessionId`. The course and materials stay in place. The production root is `/var/lib/deepseek-harness/corilo/instance/learning/`, writable by the DSH service account. New topics get a stable `<topicId>/` directory. Renaming a topic changes its display name in the registry. An isolated test instance can override the root with `topicsRoot`. Keep the topic registry and its referenced workspaces when rolling back the two plugins.

The summary reports due reviews. To move an existing daily reminder, ask the bound Main Session explicitly. DSH edits the existing task in place, preserves paused status, and leaves deleted tasks deleted. A due or running delivery defers the move. Opening a new tutor or viewing a summary leaves reminders alone.

## SQL lab

Ask the Learning Tutor to practice counting paying customers with SQL. With interactive cards enabled, try this in the lab editor.

```sql
SELECT COUNT(*) FROM orders WHERE status = 'paid'
```

Select **Run query** or press Ctrl / Cmd + Enter. When a customer pays twice, the query returns three orders for two customers. Edit the query and try again to find the first example that still differs.

Select **Count orders** to include all paid orders. Try replacing COUNT(*) with COUNT(customer_id) and check the result for a guest order. Each task keeps its own draft and result while the card is open.

- The table `orders(order_id, customer_id, status)` contains synthetic orders. The editor accepts one `COUNT` aggregate with optional `DISTINCT` and an optional equality filter on `status` using `'paid'` or `'cancelled'`. The limit is 512 UTF-16 code units.
- The host translates the supported subset to fixed queries in a read-only, in-memory SQLite database. No shell or workspace database is exposed. It stops at the first mismatch, with at most five cases of four rows each. The host checks a 100 ms budget after each aggregate.
- Edits run on the DSH host. **Send to tutor** shares the query in chat for a fresh check with `sql_lab`. Reloading discards unsent changes.
- Passing the examples covers only those inputs. Formal assessment uses a fresh task. Lab runs do not change grades or review schedules.

## Interactive exercises

The tutor defaults to a prediction or decision, a correction or counterexample, a transfer task, or a short explanation. Other formats and historical cards remain available.

The host verifies formal results: `verification_record` obtains the displayed question and actual learner response from the session and grades it independently. Answers or verdicts asserted by the tutor cannot increase mastery. The same response is recorded only once; missing evidence or failed grading writes nothing. Historical records remain, but old results without session/examiner provenance no longer count toward mastery and may need re-verification after upgrading. Saving the learner's own words also requires readable history and complete statements; help requests cannot stand in for a rule statement.

Route selection prioritizes `prerequisites` and rejects dependency cycles. Explicit skip/restore requests use `kp_skip`; skipping does not imply mastery. Difficulty 1 still requires a substantively new situation. Questions without examiner-confirmed novelty do not count as independent mastery.

Cards (route, target map, progress, and grading feedback) appear in reading order alongside text in the **final response**. The grading feedback card is the exception: it also shows on the `verification_record` tool row as soon as grading returns, so the learner does not wait for the next question; the final-response reference keeps it once the turn folds. When the reply shares a step with a question, quiz or flashcard (for example a route followed by a probe question), references in that reply also render as cards; any reference that cannot become a card stays as its title text, never a dead link. The tutor places the display tool's `[title](learn-card:...)` reference unchanged on its own paragraph, with blank lines around it. References correspond to actual tool results from that turn, not copied card JSON or private tutor references. Questions and flip cards remain in the native right-hand Learning workspace, with an opening link in the response. When idle, the workspace shows the current topic and step. Open **View progress** for mastery and remaining requirements. During an exercise, open **Practice** at the top left for progress and due reviews. It reads the existing stats projection, with no extra tool calls and no `.learn/` change. Drafts survive collapsing or asking for help; old exercises can be revisited. Narrow layouts use the native fullscreen presentation.

Diagnosis, explanation, and induction also favor cards for case judgments, comparisons, predictions, and ordering. `quiz_show(purpose="practice")` is a comprehension exercise; submission continues feedback and follow-up without writing verification records or raising mastery. Formal verification uses the default flow. Short checks and complete learner-written generalizations still happen in prose.

Verification questions default to interactive cards in the Learning workspace, choosing components for scenarios/Boss transfer tasks, impostor detection, matching/sorting, slider predictions, choices, rewriting bubbles, example workshops, reason fields, and the four formats below. The examiner also renders the question as an [OpenUI Lang](https://github.com/thesysdev/openui) program. The tutor validates and displays it with `quiz_show`; the learner answers in the card. The response is sent back using the unchanged `【作答】…` protocol and graded by the examiner. Cards contain no reference answer; failed rendering falls back to text.

### Four formats in the standalone Exercise

`questionType` is unchanged; these are additional answer formats. `src/quiz/examples.js` exports `PLAY_EXAMPLES`, four complete examples spanning programming and everyday contexts. Each `view` is a complete OpenUI Lang program independent of DSH, renderable by a host with the same component library. Card and text content agree and contain no reference answers.

| Format | What it tests | Learner action | Component | Question type |
|---|---|---|---|---|
| Counterexample | Concept boundaries | Select a case that disproves the claim and identify the missing condition | `Counterexample` | `discriminate-neg` |
| Minimal change | Input → output | Change one condition and explain, preserving all others | `MinimalChange` | `scenario` / `contrast` |
| Dual prediction | Effect of one variable | Make two predictions from the same choices and explain the difference | `DualPredict` | `predict` |
| Transfer task | A substantively unfamiliar situation | Write a practical plan and explain why the original rule applies | `TransferTask` | `transfer` |

Transfer tasks must specify the decision objective and actual constraints. Economic cases also specify revenue/cost conventions, such as whether breaking even is sufficient or subsidies apply. All four formats include reasoning already, so do not add another `Reason`. Reference answers, correct cases, missing conditions, and recommended changes stay private to the examiner, never inside the card. One correct choice does not establish mastery: it still requires consecutive, unhinted, non-guessed verification in new situations. Minimal change receives structural validation only, not automatic semantic grading.

The standalone `Exercise` in `src/client/exercise.js` distinguishes `status.readOnly` (the card cannot be edited/answered, e.g. archived/read-only display) from `status.canSend` (the current host/session can transmit, e.g. not sending or blocked by composer input). `canSend: false` does not disable editing; `readOnly: true` disallows submission even if `canSend` is true. Pass these separately, not as a single `disabled`. `status.sending: true` temporarily locks answers during actual sending; unconfirmed/failed `status.pending` alone does not lock editing.

Pure rules are in `src/quiz/program.js` (parsing, answerability validation, text fallback) and `src/quiz/play.js` (answer completeness/readable formatting). `src/client/exercise.js` exports controlled React `Exercise` and `QUIZ_CSS`. Callers provide `view`, `answers`, `onChange`, `confidence`, `onConfidenceChange`, `status`, and `onAction`. Actions are `submit`, `hint`, `help`, `easier`, `harder`, and `break`; submission carries `{title, answers: [{prompt, value}], confidence}`. After confirmed submission, pass `status.closed: 'answered'` and readable `status.answerText`. On failure retain answers and supply `status.error` / `status.pending`. DSH history, cache, and message sending are isolated in `src/client/quiz.js`; new formats do not require changes to course storage or mastery algorithms.

The help choices “I don't understand this term” / “I don't know where to start” emit `{type: 'help', kind: 'term' | 'approach', title}`. The tutor supplies one needed concept or starting example, then returns to the same question. Drafts remain, and asking for help is not graded. Additional explanation counts as assistance for that question without consuming the two-level hint sequence; later a fresh situation checks independent application. Typed requests to explain unfamiliar concepts or start from basics can also trigger explanation.

While the host has accepted a response for the same question but it remains queued, the card blocks duplicate submission while keeping the draft editable. Cancelling the queued message allows resubmission. Answer state follows actual session messages. Review reminders use DSH's native task management: pausing or deleting one prevents the next answer from automatically recreating it; only an explicit request to set a reminder time restores or creates it. If final streamed-card validation fails, the preview is hidden while the tool error and text fallback remain; the conversation view is not rebuilt.

Questions distinguishing execution from waiting can explicitly call `quiz_show({ui, question, helpDemo: 'execution-waiting'})`. This adds a hands-on help entry. The first use confirms the assistance request before displaying the demo. Returning to the question preserves answers; old questions without this field remain unchanged.

`TaskDemo({config, disabled, onAction})` in `src/client/task-demo.js` depends only on React. It accepts scene text and emits `mode / place / inspect / reset / return` events; it sends no messages, saves no records, and does not grade. Its two execution slots and waiting area illustrate only “running / not yet started.” Expansion, rejection, and handoff follow the actual question. Standalone use injects `TASK_DEMO_CSS`. When mounted in `Exercise`, pass `helpDemo: TASK_DEMO_SCENE`; after confirming assistance, the caller sets `status.demoReady: true`, and actions arrive as `{type:'demo', title, event}`.

### Help and retries

| Request | What happens |
|---|---|
| Give me a hint | The tutor offers one step. Your draft stays open and the answer counts as assisted. |
| Show me the solution | The tutor demonstrates the method and grading closes for that question. The action is also under “Need help?”. |
| Don’t tell me | The tutor waits. Pauses, requests for help and changes of question never count as answers. |

Confidence is optional. A lucky guess cannot count as an independent pass. Difficulty still adapts across five levels. Feedback shows the result, help used and a retry comparison. You decide when to continue.

Within one DSH session, reloading or reissuing the same question under a new ID preserves the help record. Matching question text cannot reliably detect paraphrases across sessions or unsolicited answer disclosures. The examiner assesses novelty using the evidence available.

Select a knowledge point under **Route** to open **My understanding**. **Mistakes and corrections** shows up to five entries per point, with unresolved confident mistakes first. Expand an entry to compare the original response with the latest attempt. The examiner may include a short rule and a different example. Missing evidence stays blank. Markdown exports include the same entries with excerpts for long answers.

**Retry with a new question** requests a fresh situation for the selected mistake. An assisted answer, an independent pass and stable mastery are tracked separately. For an optional warm-up, `review_due({warmup:true})` recommends one due item. Confident errors, repeated misses, assisted answers and unresolved transfer tasks take priority. FSRS due dates stay unchanged.

Only knowledge points created with a specific `applicationTask` are eligible for the pilot. The tutor checks the work against the task and the host checks `appliedWork` against the latest learner message. This lets the learner try a fresh task without rewriting the rule. It neither writes personal notes nor awards mastery. Explanation goals still require the learner’s own words.

Learners can also request:

- **The four formats:** counterexample, minimal change, dual prediction, or transfer task, as listed above.
- **Flip cards:** rate recall first or flip directly. “Practice again” schedules a later reappearance. Self-assessment alone does not raise mastery; formal recall is verified separately.
- **Spot and repair:** identify a problematic line and write a correction, useful for misconceptions and code defects.
- **Step ordering:** select shuffled steps in sequence, with undo/reordering, to reason through execution.
- **Mistake rematches** compare answers on different situations for the same goal. Only an independent pass closes a retry. Formal retries require a displayed card bound to `retryOf`. If the card fails, use text for practice.

Spot/repair and ordering reuse submission, retry, history restoration, and source citations. Cards contain only the question; the examiner independently determines correctness. Flip cards reveal known fact answers for self-testing and remain separate from formal verification.

Due reviews appear below the composer. The progress view shows the learning streak. Evaluations report rendering success, answer leakage, the fraction of verifications with recorded difficulty, and the fraction of responses in the flow zone (`quizParseRate`, `quizLeaks`, `difficultyRecordedRate`, `flowZoneShare`). Disable interactive cards by setting `interactiveQuiz: false` for `@corilo/learn-anything/tools` in the tutor preset.

## Editable notes and route

Target-map cards support direct editing of learner statements, personal examples and annotations through DSH's authenticated connection. Chat duplication is unnecessary. Failed saves and version conflicts retain drafts. Personal edits cannot assign verified-example tags or change grades/mastery; formal verification records remain historical evidence.

Under **Edit route**, you can set a final task and one to five acceptance criteria, one per line. For example, decide whether to take a new order, identify which expenses change and explain the decision. After locking the route, select **Try the final task** for a fresh situation. The tutor checks each criterion in conversation after your independent attempt. Completing a course or meeting its knowledge goals grants no automatic final grade. Existing courses work without these fields.

Planning outlines support direct add/edit/delete, skipping, drag ordering and confirmation to active. The host checks revisions, structure and prerequisites; skipping does not grant mastery.

Concept-confusion diagnoses require extension relations, a feature matrix and contrast examples, displayed as a comparison card. Failed knowledge reviews can return previously correct, evidence-backed examples as practice/variant references; old examples do not establish novel generalization.

Examiner context focuses on the current knowledge point/model while global exact replay checks remain. Relevant history exceeding the budget prevents independent novelty credit. History explicitly scoped to other knowledge points is excluded from examiner semantic-similarity assessment. This reduces payload size but still scans session evidence.

`quiz_show.helpDemo` accepts validated variable/state/transition configurations alongside the compatible `execution-waiting` preset. It executes no arbitrary scripts. Demos count as assistance, preserve the original answer draft and never grant mastery.

## Material retrieval and citations

On repeated searches the host checks files and contents before reusing term counts keyed by path, revision and digest. The in-memory cache is capped at 16 materials, four million characters and 200,000 entries. Larger materials remain searchable. Run `node eval/material-search.mjs` in this package to verify the top ten results and measure first and repeated searches across 2,000 synthetic blocks.

Local repository ingestion extracts directories, documentation and line-linked JS/TS, Python, Rust and Go declaration summaries. This bounded heuristic is not full semantic analysis. Credential-free HTTPS Git URLs support default-branch shallow snapshots with actual commit provenance; no recursive submodules or repository-code execution. Downloads have a 60-second timeout and a monitored 64 MiB limit (polling can briefly overshoot). Branch/subdirectory selection is not implemented.

`material_search` segments Chinese and mixed-language queries with `Intl.Segmenter`, filters stop words, and ranks titles and body text with BM25. The tutor reads real chunks before citing their IDs; `checker` verifies key claims against the source, and question generation/grading retain those sources.

Target maps show references and example sources, and grading cards show evidence. Card submissions carry material citations; evidence links are not exposed before answering. Saving citations verifies chunk existence, while `checker` / `examiner` decide whether the content supports a claim. Teaching also works without imported materials.

Reimporting the same path reuses material IDs for identical content. Changed content receives a new ID while old chunks remain, preserving existing citations. Material lists and default searches show only the latest imported content for that path.

## Learner storage and migration

A new empty workspace creates `.learn/learner.sqlite` on its first learner-record write, using built-in `node:sqlite` on Node ≥24.9.0 without a native compilation dependency. The database stores courses, knowledge points and target maps, verifications, diagnoses, review schedules and reminder bindings. Original materials, blocks and citation metadata remain under `.learn/materials/`. SQLite does not replace DSH's own sessions, credentials or scheduled-task storage. The storage API still loads a consistent learner-state snapshot into memory, and business logic still scans historical verifications and diagnoses in that snapshot. SQL has target indexes and a duplicate-answer constraint, but reads have not been converted to an indexed-query API. Cross-course analytics and FTS5 retrieval are not added; Chinese BM25 still runs in memory.

Existing JSON/JSONL learner records retain the legacy backend without startup migration. After explicit migration, SQLite is authoritative: preserved source files stop receiving learner updates and are not synchronized with the database. `.learn/.backend.json` durably selects SQLite and its database instance. Missing, mismatched, corrupt or incompatible databases fail closed instead of falling back to old files or upgrading their schema automatically.

In SQLite mode, learner records, mastery and review schedules changed by one tool/UI operation commit in one transaction. Changes are staged while asynchronous grading runs; commit checks the database revision without holding a write lock during model requests. Concurrent changes reject the commit without automatically rerunning the examiner or overwriting newer data. The legacy JSON/JSONL backend retains its single-host workspace queue and per-file atomic replacement; it does not gain SQLite's multi-record transaction guarantees.

DSH external reminder creation runs after the learner transaction commits. The reminder service and learner database are not a distributed transaction: reminder failure does not undo committed grades, and a saved grade does not establish reminder delivery.

### Explicit migration

**Stop every DSH service using the workspace and back up the complete workspace and any DSH data you need first.** Run these commands from the tutor package directory. After installing through DSH, run the equivalent `pnpm exec corilo-learn-store` from the installation profile directory.

```sh
# Preview: read legacy records and report counts and consistency summaries.
npm run store -- migrate --workspace /absolute/learning-workspace
# Explicit apply: preserve source records, validate a staged database, then publish it.
npm run store -- migrate --workspace /absolute/learning-workspace --apply
```

Migration includes only courses, knowledge points, verifications, diagnoses, reviews and reminder bindings. Original JSON/JSONL files remain byte-identical. Backups live under `.learn/migrations/<timestamp-random-id>/legacy/`; sibling `manifest.json` records file SHA-256 values, record counts and a snapshot digest, and `receipt.json` records completed publication. Materials remain in place and are excluded from this learner-only backup. Database integrity and import/export equivalence are checked before publication; an existing database is never overwritten.

### Export, first-initialization and migration recovery

`recover --apply` takes an exclusive cross-process lease and revalidates state under it; another running recovery causes rejection. Process exit or termination releases the lease, allowing a retry. `.learn/.recovery-lock.sqlite` is a persistent empty coordinator with no learner records; never delete or replace it while recovery runs. Preview does not create it.

```sh
# Export current SQLite learner records to a new separate directory.
npm run store -- export --workspace /absolute/learning-workspace --output /absolute/new-export
# Preview interrupted first initialization or migration, then explicitly recover it.
npm run store -- recover --workspace /absolute/learning-workspace
npm run store -- recover --workspace /absolute/learning-workspace --apply
```

The export contains a `.learn/` JSON/JSONL tree and a root `learner-export.json` manifest, without material files. The default `recover` command is a read-only preview and distinguishes first initialization from legacy migration by its marker:

- First initialization uses `.learn/.initialization.json`. After the initializer stops, `--apply` requires a matching manifest and snapshot digest: it publishes a complete pending database, or accepts the published database and removes its owned staging alias. If neither database nor candidate exists, it only releases the marker. A pending first initialization is not discarded as an aborted migration. If legacy learner records have since appeared or been restored, preview and apply both refuse to proceed, preserving all states for inspection rather than shadowing newer data.
- Legacy migration uses `.learn/.migration.lock`. For an unpublished migration, `--apply` aborts the import and releases its lock while archiving the staged database and its sidecars. A published database is accepted only when integrity, imported snapshot digest and original JSON/JSONL file digests all match.

A live process, overlapping markers, unknown file aliases or changed database/source files block automatic recovery. Preserve the artifacts for manual inspection.

Stop related services before export, recovery and restore too. Do not delete the database as a rollback: post-migration learning is not written back to legacy JSON/JSONL. To retain current records, export first and verify a restore in a separate workspace; preserve original `.learn/materials/` separately for citations. Restoring the pre-migration backup requires retaining the current database first and explicitly accepting that newer changes are absent from the old snapshot.

Exports and migration backups are not whole-instance backups: they exclude original materials, DSH sessions, credentials and external reminder tasks. Normal commits use WAL. The store validates the database and its `-wal`/`-shm`/`-journal` sidecars, rejecting links and special files; those checks do not make arbitrary copying or deleting of journals safe. Back up the database and `.backend.json` together after all services using them have stopped, preserving any remaining sidecars. Do not copy only the main file of a live database.

## Development

Build the `.tgz` from the repository root with the commands below. Run the subsequent development and evaluation commands inside `packages/learn-anything/`.

```sh
npm run setup:learn-anything
npm run build:learn-anything
npm run pack:learn-anything
```

Corilo-owned UI follows the DSH language setting (Chinese/English) without changing user content or drafts. The English copy is not in the client bundle: it is fetched once from the Host (`GET /api/learn-anything/locale/en`) when the UI is in English, and Chinese shows until it arrives or if the request fails (retried after 30 seconds). Teaching materials, prompts, and answer protocols retain their original language.

`src/client/index.js` (Web client) and `src/vendor/openui-lang-core.js` (host OpenUI parser) are generated by `npm run build` and committed. Users need not build or install OpenUI packages. Rebuild after modifying `src/client/` or `src/quiz/`; `npm test` checks generated files are current.

- `npm test`: tool, material, card-state, and package regression checks.
- `npm run test:boot`: real DSH composition in an isolated profile with a mock model; one-second tasks also check native scheduled delivery, paused non-delivery, and a single receipt.
- `npm run eval:mock -- --only materials --until verified`: three material scenarios check citations across question generation, answers, and grading. Scenario errors, answer substitution/leakage, invalid stored citations, or broken provenance fail with a nonzero exit. Mock checks the pipeline; real-model semantic judgment needs separate evaluation.
- `npm run eval:mock -- --quality`: offline checks for eight fixed question-quality cases and failure decisions. `npm run eval -- --quality` uses `DEEPSEEK_API_KEY` with a real examiner; add `--anthropic` to reuse a gateway or `--only alternative-solution` for one case. Cases cover missing card conditions, unjustified deadline deductions, missing text choices, valid alternatives, equivalent wording, correct choices with wrong reasons, over-attributed feedback, and ordinary correct answers. Wrong verdicts, ungrounded attribution, known over-attribution, API failures, and truncation all return nonzero. Reports separate quality failures from request errors and retain actual prompts/replies. These cases target known defects, not every newly generated question; mock passes do not establish real-model correctness.
- `npm run eval -- --only repair --until verified --no-judge --keep`: injects a question card missing a rule into a temporary course, then uses the real tutor, examiner, and tools to verify deferred grading after a challenge, question repair, resubmission, and exactly one recorded result. Any verification/mastery/review change before resubmission fails. Explicit-only, no mock; checks host/persistence, not browser draft retention.
- `npm run eval -- --only learning-loop --until verified --no-judge --keep`: sends one fixed help request after a temporary course's first real card; remaining questions, responses, and grading use live models. Checks that explanation preserves the original question, assisted answers do not count toward independent mastery, and only a new unassisted correct answer adds a consecutive success. Failure is nonzero. Explicit-only, no mock.
- `npm run eval -- --only prerequisite-recovery --no-judge --keep`: reproduces a request for foundational help in an isolated camera course, then confirms learning the basics first. The real tutor runs two turns; automatic checks require reordered prerequisites, preserved statements/mastery, and no continued question generation/grading during the help request. Also read `recovery.replies` manually to ensure the tutor actually starts teaching basics rather than just promising changes. No mock. Add `--local-auth` to use existing local API credentials through DSH's credential service; course/session remain temporary. Both learner turns and selection confirmation use fixed text, without an extra learner model. This mode supports this scenario with `--no-judge`, and cannot combine with `--anthropic`.
- `npm run eval -- --local-auth --only trust --until verified --turns 3 --no-judge --keep`: uses DSH's stored credentials with an isolated course, real tutor questions, fixed learner responses, and independent host grading. Checks stored verbatim text exactly matches session messages with examiner provenance. `--local-auth` supports this scenario too. One sample verifies the provenance chain, not general examiner accuracy.
- `npm run test:browser`: `http://127.0.0.1:3092/playground` runs the four standalone Exercise formats with structured events and read-only, streaming-lock, and failure-retry checks. `http://127.0.0.1:3092/` retains plugin-adapter regression checks for drafts, history restoration, and new questions closing old ones. Uses isolated data without models or learning-record changes; `Ctrl-C` removes the temporary build.
- `http://127.0.0.1:3092/demo`: runs the standalone execution/waiting demo, exposing both states, area explanations, and action events. The root regression page also checks help requests, assistance counting, and return to the original question.

Evaluation reports include time to the first question, submission-to-feedback latency, same-turn feedback-to-next-question latency (`nextQuizMs`), and tutor model steps for generating/grading each question. Next-question latency excludes learner thinking and later turns, and is null when the final question has no successor. Timing follows host events, not completed browser painting; subagent costs are counted separately.

`performance.models` and `performance.tools` correlate tutor/subagent timings by session, turn, step, and call ID. Model entries show step-to-response, first-token wait, and decoding time; tool entries show call-to-return time. Missing evidence is null. Retry waits are excluded from decoding, while step duration includes request preparation and is not pure API latency. Use DSH Developer Tools → Statistics to distinguish tutor preparation, examiner generation, and tool execution delays.

The examiner keeps reasoning enabled, using `low` effort for ordinary generation/grading. Ordering, multistep calculation, and other complex tasks can request `examiner.reasoningEffort: "high"`. Model selection and tutor/checker settings retain existing configuration; material and card validation retain their flow.

To measure examiner question latency independently, set `DEEPSEEK_API_KEY` and run `node eval/question-latency.mjs --case order --runs 3` (or `--case spot`). Default effort matches the examiner; compare with `--reasoning high`. It uses current examiner prompts/components without reading or writing learning records; reports go to `eval/results/`. For comparison with an old version, use `--system-file` pointing to a saved complete system prompt. Automated checks cover output completeness and card syntax only; humans must verify conditions, reference answers, and unique order. Timing excludes tutor preparation/card display. `--self-check` validates the evaluation script offline.

Within one host process, learning-data writes for the same workspace are queued. Changing an already-answered model definition requires a new ID. Information knowledge points track mastery per memory card; every card must meet the threshold before the entire knowledge point is mastered.

Run focused browser regressions with `python3 test/browser/target_editor_browser.py`, `outline_browser.py`, `demo_browser.py`, `locale_browser.py` and `stage123_browser.py` (all under `test/browser/`). Native API coverage uses `python3 test/browser/target_api_browser.py` with the pinned DSH installed; `LEARN_ANYTHING_DSH` can specify its `lib/bin.js`. The native API test creates synthetic sessions without model calls.

Full-flow regression: `python3 test/browser/tutor_flow_browser.py`, with the same runtime requirements as the native API test. A local deterministic mock model exercises the real UI, question/grading tools, evidence, default proficiency gate and due review. Review time advances only in a disposable fixture; this does not establish live-model teaching quality.

### Feedback latency and learning outcomes

`npm run eval:mock -- --until verified` reports sample counts, P50 and P95 for the first message to the first card and for submission to feedback. It also counts direct questions, references and Decision verdicts. These timings use host events. The browser checks below measure visible results. Scripted timings are for regression testing.

`npm run eval:outcomes` runs a synthetic example. For a local, redacted export, use `npm run eval:outcomes -- redacted.jsonl --as-of 2026-12-12T00:00:00Z` with one verification per line. Preserve evidence fields and a stable anonymous `questionHash`. Set a distinct `scope` per learner, workspace and course. The report runs offline and needs no raw answers.

The first novel transfer per target counts assisted attempts and guesses as opportunities. Only independent successes pass. The first independent transfer starts a 168-hour interval. The first independent new knowledge question after that interval supplies the retest, excluding fact recall. The report lists coverage and missing observations separately. Missing observations stay out of the pass-rate denominator. Empty rates are `null`. Results describe the supplied sample.

### Workspace shortcuts

Select the section name at the top left of Learning to switch between Practice, My understanding, Route and Settings. Press `Esc` to close the menu. Phones use the native DSH full-screen panel.

- **Answering** Use `1–9` or a matching letter to choose, `Ctrl/⌘ + Enter` to submit and `Alt + ←/→` to browse. Optional confidence appears when a formal answer is complete. Use **Review question** after submitting.
- **Help** Open **Need help?** for a hint or solution. Expand **More help or change question** to change the difficulty or pause. One stashed chat draft per session survives card changes and submission. Reloading clears the stash.
- **Review** Reveal a flashcard directly or expand its optional confidence rating first. With the flashcard focused, press Space to reveal or `1–3` to rate recall. Fading and due topics on the route offer a 30-second check.

## Faster questions and grading

Open the section menu at the top left of Learning and choose Settings. When the shared service is available, select **Fast grading only** and save. This preset keeps statement checks and material ranking local. Expand **Features and threshold** to set each option. Acceleration is opt-in and requires the shared DSH `geminiDecisions` service. A stock DSH install may lack it. After enabling acceleration, **Test connection** sends a single arithmetic probe. DSH manages credentials and transport.

Grading sends the task, learner response, reference, answer key and relevant teaching and question history to the service. Optional statement checks send the draft and reference rule. Editing cancels a pending check. Optional reranking sends the query and candidate excerpts.

One `quiz_show({examinerPrompt})` call asks the independent examiner for a formal question, validates the card and displays it. The host keeps the answer key private. A standalone question immediately yields to the learner. For prefetching, call `examiner` and display its single-use `quiz_show({examinerRef})` reference within 30 minutes in the same session. `verification_record` retrieves the card by the `quizId` in the answer. If the private key expires, the examiner can still grade the original card. The exercise displays the committed verdict.

One decision request can confirm a correct, explained knowledge answer against the examiner key. Novelty requires complete history. The default threshold is 85%, with a minimum of 92% for transfer and original examples. Fact recall checks the saved answer without requiring a rationale. Incorrect, partial, ambiguous, oversized or unkeyed knowledge work goes to the examiner. Timeouts default to 1.2 seconds unless configured. Timeouts and server errors pause automatic calls for five seconds, rate limits for thirty. Manual probes remain available. Hints, guesses, repeated tasks and mastery requirements follow the same rules.

Set `LEARN_ANYTHING_DSH` to the pinned DSH `lib/bin.js` and run the following from this package. Both runs use temporary workspaces, real DSH Web and scripted local models. Timings cover request to visible card and submission to visible verdict. One confident mistake and three correct answers exercise retry, reference and legacy cards. With the mock Decision service the second run confirms one fast verdict and one low-confidence escalation, saving one generative grading call across four answers.

```sh
python3 test/browser/tutor_flow_browser.py
FLOW_DECISION=1 python3 test/browser/tutor_flow_browser.py
```

### Learn Agent global settings

Open Learn Agent in the sidebar to configure global preferences. Global preferences live in `corilo-learn-anything/preferences.json` under the current DSH home, respecting `DSH_HOME`; `LEARN_ANYTHING_HOME` overrides the directory. Settings in the learning panel override these values for the current workspace and offer reset to global defaults. Existing `.learn/preferences.json` remains a workspace override. API keys use the shared DSH credential store.
