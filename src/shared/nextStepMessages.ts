// What the user can do after an error, a stop or the end of unimux, and why the queue of a chat stands still.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const nextStepMessages = {
  'Zatrzymuje się': ['Stopping', 'Wird gestoppt', 'Deteniendo', 'Arrêt en cours', 'A parar'],
  'Codex nie potwierdził zatrzymania i może dalej pracować w tle, dopóki działają inne czaty Codex.': ['Codex did not confirm the stop and may keep working in the background while other Codex chats are active.', 'Codex hat den Stopp nicht bestätigt und arbeitet vielleicht im Hintergrund weiter, solange andere Codex-Chats aktiv sind.', 'Codex no confirmó la detención y puede seguir trabajando en segundo plano mientras haya otros chats de Codex activos.', 'Codex n\'a pas confirmé l\'arrêt et continue peut-être en arrière-plan tant que d\'autres chats Codex sont actifs.', 'O Codex não confirmou a paragem e pode continuar a trabalhar em segundo plano enquanto houver outros chats do Codex ativos.'],
  'Zatrzymano, kolejka czeka na Ciebie': ['Stopped, the queue waits for you', 'Gestoppt, die Warteschlange wartet auf dich', 'Detenido, la cola te espera', 'Arrêté, la file vous attend', 'Parado, a fila espera por si'],
  'Ostatnia tura się nie udała, kolejka czeka na Ciebie': ['The last turn failed, the queue waits for you', 'Der letzte Durchgang ist fehlgeschlagen, die Warteschlange wartet auf dich', 'El último turno ha fallado, la cola te espera', 'Le dernier tour a échoué, la file vous attend', 'A última interação falhou, a fila espera por si'],
  'Kolejka czeka na Ciebie': ['The queue waits for you', 'Die Warteschlange wartet auf dich', 'La cola te espera', 'La file vous attend', 'A fila espera por si'],
  'Kolejka czeka, aż skończysz edycję': ['The queue waits until you finish editing', 'Die Warteschlange wartet, bis du mit dem Bearbeiten fertig bist', 'La cola espera a que termines de editar', 'La file attend la fin de vos modifications', 'A fila espera que termine a edição'],
  'Wznów': ['Resume', 'Fortsetzen', 'Reanudar', 'Reprendre', 'Retomar'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
