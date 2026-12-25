// The rows of a chat: what the agent said and did, and why it stopped.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatRowsMessages = {} satisfies Record<string, readonly [string, string, string, string, string]>;
