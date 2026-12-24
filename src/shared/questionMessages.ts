// Questions of an agent: the card that asks them one by one, and what is left of them in the chat and on the board.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const questionMessages = {
  'Pytanie od agenta {agent}': ['Question from {agent}', 'Frage von {agent}', 'Pregunta de {agent}', 'Question de {agent}', 'Pergunta de {agent}'],
  'Pytanie od serwera MCP {server}': ['Question from the MCP server {server}', 'Frage vom MCP-Server {server}', 'Pregunta del servidor MCP {server}', 'Question du serveur MCP {server}', 'Pergunta do servidor MCP {server}'],
  'Pytanie {n} z {count}': ['Question {n} of {count}', 'Frage {n} von {count}', 'Pregunta {n} de {count}', 'Question {n} sur {count}', 'Pergunta {n} de {count}'],
  'Możesz zaznaczyć kilka.': ['You can pick more than one.', 'Du kannst mehrere auswählen.', 'Puedes elegir varias.', 'Vous pouvez en choisir plusieurs.', 'Pode escolher várias.'],
  'Możesz to pominąć.': ['You can skip this one.', 'Du kannst das überspringen.', 'Puedes omitir esta.', 'Vous pouvez passer cette question.', 'Pode ignorar esta.'],
  'Inna odpowiedź': ['Another answer', 'Andere Antwort', 'Otra respuesta', 'Autre réponse', 'Outra resposta'],
  'Wpisz odpowiedź': ['Type your answer', 'Antwort eingeben', 'Escribe tu respuesta', 'Saisissez votre réponse', 'Escreva a sua resposta'],
  'Odpowiedź trafi tylko do agenta. Nie zapisze się w rozmowie.': ['Only the agent gets the answer. It is not saved in the chat.', 'Nur der Agent erhält die Antwort. Sie wird nicht im Chat gespeichert.', 'Solo el agente recibe la respuesta. No se guarda en el chat.', 'Seul l’agent reçoit la réponse. Elle n’est pas enregistrée dans la conversation.', 'Só o agente recebe a resposta. Não fica guardada na conversa.'],
  'Agent nie czeka z pracą. Twoja odpowiedź trafi do niego jako następna wiadomość.': ['The agent is not held up. It gets your answer as your next message.', 'Der Agent wird nicht aufgehalten. Er bekommt deine Antwort als deine nächste Nachricht.', 'El agente no está parado por esto. Recibirá tu respuesta como tu próximo mensaje.', 'L’agent n’est pas bloqué. Il recevra votre réponse comme votre prochain message.', 'O agente não está parado por isto. Recebe a sua resposta como a sua próxima mensagem.'],
  'Zamknij bez odpowiedzi': ['Close without an answer', 'Ohne Antwort schließen', 'Cerrar sin responder', 'Fermer sans répondre', 'Fechar sem responder'],
  'Bez odpowiedzi': ['No answer', 'Keine Antwort', 'Sin respuesta', 'Sans réponse', 'Sem resposta'],
  'Poproś agenta, żeby zapytał ponownie, jeśli nadal tego potrzebuje.': ['Tell the agent to ask again if it still needs this.', 'Bitte den Agenten, noch einmal zu fragen, falls er das noch braucht.', 'Pide al agente que vuelva a preguntar si todavía lo necesita.', 'Demandez à l’agent de reposer la question s’il en a encore besoin.', 'Peça ao agente que volte a perguntar se ainda precisar disto.'],
  'Pytanie czeka na odpowiedź': ['A question waits for your answer', 'Eine Frage wartet auf deine Antwort', 'Una pregunta espera tu respuesta', 'Une question attend votre réponse', 'Uma pergunta aguarda a sua resposta'],
  'To pytanie nie jest już otwarte.': ['This question is no longer open.', 'Diese Frage ist nicht mehr offen.', 'Esta pregunta ya no está abierta.', 'Cette question n’est plus ouverte.', 'Esta pergunta já não está aberta.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
