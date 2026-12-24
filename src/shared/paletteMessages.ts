// The rows of the command palette for pages, chat threads and new threads.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const paletteMessages = {
  'Strona': ['Page', 'Seite', 'Página', 'Page', 'Página'],
  'Wątek': ['Thread', 'Thread', 'Hilo', 'Fil', 'Tópico'],
  'Nowy wątek: {agent}': ['New thread: {agent}', 'Neuer Thread: {agent}', 'Nuevo hilo: {agent}', 'Nouveau fil : {agent}', 'Novo tópico: {agent}'],
  'W trybie Agent': ['In Agent mode', 'Im Agentenmodus', 'En el modo Agente', 'En mode Agent', 'No modo Agente'],
  'W trybie CLI': ['In CLI mode', 'Im CLI-Modus', 'En el modo CLI', 'En mode CLI', 'No modo CLI'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
