// The provider registry: built-in, custom and endpoint providers, their install, login and model settings.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const providerMessages = {
  'Stan przybliżony: ten dostawca nie zgłasza końca pracy.': [
    'Approximate status: this provider does not report when it finishes.',
    'Ungefährer Status: Dieser Anbieter meldet nicht, wann er fertig ist.',
    'Estado aproximado: este proveedor no indica cuándo termina.',
    'Statut approximatif : ce fournisseur ne signale pas la fin de son travail.',
    'Estado aproximado: este provedor não informa quando termina.',
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
