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
  // The editor and the item menu (LB-2.3).
  'Zmień na notatkę': ['Change to note', 'In Notiz umwandeln', 'Cambiar a nota', 'Changer en note', 'Mudar para nota'],
  'Zmień na prompt': ['Change to prompt', 'In Prompt umwandeln', 'Cambiar a prompt', 'Changer en prompt', 'Mudar para prompt'],
  'Wyślij do komórki': ['Send to cell', 'An Zelle senden', 'Enviar a la celda', 'Envoyer à la cellule', 'Enviar para a célula'],
  'Wyślij do wszystkich komórek': ['Send to all cells', 'An alle Zellen senden', 'Enviar a todas las celdas', 'Envoyer à toutes les cellules', 'Enviar para todas as células'],
  'Wyślij do czatu': ['Send to chat', 'An den Chat senden', 'Enviar al chat', 'Envoyer à la discussion', 'Enviar para o chat'],
  'Wyślij od razu': ['Send right away', 'Sofort senden', 'Enviar de inmediato', 'Envoyer tout de suite', 'Enviar de imediato'],
  'Zmienne': ['Variables', 'Variablen', 'Variables', 'Variables', 'Variáveis'],
  'Po wypełnieniu': ['Filled in', 'Ausgefüllt', 'Rellenado', 'Une fois rempli', 'Preenchido'],
  'Tagi oddzielone przecinkami': ['Tags separated by commas', 'Tags durch Kommas getrennt', 'Etiquetas separadas por comas', 'Tags séparés par des virgules', 'Tags separadas por vírgulas'],
  'Pokaż w bibliotece': ['Show in the library', 'In der Bibliothek zeigen', 'Mostrar en la biblioteca', 'Afficher dans la bibliothèque', 'Mostrar na biblioteca'],
  'Wróć do biblioteki': ['Back to the library', 'Zurück zur Bibliothek', 'Volver a la biblioteca', 'Retour à la bibliothèque', 'Voltar à biblioteca'],
  'Usunąć „{name}”?': ['Delete "{name}"?', '„{name}“ löschen?', '¿Eliminar «{name}»?', 'Supprimer « {name} » ?', 'Eliminar «{name}»?'],
  'Limit notatek to {count}. Usuń jakąś notatkę, aby zamienić ten prompt.': [
    'Notes are limited to {count}. Delete a note to change this prompt.',
    'Es sind höchstens {count} Notizen möglich. Lösche eine Notiz, um diesen Prompt umzuwandeln.',
    'El límite de notas es {count}. Elimina una nota para cambiar este prompt.',
    'Les notes sont limitées à {count}. Supprimez une note pour changer ce prompt.',
    'O limite de notas é {count}. Elimine uma nota para mudar este prompt.',
  ],
  'Shift+klik: do wszystkich komórek': ['Shift+click: to all cells', 'Umschalt+Klick: an alle Zellen', 'Mayús+clic: a todas las celdas', 'Maj+clic : à toutes les cellules', 'Shift+clique: para todas as células'],
  // The panel (LB-2.4).
  // Plan 03 (wt/w2a-shellnav) owns this key in shellMessages.ts with the same translations; whichever branch reaches
  // release-1.3.0 second drops it here (test/messages-unique.test.ts fails while both tables have it).
  'Biblioteka': ['Library', 'Bibliothek', 'Biblioteca', 'Bibliothèque', 'Biblioteca'],
  'Panel biblioteki': ['Library panel', 'Bibliotheksbereich', 'Panel de la biblioteca', 'Panneau de la bibliothèque', 'Painel da biblioteca'],
  'Szukaj w bibliotece': ['Search the library', 'Bibliothek durchsuchen', 'Buscar en la biblioteca', 'Rechercher dans la bibliothèque', 'Pesquisar na biblioteca'],
  'Szukaj, #tag albo typ:prompt': ['Search, #tag or type:prompt', 'Suchen, #tag oder type:prompt', 'Buscar, #tag o type:prompt', 'Rechercher, #tag ou type:prompt', 'Pesquisar, #tag ou type:prompt'],
  'Wszystko': ['All', 'Alle', 'Todo', 'Tout', 'Tudo'],
  'Prompty': ['Prompts', 'Prompts', 'Prompts', 'Prompts', 'Prompts'],
  'Ten projekt': ['This project', 'Dieses Projekt', 'Este proyecto', 'Ce projet', 'Este projeto'],
  'Nowy prompt tylko w tym projekcie': ['New prompt in this project only', 'Neuer Prompt nur in diesem Projekt', 'Nuevo prompt solo en este proyecto', 'Nouveau prompt dans ce projet uniquement', 'Novo prompt apenas neste projeto'],
  'Biblioteka jest pusta': ['The library is empty', 'Die Bibliothek ist leer', 'La biblioteca está vacía', 'La bibliothèque est vide', 'A biblioteca está vazia'],
  'Notatki i prompty, zawsze pod ręką, obok terminali.': [
    'Notes and prompts, always at hand next to your terminals.',
    'Notizen und Prompts, immer griffbereit neben deinen Terminals.',
    'Notas y prompts, siempre a mano junto a tus terminales.',
    'Notes et prompts, toujours à portée de main à côté de vos terminaux.',
    'Notas e prompts, sempre à mão ao lado dos seus terminais.',
  ],
  'Nic nie pasuje do filtrów.': ['Nothing matches the filters.', 'Nichts passt zu den Filtern.', 'Nada coincide con los filtros.', 'Rien ne correspond aux filtres.', 'Nada corresponde aos filtros.'],
  'Pokaż / ukryj bibliotekę': ['Show / hide the library', 'Bibliothek ein- / ausblenden', 'Mostrar / ocultar la biblioteca', 'Afficher / masquer la bibliothèque', 'Mostrar / ocultar a biblioteca'],
  'Ukryj bibliotekę': ['Hide the library', 'Bibliothek ausblenden', 'Ocultar la biblioteca', 'Masquer la bibliothèque', 'Ocultar a biblioteca'],
  'Z tagiem #{tag}: {count}': ['Tagged #{tag}: {count}', 'Mit #{tag}: {count}', 'Con #{tag}: {count}', 'Avec #{tag} : {count}', 'Com #{tag}: {count}'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
