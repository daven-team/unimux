// The frame of the window: the panel on the left and the one on the right.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const frameMessages = {
  'Panel po lewej': ['Left panel', 'Linkes Panel', 'Panel izquierdo', 'Panneau de gauche', 'Painel esquerdo'],
  'Panel po prawej': ['Right panel', 'Rechtes Panel', 'Panel derecho', 'Panneau de droite', 'Painel direito'],
  'Pokaż lub ukryj lewy panel': ['Show or hide the left panel', 'Linkes Panel ein- oder ausblenden', 'Mostrar u ocultar el panel izquierdo', 'Afficher ou masquer le panneau de gauche', 'Mostrar ou ocultar o painel esquerdo'],
  'Pokaż lub ukryj prawy panel': ['Show or hide the right panel', 'Rechtes Panel ein- oder ausblenden', 'Mostrar u ocultar el panel derecho', 'Afficher ou masquer le panneau de droite', 'Mostrar ou ocultar o painel direito'],
  'Szerokość panelu po lewej': ['Width of the left panel', 'Breite des linken Panels', 'Anchura del panel izquierdo', 'Largeur du panneau de gauche', 'Largura do painel esquerdo'],
  'Szerokość panelu po prawej': ['Width of the right panel', 'Breite des rechten Panels', 'Anchura del panel derecho', 'Largeur du panneau de droite', 'Largura do painel direito'],
  // The detail of one thing takes the place of the work, and goes back beside it.
  'Większy': ['Larger', 'Größer', 'Más grande', 'Agrandir', 'Maior'],
  'Mniejszy': ['Smaller', 'Kleiner', 'Más pequeño', 'Réduire', 'Menor'],
  // The face and the name in the head of a chat open the tab with these.
  '{name}: ustawienia i szczegóły': ['{name}: settings and details', '{name}: Einstellungen und Details', '{name}: ajustes y detalles', '{name} : réglages et détails', '{name}: definições e detalhes'],
  // An agent wants to show a note while the user has something in the right panel; the button beside it is "Pokaż".
  'Agent chce pokazać notatkę: {name}': ['An agent wants to show you a note: {name}', 'Ein Agent möchte dir eine Notiz zeigen: {name}', 'Un agente quiere mostrarte una nota: {name}', 'Un agent veut vous montrer une note : {name}', 'Um agente quer mostrar-lhe uma nota: {name}'],
  // A text typed into one value of a table and not taken over yet.
  'Niezapisana wartość: {column} w {tab}': ['Unsaved value: {column} in {tab}', 'Nicht gespeicherter Wert: {column} in {tab}', 'Valor sin guardar: {column} en {tab}', 'Valeur non enregistrée : {column} dans {tab}', 'Valor não guardado: {column} em {tab}'],
  'Trwa zapisywanie zmian. Spróbuj za chwilę.': ['The changes are being saved. Try again in a moment.', 'Die Änderungen werden gerade gespeichert. Versuche es gleich noch einmal.', 'Se están guardando los cambios. Inténtalo en un momento.', 'Les modifications sont en cours d’enregistrement. Réessayez dans un instant.', 'As alterações estão a ser guardadas. Tente daqui a pouco.'],
  'Tego wiersza nie ma już wśród zmian: został zapisany albo usunięty. Skopiuj tekst, jeśli go potrzebujesz.': ['This row is no longer among the changes: it was saved or removed. Copy the text if you need it.', 'Diese Zeile gehört nicht mehr zu den Änderungen: Sie wurde gespeichert oder entfernt. Kopiere den Text, wenn du ihn brauchst.', 'Esta fila ya no está entre los cambios: se guardó o se eliminó. Copia el texto si lo necesitas.', 'Cette ligne ne fait plus partie des modifications : elle a été enregistrée ou supprimée. Copiez le texte si vous en avez besoin.', 'Esta linha já não está entre as alterações: foi guardada ou removida. Copie o texto se precisar dele.'],
  'Karta zniknęła razem z niezapisanym tekstem.': ['The tab is gone, and the unsaved text with it.', 'Der Tab ist weg und mit ihm der nicht gespeicherte Text.', 'La pestaña ha desaparecido junto con el texto sin guardar.', 'L’onglet a disparu avec le texte non enregistré.', 'O separador desapareceu com o texto não guardado.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
