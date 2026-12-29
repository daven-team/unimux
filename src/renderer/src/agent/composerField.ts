/** The text field of the composer on screen, for the approval cards: they must know whether the user is writing a message. */
let mounted: { field: HTMLTextAreaElement; key: string } | null = null;

/** The `ref` of the composer's text field; `key`: the one of its content. */
export function setComposerField(field: HTMLTextAreaElement | null, key = ''): void {
  if (field) mounted = { field, key };
  // The field of another chat may be there before the one of this chat goes.
  else if (mounted?.key === key) mounted = null;
}

export const composerField = (): HTMLTextAreaElement | null => mounted?.field ?? null;

/** The same, but only while it is the field of this chat. */
export const composerFieldOf = (key: string): HTMLTextAreaElement | null => (mounted?.key === key ? mounted.field : null);
