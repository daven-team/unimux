// The tabs on the right in Agent mode: the settings of the agent, and what the Monitor says about the agents of the chats.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const toolStripMessages = {
  'Ustawienia agenta': ['Agent settings', 'Einstellungen des Agenten', 'Ajustes del agente', 'Paramètres de l’agent', 'Definições do agente'],
  'Ustawienia grupy': ['Group settings', 'Einstellungen der Gruppe', 'Ajustes del grupo', 'Paramètres du groupe', 'Definições do grupo'],
  'Żaden agent nie jest uruchomiony.': ['No agent is running.', 'Kein Agent läuft.', 'No hay ningún agente en ejecución.', 'Aucun agent n’est lancé.', 'Nenhum agente está em execução.'],
  'Proces zostanie zamknięty od razu, bez zapisywania. Uruchomił go agent {name}.': [
    'The process is closed at once, without saving. The agent {name} started it.',
    'Der Prozess wird sofort beendet, ohne zu speichern. Der Agent {name} hat ihn gestartet.',
    'El proceso se cierra de inmediato, sin guardar. Lo inició el agente {name}.',
    'Le processus est fermé immédiatement, sans enregistrer. L’agent {name} l’a lancé.',
    'O processo é fechado de imediato, sem guardar. Foi iniciado pelo agente {name}.',
  ],
  'Nie zakończono procesu: już nie działa.': [
    'The process was not ended: it is no longer running.',
    'Der Prozess wurde nicht beendet: Er läuft nicht mehr.',
    'No se finalizó el proceso: ya no se ejecuta.',
    'Le processus n’a pas été terminé : il ne tourne plus.',
    'O processo não foi terminado: já não está em execução.',
  ],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
