// The design system: shared UI primitives and the appearance settings (cell gap, density).
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const designMessages = {
  'Pokaż dane': ['Show data', 'Daten anzeigen', 'Mostrar datos', 'Afficher les données', 'Mostrar dados'],
  'Ukryj dane': ['Hide data', 'Daten ausblenden', 'Ocultar datos', 'Masquer les données', 'Ocultar dados'],
  'Nie można narysować wykresu': ['Cannot draw the chart', 'Das Diagramm kann nicht gezeichnet werden', 'No se puede dibujar el gráfico', 'Impossible de dessiner le graphique', 'Não é possível desenhar o gráfico'],
  // The new grid dialog: the buttons around a row's cell count ({row}: "Rząd 2").
  '{row}: mniej komórek': ['{row}: fewer cells', '{row}: weniger Zellen', '{row}: menos celdas', '{row} : moins de cellules', '{row}: menos células'],
  '{row}: więcej komórek': ['{row}: more cells', '{row}: mehr Zellen', '{row}: más celdas', '{row} : plus de cellules', '{row}: mais células'],
  // Settings > Wygląd.
  'Odstęp między komórkami': ['Space between cells', 'Abstand zwischen Zellen', 'Espacio entre celdas', 'Espace entre les cellules', 'Espaço entre células'],
  'Gęstość interfejsu': ['Interface density', 'Oberflächendichte', 'Densidad de la interfaz', 'Densité de l’interface', 'Densidade da interface'],
  'Wygodna': ['Comfortable', 'Komfortabel', 'Cómoda', 'Confortable', 'Confortável'],
  'Zwarta': ['Compact', 'Kompakt', 'Compacta', 'Compacte', 'Compacta'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
