// The frame of the window: the panel on the left and the one on the right.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const frameMessages = {
  'Panel po lewej': ['Left panel', 'Linkes Panel', 'Panel izquierdo', 'Panneau de gauche', 'Painel esquerdo'],
  'Panel po prawej': ['Right panel', 'Rechtes Panel', 'Panel derecho', 'Panneau de droite', 'Painel direito'],
  'Pokaż lub ukryj prawy panel': ['Show or hide the right panel', 'Rechtes Panel ein- oder ausblenden', 'Mostrar u ocultar el panel derecho', 'Afficher ou masquer le panneau de droite', 'Mostrar ou ocultar o painel direito'],
  'Szerokość panelu po prawej': ['Width of the right panel', 'Breite des rechten Panels', 'Anchura del panel derecho', 'Largeur du panneau de droite', 'Largura do painel direito'],
  // The detail of one thing takes the place of the work, and goes back beside it.
  'Większy': ['Larger', 'Größer', 'Más grande', 'Agrandir', 'Maior'],
  'Mniejszy': ['Smaller', 'Kleiner', 'Más pequeño', 'Réduire', 'Menor'],
  'Karta zniknęła razem z niezapisanym tekstem.': ['The tab is gone, and the unsaved text with it.', 'Der Tab ist weg und mit ihm der nicht gespeicherte Text.', 'La pestaña ha desaparecido junto con el texto sin guardar.', 'L’onglet a disparu avec le texte non enregistré.', 'O separador desapareceu com o texto não guardado.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
