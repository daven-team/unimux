/** Begins and ends the spoken conversation with the agent of a chat. What runs it is loaded with the first one. */
import { tr } from '../../i18n';
import { toast } from '../../store';
import { composerField } from '../composerField';

export function startTalk(key: string): void {
  import('./conversation').then(({ begin }) => begin(key)).catch((error: unknown) => {
    console.error(error);
    toast(tr('Głos przestał działać. Spróbuj ponownie.'), 'error');
  });
}

/** The user goes on in writing. */
export function endTalk(): void {
  void import('./conversation').then((run) => {
    run.endTalk();
    composerField()?.focus();
  });
}
