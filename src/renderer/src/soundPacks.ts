// Finds packs of alert sounds on the disk (shared/soundPack.ts), through the calls that browse local folders.
import { ALERT_EVENTS, type AlertSettings } from '../../shared/alerts';
import { DDING_DONG_PACKS, PACK_MANIFEST, readSoundPack, type SoundPack } from '../../shared/soundPack';

/** The pack in a folder; null when there is none or it cannot be read. */
export async function loadSoundPack(folder: string): Promise<SoundPack | null> {
  try {
    const listing = await window.mc.localFs.list(folder);
    if (!listing.ok) return null;
    const { path, entries } = listing.value;
    const manifest = entries.find((entry) => entry.name === PACK_MANIFEST && entry.kind === 'file');
    const file = manifest && await window.mc.localFs.readFile(manifest.path);
    return file?.kind === 'text' ? readSoundPack(path, file.text, entries) : null;
  } catch {
    return null;
  }
}

/** The packs of dding-dong, by name; none on a computer without it. */
async function packsOfDdingDong(): Promise<string[]> {
  try {
    const { home } = await window.mc.localFs.roots();
    const listing = await window.mc.localFs.list(`${home}/${DDING_DONG_PACKS}`);
    return listing.ok ? listing.value.entries.filter((entry) => entry.kind === 'dir').map((entry) => entry.path) : [];
  } catch {
    return [];
  }
}

/** The packs to choose from: those of dding-dong, and those the sounds of `events` are from. */
export async function findSoundPacks(events: AlertSettings['events']): Promise<SoundPack[]> {
  const inUse = ALERT_EVENTS.flatMap((event) => {
    const { sound } = events[event];
    return sound.kind === 'file' ? [sound.path.replace(/[\\/][^\\/]*$/, '')] : [];
  });
  const folders = new Set([...await packsOfDdingDong(), ...inUse]);
  return (await Promise.all([...folders].map(loadSoundPack))).filter((pack) => pack !== null).sort((a, b) => a.name.localeCompare(b.name));
}
