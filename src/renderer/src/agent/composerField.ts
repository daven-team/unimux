/** The text fields of the composers on screen, for the approval cards: they must know whether the user is writing a message. A
 *  chat stands beside the page of all threads, which has a field of its own: then there are two, and the last one speaks. */
const fields = new Map<string, HTMLTextAreaElement>();

/** The `ref` of the composer's text field; `key`: the one of its content. */
export function setComposerField(field: HTMLTextAreaElement | null, key = ''): void {
  fields.delete(key);
  if (field) fields.set(key, field);
}

export const composerField = (): HTMLTextAreaElement | null => [...fields.values()].at(-1) ?? null;

/** The same, but only while it is the field of this chat. */
export const composerFieldOf = (key: string): HTMLTextAreaElement | null => fields.get(key) ?? null;
