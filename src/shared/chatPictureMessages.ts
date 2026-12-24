// Pictures and files as the chat shows them: the cards, the viewer, and pictures and links inside an answer.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatPictureMessages = {
  // The cards. The first three follow the name of a file for a screen reader.
  'od agenta': ['from the agent', 'vom Agenten', 'del agente', 'de l\'agent', 'do agente'],
  'utworzony przez agenta': ['made by the agent', 'vom Agenten erstellt', 'creada por el agente', 'créée par l\'agent', 'criada pelo agente'],
  'agent go obejrzał': ['the agent looked at it', 'der Agent hat es angesehen', 'el agente la ha visto', 'l\'agent l\'a regardée', 'o agente viu-a'],
  'i jeszcze {count}': ['and {count} more', 'und {count} weitere', 'y {count} más', 'et {count} de plus', 'e mais {count}'],
  'Duży obraz. Kliknij, żeby go zobaczyć.': ['Large picture. Click to see it.', 'Großes Bild. Klicke, um es zu sehen.', 'Imagen grande. Haz clic para verla.', 'Grande image. Cliquez pour la voir.', 'Imagem grande. Clique para a ver.'],
  'Nie udało się pokazać tego obrazu.': ['This picture could not be shown.', 'Dieses Bild konnte nicht angezeigt werden.', 'No se pudo mostrar esta imagen.', 'Cette image n\'a pas pu être affichée.', 'Não foi possível mostrar esta imagem.'],
  'kopia z czatu': ['copy from the chat', 'Kopie aus dem Chat', 'copia del chat', 'copie du chat', 'cópia do chat'],
  'Ten plik może coś uruchomić, więc unimux tylko pokazał go w folderze.': ['This file can run something, so unimux only showed it in its folder.', 'Diese Datei kann etwas ausführen, daher hat unimux sie nur im Ordner gezeigt.', 'Este archivo puede ejecutar algo, así que unimux solo lo ha mostrado en su carpeta.', 'Ce fichier peut exécuter quelque chose, unimux l\'a donc seulement montré dans son dossier.', 'Este ficheiro pode executar algo, por isso o unimux só o mostrou na pasta.'],
  'Otwarto kopię z czatu, bo oryginał się zmienił albo go nie ma.': ['Opened the copy from the chat, as the original has changed or is gone.', 'Die Kopie aus dem Chat wurde geöffnet, weil das Original geändert wurde oder fehlt.', 'Se ha abierto la copia del chat, porque el original ha cambiado o ya no está.', 'La copie du chat a été ouverte, car l\'original a changé ou n\'existe plus.', 'Foi aberta a cópia do chat, porque o original mudou ou já não existe.'],
  'To kopia z czatu, bo oryginał się zmienił albo go nie ma.': ['This is the copy from the chat, as the original has changed or is gone.', 'Das ist die Kopie aus dem Chat, weil das Original geändert wurde oder fehlt.', 'Esta es la copia del chat, porque el original ha cambiado o ya no está.', 'C\'est la copie du chat, car l\'original a changé ou n\'existe plus.', 'Esta é a cópia do chat, porque o original mudou ou já não existe.'],
  // The viewer ('Powiększ', 'Pomniejsz' and 'Zapisz jako…' are those of the menu bar).
  'Poprzedni obraz': ['Previous picture', 'Vorheriges Bild', 'Imagen anterior', 'Image précédente', 'Imagem anterior'],
  'Następny obraz': ['Next picture', 'Nächstes Bild', 'Imagen siguiente', 'Image suivante', 'Imagem seguinte'],
  'Pokaż cały obraz': ['Show the whole picture', 'Ganzes Bild anzeigen', 'Mostrar la imagen entera', 'Afficher l\'image entière', 'Mostrar a imagem inteira'],
  '{n} z {total}': ['{n} of {total}', '{n} von {total}', '{n} de {total}', '{n} sur {total}', '{n} de {total}'],
  // Inside an answer. The first follows the name of a picture.
  'nie udało się tu pokazać': ['could not be shown here', 'konnte hier nicht angezeigt werden', 'no se pudo mostrar aquí', 'n\'a pas pu être affichée ici', 'não foi possível mostrar aqui'],
  'Ten plik leży poza projektem': ['This file is outside the project', 'Diese Datei liegt außerhalb des Projekts', 'Este archivo está fuera del proyecto', 'Ce fichier est en dehors du projet', 'Este ficheiro está fora do projeto'],
  'Nie znaleziono tego pliku.': ['This file was not found.', 'Diese Datei wurde nicht gefunden.', 'No se encontró este archivo.', 'Ce fichier est introuvable.', 'Este ficheiro não foi encontrado.'],
  'To jest folder, nie plik.': ['This is a folder, not a file.', 'Das ist ein Ordner, keine Datei.', 'Es una carpeta, no un archivo.', 'C\'est un dossier, pas un fichier.', 'Isto é uma pasta, não um ficheiro.'],
  'Ten link prowadzi do innego komputera. unimux go nie otworzy.': ['This link leads to another computer. unimux will not open it.', 'Dieser Link führt zu einem anderen Computer. unimux öffnet ihn nicht.', 'Este enlace lleva a otro ordenador. unimux no lo abrirá.', 'Ce lien mène à un autre ordinateur. unimux ne l\'ouvrira pas.', 'Esta ligação leva a outro computador. O unimux não a abre.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
