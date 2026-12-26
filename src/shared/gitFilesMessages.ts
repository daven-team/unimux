// Redis, Git and the files.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const gitFilesMessages = {
  // Git: the one button that gets and sends, and the question before every push.
  'Synchronizuj': ['Sync', 'Synchronisieren', 'Sincronizar', 'Synchroniser', 'Sincronizar'],
  'Pobierz {behind}, wyślij {ahead}': ['Pull {behind}, push {ahead}', '{behind} holen, {ahead} senden', 'Recibir {behind}, enviar {ahead}', 'Recevoir {behind}, envoyer {ahead}', 'Receber {behind}, enviar {ahead}'],
  'Pobierz {behind}': ['Pull {behind}', '{behind} holen', 'Recibir {behind}', 'Recevoir {behind}', 'Receber {behind}'],
  'Wyślij {ahead}': ['Push {ahead}', '{ahead} senden', 'Enviar {ahead}', 'Envoyer {ahead}', 'Enviar {ahead}'],
  'Wyślij gałąź': ['Push the branch', 'Branch senden', 'Enviar la rama', 'Envoyer la branche', 'Enviar o ramo'],
  'Wyślij': ['Push', 'Senden', 'Enviar', 'Envoyer', 'Enviar'],
  'Wysłać 1 commit?': ['Push 1 commit?', '1 Commit senden?', '¿Enviar 1 commit?', 'Envoyer 1 commit ?', 'Enviar 1 commit?'],
  'Wysłać {n} commity?': ['Push {n} commits?', '{n} Commits senden?', '¿Enviar {n} commits?', 'Envoyer {n} commits ?', 'Enviar {n} commits?'],
  'Wysłać {n} commitów?': ['Push {n} commits?', '{n} Commits senden?', '¿Enviar {n} commits?', 'Envoyer {n} commits ?', 'Enviar {n} commits?'],
  'Wysłać gałąź?': ['Push the branch?', 'Branch senden?', '¿Enviar la rama?', 'Envoyer la branche ?', 'Enviar o ramo?'],
  'Gałąź {branch} trafi do {target} ({url}).': ['The branch {branch} goes to {target} ({url}).', 'Der Branch {branch} geht nach {target} ({url}).', 'La rama {branch} va a {target} ({url}).', 'La branche {branch} va vers {target} ({url}).', 'O ramo {branch} vai para {target} ({url}).'],
  'Nowe commity: {count}.': ['New commits: {count}.', 'Neue Commits: {count}.', 'Commits nuevos: {count}.', 'Nouveaux commits : {count}.', 'Novos commits: {count}.'],
  'Te same miejsca zmieniono u Ciebie i na serwerze. Nic się nie zmieniło, połącz gałęzie w terminalu (git pull).': ['The same places changed here and on the server. Nothing was changed, join the branches in a terminal (git pull).', 'Dieselben Stellen wurden hier und auf dem Server geändert. Nichts wurde verändert, führe die Branches im Terminal zusammen (git pull).', 'Las mismas partes cambiaron aquí y en el servidor. No se ha modificado nada, une las ramas en un terminal (git pull).', 'Les mêmes endroits ont changé ici et sur le serveur. Rien n’a été modifié, fusionnez les branches dans un terminal (git pull).', 'As mesmas partes mudaram aqui e no servidor. Nada foi alterado, junte os ramos num terminal (git pull).'],
  'Szukaj w historii': ['Search the history', 'Verlauf durchsuchen', 'Buscar en el historial', 'Rechercher dans l’historique', 'Procurar no histórico'],
  'Ten folder nie ma jeszcze repozytorium': ['This folder has no repository yet', 'Dieser Ordner hat noch kein Repository', 'Esta carpeta aún no tiene repositorio', 'Ce dossier n’a pas encore de dépôt', 'Esta pasta ainda não tem repositório'],
  'Poprzednia zmiana': ['Previous change', 'Vorherige Änderung', 'Cambio anterior', 'Modification précédente', 'Alteração anterior'],
  'Następna zmiana': ['Next change', 'Nächste Änderung', 'Cambio siguiente', 'Modification suivante', 'Alteração seguinte'],

  // Files.
  'Kosz tego nie przyjmie: {names}. Tego nie da się cofnąć.': ['The trash cannot take this: {names}. This cannot be undone.', 'Der Papierkorb nimmt das nicht auf: {names}. Das lässt sich nicht rückgängig machen.', 'La papelera no puede guardar esto: {names}. No se puede deshacer.', 'La corbeille ne peut pas prendre ceci : {names}. C’est irréversible.', 'O lixo não aceita isto: {names}. Não é possível anular.'],
  'W środku jest repozytorium Git: {names}.': ['There is a Git repository inside: {names}.', 'Darin liegt ein Git-Repository: {names}.', 'Dentro hay un repositorio Git: {names}.', 'Un dépôt Git se trouve à l’intérieur : {names}.', 'Há um repositório Git lá dentro: {names}.'],
  'Usunięto: {count}': ['Deleted: {count}', 'Gelöscht: {count}', 'Eliminados: {count}', 'Supprimés : {count}', 'Eliminados: {count}'],
  'Nowy plik lub folder': ['New file or folder', 'Neue Datei oder neuer Ordner', 'Nuevo archivo o carpeta', 'Nouveau fichier ou dossier', 'Novo ficheiro ou pasta'],
  'Źródło': ['Source', 'Quelltext', 'Código', 'Source', 'Fonte'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
