// The small square in front of a host, a key and an identity; a host with a colour of its own has its mark in it.
import { Icon, type IconName } from '../../ui';
import './hostIcon.css';

export function HostIcon({ host, icon = 'server' }: { host?: { color?: string }; icon?: IconName }) {
  const color = host?.color;
  return <span className="ssh-host-icon" data-user-color={color ? '' : undefined} style={color ? { color: `color-mix(in srgb, ${color} var(--ink-share), var(--text-primary))` } : undefined}><Icon name={icon} size={16} /></span>;
}
