# Corilo interaction design

[简体中文](DESIGN.md) | **English**

## Navigation and visual design

Open enabled plugins from the DSH sidebar. Switching locale or theme preserves content and drafts. Forest uses a grey-green shell, cards with 10px corners and forest green actions. Dark mode deepens card backgrounds. Numbers use tabular figures. Desktop controls use a 32px baseline and primary actions on narrow screens have 44px touch targets.

The [shared styles](../design/forest.css) draw on [Mayoi’s MIT-licensed theme](https://github.com/sorrycc/Mayoi). SuperAgent has its own [panel tokens](../packages/superagent/src/client/forest-tokens.css).

## Notes

The file tree sits beside the editor. Restore the last note, fall back to the most recently edited note or offer to create one. Select the placeholder title for immediate naming. Keep search, rename, move, archive, split panes, links, journals and checklist menus. Access the Agent through the host conversation.

Save before changing panels and preserve the iframe editor state on return. Surface errors near the editor. Keep input on conflicts so the user can verify the file or save a separate copy.

## Todos

Planner v3 offers Today, Future, Inbox, All, Calendar, Reminders, Completed, Trash and custom lists. On narrow screens the sidebar becomes a drawer. Quick entry recognizes dates. Edit the time, list, priority and reminder in task details.

Month, week, day and agenda views display scheduled tasks. Drag an unscheduled item onto the calendar or edit its details. Multi-day tasks appear on the dates they span. Restore deleted tasks from Trash. Keep in-app reminders and request browser notification permission separately.

## SuperAgent

**Create Main Session** changes to **Open Main Session** once bound. The panel shows workspace membership and the available working directory separately. Overview shows the queue, dependencies and pending decisions. Chat cards display progress and results. Open the associated Worker to inspect its work. Playbooks, personal memory and settings have separate tabs.

## Learn Anything

Select the tutor preset or choose **Enter learning** from the bound SuperAgent Main Session. The Learning pane shows the route and notes. A saved resume card leads with progress and keeps its clue collapsed. Manual status changes carry a self-assessment label. Conflicts preserve drafts. Notes export as Markdown. In chat, try a simulation or compare two to four items.

**Add to Todos** on the resume card suggests the next step for tomorrow. Choose Inbox for an unscheduled task. **Save to Notes** shows the filename and Markdown preview. Both actions require confirmation and offer to open the destination panel afterward. Each action appears only with a compatible destination plugin.

## Verification

Check Files.md, Planner v3, the coordinator panel and tutor workspace separately. For integration tests, enter a topic from the Main Session and return within the same profile. Record physical phone testing separately from narrow browser tests. See [development](DEVELOPMENT.en.md) and the [handoff (Chinese)](HANDOFF.md).
