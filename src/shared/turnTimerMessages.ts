// The turn timer of an agent cell (shared/turnTimer.ts): how long the current turn has been working, how long the last one took.
// Registered through statusMessages.ts. Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const turnTimerMessages = {
  '{n} s': ['{n} s', '{n} s', '{n} s', '{n} s', '{n} s'],
  '{h} godz. {m} min': ['{h} h {m} min', '{h} Std. {m} Min.', '{h} h {m} min', '{h} h {m} min', '{h} h {m} min'],
} as const;
