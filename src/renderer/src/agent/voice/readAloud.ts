/** Reading one answer aloud. This build has no voice for it, so nothing offers it. */

/** Whether an answer can be read here. */
export const canReadAloud = (): boolean => false;

export function readAloud(_threadId: string, _itemId: string): void {}

export function stopReadAloud(): void {}

/** The answer that is read now. */
export const useReadAloud = (): { threadId: string; itemId: string } | null => null;
