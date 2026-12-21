// Settings, section "Agenci": the agent profiles, the unimux MCP app tools and the AI team coordinator. Moved from
// SettingsPage (1.3.0 settings registry); the row ids are declared in settings/registry.ts.
import { useEffect, useRef, useState } from 'react';
import { Select } from '../../components/Select';
import { SettingRow, SettingsGroup, SettingsRowSection } from '../../components/SettingRow';
import { ColorPicker } from '../../components/ColorPicker';
import { ProfileOptions } from '../../components/ProfileOptions';
import { IX } from '../../components/icons';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { updateSettings, upsertProfile, removeProfile, uid } from '../../../../shared/state';
import type { CliKind } from '../../../../shared/types';
import { profileCliChoices, shownProfileName } from '../../../../shared/profiles';
import { providerDisplayName, type ProviderNameSource } from '../../../../shared/providers';
import { featureOn } from '../../features';
import { delegationOf, MAX_AGENTS_MAX, MAX_AGENTS_MIN, normalizeDelegation, normalizeMaxAgents } from '../../../../shared/delegation';
import { BUILT_IN_SQL_ASK_FUNCTIONS, parseSqlAskFunctions } from '../../../../shared/sqlAskFunctions';

/**
 * 1.2.8: PostgreSQL functions whose call makes an agent's unimux MCP query ask first, on top of the built-in ones (listed
 * read-only under the hint). The text is kept as typed while the field has focus and saved, normalized, when it loses it.
 */
function SqlAskFunctionsRow({ value, disabled, onChange }: { value: string[]; disabled: boolean; onChange: (list: string[]) => void }) {
  const { tr } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  // What is typed and not saved yet, and the latest save: a section switch or a closed Settings page saves it too.
  const pending = useRef<string | null>(null);
  const save = useRef(onChange);
  useEffect(() => { save.current = onChange; }, [onChange]);
  useEffect(() => () => { if (pending.current !== null) save.current(parseSqlAskFunctions(pending.current)); }, []);
  const edit = (text: string) => { pending.current = text; setDraft(text); };
  const commit = () => {
    if (draft === null) return;
    const list = parseSqlAskFunctions(draft);
    pending.current = null;
    setDraft(null);
    if (list.join('\n') !== value.join('\n')) onChange(list);
  };
  return <SettingRow rowId="agent-sql-ask" title={tr('Funkcje PostgreSQL, które zawsze pytają o zgodę')} htmlFor="settings-agent-sql-ask" hint={<>
    {tr('Zapytanie agenta, które wywołuje taką funkcję, czeka na Twoją zgodę. Jedna nazwa w wierszu albo po przecinku; nazwa* obejmuje każdą funkcję zaczynającą się od nazwa. Podawaj nazwy bez schematu (http_get, nie net.http_get).')}
    <div className="agent-sql-ask-builtin">{tr('Wbudowane, pytają zawsze (także funkcje, których nazwa zaczyna się od jednej z nich): {list}', { list: BUILT_IN_SQL_ASK_FUNCTIONS.join(', ') })}</div>
  </>}>
    <textarea id="settings-agent-sql-ask" className="textarea agent-sql-ask-input" rows={4} spellCheck={false} disabled={disabled}
      placeholder={'audit_log\nnotify_*'} value={draft ?? value.join('\n')}
      onChange={(e) => edit(e.target.value)} onBlur={commit} />
  </SettingRow>;
}

export function AgentsSection() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const profiles = useStore((st) => st.s.profiles);
  const setSetting = (patch: Partial<typeof settings>) => update((st) => updateSettings(st, patch));
  const delegation = delegationOf({ settings });
  return <>
    <SettingsRowSection rowId="profiles" className="settings-group settings-group-head">
      <h3 className="settings-group-title">{tr('Profile agentów')}</h3>
      <p className="settings-group-desc">{tr('Profil to gotowy sposób uruchamiania agenta: wybierasz polecenie (Claude, Codex lub zwykła powłoka), nazwę, kolor i opcje startowe. Każda nowa komórka z tym profilem startuje z tymi opcjami.')}</p>
    </SettingsRowSection>
    {profiles.map((p) => (
      <SettingsGroup key={p.id}>
        <div className="profile-card" role="group" aria-label={shownProfileName(p, settings.shell, tr) || tr('Nowy profil')}>
          <div className="profile-head">
            <ColorPicker value={p.color} label={`${tr('Kolor')}: ${shownProfileName(p, settings.shell, tr)}`} onChange={(color) => update((st) => upsertProfile(st, { ...p, color }))} />
            <input id={`settings-profile-name-${p.id}`} className="input profile-name" aria-label={tr('Nazwa')} value={shownProfileName(p, settings.shell, tr)} placeholder={tr('Nazwa')} onChange={(e) => update((st) => upsertProfile(st, { ...p, name: e.target.value }))} />
            <Select id={`settings-profile-cli-${p.id}`} className="select profile-cli" aria-label="CLI" value={p.cli} onChange={(e) => update((st) => upsertProfile(st, { ...p, cli: e.target.value as CliKind }))}>
              {profileCliChoices(p.cli, settings.providers, featureOn('providers')).map(({ cli, available }) => {
                const name = cli === 'shell' ? 'shell' : providerDisplayName(cli, settings as ProviderNameSource);
                return <option key={cli} value={cli}>{available ? name : tr('{name} (niedostępny)', { name })}</option>;
              })}
            </Select>
            <button className="btn ghost icon" aria-label={tr('Usuń profil')} title={tr("Usuń profil")} onClick={() => update((st) => removeProfile(st, p.id))}><IX /></button>
          </div>
          <ProfileOptions profile={p} onChange={(args) => update((st) => upsertProfile(st, { ...p, args }))} />
        </div>
      </SettingsGroup>
    ))}
    <div>
      <button className="btn" onClick={() => update((st) => upsertProfile(st, { id: uid(), name: tr("Nowy profil"), cli: 'claude', args: '', color: '#8b5cf6' }))}>{tr("+ Dodaj profil")}</button>
    </div>
    {/* 1.2.8: the unimux MCP app tools for every Claude and Codex cell (also without a role); applies at the agent's next start. */}
    <SettingsGroup title={tr('Agenci i unimux')}>
      <SettingRow rowId="agent-tools" title={tr('Narzędzia unimux dla agentów')} htmlFor="settings-agent-tools" hint={tr('Agenci Claude i Codex mogą zarządzać projektami, SSH, bazami, gitem, notatkami i snippetami. Zmiana działa po restarcie agenta.')}>
        <input id="settings-agent-tools" className="setting-switch" type="checkbox" role="switch" checked={settings.agentTools} onChange={(e) => setSetting({ agentTools: e.target.checked })} />
      </SettingRow>
      <SettingRow rowId="agent-tools-confirm" title={tr('Pytaj przed usuwaniem, pushem i zapisem na serwerach')} htmlFor="settings-agent-tools-confirm" hint={tr('Agent czeka, aż zezwolisz na to w unimux. Zapytania zmieniające bazę danych i dodanie klucza na serwerze pytają zawsze.')}>
        <input id="settings-agent-tools-confirm" className="setting-switch" type="checkbox" role="switch" checked={settings.agentToolsConfirm} disabled={!settings.agentTools} onChange={(e) => setSetting({ agentToolsConfirm: e.target.checked })} />
      </SettingRow>
      <SqlAskFunctionsRow value={settings.agentSqlAskFunctions ?? []} disabled={!settings.agentTools} onChange={(agentSqlAskFunctions) => setSetting({ agentSqlAskFunctions })} />
    </SettingsGroup>
    {/* 1.1.4: how a coordinator delegates (shared/delegation.ts); applies at the coordinator's next start. */}
    <SettingsGroup title={tr('Zespół AI: koordynator')}>
      <SettingRow rowId="delegation-mode" title={tr('Kiedy koordynator tworzy agentów')} htmlFor="settings-delegation-mode" hint={tr(delegation.mode === 'auto'
        ? 'Gdy zadanie jest duże i dzieli się na niezależne części, koordynator sam tworzy zespół albo zleca części istniejącym wykonawcom. Małe zadania robi sam i zawsze mówi, co zlecił. Działa od następnego uruchomienia koordynatora.'
        : 'Koordynator tworzy agentów tylko wtedy, gdy o to poprosisz. Działa od następnego uruchomienia koordynatora.')}>
        <Select id="settings-delegation-mode" className="select" value={delegation.mode}
          onChange={(e) => setSetting({ delegation: normalizeDelegation({ ...delegation, mode: e.target.value }) })}>
          <option value="auto">{tr('Sam, gdy się opłaca')}</option>
          <option value="ask">{tr('Tylko na prośbę')}</option>
        </Select>
      </SettingRow>
      <SettingRow rowId="delegation-max" title={tr('Najwięcej agentów naraz')} htmlFor="settings-delegation-max" hint={tr('Ilu agentów koordynator może używać jednocześnie ({min}-{max}). Więcej agentów to szybsza praca i większe zużycie limitów.', { min: MAX_AGENTS_MIN, max: MAX_AGENTS_MAX })}>
        <input id="settings-delegation-max" className="input" type="number" min={MAX_AGENTS_MIN} max={MAX_AGENTS_MAX} value={delegation.maxAgents} style={{ width: 72 }}
          onChange={(e) => setSetting({ delegation: { ...delegation, maxAgents: normalizeMaxAgents(e.target.value) } })} />
      </SettingRow>
    </SettingsGroup>
  </>;
}
