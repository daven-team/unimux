// The picture of the screen for a message: what stands over it while the user cuts and marks it.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const screenMessages = {
  'Zaznacz fragment ekranu albo kliknij okno. Esc zamyka.': ['Select a part of the screen or click a window. Esc closes.', 'Wähle einen Bereich aus oder klicke auf ein Fenster. Esc schließt.', 'Selecciona una parte de la pantalla o haz clic en una ventana. Esc cierra.', 'Sélectionnez une partie de l’écran ou cliquez sur une fenêtre. Échap ferme.', 'Selecione uma parte do ecrã ou clique numa janela. Esc fecha.'],
  'Strzałka': ['Arrow', 'Pfeil', 'Flecha', 'Flèche', 'Seta'],
  'Ramka': ['Box', 'Rahmen', 'Recuadro', 'Cadre', 'Moldura'],
  'Pisak': ['Pen', 'Stift', 'Lápiz', 'Stylo', 'Caneta'],
  'Czerwony': ['Red', 'Rot', 'Rojo', 'Rouge', 'Vermelho'],
  'Żółty': ['Yellow', 'Gelb', 'Amarillo', 'Jaune', 'Amarelo'],
  'Czarny': ['Black', 'Schwarz', 'Negro', 'Noir', 'Preto'],
  'Zaznaczono {width} na {height}': ['Selected {width} by {height}', '{width} mal {height} ausgewählt', 'Selección de {width} por {height}', 'Sélection de {width} sur {height}', 'Seleção de {width} por {height}'],
  'Zrzut ekranu {time}': ['Screenshot {time}', 'Bildschirmfoto {time}', 'Captura de pantalla {time}', 'Capture d’écran {time}', 'Captura de ecrã {time}'],
  'Nie udało się zrobić zrzutu ekranu.': ['Could not take a screenshot.', 'Das Bildschirmfoto ist fehlgeschlagen.', 'No se pudo hacer la captura de pantalla.', 'Impossible de faire une capture d’écran.', 'Não foi possível fazer a captura de ecrã.'],
  'Zrzut ekranu jest już otwarty.': ['A screenshot is already open.', 'Ein Bildschirmfoto ist bereits geöffnet.', 'Ya hay una captura de pantalla abierta.', 'Une capture d’écran est déjà ouverte.', 'Já há uma captura de ecrã aberta.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
