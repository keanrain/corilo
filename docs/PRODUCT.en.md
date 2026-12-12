# What Corilo does

[简体中文](PRODUCT.md) | **English**

Corilo brings personal files, scheduling, learning and delegated work into DSH. Choose the plugins you need. DSH handles sessions, models, sign-in and permissions. The [source launcher](../launcher/README.en.md) includes Notes and Todos by default.

## Choose by use case

| Goal | Where to start | Where the result lives |
|---|---|---|
| Record research and compare two notes side by side | [Notes](../plugins/notes/README.md) in Files.md | Markdown, journals and attachments on the host |
| Schedule an experiment and adjust its time on the calendar | [Todos](../plugins/todos/README.en.md) in Planner v3 | A dedicated SQLite database |
| Delegate research and bring decisions back to the Main Session | [SuperAgent](../packages/superagent/README.md) coordinator preset | Tasks, reports and queued messages in the coordinator database, personal memory in Markdown |
| Study a topic and return to the course days later | [Learn Anything](../packages/learn-anything/README.en.md) tutor preset | Workspace `.learn/` data and a separate topic registry |

Direct note and task editing works without a model. Markdown checklists, personal tasks and Agent work queues have independent state. Checking “Review statistics” in a journal leaves the calendar task open and the tutor’s mastery record unchanged.

## Using the optional plugins together

Enable SuperAgent and Learn Anything in the same DSH Web profile. Ask the bound Main Session for progress and reviews due on a topic, then choose **Enter learning** to resume. A fresh tutor conversation can reuse the same materials and progress. Moving an existing daily review reminder requires an explicit request.

## Limits

- Start with a browser and local storage on the host. Phones use the DSH web page. Verify the specific device, remote access and NAS setup separately.
- Browser alerts require permission and an open page. Recurring tasks, CalDAV/ICS, background push and automatic note links remain unavailable.
- Back up DSH and each installed plugin before upgrading. Keep Todos 0.10.1 for existing Planner v2 data. Give v3 its own empty directory.

[Data and behavior](PRODUCT-SPEC.en.md) · [Installation and compatibility](../plugins/README.en.md) · [Verification records (Chinese)](HANDOFF.md)
