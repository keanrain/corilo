# Corilo interaction design

[简体中文](DESIGN.md) | **English**

## Navigation and visual design

Open enabled plugins from the DSH sidebar. Switching locale or theme preserves content and drafts. Todos, SuperAgent and Learn Anything use black, white and grey for work areas and primary actions. They highlight selections, progress and focus in light blue and reserve shadows for overlays. In all plugins, keep text legible in both themes and preserve distinct colors for warnings and destructive actions. Separate content with spacing. Numbers use tabular figures. Desktop controls use a 32px baseline and primary actions on narrow screens have 44px touch targets.

The [shared styles](../design/forest.css) draw on [Mayoi’s MIT-licensed theme](https://github.com/sorrycc/Mayoi). SuperAgent has its own [panel tokens](../packages/superagent/src/client/forest-tokens.css).

## Notes

The file tree sits beside the editor. Restore the last note, fall back to the most recently edited note or offer to create one. Select the placeholder title for immediate naming. Keep search, rename, move, archive, split panes, links, journals and checklist menus. Access the Agent through the host conversation.

Notes keeps the Forest theme’s grey-green file tree, subtle texture and icon-only toolbar. A soft shadow separates the editor from the tree. Body text is 14px and the single pane defaults to a maximum reading width of 800px. Keep completed text legible with a strike-through. Stack the panes when space is tight.

Save before changing panels and preserve the iframe editor state on return. Surface errors near the editor. Keep input on conflicts so the user can verify the file or save a separate copy.

## Todos

Planner v3 offers Today, Future, Inbox, All, Calendar, Reminders, Completed, Trash and custom lists. On narrow screens the sidebar becomes a drawer. Quick entry recognizes dates. Edit the time, list, priority and reminder in task details.

Month, week, day and agenda views display scheduled tasks. Drag an unscheduled item onto the calendar or edit its details. Multi-day tasks appear on the dates they span. Restore deleted tasks from Trash. Keep in-app reminders and request browser notification permission separately.

Compact lists move metadata below the title. Leave a 44px target around the check icon. Keep active filters and scroll position when leaving details. Keyboard interaction skips the date popup animation.

Reminders that arrive together share a notification. They are still available individually. Confirm before permanently deleting a task or deleting a list.

## SuperAgent

Choose **Create Main chat** on the first visit. Once the binding exists, choose **Open Main chat**. If the conversation is archived, choose **Switch Main chat**. Overview, Schedules and Memory share one panel. Configuration lives in DSH Settings. Quick suggestions only fill the input. Continuing an ongoing goal preserves a draft question. Completing a goal or cancelling a task requires confirmation. Chat cards show progress and results with links to the corresponding conversation and available files.

## Learn Anything

Open **Learn** in the left sidebar to browse registered learning topics (with a live due-topic badge, status filters, inline creation, rename, session resume or a fresh chat), select the tutor preset directly in a workspace, or choose **Enter learning** from the bound SuperAgent Main chat. In tutor sessions, the right-sidebar Learning map pane shows the route and learning records. A resume card leads with the next action and keeps its clue collapsed. Review links sit beside due concepts. Show self-assessments separately from verified work. Conflicts preserve drafts. Learning records export as Markdown. In chat, try a simulation or compare two to four items.

Use a single exercise card for choices and free responses. Let learners change their answer, request a clue, skip or ask for a demonstration. Keep the original response available alongside feedback. Use native DSH questions for direction choices and when the custom panel is unavailable. Direct requests for answers get a direct reply.

**Add to Todos** on the resume or current concept card suggests the next step for tomorrow. Choose Inbox for an unscheduled task. **View and save** in chat and **Save to Notes** in the learning record show a preview before creating and linking a note. You can also link an existing note and edit it in Notes. Both actions require confirmation and offer to open the destination panel afterward. Each action appears only with a compatible destination plugin.

Use `/review` to find due concepts by name. In a tutor chat, choose a note with `/note` and select **Study full note (draft)** to append its text to the current draft. Review the text before sending. To copy records from a course, select **Save course records to Notes**, check the proposed files and name collisions, then confirm the count. The downloadable report lists skipped files, unconfirmed writes and links that need attention.

## Verification

Check Files.md, Planner v3, the coordinator panel and tutor workspace separately. For integration tests, enter a topic from the Main chat and return within the same profile. Record physical phone testing separately from narrow browser tests. See [development](DEVELOPMENT.en.md) and the [handoff (Chinese)](HANDOFF.md).
