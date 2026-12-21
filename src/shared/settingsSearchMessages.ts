// The settings registry (section and group titles) and the settings search: the search field, results and empty states.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key. The group title "Aplikacja" is in
// monitorMessages, "Agenci" in automationMessages.
export const settingsSearchMessages = {
  'Połączenia': ['Connections', 'Verbindungen', 'Conexiones', 'Connexions', 'Ligações'],
  'Dostawcy': ['Providers', 'Anbieter', 'Proveedores', 'Fournisseurs', 'Fornecedores'],
  'Wygląd': ['Appearance', 'Darstellung', 'Apariencia', 'Apparence', 'Aparência'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
