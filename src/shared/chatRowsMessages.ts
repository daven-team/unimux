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
  // The same once it is put right, or history.
  '{provider} poprosił o zalogowanie.': ['{provider} asked for a sign-in.', '{provider} verlangte eine Anmeldung.', '{provider} pidió iniciar sesión.', '{provider} a demandé une connexion.', '{provider} pediu para iniciar sessão.'],
  '{provider} wymagał aktualizacji.': ['{provider} needed an update.', '{provider} brauchte ein Update.', '{provider} necesitaba una actualización.', '{provider} avait besoin d’une mise à jour.', '{provider} precisava de uma atualização.'],
  '{provider} nie był zainstalowany.': ['{provider} was not installed.', '{provider} war nicht installiert.', '{provider} no estaba instalado.', '{provider} n’était pas installé.', '{provider} não estava instalado.'],
  'Nie udało się wczytać rozmowy.': ['Could not load the conversation.', 'Die Unterhaltung konnte nicht geladen werden.', 'No se pudo cargar la conversación.', 'Impossible de charger la conversation.', 'Não foi possível carregar a conversa.'],

  'Limit {provider} do {time}.': ['{provider} limit until {time}.', 'Limit von {provider} bis {time}.', 'Límite de {provider} hasta {time}.', 'Limite de {provider} jusqu’à {time}.', 'Limite de {provider} até {time}.'],
  'Wznów o {time}': ['Resume at {time}', 'Um {time} fortsetzen', 'Reanudar a las {time}', 'Reprendre à {time}', 'Retomar às {time}'],
  // The same when it is not today.
  'Limit {provider} do {day}, {time}.': ['{provider} limit until {day}, {time}.', 'Limit von {provider} bis {day}, {time}.', 'Límite de {provider} hasta el {day}, {time}.', 'Limite de {provider} jusqu’au {day}, {time}.', 'Limite de {provider} até {day}, {time}.'],
  'Wznów {day} o {time}': ['Resume on {day} at {time}', 'Am {day} um {time} fortsetzen', 'Reanudar el {day} a las {time}', 'Reprendre le {day} à {time}', 'Retomar a {day} às {time}'],
  'Ruszy sam {day} o {time}.': ['Resumes by itself on {day} at {time}.', 'Macht am {day} um {time} von selbst weiter.', 'Seguirá solo el {day} a las {time}.', 'Reprendra tout seul le {day} à {time}.', 'Retoma sozinho a {day} às {time}.'],
  // The user set the timer for it.
  'Ruszy sam o {time}.': ['Resumes by itself at {time}.', 'Macht um {time} von selbst weiter.', 'Seguirá solo a las {time}.', 'Reprendra tout seul à {time}.', 'Retoma sozinho às {time}.'],
  'Przełącz konto': ['Switch account', 'Konto wechseln', 'Cambiar de cuenta', 'Changer de compte', 'Mudar de conta'],

  'Nikt nie odpowiedział, więc agent tego nie zrobił.': ['Nobody answered, so the agent did not do it.', 'Niemand hat geantwortet, also hat der Agent es nicht getan.', 'Nadie respondió, así que el agente no lo hizo.', 'Personne n’a répondu, l’agent ne l’a donc pas fait.', 'Ninguém respondeu, por isso o agente não o fez.'],
  'Zapytaj ponownie': ['Ask again', 'Erneut fragen', 'Preguntar de nuevo', 'Redemander', 'Perguntar de novo'],
  // The message of the user to the agent behind that button; the requests stand in a list between the two.
  'Nikt nie odpowiedział w porę na Twoje prośby (to Twoje słowa, nie moje):': ['Nobody answered these requests of yours in time (your words, not mine):', 'Niemand hat rechtzeitig auf diese deiner Anfragen geantwortet (deine Worte, nicht meine):', 'Nadie respondió a tiempo a estas peticiones tuyas (son tus palabras, no las mías):', 'Personne n’a répondu à temps à tes demandes (ce sont tes mots, pas les miens) :', 'Ninguém respondeu a tempo a estes teus pedidos (são palavras tuas, não minhas):'],
  'Jeśli nadal tego potrzebujesz, zapytaj mnie jeszcze raz.': ['If you still need this, ask me again.', 'Wenn du das noch brauchst, frag mich noch einmal.', 'Si todavía lo necesitas, pregúntame de nuevo.', 'Si tu en as toujours besoin, redemande-moi.', 'Se ainda precisares disto, pergunta-me outra vez.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
