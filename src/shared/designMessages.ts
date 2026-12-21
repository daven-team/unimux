// The design system: shared UI primitives and the appearance settings (cell gap, density).
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const designMessages = {
  'Pokaż dane': ['Show data', 'Daten anzeigen', 'Mostrar datos', 'Afficher les données', 'Mostrar dados'],
  'Ukryj dane': ['Hide data', 'Daten ausblenden', 'Ocultar datos', 'Masquer les données', 'Ocultar dados'],
  'Nie można narysować wykresu': ['Cannot draw the chart', 'Das Diagramm kann nicht gezeichnet werden', 'No se puede dibujar el gráfico', 'Impossible de dessiner le graphique', 'Não é possível desenhar o gráfico'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
