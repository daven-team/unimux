// Colours that belong to other brands: the only colour literals of the app outside the design tokens (the folder is not
// counted by scripts/ui-check.mjs). Elements painted with them carry `data-brand-color` (scripts/verify-look.mjs skips those).

/** File types by the id of their icon (shared/fileIcons.ts): the colour a language or tool is known by; plain files are grey. */
export const FILE_TYPE_COLORS: Readonly<Record<string, string>> = Object.freeze({
  file: '#9aa4b2', text: '#b4bcc8', log: '#8d9cae', ts: '#4f9fe3', tsx: '#4f9fe3',
  js: '#e6cf4f', jsx: '#5ccfe6', json: '#e2b34a', markdown: '#4f9fe3', mdx: '#f0a94b',
  css: '#4f9fe3', scss: '#e7739f', less: '#6f8fe0', html: '#e8804a', xml: '#e5a04a',
  yaml: '#b48ae0', toml: '#c49a6c', config: '#9aa4b2', env: '#e5c07b', make: '#e0884f',
  lock: '#cfa85e', shell: '#8bc46a', powershell: '#4f9fe3', batch: '#b9c27a', python: '#5a9be0',
  go: '#56c2dd', rust: '#e0936b', java: '#e0695a', c: '#6aa6e8', cpp: '#8a9cf0',
  header: '#c08ad8', csharp: '#a682e6', php: '#8f93e8', ruby: '#e0535b', sql: '#8fa8f0',
  csv: '#7cc36e', svg: '#e2b34a', image: '#b48ae0', pdf: '#e0585b', archive: '#c49a6c',
  docker: '#4aa8ec', license: '#c5cbd3', git: '#e8634f', npm: '#d9474a', node: '#5fb88a',
  tsconfig: '#4f9fe3', jsconfig: '#e6cf4f', vite: '#a77ef3', vitest: '#8fc04a', vue: '#4fc08d',
  svelte: '#f0764a', 'python-yellow': '#f0cc4a', 'vite-bolt': '#f5c542',
});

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
