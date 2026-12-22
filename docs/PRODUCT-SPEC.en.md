# Corilo behavior and data rules

[简体中文](PRODUCT-SPEC.md) | **English**

This page covers current behavior. See [product scope](PRODUCT.en.md) for use cases and [architecture](TECHNICAL_DESIGN.en.md) for implementation details.

## Shared rules

- DSH owns authentication, permissions, models and sessions. Plugins are optional. Direct note and task edits do not invoke a model.
- Markdown checkboxes, personal tasks, Agent plans and SuperAgent assignments have separate state. Agent writes to personal tasks require explicit user intent.
- Preserve existing configuration and data without automatic cleanup or migration. A full backup needs each plugin’s storage plus DSH configuration, sessions and schedules.
- New launcher instances share a storage root. Plugins retain independent stores. [Offline migration and restore](../launcher/README.en.md) preview by default and preserve existing workspace and session paths.

## Notes

The Files.md panel provides directories, text editing, split views, links, journals, checklists and attachments. Open the Agent through DSH. Preserve `Chat.md`, `Later.md`, `journal/`, `media/` and `config.json`. Files.md is the only workspace. Remove obsolete interface settings before upgrading.

- Host files are authoritative. Limits are 1 MiB for text and settings, 16 MiB per attachment and 64 MiB for a directory read. Scans are bounded to 20,000 entries, 20 levels and 10 seconds. Reject traversal, hidden paths, symbolic and hard links, and special files.
- Check saves against the SHA-256 of the file read. Verify versions on moves and deletions. Never overwrite an existing destination. Pause submission during IME composition. A save acknowledges only the submitted snapshot. Further input blocks navigation that depends on that save.
- Keep input on conflict or uncertain results. Check the file before retrying and never resend automatically. Preserve editor state between panels and warn before closing with unsaved edits. Reload and crash recovery are not guaranteed.
- Notes can register its root as a DSH workspace. Review the [optional Agent template](../plugins/notes/templates/AGENTS.en.md) before copying it. Subdirectory policies guide the Agent but DSH does not enforce those permissions. Changes to user-authored notes require explicit approval.

## Todos · Planner v3

Check [compatibility](../plugins/todos/README.en.md) before upgrading. Todos runs Planner v3 without a `planner` flag. Reuse an existing v3 directory or start with an empty one. Keep v1 and v2 databases in their original directories with Todos 0.12.0 and 0.10.1 respectively.

| Area | Current behavior |
|---|---|
| Tasks | Trimmed titles contain 1–200 characters, descriptions up to 20,000 and list names up to 100. Status is `open` or `done`. Priority is `normal`, `high` or `urgent`. Deletion is tracked separately. |
| Calendar | Scheduled tasks appear on the calendar. A start can stand alone. An end requires an earlier start and is exclusive. All-day tasks use dates, timed tasks use instants with offsets. Multi-day tasks appear on the days they span. |
| Writes | Clarify ambiguous times. Planner v3 requires an ID for each HTTP task creation. Deduplication covers the last 500 keyed creations in the current service process. Check existing records on an uncertain write before retrying or claiming success. |
| Reminders | Only open, undeleted tasks may keep pending reminders. A text edit preserves the same pending reminder. Completing, deleting or changing the time cancels the old one. Restoring a task only schedules future reminders. |

Scan on startup and every 30 seconds. Reminders more than 24 hours late stay in the in-app history. An open page with permission can claim a browser alert for a single delivery attempt. Delivery is not guaranteed and stops when the page closes.

## SuperAgent

The Main Session tracks stage-bound ongoing goals and assigns execution or read-only research to separate Worker sessions, following concurrency and budget settings. Workers report progress, results, blockers or failures. Tasks awaiting decisions stay pending in the Decision Inbox.

Durable personal memory uses Markdown, while ongoing goals live in coordinator settings. Playbooks use DSH schedules independently of Todos reminders. Available tools depend on the session preset and permissions.

## Learn Anything and learning topics

The tutor records observed work, assistance and recall separately. Only independent transfer or successful spaced retrieval can newly verify a point. Help, demonstrations, self-reports and note edits cannot verify it. Forgetting affects review scheduling and preserves peak ability. Tutor judgments can be wrong. New Corilo instances keep learning records in the instance data directory and study materials in the topic workspace. Existing JSON/JSONL records require explicit migration.

When both plugins run in one profile, learning tools are available only to the authorized, bound SuperAgent Main Session. Resume the original tutor session by default. Creating or renaming a topic, starting a fresh session and moving an existing daily reminder require explicit requests. Moving a reminder preserves paused status, never recreates a deleted reminder and defers changes during delivery or when due.

Within one DSH Web profile, users can confirm adding a next step to Todos or copying the saved notebook and sources for one point to Notes. Tasks start without reminders. Copies exclude assessment evidence and archives. A concept can link to a new or existing note. Edit it in Notes. Unlinking preserves the file. Neither action enables ongoing synchronization.
