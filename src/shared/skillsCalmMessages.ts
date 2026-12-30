// The page of the skills, and the ready skills, prompts and workflows where such a thing is made.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const skillsCalmMessages = {
  // The page.
  'Dodano umiejętność: {name}': ['Skill added: {name}', 'Skill hinzugefügt: {name}', 'Habilidad añadida: {name}', 'Compétence ajoutée : {name}', 'Habilidade adicionada: {name}'],
  'Otwórz wersję dla projektu': ['Open the version for the project', 'Die Version für das Projekt öffnen', 'Abrir la versión para el proyecto', 'Ouvrir la version pour le projet', 'Abrir a versão para o projeto'],
  'Zrób wersję dla projektu': ['Make a version for the project', 'Eine Version für das Projekt erstellen', 'Crear una versión para el proyecto', 'Créer une version pour le projet', 'Criar uma versão para o projeto'],
  'Ktoś zmienił kopię dla {providers}.': ['Someone changed the copy for {providers}.', 'Jemand hat die Kopie für {providers} geändert.', 'Alguien cambió la copia para {providers}.', 'Quelqu\'un a modifié la copie pour {providers}.', 'Alguém alterou a cópia para {providers}.'],
  'Kopia dla {providers} zostaje w zmienionej wersji.': ['The copy for {providers} stays in the changed version.', 'Die Kopie für {providers} bleibt in der geänderten Version.', 'La copia para {providers} se queda en la versión cambiada.', 'La copie pour {providers} reste dans la version modifiée.', 'A cópia para {providers} fica na versão alterada.'],
  'Dopóki jest zmieniona, nie dostaje Twoich poprawek. Przywrócenie Twojej wersji usuwa zmiany w kopii na dobre.': ['While it is changed, it does not get your edits. Restoring your version deletes the changes in the copy for good.', 'Solange sie geändert ist, bekommt sie deine Verbesserungen nicht. Wenn du deine Version wiederherstellst, sind die Änderungen in der Kopie endgültig weg.', 'Mientras esté cambiada, no recibe tus correcciones. Restaurar tu versión borra para siempre los cambios de la copia.', 'Tant qu\'elle est modifiée, elle ne reçoit pas vos corrections. Rétablir votre version efface définitivement les modifications de la copie.', 'Enquanto estiver alterada, não recebe as suas correções. Repor a sua versão apaga de vez as alterações da cópia.'],
  'Umiejętność jest wyłączona, ale ta kopia dalej działa. Usunięcie kasuje ją na dobre.': ['The skill is disabled, but this copy still works. Deleting it is for good.', 'Der Skill ist deaktiviert, aber diese Kopie wirkt weiter. Das Löschen ist endgültig.', 'La habilidad está desactivada, pero esta copia sigue funcionando. Al eliminarla, se borra para siempre.', 'La compétence est désactivée, mais cette copie fonctionne encore. La suppression est définitive.', 'A habilidade está desativada, mas esta cópia continua a funcionar. A eliminação é definitiva.'],
  'Zostaw zmienioną': ['Leave it changed', 'Geändert lassen', 'Dejar la cambiada', 'Garder la version modifiée', 'Deixar a alterada'],
  'Przywróć moją wersję': ['Restore my version', 'Meine Version wiederherstellen', 'Restaurar mi versión', 'Rétablir ma version', 'Repor a minha versão'],
  'Nie udało się zapisać kopii tej umiejętności dla {providers}. Otwórz ją, żeby spróbować ponownie.': ['The copy of this skill for {providers} could not be saved. Open the skill to try again.', 'Die Kopie dieses Skills für {providers} konnte nicht gespeichert werden. Öffne den Skill, um es erneut zu versuchen.', 'No se pudo guardar la copia de esta habilidad para {providers}. Abre la habilidad para volver a intentarlo.', 'Impossible d\'enregistrer la copie de cette compétence pour {providers}. Ouvrez la compétence pour réessayer.', 'Não foi possível guardar a cópia desta habilidade para {providers}. Abra a habilidade para tentar novamente.'],

  // The editor.
  'Czego ma nauczyć agenta?': ['What should it teach the agent?', 'Was soll er dem Agenten beibringen?', '¿Qué debe enseñar al agente?', 'Que doit-elle apprendre à l\'agent ?', 'O que deve ensinar ao agente?'],
  'Napisz, czego ma nauczyć agenta': ['Write what it should teach the agent', 'Schreib, was er dem Agenten beibringen soll', 'Escribe qué debe enseñar al agente', 'Écrivez ce qu\'elle doit apprendre à l\'agent', 'Escreva o que deve ensinar ao agente'],
  'Kiedy po nią sięgnąć i co wtedy zrobić': ['When to reach for it and what to do then', 'Wann er gebraucht wird und was dann zu tun ist', 'Cuándo recurrir a ella y qué hacer entonces', 'Quand s\'en servir et que faire alors', 'Quando recorrer a ela e o que fazer então'],
  'Dostępna dla: {providers}': ['Available to: {providers}', 'Verfügbar für: {providers}', 'Disponible para: {providers}', 'Disponible pour : {providers}', 'Disponível para: {providers}'],
  'Agenci zobaczą ją jako: {name}': ['Agents will see it as: {name}', 'Agenten sehen ihn als: {name}', 'Los agentes la verán como: {name}', 'Les agents la verront sous le nom : {name}', 'Os agentes vão vê-la como: {name}'],
  'Pokaż cały plik': ['Show the whole file', 'Die ganze Datei anzeigen', 'Mostrar todo el archivo', 'Afficher tout le fichier', 'Mostrar o ficheiro completo'],

  // The ready prompts and workflows.
  'Gotowe prompty': ['Ready prompts', 'Fertige Prompts', 'Prompts listos', 'Prompts prêts', 'Prompts prontos'],
  // The Library.
  'Miejsce na notatki i prompty': ['A place for notes and prompts', 'Ein Platz für Notizen und Prompts', 'Un lugar para notas y prompts', 'Un endroit pour vos notes et prompts', 'Um lugar para notas e prompts'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
