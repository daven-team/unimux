// The settings search: the search field, results and empty states.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const settingsSearchMessages = {
  'Dostawcy': ['Providers', 'Anbieter', 'Proveedores', 'Fournisseurs', 'Fornecedores'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
