// The trusted host keys in the right panel, with removal, from the same calls as Settings > SSH. A read-only list (an unreadable
// or a newer file) says so and keeps every entry.
import { useState } from 'react';
import { readOnlyStoreNote } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { RightHead } from '../../shell/RightHead';
import { Callout, EmptyState, IconButton, SearchField } from '../../ui';
import { keyName } from './keyType';
import { useKnownHosts } from './useKnownHosts';
import './ssh.css';
import './sshForms.css';

/** From here on a list is looked through rather than read. */
const SEARCH_FROM = 9;

export function KnownHostsDetail() {
  const { tr, language } = useI18n();
  const { known, status, readOnly, remove } = useKnownHosts();
  const [query, setQuery] = useState('');
  const note = readOnlyStoreNote('knownHosts', readOnly, status?.knownHostsFile);
  const wanted = query.trim().toLowerCase();
  const shown = (known ?? []).filter((k) => !wanted || k.display.toLowerCase().includes(wanted) || k.fingerprint.toLowerCase().includes(wanted));
  return (
    <div data-testid="ssh-known-hosts" className="ssh-known-hosts">
      <RightHead remark={known?.length || undefined} />
      {note && <div role="alert"><Callout tone="warning" testId="ssh-banner-warn">{tr(note, { file: status?.knownHostsFile ?? '' })}</Callout></div>}
      {(known?.length ?? 0) >= SEARCH_FROM && <SearchField testId="ssh-known-search" placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} value={query} onChange={setQuery} />}
      {known && !known.length && <EmptyState icon="shield" title={tr('Brak znanych hostów')} />}
      {!!known?.length && !shown.length && <p className="ssh-none">{tr('Nic nie pasuje')}</p>}
      {shown.length > 0 && (
        <ul className="ssh-known-list" aria-label={tr('Znane hosty')}>
          {shown.map((k) => (
            <li key={k.id} data-testid="ssh-known-row" className="ssh-known-row" data-known-id={k.id}>
              <span className="ssh-known-host" title={k.addedAt ? tr('Dodano {date}', { date: new Date(k.addedAt).toLocaleDateString(language) }) : undefined}>{k.display}</span>
              <span className="ssh-known-type">{keyName(k.keyType)}</span>
              <IconButton icon="trash" size="sm" disabled={readOnly} label={tr('Usuń {host}', { host: k.display })} onClick={() => remove(k.id)} />
              <code data-testid="ssh-fingerprint" className="ssh-fingerprint">{k.fingerprint}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
