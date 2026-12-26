// Texts of the background loading feature (setting and progress hint). Polish is the key, the row holds en, de, es, fr, pt.
export const perfMessages = {
  'Wczytywanie sesji w tle po uruchomieniu': ['Load sessions in the background after launch', 'Sitzungen nach dem Start im Hintergrund laden', 'Cargar sesiones en segundo plano tras el inicio', 'Charger les sessions en arrière-plan après le lancement', 'Carregar sessões em segundo plano após o arranque'],
  'Tylko widoczne (jak dotąd)': ['Visible only (as before)', 'Nur sichtbare (wie bisher)', 'Solo las visibles (como antes)', 'Visibles uniquement (comme avant)', 'Apenas as visíveis (como antes)'],
  'Zakładki aktywnego projektu': ['Active project’s tabs', 'Tabs des aktiven Projekts', 'Pestañas del proyecto activo', 'Onglets du projet actif', 'Separadores do projeto ativo'],
  'Wszystkie projekty': ['All projects', 'Alle Projekte', 'Todos los proyectos', 'Tous les projets', 'Todos os projetos'],
  'Nie udało się wczytać tego widoku.': ['This screen could not be loaded.', 'Diese Ansicht konnte nicht geladen werden.', 'No se pudo cargar esta vista.', 'Impossible de charger cette vue.', 'Não foi possível carregar este ecrã.'],
  '{count} wierszy': ['{count} lines', '{count} Zeilen', '{count} líneas', '{count} lignes', '{count} linhas'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
