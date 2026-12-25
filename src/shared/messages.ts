// Each row contains English, German, Spanish, French and Portuguese translations.
// Polish uses the source message (the key). Placeholders must match across a row.
import { accountSwitchMessages } from './accountSwitchMessages';
import { agentModeMessages } from './agentModeMessages';
import { agentWorkMessages } from './agentWorkMessages';
import { alertMessages } from './alertMessages';
import { automationMessages } from './automationMessages';
import { cliMessages } from './cliMessages';
import { codexMessages } from './codexMessages';
import { contextMessages } from './contextMessages';
import { convSearchMessages } from './convSearchMessages';
import { convExportMessages } from './convExportMessages';
import { dbMessages } from './dbMessages';
import { delegationMessages } from './delegationMessages';
import { redisMessages } from './redisMessages';
import { dbUiMessages } from './dbUiMessages';
import { detachMessages } from './detachMessages';
import { filesMessages } from './filesMessages';
import { findMessages } from './findMessages';
import { gitMessages } from './gitMessages';
import { gitSetupMessages } from './gitSetupMessages';
import { gitSummaryMessages } from './gitSummaryMessages';
import { githubMessages } from './githubMessages';
import { gridMessages } from './gridMessages';
import { templateMessages } from './templateMessages';
import { macUpdateMessages } from './macUpdateMessages';
import { monitorMessages } from './monitorMessages';
import { notesMessages } from './notesMessages';
import { snippetMessages } from './snippetMessages';
import { perfMessages } from './perfMessages';
import { polishMessages } from './polishMessages';
import { queueMessages } from './queueMessages';
import { agentPromptMessages } from './agentPromptMessages';
import { railMessages } from './railMessages';
import { settingsMessages } from './settingsMessages';
import { sftpMessages } from './sftpMessages';
import { sftpManageMessages } from './sftpManageMessages';
import { sftpViewMessages } from './sftpViewMessages';
import { remoteEditMessages } from './remoteEditMessages';
import { shortcutMessages } from './shortcutMessages';
import { sshMessages } from './sshMessages';
import { startScreenMessages } from './startScreenMessages';
import { sshConnectMessages } from './sshConnectMessages';
import { sshModeMessages } from './sshModeMessages';
import { sshThemeMessages } from './sshThemeMessages';
import { sshViewMessages } from './sshViewMessages';
import { sshHostsMessages } from './sshHostsMessages';
import { sshAutocompleteMessages } from './sshAutocompleteMessages';
import { sshBarMessages } from './sshBarMessages';
import { safetyMessages } from './safetyMessages';
import { stabilityMessages } from './stabilityMessages';
import { statusMessages } from './statusMessages';
import { liveLineMessages } from './liveLineMessages';
import { agentModeHintMessages } from './agentModeHintMessages';
import { nextStepMessages } from './nextStepMessages';
import { swapMessages } from './swapMessages';
import { termMessages } from './termMessages';
import { terminalPanelMessages } from './terminalPanelMessages';
import { updateMessages } from './updateMessages';
import { updateWaitMessages } from './updateWaitMessages';
import { usageMessages } from './usageMessages';
import { uxMessages } from './uxMessages';
import { waitingMessages } from './waitingMessages';
import { teamPanelMessages } from './teamPanelMessages';
import { menuBarMessages } from './menuBarMessages';
import { mcpAppMessages } from './mcpAppMessages';
import { shellMessages } from './shellMessages';
import { designMessages } from './designMessages';
import { savedDataMessages } from './savedDataMessages';
import { providerMessages } from './providerMessages';
import { agentModeChatMessages } from './agentModeChatMessages';
import { chatMediaMessages } from './chatMediaMessages';
import { handoverMessages } from './handoverMessages';
import { chatToolPictureMessages } from './chatToolPictureMessages';
import { chatPictureMessages } from './chatPictureMessages';
import { chatComposerMessages } from './chatComposerMessages';
import { agentDefMessages } from './agentDefMessages';
import { skillsMessages } from './skillsMessages';
import { mcpServersMessages } from './mcpServersMessages';
import { orchestrationMessages } from './orchestrationMessages';
import { usageLedgerMessages } from './usageLedgerMessages';
import { libraryMessages } from './libraryMessages';
import { dashboardMessages } from './dashboardMessages';
import { commandScreenMessages } from './commandScreenMessages';
import { settingsSearchMessages } from './settingsSearchMessages';
import { galleryMessages } from './galleryMessages';
import { needsYouMessages } from './needsYouMessages';
import { chatQuoteMessages } from './chatQuoteMessages';
import { questionMessages } from './questionMessages';
import { requestMessages } from './requestMessages';
import { paletteMessages } from './paletteMessages';
import { agentFaceMessages } from './agentFaceMessages';
import { faceMessages } from './faceMessages';
import { stateMessages } from './stateMessages';
import { agentRemovalMessages } from './agentRemovalMessages';
import { calmCommonMessages } from './calmCommonMessages';
import { frameMessages } from './frameMessages';
import { chatRowsMessages } from './chatRowsMessages';
import { chatAskMessages } from './chatAskMessages';
import { chatHeadMessages } from './chatHeadMessages';
import { modelMessages } from './modelMessages';
import { chatListMessages } from './chatListMessages';
import { cliCellMessages } from './cliCellMessages';
import { cliStripMessages } from './cliStripMessages';
import { behaviourMessages } from './behaviourMessages';
import { controlMessages } from './controlMessages';
import { dataViewMessages } from './dataViewMessages';
import { gitFilesMessages } from './gitFilesMessages';
import { sshPanelMessages } from './sshPanelMessages';
import { newAgentMessages } from './newAgentMessages';
import { agentPanelMessages } from './agentPanelMessages';
import { settingsCalmMessages } from './settingsCalmMessages';
import { islandMessages } from './islandMessages';
import { dockMessages } from './dockMessages';
import { smallChatMessages } from './smallChatMessages';
import { providerPageMessages } from './providerPageMessages';
import { limitsMessages } from './limitsMessages';
import { dashboardCalmMessages } from './dashboardCalmMessages';
import { automationsMessages } from './automationsMessages';
import { skillsCalmMessages } from './skillsCalmMessages';
import { teamCalmMessages } from './teamCalmMessages';
import { calmMessages } from './calmMessages';
/** In parts, and without `as const`: the type of all rows in one object is longer than the compiler can write out (TS7056).
 *  The names end with `Messages`, so that vite.messages.ts finds the parts too. A later part wins over an earlier one. */
const olderMessages = {
  ...accountSwitchMessages,
  ...agentModeMessages,
  ...agentWorkMessages,
  ...alertMessages,
  ...automationMessages,
  ...cliMessages,
  ...codexMessages,
  ...contextMessages,
  ...convSearchMessages,
  ...convExportMessages,
  ...dbMessages,
  ...delegationMessages,
  ...redisMessages,
  ...dbUiMessages,
  ...detachMessages,
  ...filesMessages,
  ...findMessages,
  ...gitMessages,
  ...gitSetupMessages,
  ...gitSummaryMessages,
  ...githubMessages,
  ...gridMessages,
  ...templateMessages,
  ...macUpdateMessages,
  ...monitorMessages,
  ...notesMessages,
  ...snippetMessages,
  ...perfMessages,
  ...polishMessages,
  ...queueMessages,
  ...agentPromptMessages,
  ...safetyMessages,
  ...stabilityMessages,
  ...railMessages,
  ...settingsMessages,
  ...sftpMessages,
  ...sftpManageMessages,
  ...sftpViewMessages,
  ...remoteEditMessages,
  ...shortcutMessages,
  ...sshMessages,
  ...startScreenMessages,
  ...sshConnectMessages,
  ...sshModeMessages,
  ...sshThemeMessages,
  ...sshViewMessages,
  ...sshHostsMessages,
  ...sshAutocompleteMessages,
  ...sshBarMessages,
  ...statusMessages,
  ...liveLineMessages,
  ...agentModeHintMessages,
  ...nextStepMessages,
  ...swapMessages,
  ...termMessages,
  ...terminalPanelMessages,
  ...updateMessages,
  ...updateWaitMessages,
  ...usageMessages,
  ...uxMessages,
  ...waitingMessages,
  ...teamPanelMessages,
  ...menuBarMessages,
  ...mcpAppMessages,
  ...shellMessages,
  ...designMessages,
} satisfies Record<string, readonly [string, string, string, string, string]>;

const agentAppMessages = {
  ...providerMessages,
  ...agentModeChatMessages,
  ...chatMediaMessages,
  ...handoverMessages,
  ...chatToolPictureMessages,
  ...chatPictureMessages,
  ...chatComposerMessages,
  ...agentDefMessages,
  ...agentRemovalMessages,
  ...calmCommonMessages,
  ...frameMessages,
  ...chatRowsMessages,
  ...chatAskMessages,
  ...chatHeadMessages,
  ...modelMessages,
  ...chatListMessages,
  ...cliCellMessages,
  ...cliStripMessages,
  ...behaviourMessages,
  ...controlMessages,
  ...dataViewMessages,
  ...gitFilesMessages,
  ...sshPanelMessages,
  ...newAgentMessages,
  ...agentPanelMessages,
  ...settingsCalmMessages,
  ...islandMessages,
  ...dockMessages,
  ...smallChatMessages,
  ...providerPageMessages,
  ...limitsMessages,
  ...dashboardCalmMessages,
  ...automationsMessages,
  ...skillsCalmMessages,
  ...teamCalmMessages,
  ...calmMessages,
  ...skillsMessages,
  ...mcpServersMessages,
  ...orchestrationMessages,
  ...usageLedgerMessages,
  ...libraryMessages,
  ...dashboardMessages,
  ...commandScreenMessages,
  ...settingsSearchMessages,
  ...savedDataMessages,
  ...galleryMessages,
  ...needsYouMessages,
  ...chatQuoteMessages,
  ...questionMessages,
  ...requestMessages,
  ...paletteMessages,
  ...agentFaceMessages,
  ...faceMessages,
  ...stateMessages,
} satisfies Record<string, readonly [string, string, string, string, string]>;

const ownMessages = {
  'Wybierz język': ['Choose your language', 'Sprache wählen', 'Elige tu idioma', 'Choisissez votre langue', 'Escolha o seu idioma'],
  'Nie udało się wczytać tego języka. Spróbuj ponownie.': ['Could not load this language. Please try again.', 'Diese Sprache konnte nicht geladen werden. Bitte versuche es erneut.', 'No se pudo cargar este idioma. Inténtalo de nuevo.', 'Impossible de charger cette langue. Veuillez réessayer.', 'Não foi possível carregar este idioma. Tente novamente.'],
  'Witaj w unimux': ['Welcome to unimux', 'Willkommen bei unimux', 'Bienvenido a unimux', 'Bienvenue dans unimux', 'Bem-vindo ao unimux'],
  'Wybierz język aplikacji. Możesz go później zmienić w ustawieniach.': ['Choose the app language. You can change it later in Settings.', 'Wähle die Sprache der App. Du kannst sie später in den Einstellungen ändern.', 'Elige el idioma de la aplicación. Puedes cambiarlo después en Ajustes.', 'Choisissez la langue de l’application. Vous pourrez la modifier dans les paramètres.', 'Escolha o idioma da aplicação. Pode alterá-lo mais tarde nas definições.'],
  'Język aplikacji': ['App language', 'Sprache der App', 'Idioma de la aplicación', 'Langue de l’application', 'Idioma da aplicação'],
  'Zmiana języka działa od razu.': ['Language changes apply immediately.', 'Sprachänderungen werden sofort übernommen.', 'El cambio de idioma se aplica al instante.', 'Le changement de langue est immédiat.', 'A alteração de idioma é imediata.'],
  'Ustawienia': ['Settings', 'Einstellungen', 'Ajustes', 'Paramètres', 'Definições'],
  'Anuluj': ['Cancel', 'Abbrechen', 'Cancelar', 'Annuler', 'Cancelar'],
  'Zapisz': ['Save', 'Speichern', 'Guardar', 'Enregistrer', 'Guardar'],
  'Usuń': ['Delete', 'Löschen', 'Eliminar', 'Supprimer', 'Eliminar'],
  'Zamknij': ['Close', 'Schließen', 'Cerrar', 'Fermer', 'Fechar'],
  'Nazwa': ['Name', 'Name', 'Nombre', 'Nom', 'Nome'],
  'Kolor': ['Color', 'Farbe', 'Color', 'Couleur', 'Cor'],
  'Ikona': ['Icon', 'Symbol', 'Icono', 'Icône', 'Ícone'],
  'Profil': ['Profile', 'Profil', 'Perfil', 'Profil', 'Perfil'],
  'Shell': ['Shell', 'Shell', 'Intérprete de comandos', 'Shell', 'Shell'],
  'Szukaj': ['Search', 'Suchen', 'Buscar', 'Rechercher', 'Pesquisar'],
  'Szukaj…': ['Search…', 'Suchen…', 'Buscar…', 'Rechercher…', 'Pesquisar…'],
  'Dodaj': ['Add', 'Hinzufügen', 'Añadir', 'Ajouter', 'Adicionar'],
  'Dodaj agenta': ['Add agent', 'Agent hinzufügen', 'Añadir agente', 'Ajouter un agent', 'Adicionar agente'],
  'Wczytywanie…': ['Loading…', 'Wird geladen…', 'Cargando…', 'Chargement…', 'A carregar…'],
  'Nic nie znaleziono.': ['No results found.', 'Keine Ergebnisse gefunden.', 'No se encontraron resultados.', 'Aucun résultat.', 'Nenhum resultado encontrado.'],
  'przed chwilą': ['just now', 'gerade eben', 'hace un momento', 'à l’instant', 'agora mesmo'],
  'Projekty': ['Projects', 'Projekte', 'Proyectos', 'Projets', 'Projetos'],
  'Projekt': ['Project', 'Projekt', 'Proyecto', 'Projet', 'Projeto'],
  'Projekt: {name}': ['Project: {name}', 'Projekt: {name}', 'Proyecto: {name}', 'Projet : {name}', 'Projeto: {name}'],
  'Pliki': ['Files', 'Dateien', 'Archivos', 'Fichiers', 'Ficheiros'],
  'Nowy projekt': ['New project', 'Neues Projekt', 'Nuevo proyecto', 'Nouveau projet', 'Novo projeto'],
  'Dodaj projekt': ['Add project', 'Projekt hinzufügen', 'Añadir proyecto', 'Ajouter un projet', 'Adicionar projeto'],
  'Nowy folder': ['New folder', 'Neuer Ordner', 'Nueva carpeta', 'Nouveau dossier', 'Nova pasta'],
  'Nazwa folderu': ['Folder name', 'Ordnername', 'Nombre de la carpeta', 'Nom du dossier', 'Nome da pasta'],
  'Wyjmij z folderu': ['Take out of the folder', 'Aus dem Ordner nehmen', 'Sacar de la carpeta', 'Sortir du dossier', 'Tirar da pasta'],
  'Zmień nazwę folderu…': ['Rename folder…', 'Ordner umbenennen…', 'Cambiar nombre de la carpeta…', 'Renommer le dossier…', 'Mudar o nome da pasta…'],
  'Usuń folder (projekty zostają)': ['Delete folder (projects stay)', 'Ordner löschen (Projekte bleiben)', 'Eliminar carpeta (los proyectos se quedan)', 'Supprimer le dossier (les projets restent)', 'Eliminar pasta (os projetos ficam)'],
  'Nie pytaj więcej o ten adres': ['Don’t ask again for this address', 'Für diese Adresse nicht mehr fragen', 'No volver a preguntar por esta dirección', 'Ne plus demander pour cette adresse', 'Não voltar a perguntar para este endereço'],
  'Skopiowano link.': ['Link copied.', 'Link kopiert.', 'Enlace copiado.', 'Lien copié.', 'Ligação copiada.'],
  'Linki otwierane bez pytania': ['Links opened without asking', 'Links ohne Nachfrage öffnen', 'Enlaces que se abren sin preguntar', 'Liens ouverts sans demander', 'Ligações abertas sem perguntar'],
  'Linki z tych adresów otwierają się z terminala od razu. Usuń adres, aby znów pytać.': ['Links to these addresses open from the terminal right away. Remove an address to be asked again.', 'Links zu diesen Adressen öffnen sich aus dem Terminal sofort. Entferne eine Adresse, um wieder gefragt zu werden.', 'Los enlaces a estas direcciones se abren desde el terminal al instante. Quita una dirección para que vuelva a preguntar.', 'Les liens vers ces adresses s’ouvrent depuis le terminal immédiatement. Retirez une adresse pour qu’on vous redemande.', 'As ligações para estes endereços abrem a partir do terminal de imediato. Remova um endereço para voltar a perguntar.'],
  'Brak. Zaznacz „Nie pytaj więcej o ten adres”, otwierając link z terminala.': ['None. Tick “Don’t ask again for this address” when you open a link from the terminal.', 'Keine. Hake „Für diese Adresse nicht mehr fragen“ an, wenn du einen Link aus dem Terminal öffnest.', 'Ninguna. Marca «No volver a preguntar por esta dirección» al abrir un enlace desde el terminal.', 'Aucune. Cochez « Ne plus demander pour cette adresse » en ouvrant un lien depuis le terminal.', 'Nenhum. Marque “Não voltar a perguntar para este endereço” ao abrir uma ligação a partir do terminal.'],
  'Przenieś do folderu': ['Move to folder', 'In Ordner verschieben', 'Mover a carpeta', 'Déplacer vers un dossier', 'Mover para pasta'],
  'Edytuj nazwę i ikonę…': ['Edit name and icon…', 'Name und Symbol bearbeiten…', 'Editar nombre e icono…', 'Modifier le nom et l’icône…', 'Editar nome e ícone…'],
  'Skopiowano ścieżkę.': ['Path copied.', 'Pfad kopiert.', 'Ruta copiada.', 'Chemin copié.', 'Caminho copiado.'],
  'Nie udało się dodać projektu.': ['Could not add the project.', 'Das Projekt konnte nicht hinzugefügt werden.', 'No se pudo añadir el proyecto.', 'Impossible d’ajouter le projet.', 'Não foi possível adicionar o projeto.'],
  'Pominięto pliki ({count}): projektem może być tylko folder.': ['Skipped files ({count}): only a folder can be a project.', 'Dateien übersprungen ({count}): Nur ein Ordner kann ein Projekt sein.', 'Archivos omitidos ({count}): solo una carpeta puede ser un proyecto.', 'Fichiers ignorés ({count}) : seul un dossier peut être un projet.', 'Ficheiros ignorados ({count}): só uma pasta pode ser um projeto.'],
  'Upuść folder, aby dodać go jako projekt': ['Drop a folder to add it as a project', 'Ordner ablegen, um ihn als Projekt hinzuzufügen', 'Suelta una carpeta para añadirla como proyecto', 'Déposez un dossier pour l’ajouter comme projet', 'Largue uma pasta para a adicionar como projeto'],
  'Upuść, aby dodać do folderu': ['Drop to add to the folder', 'Ablegen, um es zum Ordner hinzuzufügen', 'Suelta para añadir a la carpeta', 'Déposez pour l’ajouter au dossier', 'Largue para adicionar à pasta'],
  'Przeciągnij tu projekt': ['Drag a project here', 'Ziehe ein Projekt hierher', 'Arrastra un proyecto aquí', 'Glissez un projet ici', 'Arraste um projeto para aqui'],
  'Nie masz jeszcze projektów.': ['You have no projects yet.', 'Du hast noch keine Projekte.', 'Todavía no tienes proyectos.', 'Vous n’avez pas encore de projet.', 'Ainda não tem projetos.'],
  'Projekt to folder, w którym będą pracować Twoi agenci.': ['A project is a folder where your agents will work.', 'Ein Projekt ist ein Ordner, in dem deine Agenten arbeiten.', 'Un proyecto es una carpeta donde trabajarán tus agentes.', 'Un projet est un dossier où travailleront vos agents.', 'Um projeto é uma pasta onde os seus agentes irão trabalhar.'],
  'Dodaj projekt, otwórz w nim siatkę terminali i odpal tyle Claude i Codexów, ile potrzebujesz.': ['Add a project, open a terminal grid and run as many Claude and Codex agents as you need.', 'Füge ein Projekt hinzu, öffne ein Terminalraster und starte so viele Claude- und Codex-Agenten wie nötig.', 'Añade un proyecto, abre una cuadrícula de terminales y ejecuta los agentes Claude y Codex que necesites.', 'Ajoutez un projet, ouvrez une grille de terminaux et lancez autant d’agents Claude et Codex que nécessaire.', 'Adicione um projeto, abra uma grelha de terminais e execute os agentes Claude e Codex de que precisar.'],
  'Panel projektów': ['Projects panel', 'Projektbereich', 'Panel de proyectos', 'Panneau des projets', 'Painel de projetos'],
  'Najpierw dodaj projekt': ['Add a project first', 'Füge zuerst ein Projekt hinzu', 'Añade primero un proyecto', 'Ajoutez d’abord un projet', 'Adicione primeiro um projeto'],
  'Pliki projektu {name}': ['Files in {name}', 'Dateien in {name}', 'Archivos de {name}', 'Fichiers de {name}', 'Ficheiros de {name}'],
  'Nazwa projektu': ['Project name', 'Projektname', 'Nombre del proyecto', 'Nom du projet', 'Nome do projeto'],
  'Edytuj projekt': ['Edit project', 'Projekt bearbeiten', 'Editar proyecto', 'Modifier le projet', 'Editar projeto'],
  'Zmień nazwę': ['Rename', 'Umbenennen', 'Cambiar nombre', 'Renommer', 'Mudar nome'],
  'Przesuń wyżej': ['Move up', 'Nach oben verschieben', 'Mover arriba', 'Monter', 'Mover para cima'],
  'Przesuń niżej': ['Move down', 'Nach unten verschieben', 'Mover abajo', 'Descendre', 'Mover para baixo'],
  'Przeciągnij, aby zmienić kolejność': ['Drag to reorder', 'Ziehen, um die Reihenfolge zu ändern', 'Arrastra para reordenar', 'Faites glisser pour réordonner', 'Arraste para mudar a ordem'],
  'Edytuj ikonę projektu {name}': ['Edit the icon for {name}', 'Symbol für {name} bearbeiten', 'Editar el icono de {name}', 'Modifier l’icône de {name}', 'Editar o ícone de {name}'],
  'Przeglądaj pliki projektu': ['Browse project files', 'Projektdateien durchsuchen', 'Explorar archivos del proyecto', 'Parcourir les fichiers du projet', 'Explorar ficheiros do projeto'],
  'Otwórz folder projektu': ['Open project folder', 'Projektordner öffnen', 'Abrir carpeta del proyecto', 'Ouvrir le dossier du projet', 'Abrir pasta do projeto'],
  'Otwórz w Cursorze': ['Open in Cursor', 'In Cursor öffnen', 'Abrir en Cursor', 'Ouvrir dans Cursor', 'Abrir no Cursor'],
  'Otwórz projekt w Cursorze': ['Open project in Cursor', 'Projekt in Cursor öffnen', 'Abrir proyecto en Cursor', 'Ouvrir le projet dans Cursor', 'Abrir projeto no Cursor'],
  'Otwórz projekt w edytorze': ['Open project in editor', 'Projekt im Editor öffnen', 'Abrir proyecto en el editor', 'Ouvrir le projet dans l’éditeur', 'Abrir projeto no editor'],
  'Zmień folder…': ['Change folder…', 'Ordner ändern…', 'Cambiar carpeta…', 'Changer de dossier…', 'Mudar pasta…'],
  'Folder nie istnieje, wskaż nowy': ['Folder is missing; choose another', 'Ordner fehlt; wähle einen anderen', 'La carpeta no existe; elige otra', 'Dossier introuvable ; choisissez-en un autre', 'A pasta não existe; escolha outra'],
  'Folder nie istnieje: {path}': ['Folder does not exist: {path}', 'Ordner existiert nicht: {path}', 'La carpeta no existe: {path}', 'Le dossier n’existe pas : {path}', 'A pasta não existe: {path}'],
  'Usuń z listy': ['Remove from list', 'Aus Liste entfernen', 'Quitar de la lista', 'Retirer de la liste', 'Remover da lista'],
  'Usunąć projekt „{name}” z listy?': ['Remove “{name}” from the project list?', 'Projekt „{name}“ aus der Liste entfernen?', '¿Quitar «{name}» de la lista de proyectos?', 'Retirer le projet « {name} » de la liste ?', 'Remover o projeto «{name}» da lista?'],
  'Folder na dysku zostaje nietknięty.': ['The folder on disk will be kept.', 'Der Ordner auf dem Datenträger bleibt erhalten.', 'La carpeta en disco se conservará.', 'Le dossier sur le disque sera conservé.', 'A pasta no disco será mantida.'],
  'Zamkniętych zostanie {count} terminali.': ['Terminals to close: {count}.', 'Zu schließende Terminals: {count}.', 'Terminales que se cerrarán: {count}.', 'Terminaux à fermer : {count}.', 'Terminais a fechar: {count}.'],
  '+{count} więcej': ['+{count} more', '+{count} weitere', '+{count} más', '+{count} autres', '+{count} mais'],
  'Nowa siatka': ['New grid', 'Neues Raster', 'Nueva cuadrícula', 'Nouvelle grille', 'Nova grelha'],
  'Nowa siatka / szablon…': ['New grid / template…', 'Neues Raster / Vorlage…', 'Nueva cuadrícula / plantilla…', 'Nouvelle grille / modèle…', 'Nova grelha / predefinição…'],
  'Otwórz siatkę terminali albo pojedynczy terminal z wybranym agentem.': ['Open a terminal grid or a single terminal with your chosen agent.', 'Öffne ein Terminalraster oder ein einzelnes Terminal mit dem gewählten Agenten.', 'Abre una cuadrícula de terminales o un terminal con el agente elegido.', 'Ouvrez une grille de terminaux ou un terminal avec l’agent de votre choix.', 'Abra uma grelha de terminais ou um terminal com o agente escolhido.'],
  'Nowa zakładka z jednym terminalem': ['New tab with one terminal', 'Neuer Tab mit einem Terminal', 'Nueva pestaña con un terminal', 'Nouvel onglet avec un terminal', 'Novo separador com um terminal'],
  'Nowy terminal (zakładka)': ['New terminal (tab)', 'Neues Terminal (Tab)', 'Nuevo terminal (pestaña)', 'Nouveau terminal (onglet)', 'Novo terminal (separador)'],
  'Zmień nazwę siatki…': ['Rename grid…', 'Raster umbenennen…', 'Cambiar nombre de la cuadrícula…', 'Renommer la grille…', 'Mudar nome da grelha…'],
  'Nazwa siatki': ['Grid name', 'Rastername', 'Nombre de la cuadrícula', 'Nom de la grille', 'Nome da grelha'],
  'Nazwa zakładki (opcjonalnie)': ['Tab name (optional)', 'Tabname (optional)', 'Nombre de pestaña (opcional)', 'Nom de l’onglet (facultatif)', 'Nome do separador (opcional)'],
  'Zamknij siatkę': ['Close grid', 'Raster schließen', 'Cerrar cuadrícula', 'Fermer la grille', 'Fechar grelha'],
  'Zamknij (do historii)': ['Close (move to history)', 'Schließen (in Verlauf verschieben)', 'Cerrar (mover al historial)', 'Fermer (déplacer vers l’historique)', 'Fechar (mover para o histórico)'],
  'Dodaj komórkę do siatki': ['Add cell to grid', 'Zelle zum Raster hinzufügen', 'Añadir celda a la cuadrícula', 'Ajouter une cellule à la grille', 'Adicionar célula à grelha'],
  'Dodaj agenta do siatki': ['Add agent to grid', 'Agent zum Raster hinzufügen', 'Añadir agente a la cuadrícula', 'Ajouter un agent à la grille', 'Adicionar agente à grelha'],
  'W osobnym git worktree': ['In a separate git worktree', 'In einem eigenen Git-Worktree', 'En un worktree de git separado', 'Dans un worktree git séparé', 'Num worktree git separado'],
  'Siatka ma już maksymalnie 20 komórek': ['The grid already has the maximum of 20 cells', 'Das Raster hat bereits die maximale Anzahl von 20 Zellen', 'La cuadrícula ya tiene el máximo de 20 celdas', 'La grille a déjà atteint la limite de 20 cellules', 'A grelha já tem o máximo de 20 células'],
  'Zakładka „{name}” trafiła do historii': ['Tab “{name}” moved to history', 'Tab „{name}“ in den Verlauf verschoben', 'La pestaña «{name}» se movió al historial', 'L’onglet « {name} » a été déplacé vers l’historique', 'O separador «{name}» foi movido para o histórico'],
  'Najpierw otwórz siatkę w projekcie': ['Open a grid in the project first', 'Öffne zuerst ein Raster im Projekt', 'Abre primero una cuadrícula en el proyecto', 'Ouvrez d’abord une grille dans le projet', 'Abra primeiro uma grelha no projeto'],
  'Komórki w trakcie startu: {count}. Wklej do nich ponownie za chwilę.': ['Cells starting: {count}. Paste into them again shortly.', 'Startende Zellen: {count}. Füge den Text dort gleich erneut ein.', 'Celdas iniciándose: {count}. Vuelve a pegar en ellas en un momento.', 'Cellules en cours de démarrage : {count}. Collez à nouveau dans un instant.', 'Células a iniciar: {count}. Volte a colar daqui a pouco.'],
  'Nazwa komórki': ['Cell name', 'Zellenname', 'Nombre de la celda', 'Nom de la cellule', 'Nome da célula'],
  'Komórka {number}': ['Cell {number}', 'Zelle {number}', 'Celda {number}', 'Cellule {number}', 'Célula {number}'],
  'Dwuklik: nadaj nazwę': ['Double click to name', 'Doppelklick zum Benennen', 'Doble clic para nombrar', 'Double clic pour nommer', 'Duplo clique para dar um nome'],
  'Dwuklik: zmień nazwę': ['Double click to rename', 'Doppelklick zum Umbenennen', 'Doble clic para renombrar', 'Double clic pour renommer', 'Duplo clique para mudar o nome'],
  'pracuje': ['working', 'arbeitet', 'trabajando', 'en cours', 'a trabalhar'],
  'czeka na Ciebie': ['waiting for you', 'wartet auf dich', 'esperando tu respuesta', 'attend votre réponse', 'à espera da sua resposta'],
  'zakończony': ['exited', 'beendet', 'finalizado', 'terminé', 'terminado'],
  'Zmień profil': ['Change profile', 'Profil ändern', 'Cambiar perfil', 'Changer de profil', 'Mudar perfil'],
  'Zmień profil (nowa rozmowa)': ['Change profile (new conversation)', 'Profil ändern (neues Gespräch)', 'Cambiar perfil (nueva conversación)', 'Changer de profil (nouvelle conversation)', 'Mudar perfil (nova conversa)'],
  'Przywróć nazwę automatyczną': ['Restore automatic name', 'Automatischen Namen wiederherstellen', 'Restaurar nombre automático', 'Rétablir le nom automatique', 'Restaurar nome automático'],
  'Usuń kolor': ['Remove color', 'Farbe entfernen', 'Quitar color', 'Retirer la couleur', 'Remover cor'],
  'Uruchom ponownie': ['Restart', 'Neu starten', 'Reiniciar', 'Redémarrer', 'Reiniciar'],
  'Uruchom ponownie i wznów rozmowę': ['Restart and resume conversation', 'Neu starten und Gespräch fortsetzen', 'Reiniciar y reanudar conversación', 'Redémarrer et reprendre la conversation', 'Reiniciar e retomar a conversa'],
  'Nowa rozmowa': ['New conversation', 'Neues Gespräch', 'Nueva conversación', 'Nouvelle conversation', 'Nova conversa'],
  'Przywróć siatkę': ['Restore grid', 'Raster wiederherstellen', 'Restaurar cuadrícula', 'Rétablir la grille', 'Restaurar grelha'],
  'Minimalizuj': ['Minimize', 'Minimieren', 'Minimizar', 'Réduire', 'Minimizar'],
  'Maksymalizuj': ['Maximize', 'Maximieren', 'Maximizar', 'Agrandir', 'Maximizar'],
  'Zamknij komórkę': ['Close cell', 'Zelle schließen', 'Cerrar celda', 'Fermer la cellule', 'Fechar célula'],
  'Maksymalizuj / przywróć komórkę': ['Maximize / restore cell', 'Zelle maximieren / wiederherstellen', 'Maximizar / restaurar celda', 'Agrandir / rétablir la cellule', 'Maximizar / restaurar célula'],
  'Komórka: wznów rozmowę od nowa (restart)': ['Cell: restart and resume conversation', 'Zelle: neu starten und Gespräch fortsetzen', 'Celda: reiniciar y reanudar conversación', 'Cellule : redémarrer et reprendre la conversation', 'Célula: reiniciar e retomar a conversa'],
  'Komórka: nowa rozmowa': ['Cell: new conversation', 'Zelle: neues Gespräch', 'Celda: nueva conversación', 'Cellule : nouvelle conversation', 'Célula: nova conversa'],
  'Zamknąć komórkę z worktree?': ['Close the cell with a worktree?', 'Zelle mit Worktree schließen?', '¿Cerrar la celda con worktree?', 'Fermer la cellule avec un worktree ?', 'Fechar a célula com worktree?'],
  'Zostaw worktree': ['Keep worktree', 'Worktree behalten', 'Conservar worktree', 'Conserver le worktree', 'Manter worktree'],
  'Usuń worktree i branch': ['Delete worktree and branch', 'Worktree und Branch löschen', 'Eliminar worktree y rama', 'Supprimer le worktree et la branche', 'Eliminar worktree e ramo'],
  'Usunięto worktree {branch}': ['Deleted worktree {branch}', 'Worktree {branch} gelöscht', 'Worktree {branch} eliminado', 'Worktree {branch} supprimé', 'Worktree {branch} eliminado'],
  'Nie udało się usunąć worktree: {error}': ['Could not delete worktree: {error}', 'Worktree konnte nicht gelöscht werden: {error}', 'No se pudo eliminar el worktree: {error}', 'Impossible de supprimer le worktree : {error}', 'Não foi possível eliminar o worktree: {error}'],
  'Worktree nie powstał: {error}': ['Could not create worktree: {error}', 'Worktree konnte nicht erstellt werden: {error}', 'No se pudo crear el worktree: {error}', 'Impossible de créer le worktree : {error}', 'Não foi possível criar o worktree: {error}'],
  'Worktree nie powstał (komórka {number}): {error}': ['Could not create worktree (cell {number}): {error}', 'Worktree konnte nicht erstellt werden (Zelle {number}): {error}', 'No se pudo crear el worktree (celda {number}): {error}', 'Impossible de créer le worktree (cellule {number}) : {error}', 'Não foi possível criar o worktree (célula {number}): {error}'],
  'Proces terminali się zrestartował': ['The terminal process restarted', 'Der Terminalprozess wurde neu gestartet', 'El proceso de terminales se reinició', 'Le processus des terminaux a redémarré', 'O processo dos terminais reiniciou'],
  'Proces terminali się zrestartował, wznawiam rozmowy': ['The terminal process restarted; resuming conversations', 'Der Terminalprozess wurde neu gestartet; Gespräche werden fortgesetzt', 'El proceso de terminales se reinició; reanudando conversaciones', 'Le processus des terminaux a redémarré ; reprise des conversations', 'O processo dos terminais reiniciou; a retomar conversas'],
  'Historia': ['History', 'Verlauf', 'Historial', 'Historique', 'Histórico'],
  'Historia projektu': ['Project history', 'Projektverlauf', 'Historial del proyecto', 'Historique du projet', 'Histórico do projeto'],
  'Historia czatów i siatek': ['Conversation and grid history', 'Gesprächs- und Rasterverlauf', 'Historial de conversaciones y cuadrículas', 'Historique des conversations et grilles', 'Histórico de conversas e grelhas'],
  'Czaty Claude / Codex': ['Claude / Codex conversations', 'Claude- / Codex-Gespräche', 'Conversaciones de Claude / Codex', 'Conversations Claude / Codex', 'Conversas Claude / Codex'],
  'Zamknięte siatki ({count})': ['Closed grids ({count})', 'Geschlossene Raster ({count})', 'Cuadrículas cerradas ({count})', 'Grilles fermées ({count})', 'Grelhas fechadas ({count})'],
  'Przywróć': ['Restore', 'Wiederherstellen', 'Restaurar', 'Rétablir', 'Restaurar'],
  'Usuń z historii': ['Delete from history', 'Aus Verlauf löschen', 'Eliminar del historial', 'Supprimer de l’historique', 'Eliminar do histórico'],
  'Zamknięte zakładki pojawią się tutaj razem z rozmowami, które w nich były.': ['Closed tabs appear here with their conversations.', 'Geschlossene Tabs erscheinen hier mit ihren Gesprächen.', 'Las pestañas cerradas aparecerán aquí con sus conversaciones.', 'Les onglets fermés apparaîtront ici avec leurs conversations.', 'Os separadores fechados aparecem aqui com as suas conversas.'],
  'otwarta': ['open', 'offen', 'abierta', 'ouverte', 'aberta'],
  'W aktywnej': ['In active cell', 'In aktiver Zelle', 'En la celda activa', 'Dans la cellule active', 'Na célula ativa'],
  'Nowa komórka': ['New cell', 'Neue Zelle', 'Nueva celda', 'Nouvelle cellule', 'Nova célula'],
  'Nowa zakładka': ['New tab', 'Neuer Tab', 'Nueva pestaña', 'Nouvel onglet', 'Novo separador'],
  'Brak zapisanych rozmów Claude/Codex dla tego folderu.': ['No saved Claude/Codex conversations for this folder.', 'Keine gespeicherten Claude-/Codex-Gespräche für diesen Ordner.', 'No hay conversaciones guardadas de Claude/Codex para esta carpeta.', 'Aucune conversation Claude/Codex enregistrée pour ce dossier.', 'Sem conversas Claude/Codex guardadas para esta pasta.'],
  'Rozmiar czcionki terminala (nowe komórki)': ['Terminal font size (new cells)', 'Terminalschriftgröße (neue Zellen)', 'Tamaño de fuente del terminal (nuevas celdas)', 'Taille de police du terminal (nouvelles cellules)', 'Tamanho da letra do terminal (novas células)'],
  'Wyłączony': ['Off', 'Aus', 'Desactivado', 'Désactivé', 'Desativado'],
  'Wybierz plik...': ['Choose file...', 'Datei wählen ...', 'Elegir archivo...', 'Choisir un fichier...', 'Escolher ficheiro...'],
  'Test': ['Test', 'Testen', 'Probar', 'Tester', 'Testar'],
  'Głośność': ['Volume', 'Lautstärke', 'Volumen', 'Volume', 'Volume'],
  'Nie udało się odtworzyć pliku, użyto dźwięku systemowego.': ['Could not play the file, the system sound was used.', 'Die Datei konnte nicht abgespielt werden, der Systemton wurde verwendet.', 'No se pudo reproducir el archivo, se usó el sonido del sistema.', 'Impossible de lire le fichier, le son système a été utilisé.', 'Não foi possível reproduzir o ficheiro, foi usado o som do sistema.'],
  'Wybierz plik dźwiękowy': ['Choose sound file', 'Audiodatei auswählen', 'Elegir archivo de sonido', 'Choisir un fichier audio', 'Escolher ficheiro de som'],
  'Pliki dźwiękowe': ['Sound files', 'Audiodateien', 'Archivos de sonido', 'Fichiers audio', 'Ficheiros de som'],
  'Profile agentów': ['Agent profiles', 'Agentenprofile', 'Perfiles de agentes', 'Profils des agents', 'Perfis dos agentes'],
  'argumenty CLI': ['CLI arguments', 'CLI-Argumente', 'Argumentos CLI', 'Arguments CLI', 'Argumentos CLI'],
  'Usuń profil': ['Delete profile', 'Profil löschen', 'Eliminar perfil', 'Supprimer le profil', 'Eliminar perfil'],
  'Nowy profil': ['New profile', 'Neues Profil', 'Nuevo perfil', 'Nouveau profil', 'Novo perfil'],
  '+ Dodaj profil': ['+ Add profile', '+ Profil hinzufügen', '+ Añadir perfil', '+ Ajouter un profil', '+ Adicionar perfil'],
  '{name} (kopia)': ['{name} (copy)', '{name} (Kopie)', '{name} (copia)', '{name} (copie)', '{name} (cópia)'],
  'Kopiuj treść': ['Copy text', 'Text kopieren', 'Copiar texto', 'Copier le texte', 'Copiar texto'],
  'Zapisany prompt zostanie usunięty z biblioteki.': ['The saved prompt will be removed from the library.', 'Der gespeicherte Prompt wird aus der Bibliothek entfernt.', 'El prompt guardado se eliminará de la biblioteca.', 'Le prompt enregistré sera supprimé de la bibliothèque.', 'O prompt guardado será removido da biblioteca.'],
  'Pokaż / ukryj panel projektów': ['Show / hide projects panel', 'Projektbereich anzeigen / ausblenden', 'Mostrar / ocultar panel de proyectos', 'Afficher / masquer le panneau des projets', 'Mostrar / ocultar painel de projetos'],
  'Przeciągnij': ['Drag', 'Ziehen', 'Arrastrar', 'Glisser', 'Arrastar'],
  'Prawy klik': ['Right-click', 'Rechtsklick', 'Clic derecho', 'Clic droit', 'Clique direito'],
  'Pomoc: {panel}': ['Help: {panel}', 'Hilfe: {panel}', 'Ayuda: {panel}', 'Aide : {panel}', 'Ajuda: {panel}'],
  'Treść promptu': ['Prompt text', 'Prompttext', 'Texto del prompt', 'Texte du prompt', 'Texto do prompt'],
  'Bez koloru': ['No color', 'Keine Farbe', 'Sin color', 'Sans couleur', 'Sem cor'],
  'Bez ikony': ['No icon', 'Kein Symbol', 'Sin icono', 'Sans icône', 'Sem ícone'],
  'Nazwa szablonu': ['Template name', 'Vorlagenname', 'Nombre de la plantilla', 'Nom du modèle', 'Nome da predefinição'],
  'Gdzie zapisać szablon?': ['Where should the template be saved?', 'Wo soll die Vorlage gespeichert werden?', '¿Dónde guardar la plantilla?', 'Où enregistrer le modèle ?', 'Onde guardar a predefinição?'],
  'Szablon globalny jest dostępny we wszystkich projektach.': ['A global template is available in all projects.', 'Eine globale Vorlage ist in allen Projekten verfügbar.', 'Una plantilla global está disponible en todos los proyectos.', 'Un modèle global est disponible dans tous les projets.', 'Uma predefinição global está disponível em todos os projetos.'],
  'Tylko ten projekt': ['This project only', 'Nur dieses Projekt', 'Solo este proyecto', 'Ce projet uniquement', 'Apenas este projeto'],
  'Globalnie': ['Globally', 'Global', 'Globalmente', 'Globalement', 'Globalmente'],
  'Rzędy o różnej liczbie komórek': ['Rows with different cell counts', 'Zeilen mit unterschiedlicher Zellenanzahl', 'Filas con distintas cantidades de celdas', 'Lignes avec différents nombres de cellules', 'Linhas com diferentes números de células'],
  'Szablon projektu': ['Project template', 'Projektvorlage', 'Plantilla del proyecto', 'Modèle du projet', 'Predefinição do projeto'],
  'Szablon globalny': ['Global template', 'Globale Vorlage', 'Plantilla global', 'Modèle global', 'Predefinição global'],
  'Usuń szablon': ['Delete template', 'Vorlage löschen', 'Eliminar plantilla', 'Supprimer le modèle', 'Eliminar predefinição'],
  'Scal': ['Merge', 'Zusammenführen', 'Combinar', 'Fusionner', 'Unir'],
  'Rozdziel': ['Split', 'Teilen', 'Dividir', 'Séparer', 'Dividir'],
  'Wyczyść': ['Clear', 'Leeren', 'Limpiar', 'Effacer', 'Limpar'],
  'Kliknij komórki w podglądzie, żeby zaznaczyć je do scalenia.': ['Click cells in the preview to select them for merging.', 'Klicke Zellen in der Vorschau an, um sie zum Zusammenführen auszuwählen.', 'Haz clic en las celdas de la vista previa para combinarlas.', 'Cliquez sur les cellules de l’aperçu pour les sélectionner et les fusionner.', 'Clique nas células da pré-visualização para as selecionar e unir.'],
  'Rzędy': ['Rows', 'Zeilen', 'Filas', 'Lignes', 'Linhas'],
  'Rząd {number}': ['Row {number}', 'Zeile {number}', 'Fila {number}', 'Ligne {number}', 'Linha {number}'],
  'Usuń rząd': ['Delete row', 'Zeile löschen', 'Eliminar fila', 'Supprimer la ligne', 'Eliminar linha'],
  '+ dodaj rząd': ['+ add row', '+ Zeile hinzufügen', '+ añadir fila', '+ ajouter une ligne', '+ adicionar linha'],
  'Komórki': ['Cells', 'Zellen', 'Celdas', 'Cellules', 'Células'],
  'profil dla wszystkich…': ['profile for all…', 'Profil für alle…', 'perfil para todas…', 'profil pour toutes…', 'perfil para todas…'],
  'Prompt startowy': ['Startup prompt', 'Start-Prompt', 'Prompt inicial', 'Prompt initial', 'Prompt inicial'],
  'Prompt startowy dla wszystkich': ['Startup prompt for all cells', 'Startprompt für alle Zellen', 'Prompt inicial para todas las celdas', 'Prompt initial pour toutes les cellules', 'Prompt inicial para todas as células'],
  'Prompt dla wszystkich': ['Prompt for all', 'Prompt für alle', 'Prompt para todas', 'Prompt pour toutes', 'Prompt para todas'],
  'Wyczyść prompty': ['Clear prompts', 'Prompts leeren', 'Limpiar prompts', 'Effacer les prompts', 'Limpar prompts'],
  'worktree dla wszystkich': ['worktree for all', 'Worktree für alle', 'worktree para todas', 'worktree pour toutes', 'worktree para todas'],
  'Zapisz jako szablon…': ['Save as template…', 'Als Vorlage speichern…', 'Guardar como plantilla…', 'Enregistrer comme modèle…', 'Guardar como predefinição…'],
  'Otwórz siatkę ({count})': ['Open grid ({count})', 'Raster öffnen ({count})', 'Abrir cuadrícula ({count})', 'Ouvrir la grille ({count})', 'Abrir grelha ({count})'],
  'np. backend': ['e.g. backend', 'z. B. Backend', 'p. ej. backend', 'ex. backend', 'ex. backend'],
  'nie dotyczy PowerShella': ['not applicable to a shell', 'nicht für Shells verfügbar', 'no se aplica a un intérprete', 'sans objet pour un shell', 'não se aplica a uma shell'],
  'pierwsza wiadomość dla agenta (opcjonalnie)': ['first message for the agent (optional)', 'erste Nachricht an den Agenten (optional)', 'primer mensaje al agente (opcional)', 'premier message pour l’agent (facultatif)', 'primeira mensagem para o agente (opcional)'],
  'Wstaw prompt': ['Insert prompt', 'Prompt einfügen', 'Insertar prompt', 'Insérer un prompt', 'Inserir prompt'],
  'Akcja': ['Action', 'Aktion', 'Acción', 'Action', 'Ação'],
  'Zakładka': ['Tab', 'Tab', 'Pestaña', 'Onglet', 'Separador'],
  'Szablon': ['Template', 'Vorlage', 'Plantilla', 'Modèle', 'Predefinição'],
  'Siatka': ['Grid', 'Raster', 'Cuadrícula', 'Grille', 'Grelha'],
  'Terminal': ['Terminal', 'Terminal', 'Terminal', 'Terminal', 'Terminal'],
  'Wiersz polecenia': ['Command Prompt', 'Eingabeaufforderung', 'Símbolo del sistema', 'Invite de commandes', 'Prompt de comando'],
  'Zamknij zakładkę „{name}”': ['Close tab “{name}”', 'Tab „{name}“ schließen', 'Cerrar pestaña «{name}»', 'Fermer l’onglet « {name} »', 'Fechar separador «{name}»'],
  'Enter: aktywna · Shift+Enter: wszystkie': ['Enter: active cell · Shift+Enter: all cells', 'Enter: aktive Zelle · Umschalt+Enter: alle', 'Enter: celda activa · Mayús+Enter: todas', 'Entrée : cellule active · Maj+Entrée : toutes', 'Enter: célula ativa · Shift+Enter: todas'],
  'zamknięta siatka {layout}, przywróć': ['closed grid {layout}, restore', 'geschlossenes Raster {layout}, wiederherstellen', 'cuadrícula cerrada {layout}, restaurar', 'grille fermée {layout}, rétablir', 'grelha fechada {layout}, restaurar'],
  'wznów w nowej zakładce · Shift: w nowej komórce': ['resume in a new tab · Shift: new cell', 'in neuem Tab fortsetzen · Umschalt: neue Zelle', 'reanudar en nueva pestaña · Mayús: nueva celda', 'reprendre dans un nouvel onglet · Maj : nouvelle cellule', 'retomar num novo separador · Shift: nova célula'],
  'Szukaj projektów, zakładek, promptów, rozmów, akcji…': ['Search projects, tabs, prompts, conversations, actions…', 'Projekte, Tabs, Prompts, Gespräche, Aktionen suchen…', 'Buscar proyectos, pestañas, prompts, conversaciones, acciones…', 'Rechercher projets, onglets, prompts, conversations, actions…', 'Pesquisar projetos, separadores, prompts, conversas, ações…'],
  ' (zacznij od „Nowy projekt”)': [' (start with “New project”)', ' (beginne mit „Neues Projekt“)', ' (empieza por «Nuevo proyecto»)', ' (commencez par « Nouveau projet »)', ' (comece por «Novo projeto»)'],
  'Szukaj wszędzie': ['Search everywhere', 'Überall suchen', 'Buscar en todo', 'Rechercher partout', 'Pesquisar em todo o lado'],
  'Przywróć szerokość panelu': ['Reset panel width', 'Bereichsbreite zurücksetzen', 'Restablecer ancho del panel', 'Rétablir la largeur du panneau', 'Restaurar largura do painel'],
  'Szerokość panelu projektów': ['Projects panel width', 'Breite des Projektbereichs', 'Ancho del panel de proyectos', 'Largeur du panneau des projets', 'Largura do painel de projetos'],
  'Szerokość panelu Biblioteki': ['Library panel width', 'Breite des Bibliotheksbereichs', 'Ancho del panel de la Biblioteca', 'Largeur du panneau de la Bibliothèque', 'Largura do painel da Biblioteca'],
  '{width} pikseli': ['{width} pixels', '{width} Pixel', '{width} píxeles', '{width} pixels', '{width} píxeis'],
  '{label} · przeciągnij lub użyj strzałek · podwójny klik: domyślna szerokość': ['{label} · drag or use arrow keys · double click: default width', '{label} · ziehen oder Pfeiltasten verwenden · Doppelklick: Standardbreite', '{label} · arrastra o usa las flechas · doble clic: ancho predeterminado', '{label} · glisser ou utiliser les flèches · double clic : largeur par défaut', '{label} · arraste ou use as setas · duplo clique: largura predefinida'],
  'Wgraj własną ikonę': ['Upload custom icon', 'Eigenes Symbol hochladen', 'Subir icono personalizado', 'Importer une icône personnalisée', 'Carregar ícone personalizado'],
  'Kliknij, aby wybrać własną ikonę': ['Click to choose a custom icon', 'Klicken, um ein eigenes Symbol auszuwählen', 'Haz clic para elegir un icono personalizado', 'Cliquez pour choisir une icône personnalisée', 'Clique para escolher um ícone personalizado'],
  'Wybierz własną ikonę projektu': ['Choose custom project icon', 'Eigenes Projektsymbol auswählen', 'Elegir icono personalizado del proyecto', 'Choisir une icône personnalisée pour le projet', 'Escolher ícone personalizado do projeto'],
  'Nie udało się odczytać obrazka': ['Could not read the image', 'Bild konnte nicht gelesen werden', 'No se pudo leer la imagen', 'Impossible de lire l’image', 'Não foi possível ler a imagem'],
  'Nie udało się wczytać ikony.': ['Could not load the icon.', 'Symbol konnte nicht geladen werden.', 'No se pudo cargar el icono.', 'Impossible de charger l’icône.', 'Não foi possível carregar o ícone.'],
  'Nie udało się wczytać obrazka. Wybierz plik PNG, JPG, GIF, WebP lub SVG.': ['Could not load the image. Choose a PNG, JPG, GIF, WebP or SVG file.', 'Bild konnte nicht geladen werden. Wähle eine PNG-, JPG-, GIF-, WebP- oder SVG-Datei.', 'No se pudo cargar la imagen. Elige un archivo PNG, JPG, GIF, WebP o SVG.', 'Impossible de charger l’image. Choisissez un fichier PNG, JPG, GIF, WebP ou SVG.', 'Não foi possível carregar a imagem. Escolha um ficheiro PNG, JPG, GIF, WebP ou SVG.'],
  'Użyj inicjału': ['Use initial', 'Initiale verwenden', 'Usar inicial', 'Utiliser l’initiale', 'Usar inicial'],
  'Podgląd na liście projektów': ['Preview in projects list', 'Vorschau in der Projektliste', 'Vista previa en la lista de proyectos', 'Aperçu dans la liste des projets', 'Pré-visualização na lista de projetos'],
  'Kolor {color}': ['Color {color}', 'Farbe {color}', 'Color {color}', 'Couleur {color}', 'Cor {color}'],
  'Inicjał projektu': ['Project initial', 'Projektinitiale', 'Inicial del proyecto', 'Initiale du projet', 'Inicial do projeto'],
  'Ikona {icon}': ['Icon {icon}', 'Symbol {icon}', 'Icono {icon}', 'Icône {icon}', 'Ícone {icon}'],
  'Nie udało się otworzyć wyboru folderu.': ['Could not open the folder picker.', 'Ordnerauswahl konnte nicht geöffnet werden.', 'No se pudo abrir el selector de carpetas.', 'Impossible d’ouvrir le sélecteur de dossier.', 'Não foi possível abrir o seletor de pastas.'],
  'Zwiń folder': ['Collapse folder', 'Ordner zuklappen', 'Contraer carpeta', 'Replier le dossier', 'Recolher pasta'],
  'Rozwiń folder': ['Expand folder', 'Ordner aufklappen', 'Expandir carpeta', 'Déplier le dossier', 'Expandir pasta'],
  'Pusty folder': ['Empty folder', 'Leerer Ordner', 'Carpeta vacía', 'Dossier vide', 'Pasta vazia'],
  'Nie udało się wczytać folderu.': ['Could not load the folder.', 'Ordner konnte nicht geladen werden.', 'No se pudo cargar la carpeta.', 'Impossible de charger le dossier.', 'Não foi possível carregar a pasta.'],
  'Podgląd pliku': ['File preview', 'Dateivorschau', 'Vista previa del archivo', 'Aperçu du fichier', 'Pré-visualização do ficheiro'],
  'Otwórz w edytorze': ['Open in editor', 'Im Editor öffnen', 'Abrir en el editor', 'Ouvrir dans l’éditeur', 'Abrir no editor'],
  'Pokaż w menedżerze plików': ['Show in file manager', 'Im Dateimanager anzeigen', 'Mostrar en el gestor de archivos', 'Afficher dans le gestionnaire de fichiers', 'Mostrar no gestor de ficheiros'],
  'Otwórz folder w menedżerze plików': ['Open folder in file manager', 'Ordner im Dateimanager öffnen', 'Abrir carpeta en el gestor de archivos', 'Ouvrir le dossier dans le gestionnaire de fichiers', 'Abrir pasta no gestor de ficheiros'],
  'Wyświetlono pierwsze 2000 elementów. Pełna lista jest w menedżerze plików.': ['Showing the first 2000 items. Open the file manager for the full list.', 'Die ersten 2000 Einträge werden angezeigt. Die vollständige Liste findest du im Dateimanager.', 'Se muestran los primeros 2000 elementos. Abre el gestor de archivos para ver la lista completa.', 'Les 2000 premiers éléments sont affichés. Ouvrez le gestionnaire de fichiers pour la liste complète.', 'São apresentados os primeiros 2000 elementos. Abra o gestor de ficheiros para ver a lista completa.'],
  'Kopiuj ścieżkę': ['Copy path', 'Pfad kopieren', 'Copiar ruta', 'Copier le chemin', 'Copiar caminho'],
  'Kopiuj ścieżkę względną': ['Copy relative path', 'Relativen Pfad kopieren', 'Copiar ruta relativa', 'Copier le chemin relatif', 'Copiar caminho relativo'],
  'Kopiuj ścieżkę projektu': ['Copy project path', 'Projektpfad kopieren', 'Copiar ruta del proyecto', 'Copier le chemin du projet', 'Copiar caminho do projeto'],
  'Odśwież pliki': ['Refresh files', 'Dateien aktualisieren', 'Actualizar archivos', 'Actualiser les fichiers', 'Atualizar ficheiros'],
  'Zwiń wszystkie foldery': ['Collapse all folders', 'Alle Ordner zuklappen', 'Contraer todas las carpetas', 'Replier tous les dossiers', 'Recolher todas as pastas'],
  'Wróć do projektów': ['Back to projects', 'Zurück zu Projekten', 'Volver a proyectos', 'Retour aux projets', 'Voltar aos projetos'],
  'Zamknij podgląd pliku': ['Close file preview', 'Dateivorschau schließen', 'Cerrar vista previa', 'Fermer l’aperçu du fichier', 'Fechar pré-visualização'],
  'Zawijaj wiersze': ['Wrap lines', 'Zeilen umbrechen', 'Ajustar líneas', 'Retour à la ligne', 'Quebrar linhas'],
  'Wczytywanie pliku…': ['Loading file…', 'Datei wird geladen…', 'Cargando archivo…', 'Chargement du fichier…', 'A carregar ficheiro…'],
  'Podgląd pierwszych 256 KB. Cały plik możesz otworzyć w edytorze.': ['Preview of the first 256 KB. Open the editor to see the full file.', 'Vorschau der ersten 256 KB. Die vollständige Datei kannst du im Editor öffnen.', 'Vista previa de los primeros 256 KB. Abre el archivo completo en el editor.', 'Aperçu des 256 premiers Ko. Ouvrez le fichier complet dans l’éditeur.', 'Pré-visualização dos primeiros 256 KB. Abra o ficheiro completo no editor.'],
  'Pusty plik': ['Empty file', 'Leere Datei', 'Archivo vacío', 'Fichier vide', 'Ficheiro vazio'],
  'Ten plik jest binarny lub ma nieobsługiwane kodowanie. Otwórz go w edytorze albo menedżerze plików.': ['This file is binary or uses an unsupported encoding. Open it in an editor or file manager.', 'Diese Datei ist binär oder verwendet eine nicht unterstützte Kodierung. Öffne sie im Editor oder Dateimanager.', 'Este archivo es binario o usa una codificación no compatible. Ábrelo en un editor o gestor de archivos.', 'Ce fichier est binaire ou utilise un encodage non pris en charge. Ouvrez-le dans un éditeur ou un gestionnaire de fichiers.', 'Este ficheiro é binário ou tem uma codificação não suportada. Abra-o num editor ou gestor de ficheiros.'],
  'Nie udało się wczytać pliku.': ['Could not load the file.', 'Datei konnte nicht geladen werden.', 'No se pudo cargar el archivo.', 'Impossible de charger le fichier.', 'Não foi possível carregar o ficheiro.'],
  'Ścieżka jest poza projektem.': ['The path is outside the project.', 'Der Pfad liegt außerhalb des Projekts.', 'La ruta está fuera del proyecto.', 'Le chemin se trouve en dehors du projet.', 'O caminho está fora do projeto.'],
  'Ten link prowadzi poza folder projektu.': ['This link points outside the project folder.', 'Dieser Link zeigt außerhalb des Projektordners.', 'Este enlace apunta fuera de la carpeta del proyecto.', 'Ce lien pointe en dehors du dossier du projet.', 'Esta ligação aponta para fora da pasta do projeto.'],
  'Plik lub folder już nie istnieje. Odśwież listę.': ['The file or folder no longer exists. Refresh the list.', 'Datei oder Ordner existiert nicht mehr. Aktualisiere die Liste.', 'El archivo o la carpeta ya no existe. Actualiza la lista.', 'Le fichier ou dossier n’existe plus. Actualisez la liste.', 'O ficheiro ou a pasta já não existe. Atualize a lista.'],
  'Brak uprawnień do odczytu tego pliku lub folderu.': ['You do not have permission to read this file or folder.', 'Keine Berechtigung zum Lesen dieser Datei oder dieses Ordners.', 'No tienes permiso para leer este archivo o carpeta.', 'Vous n’avez pas la permission de lire ce fichier ou dossier.', 'Não tem permissão para ler este ficheiro ou pasta.'],
  'Wybierz plik, aby zobaczyć jego treść.': ['Choose a file to view its contents.', 'Wähle eine Datei, um ihren Inhalt zu sehen.', 'Elige un archivo para ver su contenido.', 'Choisissez un fichier pour afficher son contenu.', 'Escolha um ficheiro para ver o seu conteúdo.'],
  'Projekt już nie istnieje.': ['The project no longer exists.', 'Das Projekt existiert nicht mehr.', 'El proyecto ya no existe.', 'Le projet n’existe plus.', 'O projeto já não existe.'],
  'Nie udało się znaleźć wolnej nazwy dla worktree': ['Could not find an available worktree name', 'Kein freier Worktree-Name gefunden', 'No se encontró un nombre libre para el worktree', 'Aucun nom disponible pour le worktree', 'Não foi encontrado um nome disponível para o worktree'],
  'Wybierz folder projektu': ['Choose project folder', 'Projektordner auswählen', 'Elegir carpeta del proyecto', 'Choisir le dossier du projet', 'Escolher pasta do projeto'],
  'Pobieranie aktualizacji w tle': ['Downloading update in the background', 'Update wird im Hintergrund heruntergeladen', 'Descargando actualización en segundo plano', 'Téléchargement de la mise à jour en arrière-plan', 'A descarregar atualização em segundo plano'],
  'Pobieranie {version}… {percent}%': ['Downloading {version}… {percent}%', '{version} wird heruntergeladen… {percent}%', 'Descargando {version}… {percent}%', 'Téléchargement de {version}… {percent}%', 'A descarregar {version}… {percent}%'],
  'Otwórz stronę pobierania': ['Open download page', 'Downloadseite öffnen', 'Abrir página de descarga', 'Ouvrir la page de téléchargement', 'Abrir página de transferência'],
  'Nowa wersja {version} · pobierz': ['New version {version} · download', 'Neue Version {version} · herunterladen', 'Nueva versión {version} · descargar', 'Nouvelle version {version} · télécharger', 'Nova versão {version} · descarregar'],
} satisfies Record<string, readonly [string, string, string, string, string]>;

type Key = keyof typeof olderMessages | keyof typeof agentAppMessages | keyof typeof ownMessages;
export const messages: Record<Key, readonly [string, string, string, string, string]> = { ...olderMessages, ...agentAppMessages, ...ownMessages };
