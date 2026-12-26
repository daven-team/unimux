// What several parts of the app say in the calm look and no other table has.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const calmMessages = {
  // The commit button, while nothing is added by hand and else ("Zatwierdź zmiany" is a text of the databases too).
  'Zatwierdź wszystko': ['Commit everything', 'Alles committen', 'Confirmar todo', 'Tout valider', 'Confirmar tudo'],
  'Zatwierdź wszystko i wyślij': ['Commit everything and push', 'Alles committen und senden', 'Confirmar todo y enviar', 'Tout valider et envoyer', 'Confirmar tudo e enviar'],
  'Zatwierdź zmiany i wyślij': ['Commit changes and push', 'Änderungen committen und senden', 'Confirmar cambios y enviar', 'Valider les modifications et envoyer', 'Confirmar alterações e enviar'],
  'Zatwierdź wszystkie zmiany, także nowe pliki': ['Commit all changes, new files too', 'Alle Änderungen committen, auch neue Dateien', 'Confirmar todos los cambios, también los archivos nuevos', 'Valider toutes les modifications, nouveaux fichiers compris', 'Confirmar todas as alterações, também os ficheiros novos'],
  // Which projects have a template.
  'Pokaż we wszystkich projektach': ['Show in all projects', 'In allen Projekten zeigen', 'Mostrar en todos los proyectos', 'Afficher dans tous les projets', 'Mostrar em todos os projetos'],
  'Pokaż tylko w tym projekcie': ['Show only in this project', 'Nur in diesem Projekt zeigen', 'Mostrar solo en este proyecto', 'Afficher uniquement dans ce projet', 'Mostrar apenas neste projeto'],
  'Zamknąć komórkę z osobną kopią plików?': ['Close the cell with a separate copy of the files?', 'Zelle mit eigener Kopie der Dateien schließen?', '¿Cerrar la celda con una copia aparte de los archivos?', 'Fermer la cellule avec une copie séparée des fichiers ?', 'Fechar a célula com uma cópia separada dos ficheiros?'],
  // Beside "Aktualizacja czeka na koniec pracy".
  'Aktualizacja zacznie się sama, gdy nic nie będzie w toku.': ['The update starts by itself once nothing is in progress.', 'Das Update startet von selbst, sobald nichts mehr läuft.', 'La actualización empezará sola cuando no haya nada en curso.', 'La mise à jour démarre d’elle-même dès que plus rien n’est en cours.', 'A atualização começa sozinha quando nada estiver em curso.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
