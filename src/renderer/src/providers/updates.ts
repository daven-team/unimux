// Updates of the provider programs: "Zaktualizuj" of one provider (in the install window) and "Zaktualizuj wszystkie" (one after
// another, without a window; how each one ended comes as a toast).
import { useCallback, useEffect, useRef } from 'react';
import type { InstallStartResult } from '../../../shared/cliInstall';
import { hasUpdate, providerProgram, type ProviderId, type ProviderView } from '../../../shared/providers';
import { tr } from '../i18n';
import { getS, setUi } from '../store';
import { toast } from '../ui';

/**
 * Starts the update and shows it in the install window. `running`: the sessions of the provider hold the program and must be
 * stopped first (the page says so); every other refusal is a toast. `versions`: what the window says it goes from and to.
 */
export async function startProviderUpdate(id: ProviderId, versions: { from?: string; to?: string } = {}): Promise<'started' | 'running' | 'failed'> {
  let result: InstallStartResult;
  try { result = await window.mc.providers.update(id); } catch { result = { ok: false, error: 'spawn' }; }
  if (result.ok) {
    const { sessionId, ptyId, command } = result;
    setUi({ install: { cli: id, locked: true, update: { sessionId, ptyId, command, ...versions } } });
    return 'started';
  }
  if (result.error === 'running') return 'running';
  toast({ tone: 'danger', text: result.error === 'busy' ? tr('Inna instalacja jest w toku. Poczekaj, aż się zakończy.') : tr('Nie udało się uruchomić aktualizacji.') });
  return 'failed';
}

/** What has to stop before the update. The sessions of other providers that run the same program count too: they go by the name of the program. */
export function runningWords(view: ProviderView): string {
  const name = view.programSessions === undefined ? view.displayName : providerProgram(view.id, getS().settings).name;
  return tr('Zatrzymaj działające sesje {name} ({count}), aby zaktualizować.', { count: view.programSessions ?? view.runningSessions, name });
}

const toastSkipped = (names: string[]) => toast({ tone: 'neutral', text: tr('Pominięto: {names} (działające sesje)', { names: names.join(', ') }) });

/** "Zaktualizuj wszystkie" for the rows of the page. Install events name a session only, so its provider is asked for once. */
export function useUpdateAll(views: readonly ProviderView[]): () => Promise<void> {
  /** The providers this page queued: id to name. An update with its own window reports there. */
  const queued = useRef(new Map<ProviderId, string>());

  // Its turn came and it could not start: nothing else reports it.
  useEffect(() => window.mc.on('providers:updateSkipped', ({ id, error }) => {
    const name = queued.current.get(id);
    if (!name) return;
    queued.current.delete(id);
    if (error === 'running') toastSkipped([name]);
    else toast({ tone: 'danger', text: tr('Nie udało się zaktualizować: {name}', { name }) });
  }), []);

  useEffect(() => {
    const sessions = new Map<string, Promise<ProviderId | undefined>>();
    return window.mc.on('install:state', (state) => {
      if (state.status === 'running') {
        const cli = window.mc.installCurrent().then((active) => (active?.sessionId === state.sessionId ? active.cli : undefined), () => undefined);
        sessions.set(state.sessionId, cli);
        return;
      }
      const session = sessions.get(state.sessionId);
      sessions.delete(state.sessionId);
      void session?.then((id) => {
        const name = id && queued.current.get(id);
        if (!name) return;
        queued.current.delete(id);
        if (state.status === 'failed') toast({ tone: 'danger', text: tr('Nie udało się zaktualizować: {name}', { name }) });
        else if (state.version) toast({ tone: 'ok', text: tr('Zaktualizowano {name} do {version}', { name, version: state.version }) });
      });
    });
  }, []);

  return useCallback(async () => {
    // Noted before the answer: an event of the queue may come first. Those that were not queued are forgotten again.
    const added = views.filter((view) => view.enabled && hasUpdate(view) && !queued.current.has(view.id));
    for (const view of added) queued.current.set(view.id, view.displayName);
    const keep = (ids: ProviderId[]) => { for (const { id } of added) if (!ids.includes(id)) queued.current.delete(id); };
    try {
      const { queued: ids, skipped } = await window.mc.providers.updateAll();
      keep(ids);
      if (skipped.length) toastSkipped(skipped.map((id) => views.find((view) => view.id === id)?.displayName ?? id));
    } catch {
      keep([]);
      toast({ tone: 'danger', text: tr('Nie udało się uruchomić aktualizacji.') });
    }
  }, [views]);
}
