// What the user can do after an error, a stop or the end of unimux, and why the queue of a chat stands still.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const nextStepMessages = {
  'Zatrzymuje się': ['Stopping', 'Wird gestoppt', 'Deteniendo', 'Arrêt en cours', 'A parar'],
  'Codex nie potwierdził zatrzymania i może dalej pracować w tle, dopóki działają inne czaty Codex.': ['Codex did not confirm the stop and may keep working in the background while other Codex chats are active.', 'Codex hat den Stopp nicht bestätigt und arbeitet vielleicht im Hintergrund weiter, solange andere Codex-Chats aktiv sind.', 'Codex no confirmó la detención y puede seguir trabajando en segundo plano mientras haya otros chats de Codex activos.', 'Codex n\'a pas confirmé l\'arrêt et continue peut-être en arrière-plan tant que d\'autres chats Codex sont actifs.', 'O Codex não confirmou a paragem e pode continuar a trabalhar em segundo plano enquanto houver outros chats do Codex ativos.'],
  'Zatrzymano, kolejka czeka na Ciebie': ['Stopped, the queue waits for you', 'Gestoppt, die Warteschlange wartet auf dich', 'Detenido, la cola te espera', 'Arrêté, la file vous attend', 'Parado, a fila espera por si'],
  'Agent nie dokończył pracy, kolejka czeka na Ciebie': ['The agent did not finish its work, the queue waits for you', 'Der Agent hat seine Arbeit nicht beendet, die Warteschlange wartet auf dich', 'El agente no ha terminado su trabajo, la cola te espera', 'L’agent n’a pas terminé son travail, la file vous attend', 'O agente não terminou o trabalho, a fila espera por si'],
  'Kolejka czeka na Ciebie': ['The queue waits for you', 'Die Warteschlange wartet auf dich', 'La cola te espera', 'La file vous attend', 'A fila espera por si'],
  'Kolejka czeka, aż skończysz edycję': ['The queue waits until you finish editing', 'Die Warteschlange wartet, bis du mit dem Bearbeiten fertig bist', 'La cola espera a que termines de editar', 'La file attend la fin de vos modifications', 'A fila espera que termine a edição'],
  // The user let the chat go on by itself after a usage limit.
  'Wyśle się, gdy agent ruszy': ['Will be sent when the agent resumes', 'Wird gesendet, wenn der Agent weitermacht', 'Se enviará cuando el agente siga', 'Sera envoyé à la reprise de l\'agent', 'Será enviada quando o agente retomar'],
  'Wyślą się, gdy agent ruszy ({count})': ['Will be sent when the agent resumes ({count})', 'Werden gesendet, wenn der Agent weitermacht ({count})', 'Se enviarán cuando el agente siga ({count})', 'Seront envoyés à la reprise de l\'agent ({count})', 'Serão enviadas quando o agente retomar ({count})'],
  // Why no timer was set.
  'Limit już minął. Spróbuj ponownie.': ['The limit is over. Try again.', 'Das Limit ist vorbei. Versuche es erneut.', 'El límite ya ha pasado. Inténtalo de nuevo.', 'La limite est passée. Réessayez.', 'O limite já passou. Tente novamente.'],
  'Nie wiadomo, kiedy limit się skończy.': ['It is not known when the limit ends.', 'Es ist nicht bekannt, wann das Limit endet.', 'No se sabe cuándo termina el límite.', 'On ne sait pas quand la limite prendra fin.', 'Não se sabe quando o limite termina.'],
  'Ten czat działa już dalej.': ['This chat is already going on.', 'Dieser Chat läuft bereits weiter.', 'Este chat ya sigue en marcha.', 'Ce chat a déjà repris.', 'Este chat já continuou.'],
  'Wznów': ['Resume', 'Fortsetzen', 'Reanudar', 'Reprendre', 'Retomar'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
