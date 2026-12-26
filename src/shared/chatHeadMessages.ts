// The head of a chat, the choice of the model and an empty chat.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatHeadMessages = {
  // The menu "..." of a chat.
  'Zmień nazwę czatu': ['Rename chat', 'Chat umbenennen', 'Cambiar el nombre del chat', 'Renommer la conversation', 'Mudar o nome do chat'],
  'Uprawnienia: {level}': ['Permissions: {level}', 'Berechtigungen: {level}', 'Permisos: {level}', 'Autorisations : {level}', 'Permissões: {level}'],
  // The small link in front of a chat that another agent started; {name} is that agent.
  'Wróć do czatu: {name}': ['Back to the chat: {name}', 'Zurück zum Chat: {name}', 'Volver al chat: {name}', 'Retour à la conversation : {name}', 'Voltar ao chat: {name}'],
  'Nowy model zacznie od następnej wiadomości.': ['The new model starts with the next message.', 'Das neue Modell gilt ab der nächsten Nachricht.', 'El nuevo modelo empieza con el próximo mensaje.', 'Le nouveau modèle commencera au prochain message.', 'O novo modelo começa na próxima mensagem.'],
  // The permissions of a chat were changed while its agent works.
  'Nowe uprawnienia zaczną działać od następnej wiadomości. Aby zadziałały od razu, zatrzymaj agenta.': ['The new permissions start with the next message. To have them now, stop the agent.', 'Die neuen Berechtigungen gelten ab der nächsten Nachricht. Damit sie sofort gelten, stoppe den Agenten.', 'Los nuevos permisos empiezan con el próximo mensaje. Para aplicarlos ya, detén al agente.', 'Les nouvelles autorisations commenceront au prochain message. Pour les appliquer tout de suite, arrêtez l’agent.', 'As novas permissões começam na próxima mensagem. Para as aplicar já, pare o agente.'],
  // The word of the chats; the notice in the messages of a chat (`notices.rs`) has a key of its own.
  '{provider} nie pyta o zgodę: ten czat działa z pełnym dostępem.': ['{provider} does not ask for approval: this chat runs with full access.', '{provider} fragt nicht nach Freigaben: Dieser Chat läuft mit Vollzugriff.', '{provider} no pide aprobación: este chat funciona con acceso total.', '{provider} ne demande pas d’autorisation : cette conversation a un accès complet.', '{provider} não pede aprovação: este chat funciona com acesso total.'],

  // An empty chat. A click sends the example as it stands.
  'Przykłady': ['Examples', 'Beispiele', 'Ejemplos', 'Exemples', 'Exemplos'],
  'Kliknięcie wysyła. Shift+Enter wpisuje do wiadomości.': ['A click sends it. Shift+Enter puts it into the message.', 'Ein Klick sendet es. Umschalt+Enter setzt es in die Nachricht.', 'Un clic lo envía. Mayús+Enter lo pone en el mensaje.', 'Un clic l’envoie. Maj+Entrée le met dans le message.', 'Um clique envia. Shift+Enter coloca na mensagem.'],
  'Wpisuje do wiadomości.': ['Puts it into the message.', 'Setzt es in die Nachricht.', 'Lo pone en el mensaje.', 'Le met dans le message.', 'Coloca na mensagem.'],
  'Oprowadź mnie po tym projekcie': ['Show me around this project', 'Führe mich durch dieses Projekt', 'Enséñame este proyecto', 'Fais-moi visiter ce projet', 'Mostra-me este projeto'],
  'Sprawdź moje zmiany i wskaż błędy': ['Check my changes and point out mistakes', 'Prüfe meine Änderungen und zeige Fehler', 'Revisa mis cambios y señala los errores', 'Vérifie mes changements et signale les erreurs', 'Verifica as minhas alterações e aponta os erros'],
  'Zaproponuj, co poprawić najpierw': ['Suggest what to improve first', 'Schlage vor, was zuerst verbessert werden soll', 'Propón qué mejorar primero', 'Propose ce qu’il faut améliorer en premier', 'Sugere o que melhorar primeiro'],
  'Zapytaj mnie, jak masz pracować, i zapisz to w swoich instrukcjach': ['Ask me how you should work and save it in your instructions', 'Frag mich, wie du arbeiten sollst, und speichere es in deinen Anweisungen', 'Pregúntame cómo debes trabajar y guárdalo en tus instrucciones', 'Demande-moi comment tu dois travailler et note-le dans tes instructions', 'Pergunta-me como deves trabalhar e guarda isso nas tuas instruções'],

  // Before the first answer.
  'Zaloguj się do {provider}, żeby zacząć.': ['Sign in to {provider} to start.', 'Melde dich bei {provider} an, um zu beginnen.', 'Inicia sesión en {provider} para empezar.', 'Connectez-vous à {provider} pour commencer.', 'Inicie sessão em {provider} para começar.'],
  'Zanim {name} zacznie': ['Before {name} starts', 'Bevor {name} beginnt', 'Antes de que {name} empiece', 'Avant que {name} commence', 'Antes de {name} começar'],
  'Ufam temu folderowi': ['I trust this folder', 'Ich vertraue diesem Ordner', 'Confío en esta carpeta', 'Je fais confiance à ce dossier', 'Confio nesta pasta'],
  'Agenci będą mogli uruchamiać programy zapisane w plikach tego folderu.': ['Agents will be able to run programs named in the files of this folder.', 'Agenten können dann Programme ausführen, die in den Dateien dieses Ordners stehen.', 'Los agentes podrán ejecutar los programas indicados en los archivos de esta carpeta.', 'Les agents pourront exécuter les programmes indiqués dans les fichiers de ce dossier.', 'Os agentes poderão executar os programas indicados nos ficheiros desta pasta.'],
  'unimux używa Twojego konta Claude. Warunki Anthropic nie mówią o tym jasno.': ['unimux uses your Claude account. Anthropic’s terms are not clear about this.', 'unimux nutzt dein Claude-Konto. Die Bedingungen von Anthropic sind dazu nicht eindeutig.', 'unimux usa tu cuenta de Claude. Las condiciones de Anthropic no son claras al respecto.', 'unimux utilise votre compte Claude. Les conditions d’Anthropic ne sont pas claires à ce sujet.', 'O unimux usa a sua conta Claude. Os termos da Anthropic não são claros sobre isto.'],

  // No agent can work yet.
  'Którego agenta chcesz używać?': ['Which agent do you want to use?', 'Welchen Agenten möchtest du verwenden?', '¿Qué agente quieres usar?', 'Quel agent voulez-vous utiliser ?', 'Que agente quer usar?'],
  'Inne': ['Others', 'Andere', 'Otros', 'Autres', 'Outros'],

  // What the user asks the agent of a chat for, from the command palette.
  'Zapisz to, co zrobiliśmy, jako umiejętność.': ['Save what we did as a skill.', 'Speichere das, was wir gemacht haben, als Skill.', 'Guarda lo que hemos hecho como una habilidad.', 'Enregistre ce que nous avons fait comme compétence.', 'Guarda o que fizemos como uma habilidade.'],
  'Zrób z tej rozmowy agenta, który następnym razem zrobi to sam.': ['Turn this conversation into an agent that does it on its own next time.', 'Mach aus diesem Gespräch einen Agenten, der es nächstes Mal selbst erledigt.', 'Convierte esta conversación en un agente que la próxima vez lo haga solo.', 'Fais de cette conversation un agent qui le fera seul la prochaine fois.', 'Transforma esta conversa num agente que da próxima vez o faça sozinho.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
