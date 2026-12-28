/** The groups of agents (`ConductorChannel`) as this window knows them. In the main bundle: a member that asks lifts its group. */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ConductorChannel } from '../../../shared/conductor';

const useStored = create<{ channels: readonly ConductorChannel[] }>(() => ({ channels: [] }));

/** Counts reads and changes: the answer of a read that something overtook is old. */
let version = 0;

export function setChannels(change: (channels: readonly ConductorChannel[]) => readonly ConductorChannel[]): void {
  version++;
  useStored.setState(({ channels }) => ({ channels: change(channels) }));
}

export const listChannels = (): readonly ConductorChannel[] => useStored.getState().channels;

/** Reads them again. */
export async function readChannels(): Promise<void> {
  const mine = ++version;
  const channels = await window.mc.chat.channels.list();
  if (mine === version) useStored.setState({ channels });
}

/** Every channel; whoever shows channels reads them again, unless the user has no chats (`isWanted`). */
export function useAllChannels(isWanted = true): readonly ConductorChannel[] {
  useEffect(() => { if (isWanted) readChannels().catch(() => undefined); }, [isWanted]);
  return useStored((st) => st.channels);
}
