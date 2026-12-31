// A pack of alert sounds: a folder with a `manifest.json` that names a file per event, as the Claude Code plugin dding-dong has
// them. Pure: the window reads the folder (src/renderer/src/soundPacks.ts), and choosing a pack only sets own files.
import { ALERT_EVENTS, type AlertEventId, type AlertSettings } from './alerts';
import { isSoundFile, SOUND_MAX_BYTES } from './sound';

export const PACK_MANIFEST = 'manifest.json';
/** The folder of the packs of dding-dong, in the home folder. */
export const DDING_DONG_PACKS = '.config/dding-dong/packs';

/** The name of each event in the manifest. */
const PACK_EVENTS: Record<AlertEventId, string> = { done: 'task.complete', attention: 'input.required', error: 'task.error' };
const MAX_NAME_LENGTH = 60;

export interface SoundPack {
  folder: string;
  name: string;
  /** The path of the file per event; a pack need not have all. */
  sounds: Partial<Record<AlertEventId, string>>;
}

/** What a listing of the folder says of a file. */
export interface PackFile { name: string; path: string; kind: string; size: number }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parse(text: string): unknown {
  try { return JSON.parse(text.replace(/^\ufeff/, '')); } catch { return null; }
}

/** The pack in `folder`, from the text of its manifest and the files beside it; null when it has no sound unimux could play for an agent. */
export function readSoundPack(folder: string, manifest: string, files: readonly PackFile[]): SoundPack | null {
  const pack = parse(manifest);
  if (!isRecord(pack) || !isRecord(pack.events)) return null;
  const playable = new Map(files.filter((f) => f.kind === 'file' && f.size > 0 && f.size <= SOUND_MAX_BYTES && isSoundFile(f.name)).map((f) => [f.name.toLowerCase(), f.path]));
  const sounds: SoundPack['sounds'] = {};
  for (const event of ALERT_EVENTS) {
    const entry = pack.events[PACK_EVENTS[event]];
    const names: unknown[] = isRecord(entry) ? (Array.isArray(entry.files) ? entry.files : []) : [entry];
    const path = names.map((name) => (typeof name === 'string' ? playable.get(name.toLowerCase()) : undefined)).find((found) => found !== undefined);
    if (path !== undefined) sounds[event] = path;
  }
  if (Object.keys(sounds).length === 0) return null;
  const name = [pack.displayName, pack.name].find((n): n is string => typeof n === 'string' && n.trim() !== '') ?? folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  return { folder, name: name.trim().slice(0, MAX_NAME_LENGTH), sounds };
}

/** Whether every sound of the pack is the one its event has. */
export const isPackChosen = (pack: SoundPack, events: AlertSettings['events']): boolean =>
  ALERT_EVENTS.every((event) => {
    const { sound } = events[event];
    return pack.sounds[event] === undefined || (sound.kind === 'file' && sound.path === pack.sounds[event]);
  });

/** The events with the sounds of the pack; one it has no sound for stays as it is. */
export function withSoundPack(events: AlertSettings['events'], pack: SoundPack): AlertSettings['events'] {
  const next = { ...events };
  for (const event of ALERT_EVENTS) {
    const path = pack.sounds[event];
    if (path !== undefined) next[event] = { ...next[event], sound: { kind: 'file', path } };
  }
  return next;
}
