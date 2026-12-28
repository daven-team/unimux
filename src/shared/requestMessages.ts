// The requests of an agent above the composer, one card at a time.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const requestMessages = {
  'Prośba {n} z {total}': ['Request {n} of {total}', 'Anfrage {n} von {total}', 'Solicitud {n} de {total}', 'Demande {n} sur {total}', 'Pedido {n} de {total}'],
  'Poprzednia prośba': ['Previous request', 'Vorherige Anfrage', 'Solicitud anterior', 'Demande précédente', 'Pedido anterior'],
  'Następna prośba': ['Next request', 'Nächste Anfrage', 'Solicitud siguiente', 'Demande suivante', 'Pedido seguinte'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
