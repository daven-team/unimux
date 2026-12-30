/** What a new cell can start with, as the menu of the plus and the page of a project show it. */
import { lazy, Suspense } from 'react';
import { isTextOf, type MessageKey, type MessageParams } from '../../../shared/i18n';
import type { Profile } from '../../../shared/types';
import { profileName } from '../cliUi';
import { getS } from '../store';
import { Icon } from '../ui/Icon';
import { ProviderIcon } from './ProviderIcons';

const CellFace = lazy(() => import('./CellFace'));

/** The only shell is the terminal; which one it is (`hint`) matters less. Several go by their names. */
export function profileLabel(profile: Profile, tr: (key: MessageKey, params?: MessageParams) => string): { name: string; hint?: string } {
  const name = profileName(profile, tr);
  const isOnlyShell = profile.cli === 'shell' && getS().profiles.filter((p) => p.cli === 'shell').length === 1;
  return isOnlyShell && !isTextOf('Terminal', name) ? { name: tr('Terminal'), hint: name } : { name };
}

/** The bare mark of a CLI, a prompt for a shell. */
export function profileMark(profile: Profile, size = 16) {
  return profile.cli === 'shell' ? <Icon name="terminal" size={size > 16 ? 20 : 14} /> : <ProviderIcon provider={profile.cli} size={size} />;
}

/** The face of an own agent. */
export function agentFace(agentRef: string, size: number) {
  const icon = <Icon name="agent" size={14} />;
  return <Suspense fallback={icon}><CellFace agentRef={agentRef} size={size}>{icon}</CellFace></Suspense>;
}

/** The CLIs of the user, the one used last first. */
export function cliProfiles(): Profile[] {
  const { profiles, settings } = getS();
  const clis = profiles.filter((p) => p.cli !== 'shell');
  return [...clis.filter((p) => p.id === settings.lastProfileId), ...clis.filter((p) => p.id !== settings.lastProfileId)];
}
