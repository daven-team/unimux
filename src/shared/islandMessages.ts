// The pill at the top of the screen.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const islandMessages = {
  'i jeszcze {n}': ['and {n} more', 'und {n} weitere', 'y {n} más', 'et {n} de plus', 'e mais {n}'],
  'Chce uruchomić polecenie': ['Wants to run a command', 'Möchte einen Befehl ausführen', 'Quiere ejecutar un comando', 'Veut exécuter une commande', 'Quer executar um comando'],
  'Chce zmienić pliki': ['Wants to change files', 'Möchte Dateien ändern', 'Quiere cambiar archivos', 'Veut modifier des fichiers', 'Quer alterar ficheiros'],
  'Chce użyć narzędzia: {name}': ['Wants to use a tool: {name}', 'Möchte ein Werkzeug nutzen: {name}', 'Quiere usar una herramienta: {name}', 'Veut utiliser un outil : {name}', 'Quer usar uma ferramenta: {name}'],
  'Chce skorzystać z internetu': ['Wants to use the internet', 'Möchte das Internet nutzen', 'Quiere usar internet', 'Veut utiliser Internet', 'Quer usar a internet'],
  'Chce odczytać pliki': ['Wants to read files', 'Möchte Dateien lesen', 'Quiere leer archivos', 'Veut lire des fichiers', 'Quer ler ficheiros'],
  'Chce użyć umiejętności': ['Wants to use a skill', 'Möchte einen Skill nutzen', 'Quiere usar una habilidad', 'Veut utiliser une compétence', 'Quer usar uma habilidade'],
  'Chce uruchomić innego agenta': ['Wants to start another agent', 'Möchte einen weiteren Agenten starten', 'Quiere iniciar otro agente', 'Veut lancer un autre agent', 'Quer iniciar outro agente'],
  'Chce zatwierdzenia planu': ['Wants its plan approved', 'Möchte, dass du den Plan freigibst', 'Quiere que apruebes el plan', 'Demande d’approuver le plan', 'Quer que aprove o plano'],
  'Chce więcej uprawnień': ['Wants more access', 'Möchte mehr Zugriff', 'Quiere más acceso', 'Demande plus d’accès', 'Quer mais acesso'],
  // How long a command may run, like "At most 10 min".
  'Najdłużej {time}': ['At most {time}', 'Höchstens {time}', 'Como máximo {time}', '{time} au maximum', 'No máximo {time}'],
  'Limit do {time}.': ['Limit until {time}.', 'Limit bis {time}.', 'Límite hasta {time}.', 'Limite jusqu’à {time}.', 'Limite até {time}.'],
  'Ruszy sam.': ['It continues by itself.', 'Es geht von selbst weiter.', 'Seguirá solo.', 'Il reprendra tout seul.', 'Ele continua sozinho.'],
  'Nie wysłano. Spróbuj ponownie.': ['Not sent. Try again.', 'Nicht gesendet. Versuche es noch einmal.', 'No se envió. Inténtalo de nuevo.', 'Non envoyé. Réessayez.', 'Não enviado. Tente de novo.'],
  'Ukryj na godzinę': ['Hide for an hour', 'Für eine Stunde ausblenden', 'Ocultar una hora', 'Masquer pendant une heure', 'Ocultar por uma hora'],
  'Ukryj do jutra': ['Hide until tomorrow', 'Bis morgen ausblenden', 'Ocultar hasta mañana', 'Masquer jusqu’à demain', 'Ocultar até amanhã'],
  'Wyłącz wyspę': ['Turn off the island', 'Insel ausschalten', 'Desactivar la isla', 'Désactiver l’îlot', 'Desativar a ilha'],
  'Włącz wyspę': ['Turn on the island', 'Insel einschalten', 'Activar la isla', 'Activer l’îlot', 'Ativar a ilha'],
  'Wyspa jest wyłączona. Włączysz ją w menu Widok.': ['The island is off. Turn it on in the View menu.', 'Die Insel ist aus. Im Menü Ansicht schaltest du sie ein.', 'La isla está desactivada. Actívala en el menú Ver.', 'L’îlot est désactivé. Activez-le dans le menu Affichage.', 'A ilha está desativada. Ative-a no menu Ver.'],
  'Wyspa jest włączona. Zobaczysz ją u góry ekranu, gdy miejsce będzie wolne.': ['The island is on. You will see it at the top of the screen when there is room.', 'Die Insel ist an. Du siehst sie oben am Bildschirm, sobald dort Platz ist.', 'La isla está activada. La verás en la parte superior de la pantalla cuando haya sitio.', 'L’îlot est activé. Vous le verrez en haut de l’écran quand la place sera libre.', 'A ilha está ativada. Vai vê-la no topo do ecrã quando houver espaço.'],
  // Said once the island stands over maximised programs too.
  'Wyspa jest włączona. Zobaczysz ją u góry ekranu.': ['The island is on. You will see it at the top of the screen.', 'Die Insel ist an. Du siehst sie oben am Bildschirm.', 'La isla está activada. La verás en la parte superior de la pantalla.', 'L’îlot est activé. Vous le verrez en haut de l’écran.', 'A ilha está ativada. Vai vê-la no topo do ecrã.'],
  // Before an agent has ever worked.
  'Wyspa jest włączona. Pokaże się, gdy agent zacznie pracę.': ['The island is on. It appears once an agent starts working.', 'Die Insel ist an. Sie erscheint, sobald ein Agent arbeitet.', 'La isla está activada. Aparecerá cuando un agente empiece a trabajar.', 'L’îlot est activé. Il apparaîtra dès qu’un agent se mettra au travail.', 'A ilha está ativada. Aparece assim que um agente começar a trabalhar.'],
  // The word of a sign beside a face; the other signs have theirs in the chat.
  'Czyta pliki': ['Reading files', 'Liest Dateien', 'Leyendo archivos', 'Lit des fichiers', 'A ler ficheiros'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
