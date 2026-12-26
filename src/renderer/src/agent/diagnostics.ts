import { tr } from '../i18n';
import { toast } from '../store';

/** Puts what helps to look for a fault in a chat into the clipboard. */
export async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(tr('Skopiowano diagnostykę'));
  } catch {
    toast(tr('Nie udało się odczytać diagnostyki.'), 'error');
  }
}
