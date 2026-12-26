// The cells of a grid.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const cliCellMessages = {
  'Zmień agenta': ['Change agent', 'Agent wechseln', 'Cambiar de agente', 'Changer d’agent', 'Mudar de agente'],
  'Uruchom agenta': ['Start an agent', 'Agent starten', 'Iniciar un agente', 'Démarrer un agent', 'Iniciar um agente'],
  'Połączenie': ['Connection', 'Verbindung', 'Conexión', 'Connexion', 'Ligação'],
  'Inny agent': ['Another agent', 'Anderer Agent', 'Otro agente', 'Autre agent', 'Outro agente'],
  'Nowa rozmowa z': ['New conversation with', 'Neues Gespräch mit', 'Nueva conversación con', 'Nouvelle conversation avec', 'Nova conversa com'],
  'Wycisz alerty': ['Mute alerts', 'Alarme stummschalten', 'Silenciar alertas', 'Couper les alertes', 'Silenciar alertas'],
  'Włącz alerty': ['Unmute alerts', 'Alarme wieder aktivieren', 'Reactivar alertas', 'Réactiver les alertes', 'Reativar alertas'],
  'Eksportuj rozmowę…': ['Export conversation…', 'Gespräch exportieren…', 'Exportar conversación…', 'Exporter la conversation…', 'Exportar conversa…'],
  'Uruchamiam {name}…': ['Starting {name}…', '{name} wird gestartet…', 'Iniciando {name}…', 'Démarrage de {name}…', 'A iniciar {name}…'],
  '{count} w kolejce': ['{count} queued', '{count} eingereiht', '{count} en cola', '{count} en file', '{count} na fila'],
  'wstrzymana': ['paused', 'angehalten', 'en pausa', 'en pause', 'em pausa'],
  'wyślij ręcznie': ['send by hand', 'von Hand senden', 'enviar a mano', 'à envoyer à la main', 'enviar à mão'],
  'Dysk, gdy brakuje miejsca': ['Disk, when space runs low', 'Datenträger, wenn der Platz knapp wird', 'Disco, cuando queda poco espacio', 'Disque, quand la place manque', 'Disco, quando o espaço acaba'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
