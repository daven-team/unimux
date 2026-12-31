// Texts for resetting a terminal's input modes. Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const termMessages = {
  'Kopiuj zaznaczony tekst': ['Copy selected text', 'Markierten Text kopieren', 'Copiar el texto seleccionado', 'Copier le texte sélectionné', 'Copiar o texto selecionado'],
  'Tekst zaznaczony myszą w terminalu od razu trafia do schowka.': [
    'Text selected with the mouse in a terminal goes to the clipboard at once.',
    'Mit der Maus markierter Text im Terminal kommt sofort in die Zwischenablage.',
    'El texto seleccionado con el ratón en un terminal va al portapapeles al instante.',
    'Le texte sélectionné à la souris dans un terminal va aussitôt dans le presse-papiers.',
    'O texto selecionado com o rato num terminal vai logo para a área de transferência.',
  ],
  'Zresetuj terminal': ['Reset terminal', 'Terminal zurücksetzen', 'Restablecer terminal', 'Réinitialiser le terminal', 'Repor terminal'],
  'Komórka: zresetuj terminal (tryby myszy i klawiatury)': [
    'Cell: reset terminal (mouse and keyboard modes)',
    'Zelle: Terminal zurücksetzen (Maus- und Tastaturmodi)',
    'Celda: restablecer terminal (modos de ratón y teclado)',
    'Cellule : réinitialiser le terminal (modes souris et clavier)',
    'Célula: repor terminal (modos de rato e teclado)',
  ],
  'Terminal zresetowany - historia została zachowana.': [
    'Terminal reset - the history was kept.',
    'Terminal zurückgesetzt - der Verlauf bleibt erhalten.',
    'Terminal restablecido - se conservó el historial.',
    'Terminal réinitialisé - l’historique est conservé.',
    'Terminal reposto - o histórico foi mantido.',
  ],
  'Terminal wysyłał zdarzenia myszy do powłoki - zresetowano tryb': [
    'The terminal was sending mouse events to the shell - the mode was reset',
    'Das Terminal hat Mausereignisse an die Shell gesendet - der Modus wurde zurückgesetzt',
    'El terminal enviaba eventos de ratón a la shell - se restableció el modo',
    'Le terminal envoyait des événements souris au shell - le mode a été réinitialisé',
    'O terminal estava a enviar eventos do rato para a shell - o modo foi reposto',
  ],
} as const;
