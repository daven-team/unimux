// Settings, page "Zapytania SQL, które zawsze pytają": PostgreSQL functions whose call makes an agent's query ask first, on top
// of the built-in ones. The text is kept as typed while the field has the focus and saved, normalized, when it loses it.
import { useEffect, useRef, useState } from 'react';
import { SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { getS, update, useStore } from '../../store';
import { Field, Textarea } from '../../ui';
import { BUILT_IN_SQL_ASK_FUNCTIONS, parseSqlAskFunctions } from '../../../../shared/sqlAskFunctions';
import { updateSettings } from '../../../../shared/state';

const NONE: readonly string[] = [];

export function SqlAskPage() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.agentSqlAskFunctions) ?? NONE;
  const [draft, setDraft] = useState<string | null>(null);
  // What is typed and not saved yet: another section, another page or a closed Settings saves it too.
  const pending = useRef<string | null>(null);
  const save = (text: string) => {
    const list = parseSqlAskFunctions(text);
    if (list.join('\n') !== (getS().settings.agentSqlAskFunctions ?? NONE).join('\n')) update((st) => updateSettings(st, { agentSqlAskFunctions: list }));
  };
  const commit = () => {
    if (pending.current !== null) save(pending.current);
    pending.current = null;
  };
  useEffect(() => commit, []);
  return <SettingsGroup>
    <Field label={tr('Funkcje PostgreSQL')} htmlFor="settings-agent-sql-ask" hint={tr('Jedna nazwa w wierszu. nazwa* obejmuje każdą, która tak się zaczyna.')}>
      <Textarea id="settings-agent-sql-ask" className="agent-sql-ask-input" rows={8} spellCheck={false} placeholder={'audit_log\nnotify_*'} value={draft ?? saved.join('\n')}
        onChange={(text) => { pending.current = text; setDraft(text); }} onBlur={() => { commit(); setDraft(null); }} />
    </Field>
    <div className="agent-sql-ask-builtin">
      <div className="setting-hint">{tr('Te pytają zawsze:')}</div>
      <code>{BUILT_IN_SQL_ASK_FUNCTIONS.join(', ')}</code>
    </div>
  </SettingsGroup>;
}
