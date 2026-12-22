// Updates of the provider programs: "Aktualizuj" of one provider (in the install window) and "Aktualizuj wszystkie" (one after
// another, without a window; how each one ended comes as a toast).
import { useCallback, useEffect, useRef } from 'react';
import type { InstallStartResult } from '../../../shared/cliInstall';
import { hasUpdate, type ProviderId, type ProviderView } from '../../../shared/providers';
import { tr } from '../i18n';
import { setUi } from '../store';
import { toast } from '../ui';

/**
 * Starts the update and shows it in the install window. `running`: the sessions of the provider hold the program and must be
 * stopped first (the page says so); every other refusal is a toast.
 */
export async function startProviderUpdate(id: ProviderId): Promise<'started' | 'running' | 'failed'> {
  let result: InstallStartResult;
  try { result = await window.mc.providers.update(id); } catch { result = { ok: false, error: 'spawn' }; }
  if (result.ok) {
    const { sessionId, ptyId, command } = result;
    setUi({ install: { cli: id, locked: true, update: { sessionId, ptyId, command } } });
    return 'started';
  }
  if (result.error === 'running') return 'running';
  toast({ tone: 'danger', text: result.error === 'busy' ? tr('Inna instalacja jest w toku. Poczekaj, aż się zakończy.') : tr('Nie udało się uruchomić aktualizacji.') });
  return 'failed';
}

/** "Aktualizuj wszystkie" for the rows of the page. Install events name a session only, so its provider is asked for once. */
export function useUpdateAll(views: readonly ProviderView[]): () => Promise<void> {
  /** The providers this page queued: id to name. An update with its own window reports there. */
  const queued = useRef(new Map<ProviderId, string>());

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
    const outdated = views.filter((view) => view.enabled && hasUpdate(view));
    let ids: ProviderId[];
    try { ids = (await window.mc.providers.updateAll()).queued; } catch {
      toast({ tone: 'danger', text: tr('Nie udało się uruchomić aktualizacji.') });
      return;
    }
    for (const view of outdated) if (ids.includes(view.id)) queued.current.set(view.id, view.displayName);
    const skipped = outdated.filter((view) => !ids.includes(view.id) && view.runningSessions > 0);
    if (skipped.length) toast({ tone: 'warning', text: tr('Pominięto: {names} (działające sesje)', { names: skipped.map((view) => view.displayName).join(', ') }) });
  }, [views]);
}
