// What a chat agent may do without asking, and what the user allowed for good.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const consentMessages = {
  // The levels, with "Pełny dostęp".
  'Pyta': ['Asks', 'Fragt', 'Pregunta', 'Demande', 'Pergunta'],
  'Auto': ['Auto', 'Auto', 'Auto', 'Auto', 'Auto'],
  'Pracuje w projekcie bez pytania. Pyta przed tym, co może zaszkodzić lub wychodzi poza projekt.': ['Works in the project without asking. Asks before anything that can do harm or leaves the project.', 'Arbeitet im Projekt ohne Rückfrage. Fragt vor allem, was schaden kann oder das Projekt verlässt.', 'Trabaja en el proyecto sin preguntar. Pregunta antes de lo que puede causar daños o sale del proyecto.', 'Travaille dans le projet sans demander. Demande avant ce qui peut nuire ou sort du projet.', 'Trabalha no projeto sem perguntar. Pergunta antes do que pode causar danos ou sai do projeto.'],
  // The answers on a card.
  'Zezwól i zapamiętaj': ['Allow and remember', 'Erlauben und merken', 'Permitir y recordar', 'Autoriser et retenir', 'Permitir e lembrar'],
  'Zawsze zezwalaj na to polecenie': ['Always allow this command', 'Diesen Befehl immer erlauben', 'Permitir siempre este comando', 'Toujours autoriser cette commande', 'Permitir sempre este comando'],
  'Zawsze zezwalaj na {command} ...': ['Always allow {command} ...', '{command} ... immer erlauben', 'Permitir siempre {command} ...', 'Toujours autoriser {command} ...', 'Permitir sempre {command} ...'],
  'Zezwalaj na zmiany plików projektu': ['Allow changes to project files', 'Änderungen an Projektdateien erlauben', 'Permitir cambios en los archivos del proyecto', 'Autoriser les modifications des fichiers du projet', 'Permitir alterações aos ficheiros do projeto'],
  'Zawsze zezwalaj na {tool}': ['Always allow {tool}', '{tool} immer erlauben', 'Permitir siempre {tool}', 'Toujours autoriser {tool}', 'Permitir sempre {tool}'],
  'Nie udało się zapamiętać zgody: {error}': ['The permission could not be remembered: {error}', 'Die Erlaubnis konnte nicht gemerkt werden: {error}', 'No se pudo recordar el permiso: {error}', 'Impossible de retenir l’autorisation : {error}', 'Não foi possível lembrar a autorização: {error}'],
  // The list in Settings.
  'Zapamiętane zgody': ['Remembered permissions', 'Gemerkte Erlaubnisse', 'Permisos recordados', 'Autorisations retenues', 'Autorizações lembradas'],
  'Brak zapamiętanych zgód': ['No remembered permissions', 'Keine gemerkten Erlaubnisse', 'No hay permisos recordados', 'Aucune autorisation retenue', 'Sem autorizações lembradas'],
  'Zmiany plików projektu': ['Changes to project files', 'Änderungen an Projektdateien', 'Cambios en los archivos del proyecto', 'Modifications des fichiers du projet', 'Alterações aos ficheiros do projeto'],
  'Cofnij zgodę: {name}': ['Take back the permission: {name}', 'Erlaubnis zurücknehmen: {name}', 'Retirar el permiso: {name}', 'Retirer l’autorisation : {name}', 'Retirar a autorização: {name}'],
  'Nie udało się cofnąć zgody: {error}': ['The permission could not be taken back: {error}', 'Die Erlaubnis konnte nicht zurückgenommen werden: {error}', 'No se pudo retirar el permiso: {error}', 'Impossible de retirer l’autorisation : {error}', 'Não foi possível retirar a autorização: {error}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
