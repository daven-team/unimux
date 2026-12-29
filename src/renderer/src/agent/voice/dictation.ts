/** Dictation into the field of a chat. `key`: the key of its composer, a thread or a draft. */

export function startDictation(_key: string): void {}

/** `write`: the text goes to the caret. `send`: the message goes out too. */
export async function finishDictation(_key: string, _how: 'write' | 'send'): Promise<void> {}

export function cancelDictation(_key: string): void {}
