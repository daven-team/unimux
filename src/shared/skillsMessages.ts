// Skills: the skill catalog, installing, enabling and editing skills.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const skillsMessages = {
  // The page and its rows.
  'Nowa umiejętność': ['New skill', 'Neuer Skill', 'Nueva habilidad', 'Nouvelle compétence', 'Nova habilidade'],
  'Szukaj umiejętności': ['Search skills', 'Skills suchen', 'Buscar habilidades', 'Rechercher des compétences', 'Pesquisar habilidades'],
  'Nie ma jeszcze umiejętności': ['There are no skills yet', 'Es gibt noch keine Skills', 'Todavía no hay habilidades', 'Il n\'y a pas encore de compétences', 'Ainda não há habilidades'],
  'wyłączona': ['disabled', 'deaktiviert', 'desactivada', 'désactivée', 'desativada'],
  'Włącz': ['Enable', 'Aktivieren', 'Activar', 'Activer', 'Ativar'],
  'Akcje umiejętności {name}': ['Actions for the skill {name}', 'Aktionen für den Skill {name}', 'Acciones de la habilidad {name}', 'Actions de la compétence {name}', 'Ações da habilidade {name}'],

  // The copies for CLIs that do not read the Claude folder.
  'Kopia dla {providers} zostaje w Twojej wersji i nie jest aktualizowana.': ['The copy for {providers} stays in your version and is not updated.', 'Die Kopie für {providers} bleibt in deiner Version und wird nicht aktualisiert.', 'La copia para {providers} se queda en tu versión y no se actualiza.', 'La copie pour {providers} reste dans votre version et n\'est pas mise à jour.', 'A cópia para {providers} fica na sua versão e não é atualizada.'],
  'Nie ma aktualnej kopii dla {providers}.': ['There is no current copy for {providers}.', 'Es gibt keine aktuelle Kopie für {providers}.', 'No hay una copia actual para {providers}.', 'Il n\'y a pas de copie à jour pour {providers}.', 'Não há uma cópia atual para {providers}.'],
  'Zachowaj': ['Keep', 'Behalten', 'Conservar', 'Conserver', 'Manter'],
  'Utwórz kopię': ['Create the copy', 'Kopie erstellen', 'Crear la copia', 'Créer la copie', 'Criar a cópia'],

  // The editor and the questions.
  'Miejsce': ['Location', 'Speicherort', 'Ubicación', 'Emplacement', 'Localização'],
  'Kopia ma tylko plik SKILL.md, bez innych plików umiejętności.': ['The copy has only the SKILL.md file, without the other files of the skill.', 'Die Kopie enthält nur die Datei SKILL.md, ohne die anderen Dateien des Skills.', 'La copia solo tiene el archivo SKILL.md, sin los demás archivos de la habilidad.', 'La copie ne contient que le fichier SKILL.md, sans les autres fichiers de la compétence.', 'A cópia tem apenas o ficheiro SKILL.md, sem os outros ficheiros da habilidade.'],
  'Zmiany w tej umiejętności nie zostały zapisane.': ['The changes to this skill have not been saved.', 'Die Änderungen an diesem Skill wurden nicht gespeichert.', 'Los cambios de esta habilidad no se han guardado.', 'Les modifications de cette compétence n\'ont pas été enregistrées.', 'As alterações desta habilidade não foram guardadas.'],
  'Usunąć umiejętność {name}?': ['Delete the skill {name}?', 'Skill {name} löschen?', '¿Eliminar la habilidad {name}?', 'Supprimer la compétence {name} ?', 'Eliminar a habilidade {name}?'],
  'Folder {path} trafi do kosza ze wszystkimi plikami.': ['The folder {path} goes to the trash with all its files.', 'Der Ordner {path} kommt mit allen Dateien in den Papierkorb.', 'La carpeta {path} irá a la papelera con todos sus archivos.', 'Le dossier {path} ira à la corbeille avec tous ses fichiers.', 'A pasta {path} vai para o lixo com todos os ficheiros.'],
  'Korzystają z niej agenci: {agents}.': ['Agents that use it: {agents}.', 'Agenten, die ihn verwenden: {agents}.', 'Agentes que la usan: {agents}.', 'Agents qui l\'utilisent : {agents}.', 'Agentes que a usam: {agents}.'],

  // What is wrong with a skill or a change.
  'Umiejętność o tej nazwie już istnieje': ['A skill with this name already exists', 'Ein Skill mit diesem Namen existiert bereits', 'Ya existe una habilidad con este nombre', 'Une compétence portant ce nom existe déjà', 'Já existe uma habilidade com este nome'],
  'Nie zapisano umiejętności, bo plik SKILL.md jest nieprawidłowy.': ['The skill was not saved because the SKILL.md file is not valid.', 'Der Skill wurde nicht gespeichert, weil die Datei SKILL.md ungültig ist.', 'La habilidad no se guardó porque el archivo SKILL.md no es válido.', 'La compétence n\'a pas été enregistrée, car le fichier SKILL.md n\'est pas valide.', 'A habilidade não foi guardada porque o ficheiro SKILL.md não é válido.'],
  'Tej umiejętności nie można zmienić.': ['This skill cannot be changed.', 'Dieser Skill kann nicht geändert werden.', 'Esta habilidad no se puede cambiar.', 'Cette compétence ne peut pas être modifiée.', 'Esta habilidade não pode ser alterada.'],
  'Nie udało się odczytać ani zapisać plików umiejętności.': ['The files of the skill could not be read or written.', 'Die Dateien des Skills konnten nicht gelesen oder geschrieben werden.', 'No se pudieron leer ni escribir los archivos de la habilidad.', 'Impossible de lire ou d\'écrire les fichiers de la compétence.', 'Não foi possível ler nem escrever os ficheiros da habilidade.'],
  'Nazwa w pliku ({detail}) różni się od nazwy folderu. Zmień jedną z nich.': ['The name in the file ({detail}) differs from the folder name. Change one of them.', 'Der Name in der Datei ({detail}) weicht vom Ordnernamen ab. Ändere einen von beiden.', 'El nombre del archivo ({detail}) es distinto del nombre de la carpeta. Cambia uno de los dos.', 'Le nom dans le fichier ({detail}) diffère du nom du dossier. Modifiez l\'un des deux.', 'O nome no ficheiro ({detail}) é diferente do nome da pasta. Altere um deles.'],
  'Agent z tą umiejętnością działa na {detail}. Ten dostawca sam jej nie czyta, więc agent dostaje ścieżkę do pliku.': ['An agent with this skill runs on {detail}. This provider does not read it by itself, so the agent gets the path to the file.', 'Ein Agent mit diesem Skill läuft auf {detail}. Dieser Anbieter liest ihn nicht selbst, daher bekommt der Agent den Pfad zur Datei.', 'Un agente con esta habilidad funciona con {detail}. Este proveedor no la lee por sí mismo, así que el agente recibe la ruta del archivo.', 'Un agent doté de cette compétence fonctionne avec {detail}. Ce fournisseur ne la lit pas lui-même, donc l\'agent reçoit le chemin du fichier.', 'Um agente com esta habilidade funciona com {detail}. Este fornecedor não a lê por si, por isso o agente recebe o caminho do ficheiro.'],
  'Jest też wyłączona umiejętność o tej nazwie: {detail}': ['There is also a disabled skill with this name: {detail}', 'Es gibt auch einen deaktivierten Skill mit diesem Namen: {detail}', 'También hay una habilidad desactivada con este nombre: {detail}', 'Il y a aussi une compétence désactivée portant ce nom : {detail}', 'Também há uma habilidade desativada com este nome: {detail}'],

} as const satisfies Record<string, readonly [string, string, string, string, string]>;
