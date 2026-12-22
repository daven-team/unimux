// Colours that belong to other brands: the only colour literals of the app outside the design tokens (the folder is not
// counted by scripts/ui-check.mjs). Elements painted with them carry `data-brand-color` (scripts/verify-look.mjs skips those).

/** The logo colours of the databases: people know the products by them; MySQL and SQLite use lighter shades of their own blue, readable on the dark panel. */
export const DB_KIND_COLORS: Readonly<Record<string, string>> = Object.freeze({
  postgres: '#336791',
  'postgres-lines': '#ffffff',
  mysql: '#5d93c9',
  mariadb: '#c0765a',
  sqlite: '#4b9fd5',
  redis: '#ff4438',
});
