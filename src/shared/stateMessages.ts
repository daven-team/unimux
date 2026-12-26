// The one language of states: the words for what an agent, a chat, a cell or a run is doing, and the buttons that answer it.
// `stateMarks.ts` says which word and which mark a state has. No other table has a word for a state.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const stateMessages = {
  'Pracuje': ['Working', 'Arbeitet', 'Trabajando', 'En cours', 'A trabalhar'],
  'Ma pytanie': ['Has a question', 'Hat eine Frage', 'Tiene una pregunta', 'A une question', 'Tem uma pergunta'],
  'Czeka na zgodę': ['Needs approval', 'Wartet auf Freigabe', 'Espera aprobación', 'Attend une autorisation', 'Aguarda aprovação'],
  'Czeka na zgodę: {what}': ['Needs approval: {what}', 'Wartet auf Freigabe: {what}', 'Espera aprobación: {what}', 'Attend une autorisation : {what}', 'Aguarda aprovação: {what}'],
  // What a terminal cell asks for: it knows only the tool.
  'Czeka na zgodę: polecenie': ['Needs approval: a command', 'Wartet auf Freigabe: ein Befehl', 'Espera aprobación: un comando', 'Attend une autorisation : une commande', 'Aguarda aprovação: um comando'],
  'Czeka na zgodę: zmiana pliku': ['Needs approval: a file change', 'Wartet auf Freigabe: eine Dateiänderung', 'Espera aprobación: un cambio de archivo', 'Attend une autorisation : une modification de fichier', 'Aguarda aprovação: uma alteração de ficheiro'],
  'Czeka na zgodę: odczyt pliku': ['Needs approval: reading a file', 'Wartet auf Freigabe: eine Datei lesen', 'Espera aprobación: leer un archivo', 'Attend une autorisation : lire un fichier', 'Aguarda aprovação: ler um ficheiro'],
  'Czeka na zgodę: internet': ['Needs approval: the internet', 'Wartet auf Freigabe: das Internet', 'Espera aprobación: internet', 'Attend une autorisation : Internet', 'Aguarda aprovação: a internet'],
  'Czeka na zgodę: plan': ['Needs approval: a plan', 'Wartet auf Freigabe: ein Plan', 'Espera aprobación: un plan', 'Attend une autorisation : un plan', 'Aguarda aprovação: um plano'],
  'Nie doczekał się zgody: {what}': ['No approval in time: {what}', 'Freigabe blieb aus: {what}', 'Sin aprobación a tiempo: {what}', 'Pas d’autorisation à temps : {what}', 'Sem aprovação a tempo: {what}'],
  // Where what it asked for stands beside it.
  'Nie doczekał się zgody': ['No approval in time', 'Freigabe blieb aus', 'Sin aprobación a tiempo', 'Pas d’autorisation à temps', 'Sem aprovação a tempo'],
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
