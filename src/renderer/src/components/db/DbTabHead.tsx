// The one head of a database tab: whose table it is and its name, whether it can only be read, and what the view adds. What is
// known about the connection waits behind "Informacje o połączeniu".
import { useState, type ReactNode } from 'react';
import type { DbConnection, DbSessionState } from '../../../../shared/db';
import { dbDefaultDatabase, dbEndpoint } from '../../../../shared/db';
import type { DbTabRef } from '../../../../shared/dbTabs';
import { useDbStore } from '../../db/dbClient';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Button, Dialog, Icon } from '../../ui';
import { Facts } from '../../ui/Facts';
import type { MenuItem } from '../../ui/types';
import { WorkHead, type WorkHeadProps } from '../../ui/WorkHead';
import { DbKindIcon } from './DbKindIcon';

/** This computer, or behind an SSH tunnel: nothing in between can read an unencrypted connection. */
const isOutOfReach = (c: DbConnection): boolean => !!c.ssh || c.kind === 'sqlite' || /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(c.host);

/** What stands between the connection and the thing: a database or a schema, where it is not the usual one. */
function between(ref: DbTabRef, connection: DbConnection | undefined): string[] {
  if (!connection || connection.kind === 'sqlite') return [];
  const usual = dbDefaultDatabase(connection);
  if (connection.kind === 'mysql') { const name = ref.kind === 'sql' ? ref.database : ref.schema; return name && name !== usual ? [name] : []; }
  return [...(ref.database !== usual ? [ref.database] : []), ...(ref.kind !== 'sql' && ref.schema !== 'public' ? [ref.schema] : [])];
}

export interface DbTabHeadProps extends Pick<WorkHeadProps, 'filter' | 'action'> {
  tab: DbTabRef;
  name: string;
  sessionId: string | null;
  /** Why the thing itself cannot be changed (a view, a table without a key). */
  readOnly?: string | null;
  state?: ReactNode;
  more: readonly MenuItem[];
  /** Said with the connection: when the rows were read. */
  readAt?: number;
  timeMs?: number | null;
}

export function DbTabHead({ tab, name, sessionId, readOnly, state, more, readAt, timeMs, ...rest }: DbTabHeadProps) {
  const { tr } = useI18n();
  const connection = useStore((st) => st.s.dbConnections.find((c) => c.id === tab.connectionId));
  const session = useDbStore((st) => (sessionId ? st.sessions[sessionId] : undefined));
  const [isInfoOpen, setInfoOpen] = useState(false);
  const isReadOnly = session ? session.readOnly : connection?.readOnly;
  const isPending = !!session && !!connection && session.readOnly !== connection.readOnly;
  // Set to read-only, but the session of before still writes.
  const isStillWriting = isPending && connection.readOnly && !readOnly;
  const why = isPending ? tr('Zmiana trybu tylko do odczytu zadziała po ponownym połączeniu') : isReadOnly ? tr('To połączenie jest tylko do odczytu') : readOnly;
  const isOpenToAll = session?.state === 'connected' && session.tls === false && !!connection && !isOutOfReach(connection);
  return (
    <>
      <WorkHead
        {...rest}
        testId="db-tab-head"
        mark={connection ? <DbKindIcon kind={connection.kind} flavor={connection.flavor} /> : 'database'}
        path={[connection?.name ?? tr('To połączenie zostało usunięte'), ...between(tab, connection), name]}
        state={state || isReadOnly || readOnly || isStillWriting || isOpenToAll ? <span className="db-head-state">
          {state}
          {(isReadOnly || readOnly) && <span data-testid="db-field-ro" title={why ?? undefined}><Icon name="lock" size={14} />{tr('Tylko odczyt')}</span>}
          {isStillWriting && <span data-testid="db-field-ro-pending" title={why ?? undefined}><Icon name="warning" size={14} className="is-warning" />{tr('Tylko odczyt po ponownym połączeniu')}</span>}
          {isOpenToAll && <span data-testid="db-field-tls"><Icon name="warning" size={14} className="is-warning" />{tr('Połączenie nieszyfrowane')}</span>}
        </span> : undefined}
        more={[...more, ...(connection ? [{ id: 'connection-info', label: tr('Informacje o połączeniu'), onSelect: () => setInfoOpen(true) }] : [])]}
        moreTestId="db-more"
      />
      {isInfoOpen && connection && <ConnectionInfo connection={connection} session={session} readAt={readAt} timeMs={timeMs} onClose={() => setInfoOpen(false)} />}
    </>
  );
}

export function ConnectionInfo({ connection, session, readAt, timeMs, onClose }: { connection: DbConnection; session: DbSessionState | undefined; readAt?: number; timeMs?: number | null; onClose: () => void }) {
  const { tr, language } = useI18n();
  const host = useStore((st) => st.s.sshHosts.find((h) => h.id === connection.ssh?.hostId)?.label);
  const encryption = session?.state !== 'connected' || session.tls === undefined ? undefined
    : !session.tls ? tr('Połączenie nieszyfrowane') : connection.tls === 'verify-full' ? tr('Połączenie szyfrowane (TLS)') : tr('TLS bez weryfikacji certyfikatu');
  const read = readAt && [new Intl.DateTimeFormat(language, { timeStyle: 'medium' }).format(readAt), timeMs != null && `${timeMs} ms`].filter(Boolean).join(' · ');
  return (
    <Dialog open onClose={onClose} title={tr('Informacje o połączeniu')} size="sm" testId="dialog-db-info" footer={<Button autoFocus onClick={onClose}>{tr('Zamknij')}</Button>}>
      <Facts items={[
        { label: tr('Nazwa'), value: connection.name },
        { label: tr('Wersja'), value: session?.serverVersion, testId: 'db-info-version' },
        { label: tr('Adres'), value: `${connection.user && connection.kind !== 'sqlite' ? `${connection.user}@` : ''}${dbEndpoint(connection)}` },
        { label: tr('Przez SSH'), value: host },
        { label: tr('Szyfrowanie'), value: encryption, testId: 'db-info-tls' },
        { label: tr('Ostatni odczyt'), value: read || undefined },
      ]} />
    </Dialog>
  );
}
