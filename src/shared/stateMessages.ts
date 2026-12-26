// The one language of states: the words for what an agent, a chat, a cell or a run is doing, and the buttons that answer it.
// `stateMarks.ts` says which word and which mark a state has. No other table has a word for a state.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const stateMessages = {
  'Pracuje': ['Working', 'Arbeitet', 'Trabajando', 'En cours', 'A trabalhar'],
  'Ma pytanie': ['Has a question', 'Hat eine Frage', 'Tiene una pregunta', 'A une question', 'Tem uma pergunta'],
  'Czeka na zgodę': ['Needs approval', 'Wartet auf Freigabe', 'Espera aprobación', 'Attend une autorisation', 'Aguarda aprovação'],
  'Czeka na zgodę: {what}': ['Needs approval: {what}', 'Wartet auf Freigabe: {what}', 'Espera aprobación: {what}', 'Attend une autorisation : {what}', 'Aguarda aprovação: {what}'],
  'Nie doczekał się zgody: {what}': ['No approval in time: {what}', 'Freigabe blieb aus: {what}', 'Sin aprobación a tiempo: {what}', 'Pas d’autorisation à temps : {what}', 'Sem aprovação a tempo: {what}'],
  // Where what it asked for stands beside it.
  'Nie doczekał się zgody': ['No approval in time', 'Freigabe blieb aus', 'Sin aprobación a tiempo', 'Pas d’autorisation à temps', 'Sem aprovação a tempo'],
  // What an agent asks for or does now, where only the name of its tool is known: "Czeka na zgodę: polecenie", "praca: polecenie".
  'polecenie': ['a command', 'ein Befehl', 'un comando', 'une commande', 'um comando'],
  'zmiana pliku': ['a file change', 'eine Dateiänderung', 'un cambio de archivo', 'une modification de fichier', 'uma alteração de ficheiro'],
  'odczyt pliku': ['reading a file', 'eine Datei lesen', 'leer un archivo', 'lire un fichier', 'ler um ficheiro'],
  'internet': ['the internet', 'das Internet', 'internet', 'Internet', 'a internet'],
  'plan działania': ['a plan', 'ein Plan', 'un plan', 'un plan', 'um plano'],
  'umiejętność': ['a skill', 'ein Skill', 'una habilidad', 'une compétence', 'uma habilidade'],
  'inny agent': ['another agent', 'ein weiterer Agent', 'otro agente', 'un autre agent', 'outro agente'],
  'narzędzie {name}': ['a tool of {name}', 'ein Werkzeug von {name}', 'una herramienta de {name}', 'un outil de {name}', 'uma ferramenta de {name}'],
  'działanie w unimux': ['an action in unimux', 'eine Aktion in unimux', 'una acción en unimux', 'une action dans unimux', 'uma ação no unimux'],
  'Gotowe': ['Done', 'Fertig', 'Listo', 'Terminé', 'Concluído'],
  'Gotowe: {name}': ['Done: {name}', 'Fertig: {name}', 'Listo: {name}', 'Terminé : {name}', 'Concluído: {name}'],
  'Błąd': ['Error', 'Fehler', 'Error', 'Erreur', 'Erro'],
  'Limit do {time}': ['Limit until {time}', 'Limit bis {time}', 'Límite hasta {time}', 'Limite jusqu’à {time}', 'Limite até {time}'],
  'Przerwane': ['Interrupted', 'Unterbrochen', 'Interrumpido', 'Interrompu', 'Interrompido'],

  'Potrzebują Cię': ['Need you', 'Brauchen dich', 'Te necesitan', 'Ont besoin de vous', 'Precisam de si'],
  '{name} czeka na Ciebie': ['{name} is waiting for you', '{name} wartet auf dich', '{name} te espera', '{name} vous attend', '{name} espera por si'],

  'Zezwól': ['Allow', 'Erlauben', 'Permitir', 'Autoriser', 'Permitir'],
  'Odmów': ['Deny', 'Ablehnen', 'Denegar', 'Refuser', 'Recusar'],
  'Pokaż': ['Show', 'Anzeigen', 'Mostrar', 'Afficher', 'Mostrar'],
  'Odpowiedz': ['Reply', 'Antworten', 'Responder', 'Répondre', 'Responder'],

  'Zainstaluję, gdy agenci skończą': ['Installs when the agents finish', 'Wird installiert, sobald die Agenten fertig sind', 'Se instalará cuando terminen los agentes', 'Installation dès que les agents auront fini', 'Instala quando os agentes terminarem'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
