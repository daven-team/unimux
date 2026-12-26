// Texts of the status diagnostics (command palette). Each row: English, German, Spanish, French, Portuguese.
import { turnTimerMessages } from './turnTimerMessages';

export const statusMessages = {
  ...turnTimerMessages,
  'Skopiuj dziennik statusów': ['Copy status log', 'Statusprotokoll kopieren', 'Copiar registro de estados', 'Copier le journal des statuts', 'Copiar registo de estados'],
  'Skopiowano dziennik statusów. Wpisów: {count}': [
    'Status log copied ({count} entries)',
    'Statusprotokoll kopiert ({count} Einträge)',
    'Registro de estados copiado ({count} entradas)',
    'Journal des statuts copié ({count} entrées)',
    'Registo de estados copiado ({count} entradas)',
  ],
  'Dziennik statusów jest jeszcze pusty': ['The status log is still empty', 'Das Statusprotokoll ist noch leer', 'El registro de estados aún está vacío', 'Le journal des statuts est encore vide', 'O registo de estados ainda está vazio'],
  // The sentences behind a state (statusDetail.ts) and the states in the dialog that writes to many agents (agentPrompt.ts).
  'praca: {tool}': ['working: {tool}', 'arbeitet: {tool}', 'trabajando: {tool}', 'en cours : {tool}', 'a trabalhar: {tool}'],
  'subagent: {name}': ['subagent: {name}', 'Subagent: {name}', 'subagente: {name}', 'sous-agent : {name}', 'subagente: {name}'],
  'subagent pracuje': ['a subagent is working', 'ein Subagent arbeitet', 'un subagente está trabajando', 'un sous-agent travaille', 'um subagente está a trabalhar'],
  'kompaktuje kontekst': ['compacting the context', 'komprimiert den Kontext', 'compactando el contexto', 'compacte le contexte', 'a compactar o contexto'],
  'zadania w tle': ['background tasks', 'Hintergrundaufgaben', 'tareas en segundo plano', 'tâches en arrière-plan', 'tarefas em segundo plano'],
  'polecenie działa': ['command running', 'Befehl läuft', 'comando en ejecución', 'commande en cours', 'comando em execução'],
  'czeka na zgodę': ['needs approval', 'wartet auf Freigabe', 'espera aprobación', 'attend une autorisation', 'aguarda aprovação'],
  'czeka na Twoją odpowiedź': ['waiting for your answer', 'wartet auf deine Antwort', 'espera tu respuesta', 'attend votre réponse', 'aguarda a sua resposta'],
  'kod wyjścia {code}': ['exit code {code}', 'Exit-Code {code}', 'código de salida {code}', 'code de sortie {code}', 'código de saída {code}'],
  'CLI zakończył działanie': ['the CLI has ended', 'die CLI wurde beendet', 'la CLI terminó', 'la CLI s’est arrêtée', 'a CLI terminou'],
  'CLI zakończył działanie (kod {code})': ['the CLI has ended (code {code})', 'die CLI wurde beendet (Code {code})', 'la CLI terminó (código {code})', 'la CLI s’est arrêtée (code {code})', 'a CLI terminou (código {code})'],
  // The tooltip of the mark of a tab or a project: how many cells are in a state (stateMessages.ts).
  '{state} (komórki: {count})': ['{state} (cells: {count})', '{state} (Zellen: {count})', '{state} (celdas: {count})', '{state} (cellules : {count})', '{state} (células: {count})'],
} as const;
