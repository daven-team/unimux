// What the user can do after an error, a stop or the end of unimux, and why the queue of a chat stands still.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const nextStepMessages = {
  'Zatrzymuje się': ['Stopping', 'Wird gestoppt', 'Deteniendo', 'Arrêt en cours', 'A parar'],
  'Zatrzymano, wiadomości czekają na Ciebie': ['Stopped, the messages wait for you', 'Gestoppt, die Nachrichten warten auf dich', 'Detenido, los mensajes te esperan', 'Arrêté, les messages t\'attendent', 'Parado, as mensagens esperam por si'],
  'Ostatnia tura się nie udała, wiadomości czekają na Ciebie': ['The last turn failed, the messages wait for you', 'Der letzte Durchgang ist fehlgeschlagen, die Nachrichten warten auf dich', 'El último turno ha fallado, los mensajes te esperan', 'Le dernier tour a échoué, les messages t\'attendent', 'A última interação falhou, as mensagens esperam por si'],
  'Wiadomości czekają na Ciebie': ['The messages wait for you', 'Die Nachrichten warten auf dich', 'Los mensajes te esperan', 'Les messages t\'attendent', 'As mensagens esperam por si'],
  'Wznów': ['Resume', 'Fortsetzen', 'Reanudar', 'Reprendre', 'Retomar'],
  'Praca została przerwana, gdy unimux się zamknął': ['The work was cut off when unimux closed', 'Die Arbeit wurde unterbrochen, als unimux beendet wurde', 'El trabajo se interrumpió al cerrarse unimux', 'Le travail a été interrompu à la fermeture d\'unimux', 'O trabalho foi interrompido quando o unimux se fechou'],
  'Limit odnowi się: {time}': ['The limit resets: {time}', 'Das Limit wird zurückgesetzt: {time}', 'El límite se restablece: {time}', 'La limite se réinitialise : {time}', 'O limite é reposto: {time}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
