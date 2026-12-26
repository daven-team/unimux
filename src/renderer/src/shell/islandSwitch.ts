/** The switch of the island in the menu bar and in the palette. The island itself is a window of the app (`unimux-app/src/desk`). */
import type { Behaviour } from '../../../shared/desk';
import { featureOn } from '../features';
import { tr } from '../i18n';
import { toast } from '../store';

let behaviour: Behaviour = {};

/** Whether this computer can show it. */
export const hasIsland = (): boolean => featureOn('desk');

/** Keeps in mind whether the island is on, for the label of the switch. */
export function followIsland(): void {
  if (!hasIsland()) return;
  window.mc.on('behaviour:changed', (now) => { behaviour = now; });
  void window.mc.behaviour.get().then((now) => { behaviour = now; }, () => undefined);
}

/** One that is hidden for a while is off until then. */
const isOn = ({ island }: Behaviour): boolean => island?.on !== false && (island?.hiddenUntil ?? 0) <= Date.now();

/** What the switch does now. */
export const islandLabel = (): string => tr(isOn(behaviour) ? 'Wyłącz wyspę' : 'Włącz wyspę');

export async function toggleIsland(): Promise<void> {
  try {
    const wasOn = isOn(await window.mc.behaviour.get());
    behaviour = await window.mc.behaviour.set({ island: wasOn ? { on: false } : { on: null, hiddenUntil: null } });
    // Often nothing else is to be seen of it: its place is taken, or no agent has worked yet.
    if (wasOn) toast(tr('Wyspa jest wyłączona. Włączysz ją w menu Widok.'));
    else if (behaviour.hasWorked) toast(tr('Wyspa jest włączona. Zobaczysz ją u góry ekranu, gdy miejsce będzie wolne.'));
    else toast(tr('Wyspa jest włączona. Pokaże się, gdy agent zacznie pracę.'));
  } catch {
    toast(tr('Coś poszło nie tak'), 'error');
  }
}
