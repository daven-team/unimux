// Questions of an agent: the card that asks them one by one, and what is left of them in the chat and on the board.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const questionMessages = {
  'Pytanie {n} z {count}': ['Question {n} of {count}', 'Frage {n} von {count}', 'Pregunta {n} de {count}', 'Question {n} sur {count}', 'Pergunta {n} de {count}'],
  'Możesz zaznaczyć kilka.': ['You can pick more than one.', 'Du kannst mehrere auswählen.', 'Puedes elegir varias.', 'Vous pouvez en choisir plusieurs.', 'Pode escolher várias.'],
  'Wpisz odpowiedź': ['Type your answer', 'Antwort eingeben', 'Escribe tu respuesta', 'Saisissez votre réponse', 'Escreva a sua resposta'],
  'Odpowiedź trafi tylko do agenta. Nie zapisze się w rozmowie.': ['Only the agent gets the answer. It is not saved in the chat.', 'Nur der Agent erhält die Antwort. Sie wird nicht im Chat gespeichert.', 'Solo el agente recibe la respuesta. No se guarda en el chat.', 'Seul l’agent reçoit la réponse. Elle n’est pas enregistrée dans la conversation.', 'Só o agente recebe a resposta. Não fica guardada na conversa.'],
  'Bez odpowiedzi': ['No answer', 'Keine Antwort', 'Sin respuesta', 'Sans réponse', 'Sem resposta'],
  'Poproś agenta, żeby zapytał ponownie, jeśli nadal tego potrzebuje.': ['Tell the agent to ask again if it still needs this.', 'Bitte den Agenten, noch einmal zu fragen, falls er das noch braucht.', 'Pide al agente que vuelva a preguntar si todavía lo necesita.', 'Demandez à l’agent de reposer la question s’il en a encore besoin.', 'Peça ao agente que volte a perguntar se ainda precisar disto.'],
  'Pytanie czeka na odpowiedź': ['A question waits for your answer', 'Eine Frage wartet auf deine Antwort', 'Una pregunta espera tu respuesta', 'Une question attend votre réponse', 'Uma pergunta aguarda a sua resposta'],
  'To pytanie nie jest już otwarte.': ['This question is no longer open.', 'Diese Frage ist nicht mehr offen.', 'Esta pregunta ya no está abierta.', 'Cette question n’est plus ouverte.', 'Esta pergunta já não está aberta.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
