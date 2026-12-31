// "Skróty klawiszowe" in Settings: every shortcut of the app (registry: shared/shortcuts.ts) with its current keys, recording of a
// new combination, reset, disable, and the warnings for combinations another action already uses or that cannot be used at all.
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { askChoice, update, useStore } from '../store';
import { updateSettings } from '../../../shared/state';
import {
  backspaceDisables, checkAssignment, comboParts, defaultCombo, eventToCombo, GROUP_LABEL, MODE_SHORTCUT, resolveShortcuts, setOverride, SHORTCUT_DEFS, SHORTCUT_GROUPS, shortcutSettings, swapShortcut,
  type Combo, type Overrides, type ShortcutCheck, type ShortcutDef, type ShortcutResolution,
} from '../../../shared/shortcuts';
import type { MessageKey } from '../../../shared/i18n';
import { setShortcutRecording } from '../shortcuts';
import { featureFlags, useFeatureFlags } from '../features';
import { Badge, Button, Callout, Icon, IconButton, Kbd, SearchField } from '../ui';
import { cx } from '../ui/cx';
import { SettingsCard, SettingsSectionContext, settingsRowAttrs } from './SettingRow';
import './shortcuts.css';

const platform = () => window.mc.platform;
const editOverrides = (fn: (current: Overrides) => Overrides) => update((st) => updateSettings(st, shortcutSettings(fn(st.settings.shortcuts ?? {}))));

/** The keys of a combo as Kbd takes them ("Ctrl+Shift+A", in the names of this platform). */
const comboText = (combo: Combo) => comboParts(combo, platform()).join('+');

type Pending = { combo: Combo; check: Extract<ShortcutCheck, { kind: 'conflict' }> };

interface RecorderProps {
  def: ShortcutDef;
  resolution: ShortcutResolution;
  onCommit: (combo: Combo | null, swap?: readonly ShortcutDef[]) => void;
  onCancel: () => void;
}

/** Captures the next key combination. While it is open the app's own shortcuts are off and every key press is swallowed. */
function Recorder({ def, resolution, onCommit, onCancel }: RecorderProps) {
  const { tr } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const swapButton = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState('');
  const [warning, setWarning] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Pending | null>(null);
  const settled = useRef(false);
  const latest = useRef<{ resolution: ShortcutResolution; conflict: Pending | null; onCommit: RecorderProps['onCommit']; onCancel: () => void }>({ resolution, onCommit, onCancel, conflict });
  latest.current = {
    resolution, conflict,
    onCommit: (combo, swap) => { if (!settled.current) { settled.current = true; onCommit(combo, swap); } },
    onCancel: () => { if (!settled.current) { settled.current = true; onCancel(); } },
  };

  useEffect(() => {
    setShortcutRecording(true);
    box.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const { resolution: current, onCommit: commit, onCancel: cancel, conflict: pending } = latest.current;
      const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (pending) {
        // The conflict question owns the keyboard: Esc cancels, Tab stays between its two buttons, the rest is the buttons' own.
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
        else if (event.key === 'Tab') {
          const buttons = Array.from(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
          if (!buttons.length) return;
          event.preventDefault();
          event.stopPropagation();
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (bare && event.key === 'Escape') { cancel(); return; }
      if (bare && event.key === 'Backspace' && backspaceDisables(def)) { commit(null); return; }
      const combo = eventToCombo(event);
      if (!combo) {
        // Only modifiers so far: show what is held.
        setHeld(['Control', 'Alt', 'Shift', 'Meta'].filter((name) => event.getModifierState(name)).map((name) => name === 'Control' ? 'Ctrl' : name === 'Meta' ? (platform() === 'darwin' ? 'Cmd' : 'Win') : name === 'Alt' && platform() === 'darwin' ? 'Option' : name).join('+'));
        return;
      }
      setHeld('');
      // A fixed key of a switch that is off is taken by nothing the user could find; it gives way (resolveShortcuts).
      const flags = featureFlags();
      const check = checkAssignment(def.id, combo, current, platform(), SHORTCUT_DEFS.filter((d) => d.rebindable || !d.feature || flags[d.feature]));
      if (check.ok) { commit(combo); return; }
      if (check.kind === 'reserved') { setWarning(tr('Nie można użyć tego skrótu: {reason}', { reason: tr(check.reason) })); return; }
      if (check.kind === 'conflict') { setWarning(null); setConflict({ combo, check }); return; }
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); setShortcutRecording(false); };
  }, [def.id]);
  useEffect(() => { if (conflict) swapButton.current?.focus(); }, [conflict]);

  const names = conflict ? conflict.check.with.map((other) => tr(other.label)).join(', ') : '';
  return (
    <div className="shortcut-recorder" ref={box} tabIndex={-1} role="group" aria-label={tr('Nagrywanie skrótu: {name}', { name: tr(def.label) })}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) latest.current.onCancel(); }}>
      {!conflict && <>
        <div className="shortcut-prompt">{backspaceDisables(def) ? tr('Naciśnij nowy skrót… Esc anuluje, Backspace wyłącza') : tr('Naciśnij nowy skrót… Esc anuluje, przycisk „Wyłącz” wyłącza skrót')}</div>
        {held && <div className="shortcut-held" aria-hidden="true">{held}+…</div>}
        {warning && <div role="alert"><Callout tone="warning">{warning}</Callout></div>}
      </>}
      {conflict && <div className="shortcut-conflict">
        <div role="alert">
          <Callout tone="warning"><Kbd combo={comboText(conflict.combo)} /> {tr('Ten skrót jest już używany przez: {name}', { name: names })}</Callout>
        </div>
        <div className="shortcut-conflict-actions">
          {conflict.check.swappable
            ? <Button variant="primary" size="sm" ref={swapButton} onClick={() => latest.current.onCommit(conflict.combo, conflict.check.with)}>{tr('Zamień (przypisz tutaj i wyłącz tamten)')}</Button>
            : <span className="shortcut-note">{tr('Tego skrótu nie można odebrać. Wybierz inny.')}</span>}
          <Button size="sm" ref={conflict.check.swappable ? undefined : swapButton} onClick={() => latest.current.onCancel()}>{tr('Anuluj')}</Button>
        </div>
      </div>}
    </div>
  );
}

/** The key that works in every program is the only one another program can have. */
function useQuickKeyTaken(): boolean {
  const [isTaken, setIsTaken] = useState(false);
  useEffect(() => {
    if (!featureFlags().desk) return undefined;
    let isLate = false;
    const off = window.mc.on('desk:quickKey', (now) => { isLate = true; setIsTaken(now); });
    window.mc.desk.isQuickKeyTaken().then((now) => { if (!isLate) setIsTaken(now); }, () => undefined);
    return () => { isLate = true; off(); };
  }, []);
  return isTaken;
}

type Tr = ReturnType<typeof useI18n>['tr'];
const problemText = (problem: NonNullable<ShortcutResolution['problems'][string]>, names: (id: string) => string, tr: Tr): string => {
  switch (problem.kind) {
    case 'conflict': return tr('Zapisany skrót {keys} koliduje z akcją „{name}” i nie działa. Używany jest domyślny.', { keys: problem.stored, name: names(problem.with ?? '') });
    case 'reserved': return tr('Zapisany skrót {keys} nie może być użyty i nie działa: {reason} Używany jest domyślny.', { keys: problem.stored, reason: problem.reason ? tr(problem.reason) : '' });
    case 'fixed': return tr('Tego skrótu nie można zmieniać, zapisana wartość jest ignorowana.');
    default: return tr('Zapisany skrót jest nieprawidłowy i nie działa. Używany jest domyślny.');
  }
};

/**
 * The default key of the mode switch and the actions that hold it, while it cannot get it back: a key the user gave to another
 * action wins over it (resolveShortcuts), so "Domyślny" would leave the mode switch without a key, also when it has one of its
 * own now. Every other action takes its default back.
 */
function takenModeKey(def: ShortcutDef, resolution: ShortcutResolution): { combo: Combo; by: readonly ShortcutDef[] } | null {
  const combo = defaultCombo(def, platform());
  if (def.id !== MODE_SHORTCUT || !combo || resolution.source[def.id] === 'default') return null;
  const check = checkAssignment(def.id, combo, resolution, platform());
  return !check.ok && check.kind === 'conflict' ? { combo, by: check.with } : null;
}

export function ShortcutsSettings() {
  const { tr } = useI18n();
  const overrides = useStore((st) => st.s.settings.shortcuts);
  const features = useFeatureFlags();
  const isQuickKeyTaken = useQuickKeyTaken();
  // 1.3.0: each shortcut is a searchable settings row (`shortcuts.<id>`), as declared in settings/registry.ts.
  const section = useContext(SettingsSectionContext);
  const resolution = useMemo(() => resolveShortcuts(overrides, platform()), [overrides]);
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const labelOf = (id: string) => tr((SHORTCUT_DEFS.find((def) => def.id === id)?.label ?? id) as MessageKey);
  const keysOf = (def: ShortcutDef): string => {
    const combo = resolution.combos[def.id];
    return combo ? comboText(combo) : def.fixedText ? def.fixedText.replace(/\bMod\b/, platform() === 'darwin' ? 'Cmd' : 'Ctrl') : '';
  };

  const finish = (def: ShortcutDef, message: string) => {
    setRecording(null);
    setAnnounce(message);
    // The recorder is gone: the keyboard goes back to the row's button.
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-shortcut="${def.id}"] button`)?.focus());
  };
  const commit = (def: ShortcutDef, combo: Combo | null, swap: readonly ShortcutDef[] = []) => {
    editOverrides((current) => swap.length && combo ? swapShortcut(current, def.id, combo, swap, platform()) : setOverride(current, def.id, combo, platform()));
    finish(def, combo
      ? tr('Zapisano skrót: {name} - {keys}', { name: tr(def.label), keys: comboText(combo) })
      : tr('Wyłączono skrót: {name}', { name: tr(def.label) }));
  };
  const reset = (def: ShortcutDef) => {
    editOverrides((current) => setOverride(current, def.id, undefined, platform()));
    setAnnounce(tr('Przywrócono domyślny skrót: {name}', { name: tr(def.label) }));
  };
  const resetAll = async () => {
    const choice = await askChoice(tr('Przywrócić wszystkie skróty do domyślnych?'), tr('Wszystkie własne i wyłączone skróty zostaną usunięte, a akcje wrócą do domyślnych klawiszy.'),
      [{ label: tr('Przywróć domyślne'), value: 'yes', danger: true }]);
    if (choice !== 'yes') return;
    editOverrides(() => ({}));
    setAnnounce(tr('Przywrócono wszystkie domyślne skróty.'));
  };

  const needle = query.trim().toLowerCase();
  const visible = (def: ShortcutDef) => !needle || [tr(def.label), tr(GROUP_LABEL[def.group]), keysOf(def)].some((text) => text.toLowerCase().includes(needle));
  const changed = Object.keys(overrides ?? {}).length > 0;
  const groups = SHORTCUT_GROUPS.map((group) => ({ group, defs: SHORTCUT_DEFS.filter((def) => def.group === group && (!def.feature || features[def.feature]) && visible(def)) })).filter((entry) => entry.defs.length);

  return (
    <div className="shortcuts-settings">
      <div className="shortcuts-toolbar">
        <SearchField aria-label={tr('Szukaj skrótu')} placeholder={tr('Szukaj skrótu')} value={query} onChange={setQuery} testId="shortcuts-search" />
        <Button disabled={!changed} onClick={() => void resetAll()}>{tr('Przywróć wszystkie domyślne')}</Button>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      {!groups.length && <p className="settings-note">{tr('Nic nie znaleziono.')}</p>}
      {groups.map(({ group, defs }) => (
        <section key={group} className="settings-group" aria-label={tr(GROUP_LABEL[group])}>
          <h3 className="settings-group-title">{tr(GROUP_LABEL[group])}</h3>
          <SettingsCard>{defs.map((def) => {
            const source = resolution.source[def.id];
            const problem = resolution.problems[def.id];
            const active = recording === def.id;
            const taken = takenModeKey(def, resolution);
            const name = tr(def.label);
            return (
              <div key={def.id} className="shortcut-row" role="group" aria-label={name} data-shortcut={def.id} {...settingsRowAttrs(section, def.id)}>
                <div className="shortcut-name">
                  <span>{name}</span>
                  {problem && <span className="shortcut-problem" title={problemText(problem, labelOf, tr)}><Icon name="warning" size={14} /></span>}
                  {source === 'custom' && <Badge tone="accent">{tr('Własny')}</Badge>}
                  {source === 'disabled' && <Badge>{tr('Wyłączony')}</Badge>}
                </div>
                <div className={cx('shortcut-end', active && 'is-recording')}>
                  {def.rebindable && !active && <>
                    <Button variant="ghost" className="shortcut-optional" aria-label={`${tr('Domyślny')}: ${name}`} disabled={(source === 'default' && !problem) || taken !== null} onClick={() => reset(def)}>{tr('Domyślny')}</Button>
                    <IconButton icon="close" className="shortcut-optional shortcut-disable" label={`${tr('Wyłącz')}: ${name}`} disabled={source === 'disabled'} onClick={() => commit(def, null)} />
                  </>}
                  <div className="shortcut-keys">
                    {active
                      ? <Recorder def={def} resolution={resolution} onCommit={(next, swap) => commit(def, next, swap)} onCancel={() => finish(def, tr('Anulowano zmianę skrótu: {name}', { name }))} />
                      : keysOf(def) ? <Kbd combo={keysOf(def)} /> : <span className="shortcut-note">{tr('Brak skrótu')}</span>}
                  </div>
                  {def.rebindable && !active && <Button aria-label={`${tr('Zmień')}: ${name}`} onClick={() => setRecording(def.id)}>{tr('Zmień')}</Button>}
                </div>
                {problem && !active && <div className="shortcut-note"><Callout tone="warning">{problemText(problem, labelOf, tr)}</Callout></div>}
                {taken && !active && <div className="shortcut-note"><Kbd combo={comboText(taken.combo)} /> {tr('Ten skrót jest już używany przez: {name}', { name: taken.by.map((other) => tr(other.label)).join(', ') })}</div>}
                {def.scope === 'system' && isQuickKeyTaken && !active && <div className="shortcut-note" role="status"><Callout tone="warning">{tr('Tego skrótu używa już inny program. Wybierz inny.')}</Callout></div>}
                {!def.rebindable && def.reason && <div className="shortcut-note">{tr('Tego skrótu nie można zmienić.')} {tr(def.reason)}</div>}
              </div>
            );
          })}</SettingsCard>
        </section>
      ))}
    </div>
  );
}
