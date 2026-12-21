// The provider registry: built-in, custom and endpoint providers, their install, login and model settings.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const providerMessages = {
  // A cell whose provider is unknown to this build, turned off or behind the feature switch (Task CL-1b).
  'Dostawca {name} jest niedostępny. Komórka uruchomiła zwykłą powłokę.': ['The {name} provider is unavailable. The cell started a plain shell.', 'Der Anbieter {name} ist nicht verfügbar. Die Zelle hat eine normale Shell gestartet.', 'El proveedor {name} no está disponible. La celda ha iniciado un shell normal.', 'Le fournisseur {name} est indisponible. La cellule a lancé un shell ordinaire.', 'O fornecedor {name} está indisponível. A célula iniciou uma shell normal.'],
  // The installed version is on the blocklist: the cell still starts (Task PR-3c).
  '{name} {version} ma znane problemy: {reason}. Zaktualizuj, gdy możesz.': ['{name} {version} has known problems: {reason}. Update when you can.', '{name} {version} hat bekannte Probleme: {reason}. Aktualisiere, sobald du kannst.', '{name} {version} tiene problemas conocidos: {reason}. Actualiza cuando puedas.', '{name} {version} a des problèmes connus : {reason}. Mettez à jour dès que possible.', '{name} {version} tem problemas conhecidos: {reason}. Atualize quando puder.'],
  '{name} (niedostępny)': ['{name} (unavailable)', '{name} (nicht verfügbar)', '{name} (no disponible)', '{name} (indisponible)', '{name} (indisponível)'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
