// How full the conversation of a chat is, its summary, a new chat with the same agent, and a side question.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatContextMessages = {
  'Kontekst': ['Context', 'Kontext', 'Contexto', 'Contexte', 'Contexto'],
  'Zapełniono {n}%': ['{n}% full', 'Zu {n} % voll', '{n} % lleno', 'Rempli à {n} %', '{n}% cheio'],
  'Kontekst, zapełniono {n}%': ['Context, {n}% full', 'Kontext, zu {n} % voll', 'Contexto, {n} % lleno', 'Contexte, rempli à {n} %', 'Contexto, {n}% cheio'],
  '{used} z {window} tokenów': ['{used} of {window} tokens', '{used} von {window} Tokens', '{used} de {window} tokens', '{used} sur {window} tokens', '{used} de {window} tokens'],
  'Kontekst jest kompaktowany automatycznie przy {n}%.': ['The context is compacted automatically at {n}%.', 'Der Kontext wird bei {n} % automatisch komprimiert.', 'El contexto se compacta automáticamente al {n} %.', 'Le contexte est compacté automatiquement à {n} %.', 'O contexto é compactado automaticamente aos {n}%.'],
  'Kompaktuj': ['Compact', 'Komprimieren', 'Compactar', 'Compacter', 'Compactar'],
  'Skrócono rozmowę: {before} -> {after} tokenów': ['Conversation shortened: {before} -> {after} tokens', 'Unterhaltung gekürzt: {before} -> {after} Tokens', 'Conversación acortada: {before} -> {after} tokens', 'Conversation raccourcie : {before} -> {after} tokens', 'Conversa encurtada: {before} -> {after} tokens'],
  'Skrócono rozmowę.': ['Conversation shortened.', 'Unterhaltung gekürzt.', 'Conversación acortada.', 'Conversation raccourcie.', 'Conversa encurtada.'],
  'Nie udało się skrócić rozmowy: {reason}': ['Could not shorten the conversation: {reason}', 'Die Unterhaltung konnte nicht gekürzt werden: {reason}', 'No se pudo acortar la conversación: {reason}', 'Impossible de raccourcir la conversation : {reason}', 'Não foi possível encurtar a conversa: {reason}'],
  'Nie ma jeszcze czego skracać.': ['There is nothing to shorten yet.', 'Es gibt noch nichts zu kürzen.', 'Todavía no hay nada que acortar.', 'Il n’y a encore rien à raccourcir.', 'Ainda não há nada para encurtar.'],
  'Rozpocząć nowy czat z agentem {name}?': ['Start a new chat with {name}?', 'Neuen Chat mit {name} beginnen?', '¿Empezar un chat nuevo con {name}?', 'Commencer une nouvelle discussion avec {name} ?', 'Começar uma nova conversa com {name}?'],
  'Ten czat zostaje na liście. Agent nie będzie go pamiętał.': ['This chat stays in the list. The agent will not remember it.', 'Dieser Chat bleibt in der Liste. Der Agent erinnert sich nicht daran.', 'Este chat se queda en la lista. El agente no lo recordará.', 'Cette discussion reste dans la liste. L’agent ne s’en souviendra pas.', 'Esta conversa fica na lista. O agente não se lembrará dela.'],
  'Rozpocznij': ['Start', 'Beginnen', 'Empezar', 'Commencer', 'Começar'],
  'Zapytaj o ten czat. Nic stąd do niego nie trafia.': ['Ask about this chat. Nothing from here goes into it.', 'Frag etwas zu diesem Chat. Nichts von hier gelangt hinein.', 'Pregunta sobre este chat. Nada de aquí pasa a él.', 'Posez une question sur cette discussion. Rien d’ici n’y est ajouté.', 'Pergunte sobre esta conversa. Nada daqui vai para lá.'],
  'Zadaj pytanie': ['Ask a question', 'Frage stellen', 'Haz una pregunta', 'Posez une question', 'Faça uma pergunta'],
  'Zatrzymaj odpowiedź': ['Stop the answer', 'Antwort stoppen', 'Detener la respuesta', 'Arrêter la réponse', 'Parar a resposta'],
  'Nie udało się odpowiedzieć na to pytanie.': ['This question could not be answered.', 'Diese Frage konnte nicht beantwortet werden.', 'No se pudo responder a esta pregunta.', 'Impossible de répondre à cette question.', 'Não foi possível responder a esta pergunta.'],
  'Zamknąć pytanie poboczne?': ['Close the side question?', 'Nebenfrage schließen?', '¿Cerrar la pregunta aparte?', 'Fermer la question à part ?', 'Fechar a pergunta à parte?'],
  'Odpowiedzi stąd nie zostaną zapisane.': ['The answers here will not be saved.', 'Die Antworten von hier werden nicht gespeichert.', 'Las respuestas de aquí no se guardarán.', 'Les réponses d’ici ne seront pas enregistrées.', 'As respostas daqui não serão guardadas.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
