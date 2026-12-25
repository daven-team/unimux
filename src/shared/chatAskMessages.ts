// The field of a chat and the requests and questions above it.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatAskMessages = {
  'Napisz do: {name}': ['Write to {name}', 'Schreib an {name}', 'Escribe a {name}', 'Écrivez à {name}', 'Escreva a {name}'],
  'Napisz do grupy albo do jednej osoby: @{name}': ['Write to the group or to one of them: @{name}', 'Schreib der Gruppe oder nur einem: @{name}', 'Escribe al grupo o solo a uno: @{name}', 'Écrivez au groupe ou à un seul : @{name}', 'Escreva ao grupo ou só a um: @{name}'],
  'Napisz, co zrobić inaczej': ['Say what to do instead', 'Schreib, was stattdessen passieren soll', 'Escribe qué hacer en su lugar', 'Dites quoi faire à la place', 'Escreva o que fazer em vez disso'],
  'Odmów i wyślij': ['Deny and send', 'Ablehnen und senden', 'Denegar y enviar', 'Refuser et envoyer', 'Recusar e enviar'],
  'Wyślesz to jako odmowę': ['This will be sent as a refusal', 'Das wird als Ablehnung gesendet', 'Se enviará como un rechazo', 'Ce sera envoyé comme un refus', 'Será enviado como uma recusa'],
  'Pomiń wszystkie': ['Skip all', 'Alle überspringen', 'Omitir todas', 'Tout ignorer', 'Ignorar todas'],
  'Żeby się zgodzić, kliknij {button}': ['To agree, click {button}', 'Zum Zustimmen auf {button} klicken', 'Para aceptar, haz clic en {button}', 'Pour accepter, cliquez sur {button}', 'Para aceitar, clique em {button}'],
  'Dodaj plik lub obraz': ['Add a file or an image', 'Datei oder Bild hinzufügen', 'Añadir un archivo o una imagen', 'Ajouter un fichier ou une image', 'Adicionar um ficheiro ou uma imagem'],
  'Użyj umiejętności lub promptu': ['Use a skill or a prompt', 'Skill oder Prompt verwenden', 'Usar una habilidad o un prompt', 'Utiliser une compétence ou un prompt', 'Usar uma habilidade ou um prompt'],
  'Nie masz jeszcze umiejętności ani promptów': ['You have no skills or prompts yet', 'Du hast noch keine Skills oder Prompts', 'Aún no tienes habilidades ni prompts', 'Vous n\'avez pas encore de compétences ni de prompts', 'Ainda não tem habilidades nem prompts'],
  'Coś innego': ['Something else', 'Etwas anderes', 'Otra cosa', 'Autre chose', 'Outra coisa'],
  'Pytanie od {server}': ['Question from {server}', 'Frage von {server}', 'Pregunta de {server}', 'Question de {server}', 'Pergunta de {server}'],
  'Uruchomić polecenie?': ['Run this command?', 'Diesen Befehl ausführen?', '¿Ejecutar este comando?', 'Exécuter cette commande ?', 'Executar este comando?'],
  'Zmienić pliki? ({count})': ['Change files? ({count})', 'Dateien ändern? ({count})', '¿Cambiar archivos? ({count})', 'Modifier des fichiers ? ({count})', 'Alterar ficheiros? ({count})'],
  'Zmienić pliki?': ['Change files?', 'Dateien ändern?', '¿Cambiar archivos?', 'Modifier des fichiers ?', 'Alterar ficheiros?'],
  'Użyć narzędzia {name}?': ['Use the tool {name}?', 'Werkzeug {name} verwenden?', '¿Usar la herramienta {name}?', 'Utiliser l\'outil {name} ?', 'Usar a ferramenta {name}?'],
  'Dać dostęp?': ['Give access?', 'Zugriff erlauben?', '¿Dar acceso?', 'Donner l\'accès ?', 'Dar acesso?'],
  'Zatwierdzić plan?': ['Approve the plan?', 'Plan freigeben?', '¿Aprobar el plan?', 'Approuver le plan ?', 'Aprovar o plano?'],
  'Odmówiono: {text}': ['Denied: {text}', 'Abgelehnt: {text}', 'Denegado: {text}', 'Refusé : {text}', 'Recusado: {text}'],
  'Czekające wiadomości: {count}': ['Waiting messages: {count}', 'Wartende Nachrichten: {count}', 'Mensajes en espera: {count}', 'Messages en attente : {count}', 'Mensagens em espera: {count}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
