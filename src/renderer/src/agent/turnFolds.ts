/** Which turns show their steps: the setting, and what was opened or closed by hand, which lives as long as the window. */
import { useMemo } from 'react';
import { create } from 'zustand';
import { turnStepsOf } from '../../../shared/chat';
import { useStore } from '../store';
import { isUnfolded, type Folding, type FoldState } from './threadModel';

const useChosen = create<{ byTurn: ReadonlyMap<string, FoldState> }>(() => ({ byTurn: new Map() }));

/** `folding` with the steps of `turns` kept in the list. */
export function withKept(folding: Folding, turns: readonly string[]): Folding {
  return { ...folding, chosen: new Map([...folding.chosen, ...turns.map((turnId) => [turnId, 'kept'] as const)]) };
}

export function keepUnfolded(turns: readonly string[]): void {
  useChosen.setState(({ byTurn }) => ({ byTurn: new Map([...byTurn, ...turns.map((turnId) => [turnId, 'kept'] as const)]) }));
}

export function setTurnOpen(turnId: string, isOpen: boolean): void {
  useChosen.setState(({ byTurn }) => ({ byTurn: new Map([...byTurn, [turnId, isOpen ? 'open' : 'folded']]) }));
}

/** Whether the steps of a finished turn are in the list now. */
export const isTurnOpen = (turnId: string): boolean =>
  isUnfolded({ isOpenByDefault: turnStepsOf(useStore.getState().s.settings) === 'open', chosen: useChosen.getState().byTurn }, turnId);

/** The same object while nothing changed: the rows are kept by it. */
export function useFolding(): Folding {
  const chosen = useChosen((st) => st.byTurn);
  const isOpenByDefault = useStore((st) => turnStepsOf(st.s.settings) === 'open');
  return useMemo(() => ({ isOpenByDefault, chosen }), [isOpenByDefault, chosen]);
}
