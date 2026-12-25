// The rows of a chat: what the agent said and did, and why it stopped.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatRowsMessages = {
  'Pokaż kroki': ['Show steps', 'Schritte anzeigen', 'Mostrar pasos', 'Afficher les étapes', 'Mostrar passos'],
  'Ukryj kroki': ['Hide steps', 'Schritte ausblenden', 'Ocultar pasos', 'Masquer les étapes', 'Ocultar passos'],
  // The session of the agent starts.
  'Budzi się': ['Waking up', 'Wacht auf', 'Despertando', 'Se réveille', 'A acordar'],

  // When the message under it was written.
  'Dziś {time}': ['Today {time}', 'Heute {time}', 'Hoy {time}', 'Aujourd’hui {time}', 'Hoje {time}'],
  'Wczoraj {time}': ['Yesterday {time}', 'Gestern {time}', 'Ayer {time}', 'Hier {time}', 'Ontem {time}'],

  '{provider} przerwał pracę.': ['{provider} stopped working.', '{provider} hat die Arbeit abgebrochen.', '{provider} dejó de trabajar.', '{provider} s’est arrêté.', '{provider} parou de trabalhar.'],
  '{provider} nie odpowiedział.': ['{provider} did not answer.', '{provider} hat nicht geantwortet.', '{provider} no respondió.', '{provider} n’a pas répondu.', '{provider} não respondeu.'],
  'Zaloguj się do {provider}, żeby pisać dalej.': ['Sign in to {provider} to keep writing.', 'Melde dich bei {provider} an, um weiterzuschreiben.', 'Inicia sesión en {provider} para seguir escribiendo.', 'Connectez-vous à {provider} pour continuer à écrire.', 'Inicie sessão em {provider} para continuar a escrever.'],
  'Zaktualizuj {provider}, żeby pisać dalej.': ['Update {provider} to keep writing.', 'Aktualisiere {provider}, um weiterzuschreiben.', 'Actualiza {provider} para seguir escribiendo.', 'Mettez à jour {provider} pour continuer à écrire.', 'Atualize {provider} para continuar a escrever.'],
  'Nie udało się wczytać rozmowy.': ['Could not load the conversation.', 'Die Unterhaltung konnte nicht geladen werden.', 'No se pudo cargar la conversación.', 'Impossible de charger la conversation.', 'Não foi possível carregar a conversa.'],

  // `time` has the day when it is not today.
  'Limit {provider} do {time}.': ['{provider} limit until {time}.', 'Limit von {provider} bis {time}.', 'Límite de {provider} hasta {time}.', 'Limite de {provider} jusqu’à {time}.', 'Limite de {provider} até {time}.'],
  'Wznów o {time}': ['Resume at {time}', 'Um {time} fortsetzen', 'Reanudar a las {time}', 'Reprendre à {time}', 'Retomar às {time}'],
  // The user set the timer for it.
  'Ruszy sam o {time}.': ['Resumes by itself at {time}.', 'Macht um {time} von selbst weiter.', 'Seguirá solo a las {time}.', 'Reprendra tout seul à {time}.', 'Retoma sozinho às {time}.'],
  'Przełącz konto': ['Switch account', 'Konto wechseln', 'Cambiar de cuenta', 'Changer de compte', 'Mudar de conta'],

  'Nikt nie odpowiedział, więc agent tego nie zrobił.': ['Nobody answered, so the agent did not do it.', 'Niemand hat geantwortet, also hat der Agent es nicht getan.', 'Nadie respondió, así que el agente no lo hizo.', 'Personne n’a répondu, l’agent ne l’a donc pas fait.', 'Ninguém respondeu, por isso o agente não o fez.'],
  'Zapytaj ponownie': ['Ask again', 'Erneut fragen', 'Preguntar de nuevo', 'Redemander', 'Perguntar de novo'],
  // The message of the user to the agent behind that button.
  'Nie zdążyłem odpowiedzieć. Jeśli nadal tego potrzebujesz, zapytaj mnie jeszcze raz.': ['I did not answer in time. If you still need this, ask me again.', 'Ich habe nicht rechtzeitig geantwortet. Wenn du das noch brauchst, frag mich noch einmal.', 'No respondí a tiempo. Si todavía lo necesitas, pregúntame de nuevo.', 'Je n’ai pas répondu à temps. Si tu en as toujours besoin, redemande-moi.', 'Não respondi a tempo. Se ainda precisares disto, pergunta-me outra vez.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
