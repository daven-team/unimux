/** A picture of the screen for the message of a chat: the user cuts and marks it over the frozen screen, then it stands in the
 *  composer like one that was pasted. Nothing is sent. */
import type { ScreenTaken } from '../../../shared/screenPicture';
import { tr } from '../i18n';
import { toast } from '../store';
import { contentOf, whileReading } from './composerContent';
import { composerFieldOf } from './composerField';
import { addPasted, MAX_PICTURES, pictureError } from './pictureCopy';

/** `key`: the composer it was asked for from. It gets the picture also when the user is in another chat by then. */
export async function askScreen(key: string): Promise<void> {
  const { attachments, adding = 0 } = contentOf(key);
  // Before the user draws something that has no place.
  if (attachments.length + adding >= MAX_PICTURES) return toast(tr('W jednej wiadomości może być najwyżej tyle obrazów: {count}.', { count: MAX_PICTURES }), 'error');
  const taken = await window.mc.takeScreen().catch((): ScreenTaken => ({ fault: 'failed' }));
  if ('png' in taken) {
    const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '.');
    const file = new File([taken.png as Uint8Array<ArrayBuffer>], `${tr('Zrzut ekranu {time}', { time })}.png`, { type: 'image/png' });
    await whileReading(key, () => addPasted(key, file)).catch((error: unknown) => toast(pictureError(error), 'error'));
  } else if (taken.fault === 'busy') {
    toast(tr('Zrzut ekranu jest już otwarty.'));
  } else if (taken.fault === 'failed') {
    toast(tr('Nie udało się zrobić zrzutu ekranu.'), 'error');
  }
  composerFieldOf(key)?.focus();
}
