// The pill at the top of the screen.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const islandMessages = {
  'Pokaż lub ukryj wyspę': ['Show or hide the island', 'Insel ein- oder ausblenden', 'Mostrar u ocultar la isla', 'Afficher ou masquer l’îlot', 'Mostrar ou ocultar a ilha'],
  'i jeszcze {n}': ['and {n} more', 'und {n} weitere', 'y {n} más', 'et {n} de plus', 'e mais {n}'],
  'Chce uruchomić polecenie': ['Wants to run a command', 'Möchte einen Befehl ausführen', 'Quiere ejecutar un comando', 'Veut exécuter une commande', 'Quer executar um comando'],
  'Chce zmienić pliki': ['Wants to change files', 'Möchte Dateien ändern', 'Quiere cambiar archivos', 'Veut modifier des fichiers', 'Quer alterar ficheiros'],
  'Chce użyć narzędzia: {name}': ['Wants to use a tool: {name}', 'Möchte ein Werkzeug nutzen: {name}', 'Quiere usar una herramienta: {name}', 'Veut utiliser un outil : {name}', 'Quer usar uma ferramenta: {name}'],
  'Limit do {time}.': ['Limit until {time}.', 'Limit bis {time}.', 'Límite hasta las {time}.', 'Limite jusqu’à {time}.', 'Limite até {time}.'],
  'Ruszy sam.': ['It continues by itself.', 'Es geht von selbst weiter.', 'Seguirá solo.', 'Il reprendra tout seul.', 'Ele continua sozinho.'],
  'Nie wysłano. Spróbuj ponownie.': ['Not sent. Try again.', 'Nicht gesendet. Versuche es noch einmal.', 'No se envió. Inténtalo de nuevo.', 'Non envoyé. Réessaie.', 'Não enviado. Tente de novo.'],
  'Ukryj na godzinę': ['Hide for an hour', 'Für eine Stunde ausblenden', 'Ocultar una hora', 'Masquer pendant une heure', 'Ocultar por uma hora'],
  'Ukryj do jutra': ['Hide until tomorrow', 'Bis morgen ausblenden', 'Ocultar hasta mañana', 'Masquer jusqu’à demain', 'Ocultar até amanhã'],
  'Wyłącz wyspę': ['Turn off the island', 'Insel ausschalten', 'Desactivar la isla', 'Désactiver l’îlot', 'Desativar a ilha'],
  'Wyspa jest wyłączona. Włączysz ją w Ustawieniach.': ['The island is off. Turn it on in Settings.', 'Die Insel ist aus. Einschalten in den Einstellungen.', 'La isla está desactivada. Actívala en Ajustes.', 'L’îlot est désactivé. Active-le dans les Réglages.', 'A ilha está desativada. Ative-a nas Definições.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
