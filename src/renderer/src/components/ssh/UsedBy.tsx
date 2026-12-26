// The hosts or identities that use a key or an identity, each a way to it.
import { openSshDetail, type SshThingKind } from '../../sshDetails';
import { Button } from '../../ui';

export function UsedBy({ title, kind, things }: { title: string; kind: SshThingKind; things: ReadonlyArray<{ id: string; label: string }> }) {
  if (!things.length) return null;
  return (
    <div className="ui-field" role="group" aria-label={title}>
      <span className="ui-field__label" aria-hidden="true">{title}</span>
      <ul className="ssh-used-by">
        {things.map(({ id, label }) => <li key={id}><Button size="sm" icon={kind === 'sshHost' ? 'server' : 'identity'} onClick={() => void openSshDetail({ kind, id }, true)}>{label}</Button></li>)}
      </ul>
    </div>
  );
}
