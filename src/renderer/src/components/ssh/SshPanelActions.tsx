// The plus and the "..." in the head of the SSH panel. Apart from the panel, whose code comes only when it is opened.
import { useI18n } from '../../i18n';
import { openNewForm } from '../../shell/formStore';
import { openHostsAsGrid } from '../../ssh';
import { openSshDetail } from '../../sshDetails';
import { useStore } from '../../store';
import { groupHosts } from '../../../../shared/ssh';
import { IconButton, openMenuAt } from '../../ui';
import { MoreButton } from '../../ui/MoreButton';

export function SshPanelActions() {
  const { tr } = useI18n();
  const hosts = useStore((st) => st.s.sshHosts);
  const groups = groupHosts(hosts).filter((g) => g.name !== null);
  return (
    <>
      <MoreButton size="sm" testId="ssh-panel-more" items={[
        ...(groups.length ? [{ id: 'group-grid', label: tr('Otwórz grupę jako siatkę'), submenu: groups.map((g) => ({ id: `group:${g.name}`, label: g.name!, onSelect: () => void openHostsAsGrid(g.hosts.map((h) => h.id)) })) }] : []),
        { id: 'known-hosts', label: tr('Znane hosty'), onSelect: () => void openSshDetail({ kind: 'sshKnownHosts' }) },
      ]} />
      <IconButton icon="plus" size="sm" testId="ssh-add" label={tr('Dodaj')} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
        { id: 'new-host', label: tr('Nowy host'), onSelect: () => openNewForm('sshHost') },
        { id: 'new-key', label: tr('Nowy klucz'), onSelect: () => openNewForm('sshKey') },
        { id: 'new-identity', label: tr('Nowa tożsamość'), onSelect: () => openNewForm('sshIdentity') },
      ])} />
    </>
  );
}
