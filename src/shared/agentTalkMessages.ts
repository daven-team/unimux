// Agents that write to each other: why one of them did not answer.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const agentTalkMessages = {
  'Agent skończył bez odpowiedzi.': ['The agent finished without an answer.', 'Der Agent war ohne Antwort fertig.', 'El agente terminó sin responder.', 'L’agent a terminé sans répondre.', 'O agente terminou sem responder.'],
  'Praca agenta została zatrzymana.': ['The agent was stopped.', 'Der Agent wurde angehalten.', 'Se detuvo al agente.', 'L’agent a été arrêté.', 'O agente foi parado.'],
  'Agent trafił na limit użycia.': ['The agent reached its usage limit.', 'Der Agent hat sein Nutzungslimit erreicht.', 'El agente alcanzó su límite de uso.', 'L’agent a atteint sa limite d’utilisation.', 'O agente atingiu o limite de utilização.'],
  'Wiadomość usunięto z kolejki agenta.': ['The message was removed from the agent’s queue.', 'Die Nachricht wurde aus der Warteschlange des Agenten entfernt.', 'El mensaje se quitó de la cola del agente.', 'Le message a été retiré de la file de l’agent.', 'A mensagem foi retirada da fila do agente.'],
  'Unimux zamknięto, zanim agent odpowiedział.': ['Unimux was closed before the agent answered.', 'Unimux wurde geschlossen, bevor der Agent geantwortet hat.', 'Unimux se cerró antes de que el agente respondiera.', 'Unimux a été fermé avant que l’agent ne réponde.', 'O Unimux foi fechado antes de o agente responder.'],
  'Agent nie dokończył odpowiedzi: {reason}': ['The agent did not finish its answer: {reason}', 'Der Agent hat seine Antwort nicht beendet: {reason}', 'El agente no terminó su respuesta: {reason}', 'L’agent n’a pas terminé sa réponse : {reason}', 'O agente não terminou a resposta: {reason}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
