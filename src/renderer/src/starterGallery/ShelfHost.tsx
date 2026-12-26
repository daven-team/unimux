/** Draws the open shelf of one kind in the place it was opened from. Its code and its long texts load with the first use. */
import { useEffect } from 'react';
import { LazyScreen } from '../components/LazyScreen';
import { closeShelf, useShownShelf, type ShelfKind } from './openGallery';

const LOADERS = {
  prompts: () => import('./PromptShelf'),
  workflows: () => import('./WorkflowShelf'),
};

export function ShelfHost({ kind }: { kind: ShelfKind }) {
  const isShown = useShownShelf() === kind;
  // A shelf left with its page does not wait there for the next visit.
  useEffect(() => () => closeShelf(kind), [kind]);
  return isShown ? <LazyScreen load={LOADERS[kind]} /> : null;
}
