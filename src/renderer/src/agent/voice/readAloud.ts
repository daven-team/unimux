/** Reading one answer aloud. This build has no voice for it, so nothing offers it. */

/** Whether an answer can be read here. */
export const canReadAloud = (): boolean => false;

export async function readAloud(_threadId: string, _itemId: string): Promise<void> {}

export async function stopReadAloud(): Promise<void> {}

/** The answer that is read now, outside React. */
export const readingNow = (): { threadId: string; itemId: string } | null => null;

/** The answer that is read now. */
export const useReadAloud = (): { threadId: string; itemId: string } | null => null;
