// The requests of an agent above the composer, one card at a time.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const requestMessages = {
  'Prośba {n} z {total}': ['Request {n} of {total}', 'Anfrage {n} von {total}', 'Solicitud {n} de {total}', 'Demande {n} sur {total}', 'Pedido {n} de {total}'],
  'Poprzednia prośba': ['Previous request', 'Vorherige Anfrage', 'Solicitud anterior', 'Demande précédente', 'Pedido anterior'],
  'Następna prośba': ['Next request', 'Nächste Anfrage', 'Solicitud siguiente', 'Demande suivante', 'Pedido seguinte'],
  'Podaj powód': ['Give a reason', 'Grund angeben', 'Indicar un motivo', 'Donner un motif', 'Indicar um motivo'],
  'Zezwalaj na {tool} w tej sesji': ['Allow {tool} in this session', '{tool} in dieser Sitzung erlauben', 'Permitir {tool} en esta sesión', 'Autoriser {tool} dans cette session', 'Permitir {tool} nesta sessão'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
