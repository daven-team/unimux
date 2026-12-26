// The strip of tabs, the start page and the chip of an update.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const cliStripMessages = {
  // The chip of an update.
  'Pobieram {percent}%': ['Downloading {percent}%', 'Lädt {percent}%', 'Descargando {percent}%', 'Téléchargement {percent}%', 'A transferir {percent}%'],
  'Błąd aktualizacji': ['Update failed', 'Update fehlgeschlagen', 'Error de actualización', 'Échec de la mise à jour', 'Erro na atualização'],
  'Otwórz stronę pobierania': ['Open download page', 'Downloadseite öffnen', 'Abrir página de descarga', 'Ouvrir la page de téléchargement', 'Abrir página de transferência'],
  'Wersja {version} jest gotowa do instalacji': ['Version {version} is ready to install', 'Version {version} ist bereit zur Installation', 'La versión {version} está lista para instalarse', 'La version {version} est prête à être installée', 'A versão {version} está pronta para instalar'],
  // The tabs, the menu of a grid and the menu of everything new.
  'Czat': ['Chat', 'Chat', 'Chat', 'Chat', 'Chat'],
  'Wyślij prompt do agentów…': ['Send a prompt to the agents…', 'Prompt an die Agenten senden…', 'Enviar un prompt a los agentes…', 'Envoyer un prompt aux agents…', 'Enviar um prompt aos agentes…'],
  'Siatka jest pełna ({count})': ['The grid is full ({count})', 'Das Raster ist voll ({count})', 'La cuadrícula está llena ({count})', 'La grille est pleine ({count})', 'A grelha está cheia ({count})'],
  'Więcej agentów': ['More agents', 'Weitere Agenten', 'Más agentes', 'Plus d’agents', 'Mais agentes'],
  'Serwer SSH': ['SSH server', 'SSH-Server', 'Servidor SSH', 'Serveur SSH', 'Servidor SSH'],
  'W osobnej kopii projektu': ['In a separate copy of the project', 'In einer eigenen Kopie des Projekts', 'En una copia aparte del proyecto', 'Dans une copie séparée du projet', 'Numa cópia separada do projeto'],
  // The pages without a grid.
  'Porozmawiaj z agentem': ['Talk to an agent', 'Mit einem Agenten sprechen', 'Hablar con un agente', 'Parler avec un agent', 'Falar com um agente'],
  'Pracuj w terminalu': ['Work in a terminal', 'Im Terminal arbeiten', 'Trabajar en un terminal', 'Travailler dans un terminal', 'Trabalhar num terminal'],
  'Wróć do: {name}': ['Back to: {name}', 'Zurück zu: {name}', 'Volver a: {name}', 'Revenir à : {name}', 'Voltar a: {name}'],
  'Z szablonu': ['From a template', 'Aus einer Vorlage', 'Desde una plantilla', 'À partir d’un modèle', 'A partir de uma predefinição'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
