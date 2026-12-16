import { useSyncExternalStore } from 'react';
import '../workspace/i18n.js';

const clientMessages = {
  zh: {
    'preview.title': '笔记预览',
    'preview.openInNotes': '在 Notes 中编辑',
    'preview.loading': '正在加载笔记…',
    'preview.empty': '笔记内容为空',
    'preview.loadFailed': '无法加载该笔记',
    'command.note.searchPlaceholder': '搜索最近笔记…',
    'command.note.empty': '还没有笔记',
    'command.note.noResults': '没有匹配的笔记',
    'command.note.recentGroup': '最近笔记',
    'command.note.actionsGroup': '工作区',
    'command.note.openWorkspace': '打开笔记工作区',
    'trigger.notesSection': '笔记',
    'trigger.notesRoot': '笔记库',
    'menu.saveToNotes': '保存到笔记库',
    'menu.saveToNotesFailed': '保存到笔记库失败',
    'menu.savedToNotes': '已保存到笔记库',
    'menu.readFileFailed': '无法读取文件内容',
    'menu.fileTooLarge': '文件超过 1 MiB，无法保存为笔记',
    'menu.binaryNotSupported': '仅支持将 UTF-8 文本文件保存到笔记库',
    'document.saveToNotes': '存到笔记',
    'selection.saveToNotes': '存入笔记',
    'selection.savedToLater': '已存入 Later.md',
    'selection.saveFailed': '存入笔记失败',
    'open': '打开',
    'openFailed': '无法打开笔记',
  },
  en: {
    'preview.title': 'Note preview',
    'preview.openInNotes': 'Open in Notes',
    'preview.loading': 'Loading note…',
    'preview.empty': 'Empty note',
    'preview.loadFailed': 'Unable to load this note',
    'command.note.searchPlaceholder': 'Search recent notes…',
    'command.note.empty': 'No notes yet',
    'command.note.noResults': 'No matching notes',
    'command.note.recentGroup': 'Recent notes',
    'command.note.actionsGroup': 'Workspace',
    'command.note.openWorkspace': 'Open Notes',
    'trigger.notesSection': 'Notes',
    'trigger.notesRoot': 'Notes',
    'menu.saveToNotes': 'Save to Notes',
    'menu.saveToNotesFailed': 'Failed to save to Notes',
    'menu.savedToNotes': 'Saved to Notes',
    'menu.readFileFailed': 'Unable to read file',
    'menu.fileTooLarge': 'File exceeds 1 MiB and cannot be saved as a note',
    'menu.binaryNotSupported': 'Only UTF-8 text files can be saved to Notes',
    'document.saveToNotes': 'Save to Notes',
    'selection.saveToNotes': 'Save to Notes',
    'selection.savedToLater': 'Saved to Later.md',
    'selection.saveFailed': 'Failed to save to Notes',
    'open': 'Open',
    'openFailed': 'Unable to open note',
  },
};

export const ui = globalThis.coriloNotesUI;
export const t = key => {
  const lang = ui.getSnapshot();
  if (Object.hasOwn(clientMessages[lang] || {}, key)) return clientMessages[lang][key];
  return ui.t(key);
};
export const useLocale = () => useSyncExternalStore(ui.subscribe, ui.getSnapshot, ui.getSnapshot);
export function bindLocale(ctx) {
  ctx.effect(() => ctx.locale.register('corilo-notes', {
    zh: { ...ui.zh, ...clientMessages.zh },
    en: { ...ui.en, ...clientMessages.en },
  }));
  ctx.effect(() => {
    const update = () => ui.setLocale(ctx.locale.getSnapshot().active);
    update();
    return ctx.locale.subscribe(update);
  });
}
