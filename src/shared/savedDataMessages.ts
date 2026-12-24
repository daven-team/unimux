// Saved data that was damaged (the notices of the Rust side, unimux-app/src/saved_data.rs) and the folder it is in.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const savedDataMessages = {
  'Plik z projektami i ustawieniami był uszkodzony, więc unimux wczytał ostatnią kopię zapasową. Uszkodzony plik to {file}.': [
    'The file with your projects and settings was damaged, so unimux loaded the last backup. The damaged file is {file}.',
    'Die Datei mit deinen Projekten und Einstellungen war beschädigt, deshalb hat unimux die letzte Sicherung geladen. Die beschädigte Datei ist {file}.',
    'El archivo con tus proyectos y ajustes estaba dañado, así que unimux ha cargado la última copia de seguridad. El archivo dañado es {file}.',
    'Le fichier de vos projets et réglages était endommagé ; unimux a donc chargé la dernière sauvegarde. Le fichier endommagé est {file}.',
    'O ficheiro com os seus projetos e definições estava danificado, por isso o unimux carregou a última cópia de segurança. O ficheiro danificado é {file}.',
  ],
  'Plik z projektami i ustawieniami był uszkodzony, więc unimux zaczyna od nowa. Uszkodzony plik to {file}.': [
    'The file with your projects and settings was damaged, so unimux starts fresh. The damaged file is {file}.',
    'Die Datei mit deinen Projekten und Einstellungen war beschädigt, deshalb fängt unimux neu an. Die beschädigte Datei ist {file}.',
    'El archivo con tus proyectos y ajustes estaba dañado, así que unimux empieza de cero. El archivo dañado es {file}.',
    'Le fichier de vos projets et réglages était endommagé ; unimux repart donc de zéro. Le fichier endommagé est {file}.',
    'O ficheiro com os seus projetos e definições estava danificado, por isso o unimux começa do zero. O ficheiro danificado é {file}.',
  ],
  'Nie udało się odczytać listy wątków, więc jest pusta. Rozmowy zostały na dysku, a kopia listy to {file}.': [
    'The list of threads could not be read, so it is empty. The conversations are still on disk, and a copy of the list is {file}.',
    'Die Liste der Threads konnte nicht gelesen werden und ist deshalb leer. Die Gespräche sind noch auf dem Datenträger, eine Kopie der Liste ist {file}.',
    'No se pudo leer la lista de hilos, por eso está vacía. Las conversaciones siguen en el disco y la copia de la lista es {file}.',
    'La liste des fils n’a pas pu être lue, elle est donc vide. Les conversations sont toujours sur le disque et la copie de la liste est {file}.',
    'Não foi possível ler a lista de threads, por isso está vazia. As conversas continuam no disco e a cópia da lista é {file}.',
  ],
  'Nie udało się odczytać części listy wątków. Rozmowy zostały na dysku, a kopia listy to {file}.': [
    'Part of the list of threads could not be read. The conversations are still on disk, and a copy of the list is {file}.',
    'Ein Teil der Liste der Threads konnte nicht gelesen werden. Die Gespräche sind noch auf dem Datenträger, eine Kopie der Liste ist {file}.',
    'No se pudo leer una parte de la lista de hilos. Las conversaciones siguen en el disco y la copia de la lista es {file}.',
    'Une partie de la liste des fils n’a pas pu être lue. Les conversations sont toujours sur le disque et la copie de la liste est {file}.',
    'Não foi possível ler parte da lista de threads. As conversas continuam no disco e a cópia da lista é {file}.',
  ],
  'Część zapisanych danych była uszkodzona i może jej brakować. Kopia pliku to {file}.': [
    'Some saved data was damaged and may be missing. A copy of the file is {file}.',
    'Ein Teil der gespeicherten Daten war beschädigt und fehlt möglicherweise. Eine Kopie der Datei ist {file}.',
    'Una parte de los datos guardados estaba dañada y puede faltar. La copia del archivo es {file}.',
    'Une partie des données enregistrées était endommagée et peut manquer. La copie du fichier est {file}.',
    'Parte dos dados guardados estava danificada e pode faltar. A cópia do ficheiro é {file}.',
  ],
  // Settings > Ogólne.
  'Folder danych': ['Data folder', 'Datenordner', 'Carpeta de datos', 'Dossier de données', 'Pasta de dados'],
  'Otwórz folder danych': ['Open data folder', 'Datenordner öffnen', 'Abrir carpeta de datos', 'Ouvrir le dossier de données', 'Abrir pasta de dados'],
  'Projekty, ustawienia i rozmowy trybu Agent są zapisane w tym folderze. Tu trafiają też kopie uszkodzonych plików.': [
    'Your projects, settings and Agent mode conversations are saved in this folder. Copies of damaged files are kept here too.',
    'In diesem Ordner sind deine Projekte, Einstellungen und Gespräche des Agentenmodus gespeichert. Auch Kopien beschädigter Dateien liegen hier.',
    'En esta carpeta se guardan tus proyectos, ajustes y conversaciones del modo Agente. Aquí están también las copias de archivos dañados.',
    'Vos projets, réglages et conversations du mode Agent sont enregistrés dans ce dossier. Les copies de fichiers endommagés s’y trouvent aussi.',
    'Os seus projetos, definições e conversas do modo Agente são guardados nesta pasta. As cópias de ficheiros danificados também ficam aqui.',
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
