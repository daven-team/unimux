// The small window with one chat.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const smallChatMessages = {
  // Its head.
  'Nie zamykaj': ['Keep open', 'Offen lassen', 'No cerrar', 'Garder ouvert', 'Manter aberto'],
  'Zamykaj po kliknięciu obok': ['Close on a click elsewhere', 'Bei einem Klick daneben schließen', 'Cerrar al hacer clic fuera', 'Fermer en cliquant à côté', 'Fechar ao clicar fora'],
  'Przypnij w doku': ['Pin to the dock', 'Im Dock anheften', 'Fijar en el dock', 'Épingler au dock', 'Afixar na doca'],
  'Usuń z doku': ['Remove from the dock', 'Aus dem Dock entfernen', 'Quitar del dock', 'Retirer du dock', 'Remover da doca'],
  'Wszystkie czaty': ['All chats', 'Alle Chats', 'Todos los chats', 'Tous les chats', 'Todos os chats'],
  // Messages that wait until the agent is done.
  'W kolejce: {count}': ['Queued: {count}', 'In der Warteschlange: {count}', 'En cola: {count}', 'En attente : {count}', 'Em fila: {count}'],
  // In the place of the chat or of its field.
  'Tego agenta już nie ma.': ['This agent no longer exists.', 'Diesen Agenten gibt es nicht mehr.', 'Este agente ya no existe.', 'Cet agent n’existe plus.', 'Este agente já não existe.'],
  'Tego czatu już nie ma.': ['This chat no longer exists.', 'Diesen Chat gibt es nicht mehr.', 'Este chat ya no existe.', 'Ce chat n’existe plus.', 'Este chat já não existe.'],
  'Nie udało się wczytać czatu.': ['The chat could not be loaded.', 'Der Chat konnte nicht geladen werden.', 'No se pudo cargar el chat.', 'Impossible de charger le chat.', 'Não foi possível carregar o chat.'],
  'Zaloguj się, aby pisać z tym agentem.': ['Sign in to write to this agent.', 'Melde dich an, um diesem Agenten zu schreiben.', 'Inicia sesión para escribir a este agente.', 'Connectez-vous pour écrire à cet agent.', 'Inicie sessão para escrever a este agente.'],
  '{name} nie jest zainstalowany.': ['{name} is not installed.', '{name} ist nicht installiert.', '{name} no está instalado.', '{name} n’est pas installé.', '{name} não está instalado.'],
  // The first message to Claude: the main window says one sentence before it.
  'Pierwszą wiadomość wyślij w głównym oknie.': ['Send the first message in the main window.', 'Sende die erste Nachricht im Hauptfenster.', 'Envía el primer mensaje en la ventana principal.', 'Envoyez le premier message dans la fenêtre principale.', 'Envie a primeira mensagem na janela principal.'],
  'Nie udało się otworzyć głównego okna.': ['The main window could not be opened.', 'Das Hauptfenster konnte nicht geöffnet werden.', 'No se pudo abrir la ventana principal.', 'Impossible d’ouvrir la fenêtre principale.', 'Não foi possível abrir a janela principal.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
