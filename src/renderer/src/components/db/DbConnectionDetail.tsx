// A saved database connection in the right panel: its form, and in "..." what else can be done with it.
import type { DbConnectionInput, DbPasswordChange } from '../../../../shared/db';
import { dbEndpoint, dbKindLabel } from '../../../../shared/db';
import { changeOpenConnection, finishOpenConnection, useConnectionForms } from '../../db/connections';
import { useDbStore } from '../../db/dbClient';
import { offerReconnect } from '../../db/tabs';
import { useI18n } from '../../i18n';
import { RightHead } from '../../shell/RightHead';
import { toast, useStore } from '../../store';
import { useEffect } from 'react';
import { DbConnectionForm } from './DbConnectionForm';
import { deleteConnection } from './deleteConnection';

export default function DbConnectionDetail() {
  const { tr } = useI18n();
  const open = useConnectionForms((st) => st.open);
  const connection = useStore((st) => st.s.dbConnections.find((c) => c.id === open?.id));
  const isPasswordSaved = useDbStore((st) => !!open && !open.clearPassword && !!st.vault?.saved.includes(open.id));
  // Deleted, here or in another window: nothing is left to save.
  useEffect(() => { if (open && !connection) finishOpenConnection(); }, [open, connection]);
  if (!open || !connection) return null;
  const save = async (value: DbConnectionInput, password: DbPasswordChange): Promise<void> => {
    const r = await window.mc.db.saveConnection({ ...value, id: connection.id }, password);
    if (!r.ok) { toast(tr(r.error === 'readOnly' ? 'Magazyn haseł baz danych jest tylko do odczytu' : 'Nie udało się zapisać zmian'), 'error'); return; }
    finishOpenConnection();
    void offerReconnect(connection, value);
  };
  return (
    <>
      <RightHead remark={dbKindLabel(connection)} more={[
        { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => void window.mc.db.duplicateConnection(connection.id) },
        { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(dbEndpoint(connection)) },
        ...(isPasswordSaved ? [{ id: 'clear-password', label: tr('Usuń zapisane hasło'), onSelect: () => changeOpenConnection({ clearPassword: true, password: '' }) }] : []),
        { separator: true },
        { id: 'remove', label: tr('Usuń połączenie'), danger: true, onSelect: () => void deleteConnection(connection) },
      ]} />
      <DbConnectionForm key={connection.id} connection={connection} edit={open} onChange={changeOpenConnection} submitLabel={tr('Zapisz')} onSubmit={save} />
    </>
  );
}
