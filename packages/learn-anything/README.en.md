# Learn Anything

[简体中文](README.md) | **English**

Choose **Tutor** in DeepSeek Harness (DSH) and start with a problem you have. Ask about a single SQL expression, or bring a sample report you want to build independently. Try a query, compare the results and pick up the unfinished experiment next time.

[Installation](#installation) · [SQL lab](#sql-lab) · [Learner storage and migration](#learner-storage-and-migration) · [Continue learning from SuperAgent](#continue-learning-from-superagent) · [Development](#development)

## Installation

These instructions build `@corilo/learn-anything@0.4.0-alpha.19` locally. Use an existing **DSH `0.4.0-alpha.2` Web profile**, Node.js `^24.22.3 || >=26.13.1` and pnpm. For cross-plugin actions, build the plugins you need from the same commit and install each one separately.

Before upgrading, stop services that access the workspace. Back up the DSH profile, sessions and complete workspace. Keep the previous host and plugin intact while you check a copy of the course, notes and reminders. Avoid simultaneous writes from different versions. Check any custom profile patches for references to the old examiner, checker, question cards or settings.

Build from the Corilo repository root. Replace `web` and the absolute path in the last command.

```sh
npm run setup:learn-anything
npm run build:learn-anything
npm run pack:learn-anything
dsh plugin --profile web add /absolute/path/corilo-learn-anything-0.4.0-alpha.19.tgz
```

Restart that DSH instance. Open **learn** in the left sidebar to create, filter, rename or resume learning topics (with a live badge when topics are due for review), or create a session directly in any learning workspace and select the single tutor preset, **Tutor** (`learn-tutor`). DSH manages models, permissions and sessions. The plugin leaves the default preset, logging and other profiles unchanged.

With this plugin enabled, switching chats closes the docked session panel. Click the session island in the header to reopen it. The separate Tutor, file and terminal tabs keep their own state.

## Working with the tutor

- **Try it yourself.** Say “Let me write the query. Give me one hint if I get stuck.” For a full solution, ask for a demonstration. For a quick question, try “Just explain this. Skip the course and notes.”
- **Pause.** Ask the tutor to save what you tried, the file path and the next experiment. Open **Tutor → Pick up where you left off** to resume. Try the task before expanding the clue. If you expand it and then use the continue button, the message tells the tutor you saw it.
- **Keep useful discoveries.** Pick a concept on the map to see its learning record and sources. **Correct in chat** inserts a draft for you to complete and send. Apprentice verification uses the saved explanation. Copy or download Markdown for a concept or course even without Notes. The map and each notebook have separate revisions and a limit of 180,000 UTF-8 bytes each.
- **Revisit a topic.** When a review is due, the shortcut near the composer asks for a 30-second scenario. You can also use `/review` to find a concept by name and start a review from the map. Hosts without a picker show the review summary. You can skip a review.

If you have a draft or attachment, the review and resume shortcuts append text for you to check and send. Action cards preview the message. Switching learning topics leaves a collapsed map closed. Hiding the stage bar only affects this conversation and lasts until the page reloads.

Closing the DSH learning tab keeps drafts in memory for the same tutor session on this page. Save or download before reloading or leaving. If another window saves changes, compare the versions before continuing.

The tutor checks revisions before replacing the map, changing status or criteria, replacing existing notes or deleting entries. New entries can merge. Use fresh IDs for new topics. To restore a removed topic, the tutor supplies its original ID and title with `restore: true`. Changing the final task resets the status and notes of all criteria. Changing one criterion resets only that row.

Try “Give me one five-option question about deploying models.” Choose an option, change your mind if needed, then submit. With a choice focused, use A–H or 1–8 and press Enter. You can request a hint, ask for an explanation or skip. A clue stays marked even after you close it. Expand the receipt to see your actual answer. Your unsent practice draft stays in this page and is lost on reload.

The tutor provides 10 core learning tools, plus 4 optional tools (14 total) when the host provides subagents and terminal capabilities. DSH supplies file access, commands, previews and native questions. The tutor uses native questions for preferences and as a fallback when the exercise card cannot open.

| Tool | Purpose |
|---|---|
| `learn_map` | Read or update the route, final project and resume point |
| `learn_note` | Read or save a concept’s learning record and export Markdown |
| `learn_review` | Find due topics, record observations or set a reminder |
| `learn_question` | Ask a single choice, multiple choice or open question. Wait for the actual response |
| `learn_feedback` | Explain the latest response and offer an optional worked solution. Neither tool writes progress |
| `learn_visual` | Flip a recall card, predict a category, step through a simulation or compare two to four columns. Self-ratings stay local |
| `ingest_material`, `material_list` | Import a source and browse its contents |
| `material_search`, `material_read` | Find relevant passages and read source blocks before citing them |
| `material_preread` | Skim a long material's structure with a read-only DSH subagent to draft an initial route (does not replace `material_read`) |
| `learn_apprentice` | Teach-back apprentice: run a subagent using only the learner's explanation on a new task and report tiered gaps (read-only; writes no progress) |
| `learn_terminal_list`, `learn_terminal_read` | Inspect output from learner-controlled terminal panes in the right sidebar (read-only) |

Import a workspace PDF, EPUB, TXT, Markdown file, repository directory or credential-free HTTPS Git URL. A remote import downloads a shallow copy of the default branch, records the commit and leaves repository code unexecuted. Reimporting changed content creates a new ID and preserves earlier citations. Local search ranks passages with BM25. The plugin checks that cited blocks such as `m-ab12#3` exist. Compare the claim with the passage to check that it supports the interpretation.

## Schedule a next step or save a note

Install the corresponding plugin in the same DSH Web profile to see each action. Both actions require confirmation.

- On the resume card or current concept card, choose **Add to Todos**. Edit the title and date, then choose **Create task**. The default is an all-day task for tomorrow in your local calendar. Choose **Inbox** or clear the date to leave it unscheduled. Set reminders separately in Todos. The task includes the course and point. The clue stays in the tutor.
- Choose **View and save** in chat or **Save to Notes** from a learning record. Check the Markdown preview and filename, then choose **Create note**. Only this concept’s notebook and sources are copied. Choose another name if the file already exists. After saving, choose **Open Notes** to view the copy. Find and edit it in Notes from then on. Edits stay in Notes.

If the goal or next step changes, find your existing task draft on the learning map. Check its title, date and original step, then choose **Create task for original step** or cancel. Review, correction and apprentice prompts include the chapter and position when concepts share a name.

If sources change after you preview a single record, Tutor keeps your filename and asks you to confirm the updated preview before writing. After a concept leaves the map, its chat card still opens the original record for reading and download. You can back up or discard its pending export draft on the map.

Download the course as a single Markdown file to keep all its records. Both individual and course downloads include archives and learning evidence. Tutor does not track file locations. Previously exported files remain in their Notes library.

If a receipt is missing, check the destination before returning to the draft. If the file exists, open it in Notes and cancel the draft. **Add to Todos** requires Planner v3 with keyed creation. Retrying an unchanged draft reuses its request ID. Editing the submission generates a new ID. The service caches the last 500 keyed creations and loses that cache on restart. Save any pending edits before upgrading. Reloading the page clears in-memory drafts.

## SQL lab

Try “Use synthetic orders to help me count paying buyers. Count registered accounts once and count every paid guest order separately. Let me try first.” You can run this starting query in SQLite.

```sql
WITH orders(customer_id, status) AS (
  VALUES ('A','paid'), ('A','paid'), ('B','paid'), (NULL,'paid'),
         (NULL,'paid'), ('C','refunded')
)
SELECT COUNT(DISTINCT COALESCE(customer_id, 'guest')) AS buyers
FROM orders WHERE status = 'paid';
```

Remove the second paid guest order, then put it back. Why does the result stay at 3? Try to get 3 with one guest, 4 with two guests and 0 with no paid orders.

<details>
<summary>Show one solution</summary>

Replace the aggregate with `COUNT(DISTINCT customer_id) + COUNT(*) - COUNT(customer_id)`. The first term counts distinct registered accounts. The difference between the other counts gives the number of guest orders. All three counts return zero for an empty input. A shared placeholder combines multiple guests into one.

</details>

Keep experiments in a regular directory such as `playground/`. The tutor uses DSH's Bash or PowerShell sandbox. Execution depends on host permissions and a working OS backend. Some containers restrict nested sandboxes. When DSH cannot isolate a command it refuses execution. Keep the permission settings intact and check the synthetic example in local SQLite. Report local and sandbox results separately.

The tutor guards direct `write` and `edit` operations on `.learn/` and recognizes some obvious shell writes. This sandbox version has no per-directory write exclusion for `.learn/`. Command checks cannot cover indirect scripts and subprocesses. Use a trusted workspace, review DSH permissions and approvals, and maintain backups.

## Understanding progress

You can mark a topic fluent yourself. SuperAgent counts only active topics where `capability.verified` is true. The tutor reports who did the work, what help was given and how hard recall was. The host applies the rules to those reports. It cannot independently establish authorship or novelty, and the tutor can misjudge either.

- Solving a substantively different problem independently can verify transfer immediately. Verification through delayed retrieval requires a prior independent success at least 24 hours earlier, no recent assistance or lapse, and a new independent success.
- Self-reports, hints and demonstrations cannot establish independent success. Later help preserves earlier achievements. A full demonstration never grades recall. If you first try and forget, that separate lapse counts for spaced review (FSRS).
- The first independent solution or transfer normally creates a review card. Due reviews appear in the learning panel without triggering the running indicator. **To start or resume a daily reminder, ask for one and specify a time.** For example, “Remind me to review every day at 19:15.” New reminders use the host’s local time zone and require DSH Schedule. Pause or delete reminders in DSH. Routine practice leaves existing schedules alone.

Each topic retains up to 30 visible observations. For evicted observations the plugin also stores up to 256 request ID hashes and up to 256 content hashes from the past five minutes. Reuse the original request ID for retries. Deduplication cannot be guaranteed beyond those limits.

## Optional auxiliary decisions (Gemini Decisions / native DSH auxiliary model)

At the top level in [cordis.patch.yml](cordis.patch.yml), `learn-anything-ui` (`@corilo/learn-anything`) defaults to `useDecisions: false`, `decisionsIncludeRepoBlocks: false` and `decisionTimeoutMs: 3000`. You can also toggle it, adjust the timeout and inspect the last call status from the left-sidebar **learn** panel; overrides are saved to `decisions.json` alongside the topics registry. When disabled, the tutor sends nothing to this auxiliary service. Normal model conversations, tool results, web searches and remote repository downloads retain their own DSH and network settings.

When you opt in, the tutor prefers host `geminiDecisions` if present, falling back to the native `@deepseek-ai/dsh-auxiliary-model` slot `corilo-learn-decisions` (configured in DSH plugin settings) + `ctx.llm`. It can rerank materials, check claims of independent work and identify easily confused topics. Queries, non-repository passages, topic explanations, summaries, artifact paths and recent conversation excerpts may contain sensitive text or pasted code. Imported repository blocks require the additional `decisionsIncludeRepoBlocks` setting. **Keep the service off for private work.**

The host manages the service credentials. Missing services, timeouts and malformed answers log a warning and fall back to local ranking and tutor observations. The standard installation inspected here lacked this companion. A mock service exercised the interface. Live Gemini behavior remains unverified.

## Continue learning from SuperAgent

Install [SuperAgent](https://github.com/keanrain/corilo/tree/main/packages/superagent) `0.9.2` in the same DSH Web profile and authorize its bound main chat. Ask it to create a statistics topic, continue it or summarize progress. It shares the same topic registry as the left-sidebar **learn** panel. Select **Enter learning** or **30s review** to open the tutor. By default it resumes the earlier session, or choose **New chat** for a fresh tutor session. Due reviews take priority, with the bookmark available separately. On the Agent side, only the authorized, bound main chat can use the topic integration. A shared participant’s message disables the learning tools for that turn.

When neither `CORILO_INSTANCE_ROOT` nor `topicsRoot` is set, the registry defaults to `$DSH_HOME/corilo-learn-anything/topics` (`~/.dsh/corilo-learn-anything/topics` when `DSH_HOME` is unset). Its `topics.sqlite` stores registrations and request receipts. New topics use stable `<topicId>/` directories across renames. Back up the registry and its referenced workspaces. You can also set an explicit absolute `topicsRoot`, or import an existing workspace `.learn/` into a new independent topic with `corilo-learn-store import-topic --from <dir> --name <title> [--apply]`. In a default deployment, an operator can register a historical workspace in a profile patch, keeping its course and materials in place.

```yaml
- id: learn-anything-ui
  config:
    existingTopics:
      - name: Statistics
        cwd: /absolute/path/to/legacy/notes
        # sessionId: optional existing tutor session ID
```

Moving an existing daily reminder to the main chat requires an explicit request. The update preserves paused status, leaves deleted or customized tasks alone and defers moves during due or running deliveries. Learning data stays separate from Notes and Todos. You decide where to copy exported Markdown.

## Learner storage and migration

The Corilo launcher sets `CORILO_INSTANCE_ROOT` for new instances. It keeps the registry in `data/learning/topics.sqlite`, each database in `data/learning/topics/<id>/learner.sqlite` and exercises and materials in `learning/<id>/`. Keep both matching `.corilo-topic` files. Use the same variable and original workspace with the offline tools below. Stop services and [back up both directories](https://github.com/keanrain/corilo/blob/main/launcher/README.en.md) first. Keep existing standalone topic roots on their original configuration.

For standalone installations, the first learning write in a new workspace creates `.learn/learner.sqlite`. The v0.3 SQLite schema stays at version 1. Startup performs no schema upgrade. Earlier models and flashcards remain in their original records and appear in a read-only archive under Learning record. Legacy proficiency maps to compatible progress. Current records use the stored verification flag.

Learning records require SQLite. Both the plugin and evaluation tools refuse JSON/JSONL workspaces until you preview and explicitly migrate them as described below. `.learn/.backend.json` identifies the SQLite instance. A missing, mismatched, corrupt or incompatible database stops access. SQLite checks revisions and commits the learning record and review schedule together.

**Before migration, export, recovery or restore, stop all services using this workspace and back up the complete workspace and required DSH data.** Keep `.backend.json`, the database and any remaining `-wal`, `-shm` and `-journal` files together. Never copy only a live database's main file. Materials live under `.learn/materials/`. The migration backup and learner export exclude materials, practice files, DSH sessions, credentials and external reminder tasks.

### Explicit migration

Run the commands from `packages/learn-anything/` in the checkout. For an installed package, substitute `pnpm exec corilo-learn-store` for `npm run store --` in the profile directory. Preview first and inspect the result before deciding whether to run the command with `--apply`.

```sh
npm run store -- migrate --workspace /absolute/learning-workspace
npm run store -- migrate --workspace /absolute/learning-workspace --apply
```

The tool checks staged database integrity and import/export equivalence and refuses to overwrite an existing database. Original JSON/JSONL files remain unchanged. Backups go to `.learn/migrations/<id>/legacy/`, alongside a `manifest.json` with hashes and a `receipt.json` for completed publication. Only SQLite receives subsequent updates.

### Export, first-initialization and migration recovery

Export SQLite learner records into a new directory containing JSON/JSONL under `.learn/` and a `learner-export.json` manifest. For rollback, preserve the current database, verify the export in a separate workspace and restore materials separately. Deleting the database loses access to changes made since migration.

```sh
npm run store -- export --workspace /absolute/learning-workspace --output /absolute/new-export
```

Use `recover` after interrupted initialization or migration. Inspect the read-only preview before applying.

```sh
npm run store -- recover --workspace /absolute/learning-workspace
npm run store -- recover --workspace /absolute/learning-workspace --apply
```

- `.learn/.initialization.json` marks first initialization. Recovery validates and publishes a complete candidate or confirms the published database. If neither exists it only clears the marker. Newly restored legacy records require manual inspection.
- `.learn/.migration.lock` marks a migration. Recovery aborts unpublished imports and archives staged files and journals. It confirms published data after verifying integrity, snapshot and source digests.
- Apply takes an exclusive process lock, released on exit. Keep `.learn/.recovery-lock.sqlite` in place. Preserve all files for inspection if a process is still active, markers overlap, unknown aliases appear or data has changed.

## Development

Run from `packages/learn-anything/` in the source checkout. Update the committed Web bundle with `npm run build` after client changes. Host tests need pnpm and the pinned DSH version. Set `LEARN_ANYTHING_DSH` to its `lib/bin.js` if needed. Browser tests also need the Python packages from the repository's `requirements-dev.txt` and Playwright Chromium.

| Command | Purpose |
|---|---|
| `npm test` | Tool, store, client, locale and build consistency checks |
| `npm run test:boot` | Real DSH, a mock model and a mock decision service with both default and opt-in settings |
| `npm run test:browser` | DSH Web browser checks with a mock model |
| `npm run eval:mock` | Synthetic teaching scenarios with a mock model |
| `npm run eval` | Send synthetic dialogue to the real provider using `DEEPSEEK_API_KEY`. Charges may apply |
| `npm run eval:outcomes` | Summarize audited, redacted events locally. See `eval/README.md` in the checkout for the input format and `--as-of`. No automatic telemetry collection or upload |

Set `LEARN_ANYTHING_ARCHIVE` to the absolute path of a local package to install it in both boot and browser checks. The four-plugin browser test also accepts an absolute path in `SUPERAGENT_ARCHIVE`. Set `LEARN_REQUIRE_SANDBOX=1` to require successful SQL execution inside the DSH sandbox. Mock results cannot establish teaching quality, retention after a week or learner return rates.
