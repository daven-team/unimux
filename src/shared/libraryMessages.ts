// The Library: snippets and notes in one panel with tags and pins.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const libraryMessages = {
  'Nowy prompt': ['New prompt', 'Neuer Prompt', 'Nuevo prompt', 'Nouveau prompt', 'Novo prompt'],
  'Otwórz czat agenta, aby wysłać do niego tekst.': [
    'Open an agent chat to send text to it.',
    'Öffne einen Agenten-Chat, um Text dorthin zu senden.',
    'Abre un chat de agente para enviarle texto.',
    'Ouvrez une discussion avec un agent pour lui envoyer du texte.',
    'Abra um chat de agente para enviar texto a ele.',
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
