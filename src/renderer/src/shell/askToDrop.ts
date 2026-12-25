import { tr } from '../i18n';
import { askChoice } from '../store';

/** Asks whether what was typed may be lost. */
export async function askToDrop(): Promise<boolean> {
  return await askChoice(tr('Odrzucić niezapisane zmiany?'), '', [{ label: tr('Odrzuć zmiany'), value: 'yes', danger: true }]) === 'yes';
}
