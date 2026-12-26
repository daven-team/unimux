// The DDL of an object.
import { useEffect } from 'react';
import { connectionOf, loadDdl, openSqlTab, useDbTabs, type DdlTabState } from '../../db/tabs';
import type { FileDocument } from '../../files';
import { useI18n } from '../../i18n';
import { Skeleton } from '../../ui';
import { Problem } from '../../ui/Problem';
import type { DbTabRef } from '../../../../shared/dbTabs';
import { DbTabHead } from './DbTabHead';
import { SqlEditor } from './SqlEditor';

export function DbDdlView({ doc, tab }: { doc: FileDocument; tab: Extract<DbTabRef, { kind: 'ddl' }> }) {
  const { tr } = useI18n();
  const { id } = doc;
  const st = useDbTabs((s) => s[id] as DdlTabState | undefined);
  useEffect(() => { if (!st) void loadDdl(id); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const canOpen = !!st?.text && !!connectionOf(tab);
  return (
    <section data-testid={`db-tab-${id}`} data-kind="ddl" className="db-tab" aria-label={doc.name}
      onKeyDown={(e) => { if (e.key === 'F5') { e.preventDefault(); void loadDdl(id); } }}>
      <DbTabHead tab={tab} name={doc.name} sessionId={null} state="DDL"
        action={canOpen ? { id: 'open-sql', label: tr('Otwórz w edytorze SQL'), icon: 'edit', onClick: () => openSqlTab(tab.connectionId, tab.database, st.text) } : undefined}
        more={[
          { id: 'copy', label: tr('Kopiuj'), disabled: !st?.text, onSelect: () => window.mc.clipboardWrite(st?.text ?? '') },
          { id: 'refresh', label: tr('Odśwież'), shortcut: 'F5', onSelect: () => void loadDdl(id) },
        ]} />
      {st?.error && <Problem className="db-problem" action={{ label: tr('Spróbuj ponownie'), onClick: () => void loadDdl(id) }}>{st.error}</Problem>}
      <div className="db-tab-body">{st?.text ? <SqlEditor text={st.text} readOnly label={doc.name} /> : !st?.error && <Skeleton className="db-ddl-wait" lines={6} />}</div>
    </section>
  );
}
