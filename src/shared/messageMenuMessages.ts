// The menu of a message: reactions, pins, the trace of a turn, deleting (1.3.1). The Polish key, then English, German, Spanish, French and Portuguese.
export const messageMenuMessages = {
  'Reaguj': ['React', 'Reagieren', 'Reaccionar', 'Réagir', 'Reagir'],
  'Serce': ['Heart', 'Herz', 'Corazón', 'Cœur', 'Coração'],
  'Śmiech': ['Laugh', 'Lachen', 'Risa', 'Rire', 'Riso'],
  'Patrzę na to': ['Looking at it', 'Ich sehe es mir an', 'Lo estoy mirando', 'Je regarde', 'Estou a ver'],
  // Under the one that is there, in the list of all six.
  'Twoja reakcja. Wybierz ją, aby cofnąć.': ['Your reaction. Choose it to take it back.', 'Deine Reaktion. Wähle sie, um sie zurückzunehmen.', 'Tu reacción. Elígela para quitarla.', 'Votre réaction. Choisissez-la pour la retirer.', 'A tua reação. Escolhe-a para a retirar.'],
  'Twoja reakcja: {name}. Agent dowie się o niej z Twoją następną wiadomością. Kliknij, aby ją cofnąć.': ['Your reaction: {name}. The agent will hear of it with your next message. Click to take it back.', 'Deine Reaktion: {name}. Der Agent erfährt davon mit deiner nächsten Nachricht. Klicke, um sie zurückzunehmen.', 'Tu reacción: {name}. El agente lo sabrá con tu próximo mensaje. Haz clic para quitarla.', 'Votre réaction : {name}. L’agent l’apprendra avec votre prochain message. Cliquez pour la retirer.', 'A tua reação: {name}. O agente vai saber dela com a tua próxima mensagem. Clica para a retirar.'],
  'Twoja reakcja: {name}. Agent już o niej wie. Kliknij, aby ją cofnąć.': ['Your reaction: {name}. The agent knows of it. Click to take it back.', 'Deine Reaktion: {name}. Der Agent weiß davon. Klicke, um sie zurückzunehmen.', 'Tu reacción: {name}. El agente ya lo sabe. Haz clic para quitarla.', 'Votre réaction : {name}. L’agent est au courant. Cliquez pour la retirer.', 'A tua reação: {name}. O agente já sabe dela. Clica para a retirar.'],

  'Czytaj na głos': ['Read aloud', 'Vorlesen', 'Leer en voz alta', 'Lire à voix haute', 'Ler em voz alta'],
  'Przebieg': ['Timeline', 'Ablauf', 'Cronología', 'Chronologie', 'Cronologia'],
  // Under "Rozgałęź od tego miejsca".
  'Agent dostanie skrót rozmowy': ['The agent gets a summary of the conversation', 'Der Agent bekommt eine Zusammenfassung des Gesprächs', 'El agente recibirá un resumen de la conversación', 'L’agent recevra un résumé de la conversation', 'O agente recebe um resumo da conversa'],
  'Oznacz jako nieprzeczytane': ['Mark as unread', 'Als ungelesen markieren', 'Marcar como no leído', 'Marquer comme non lu', 'Marcar como não lido'],
  // A line above a message.
  'Nieprzeczytane od tego miejsca': ['Unread from here', 'Ab hier ungelesen', 'Sin leer desde aquí', 'Non lu à partir d’ici', 'Não lido a partir daqui'],

  // Under a message.
  'Przypięta': ['Pinned', 'Angeheftet', 'Fijado', 'Épinglé', 'Afixada'],
  'Przypięte wiadomości: {count}': ['Pinned messages: {count}', 'Angeheftete Nachrichten: {count}', 'Mensajes fijados: {count}', 'Messages épinglés : {count}', 'Mensagens afixadas: {count}'],
  'Wiadomość bez tekstu': ['A message without text', 'Eine Nachricht ohne Text', 'Un mensaje sin texto', 'Un message sans texte', 'Uma mensagem sem texto'],
  'W tym czacie jest już 50 przypiętych wiadomości. Odepnij którąś, aby przypiąć następną.': ['This chat already has 50 pinned messages. Unpin one to pin another.', 'Dieser Chat hat schon 50 angeheftete Nachrichten. Löse eine, um eine weitere anzuheften.', 'Este chat ya tiene 50 mensajes fijados. Desfija uno para fijar otro.', 'Cette discussion a déjà 50 messages épinglés. Détachez-en un pour en épingler un autre.', 'Este chat já tem 50 mensagens afixadas. Desafixa uma para afixar outra.'],

  'Usunąć wiadomość?': ['Delete the message?', 'Nachricht löschen?', '¿Eliminar el mensaje?', 'Supprimer le message ?', 'Eliminar a mensagem?'],
  'Zniknie z unimux. Agent nadal może ją pamiętać.': ['It will be gone from unimux. The agent may still remember it.', 'Sie verschwindet aus unimux. Der Agent erinnert sich vielleicht noch daran.', 'Desaparecerá de unimux. Puede que el agente aún lo recuerde.', 'Il disparaîtra d’unimux. L’agent s’en souvient peut-être encore.', 'Vai desaparecer do unimux. O agente ainda se pode lembrar dela.'],
  // Under "Usuń", which can be chosen then.
  'Gdy agent skończy': ['Once the agent is done', 'Sobald der Agent fertig ist', 'Cuando el agente termine', 'Quand l’agent aura terminé', 'Quando o agente terminar'],
  'Agent jeszcze pracuje w tym czacie. Usuń wiadomość, gdy skończy.': ['The agent is still working in this chat. Delete the message once it is done.', 'Der Agent arbeitet noch in diesem Chat. Lösche die Nachricht, sobald er fertig ist.', 'El agente todavía trabaja en este chat. Elimina el mensaje cuando termine.', 'L’agent travaille encore dans cette discussion. Supprimez le message quand il aura terminé.', 'O agente ainda está a trabalhar neste chat. Elimina a mensagem quando ele terminar.'],
  'Tej wiadomości nie ma już w czacie.': ['This message is not in the chat any more.', 'Diese Nachricht ist nicht mehr im Chat.', 'Este mensaje ya no está en el chat.', 'Ce message n’est plus dans la discussion.', 'Esta mensagem já não está no chat.'],

  // The dialog "Przebieg": the kinds of its rows.
  'Myślenie': ['Thinking', 'Nachdenken', 'Razonamiento', 'Réflexion', 'Raciocínio'],
  'Odpowiedź': ['Answer', 'Antwort', 'Respuesta', 'Réponse', 'Resposta'],
  'Czekanie na Twoją zgodę': ['Waiting for your approval', 'Warten auf deine Zustimmung', 'Esperando tu aprobación', 'En attente de votre accord', 'À espera da tua aprovação'],
  // Nobody measures the time of the model: it is what the steps leave.
  'Model (szacunek)': ['Model (estimate)', 'Modell (Schätzung)', 'Modelo (estimación)', 'Modèle (estimation)', 'Modelo (estimativa)'],
  // Beside the longest step.
  'Najdłużej': ['Longest', 'Am längsten', 'El más largo', 'Le plus long', 'O mais longo'],
  'trwa': ['running', 'läuft', 'en curso', 'en cours', 'a decorrer'],
  'Narzędzia: {count}': ['Tools: {count}', 'Werkzeuge: {count}', 'Herramientas: {count}', 'Outils : {count}', 'Ferramentas: {count}'],
  'Błędy: {count}': ['Errors: {count}', 'Fehler: {count}', 'Errores: {count}', 'Erreurs : {count}', 'Erros: {count}'],
  'Tokeny: {count}': ['Tokens: {count}', 'Tokens: {count}', 'Tokens: {count}', 'Jetons : {count}', 'Tokens: {count}'],
  'Szukaj kroku': ['Search for a step', 'Schritt suchen', 'Buscar un paso', 'Rechercher une étape', 'Procurar um passo'],
  'Które kroki': ['Which steps', 'Welche Schritte', 'Qué pasos', 'Quelles étapes', 'Que passos'],
  'Najdłuższe': ['Longest', 'Längste', 'Más largos', 'Les plus longues', 'Mais longos'],
  'Błędy': ['Errors', 'Fehler', 'Errores', 'Erreurs', 'Erros'],
  'Żaden krok nie pasuje': ['No step matches', 'Kein Schritt passt', 'Ningún paso coincide', 'Aucune étape ne correspond', 'Nenhum passo corresponde'],
  'Nic się nie zepsuło': ['Nothing went wrong', 'Es ging nichts schief', 'Nada salió mal', 'Rien n’a échoué', 'Nada correu mal'],
  'Nie ma tu żadnych kroków': ['There are no steps here', 'Hier gibt es keine Schritte', 'Aquí no hay pasos', 'Il n’y a aucune étape ici', 'Não há passos aqui'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
