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
  // The card (LB-2.2).
  'Edytuj prompt {name}': ['Edit prompt {name}', 'Prompt {name} bearbeiten', 'Editar el prompt {name}', 'Modifier le prompt {name}', 'Editar o prompt {name}'],
  'Prompt bez nazwy': ['Untitled prompt', 'Unbenannter Prompt', 'Prompt sin nombre', 'Prompt sans nom', 'Prompt sem nome'],
  'Pusty prompt': ['Empty prompt', 'Leerer Prompt', 'Prompt vacío', 'Prompt vide', 'Prompt vazio'],
  'Klik: wyślij do aktywnej komórki · Shift+klik: do wszystkich · przeciągnij na komórkę': [
    'Click: send to the active cell · Shift+click: to all cells · drag onto a cell',
    'Klick: an die aktive Zelle senden · Umschalt+Klick: an alle Zellen · auf eine Zelle ziehen',
    'Clic: enviar a la celda activa · Mayús+clic: a todas · arrastrar a una celda',
    'Clic : envoyer à la cellule active · Maj+clic : à toutes · glisser sur une cellule',
    'Clique: enviar para a célula ativa · Shift+clique: para todas · arrastar para uma célula',
  ],
  'Klik: otwórz · przeciągnij na komórkę, aby wkleić': [
    'Click: open · drag onto a cell to paste',
    'Klick: öffnen · auf eine Zelle ziehen zum Einfügen',
    'Clic: abrir · arrastra a una celda para pegar',
    'Clic : ouvrir · faites glisser sur une cellule pour coller',
    'Clique: abrir · arraste para uma célula para colar',
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
