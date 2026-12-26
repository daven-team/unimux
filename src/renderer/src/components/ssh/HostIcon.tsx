// The small square in front of a host, a key and an identity, in the colour of the host when it has one.
import { Icon, type IconName } from '../../ui';
import './hostIcon.css';

export function HostIcon({ host, icon = 'server' }: { host?: { color?: string }; icon?: IconName }) {
  const color = host?.color;
  return <span className={`ssh-host-icon${color ? '' : ' uncolored'}`} data-user-color={color ? '' : undefined} style={color ? { background: color } : undefined}><Icon name={icon} size={16} /></span>;
}
