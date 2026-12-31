// What a tab beside the grid shows, by its kind. The code loads on demand: the editor alone (CodeMirror, language packs, Markdown
// preview) is about a third of the bundle.
export const loadFileEditor = () => import('./FileEditor').then((m) => ({ default: m.FileEditor }));
export const loadRedisTab = () => import('./redis/RedisTabView').then((m) => ({ default: m.RedisTabView }));
export const loadDbTab = () => import('./db/DbTabView').then((m) => ({ default: m.DbTabView }));
export const loadNoteTab = () => import('./NoteTabView').then((m) => ({ default: m.NoteTabView }));
