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

/** The logo colours of the operating systems in the SSH status bar (ssh/osIcons.ts), lightened where the brand colour is too dark for the bar (CentOS, AlmaLinux, Alpine); Apple draws in the text colour. */
export const OS_COLORS: Readonly<Record<string, string>> = Object.freeze({
  debian: '#d70a53',
  ubuntu: '#e95420',
  centos: '#a14f8c',
  rhel: '#ee0000',
  rocky: '#10b981',
  alma: '#ffcb12',
  fedora: '#51a2da',
  arch: '#1793d1',
  alpine: '#4fa6d6',
  suse: '#73ba25',
  mint: '#87cf3e',
  linux: '#fcc624',
  freebsd: '#d63c3a',
  macos: 'currentColor',
});
