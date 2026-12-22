/** The text field of the composer on screen, for the approval cards: they must know whether the user is writing a message. */
let field: HTMLTextAreaElement | null = null;

/** The `ref` of the composer's text field. */
export function setComposerField(el: HTMLTextAreaElement | null): void {
  field = el;
}

export const composerField = (): HTMLTextAreaElement | null => field;
