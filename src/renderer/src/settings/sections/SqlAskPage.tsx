// Settings, page "Zapytania SQL, które zawsze pytają": PostgreSQL functions whose call makes an agent's query ask first, on top
// of the built-in ones. The text is kept as typed while the field has the focus and saved, normalized, when it loses it. With
// something in it that is no name it stays as typed, and the field says what does not count.
import { useEffect, useRef, useState } from 'react';
import { SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { getS, toast, update, useStore } from '../../store';
import { Field, Textarea } from '../../ui';
import { BUILT_IN_SQL_ASK_FUNCTIONS, readSqlAskFunctions } from '../../../../shared/sqlAskFunctions';
import { updateSettings } from '../../../../shared/state';

const NONE: readonly string[] = [];

export function SqlAskPage() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.agentSqlAskFunctions) ?? NONE;
  const [draft, setDraft] = useState<string | null>(null);
  // What is typed and not saved yet: another section, another page or a closed Settings saves it too.
  const pending = useRef<string | null>(null);
  const [refused, setRefused] = useState<readonly string[]>(NONE);
  const say = (names: readonly string[]) => tr('To nie są nazwy funkcji: {names}', { names: names.join(', ') });
  /** Saves the names and answers with what is none. */
  const commit = (): readonly string[] => {
    if (pending.current === null) return NONE;
    const { names, refused: wrong } = readSqlAskFunctions(pending.current);
    pending.current = null;
    if (names.join('\n') !== (getS().settings.agentSqlAskFunctions ?? NONE).join('\n')) update((st) => updateSettings(st, { agentSqlAskFunctions: names }));
    return wrong;
  };
  const leave = () => {
    if (pending.current === null) return;
    const wrong = commit();
    setRefused(wrong);
    if (wrong.length === 0) setDraft(null);
  };
  useEffect(() => () => {
    const wrong = commit();
    if (wrong.length > 0) toast(say(wrong), 'error');
  }, []);
  return <SettingsGroup>
    <Field label={tr('Funkcje PostgreSQL')} htmlFor="settings-agent-sql-ask" hint={tr('Jedna nazwa w wierszu. nazwa* obejmuje każdą, która tak się zaczyna.')} error={refused.length > 0 ? say(refused) : undefined}>
      <Textarea id="settings-agent-sql-ask" className="agent-sql-ask-input" rows={8} spellCheck={false} placeholder={'audit_log\nnotify_*'} value={draft ?? saved.join('\n')}
        onChange={(text) => { pending.current = text; setDraft(text); setRefused(NONE); }} onBlur={leave} />
    </Field>
    <div className="agent-sql-ask-builtin">
      <div className="setting-hint">{tr('Te pytają zawsze, także nazwy, które się tak zaczynają:')}</div>
      <code>{BUILT_IN_SQL_ASK_FUNCTIONS.join(', ')}</code>
    </div>
  </SettingsGroup>;
}
