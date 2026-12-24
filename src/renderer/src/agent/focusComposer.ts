import { hasModalLayer } from '../ui/layers';
import { composerField } from './composerField';

/** Whoever opened a chat writes next, unless a request in it took the focus or the user is typing somewhere else, also in the
 *  code editor of a dialog that stays open over it. */
export function focusComposer(): void {
  if (!hasModalLayer() && !document.activeElement?.closest('.chat-request, input, textarea')) composerField()?.focus();
}
