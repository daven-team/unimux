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
  // Status details (statusDetail.ts): what the agent or the shell of a cell is doing right now.
  'praca: {tool}': ['working: {tool}', 'arbeitet: {tool}', 'trabajando: {tool}', 'en cours : {tool}', 'a trabalhar: {tool}'],
  'subagent: {name}': ['subagent: {name}', 'Subagent: {name}', 'subagente: {name}', 'sous-agent : {name}', 'subagente: {name}'],
  'subagent pracuje': ['a subagent is working', 'ein Subagent arbeitet', 'un subagente está trabajando', 'un sous-agent travaille', 'um subagente está a trabalhar'],
  'kompaktuje kontekst': ['compacting the context', 'komprimiert den Kontext', 'compactando el contexto', 'compacte le contexte', 'a compactar o contexto'],
  'zadania w tle': ['background tasks', 'Hintergrundaufgaben', 'tareas en segundo plano', 'tâches en arrière-plan', 'tarefas em segundo plano'],
  'polecenie działa': ['command running', 'Befehl läuft', 'comando en ejecución', 'commande en cours', 'comando em execução'],
  'czeka na zgodę: {tool}': ['needs approval: {tool}', 'wartet auf Freigabe: {tool}', 'espera aprobación: {tool}', 'attend une autorisation : {tool}', 'aguarda aprovação: {tool}'],
  'czeka na zgodę': ['needs approval', 'wartet auf Freigabe', 'espera aprobación', 'attend une autorisation', 'aguarda aprovação'],
  'pyta Cię o coś': ['has a question for you', 'hat eine Frage an dich', 'tiene una pregunta para ti', 'a une question pour vous', 'tem uma pergunta para si'],
  'serwer MCP prosi o dane': ['an MCP server asks for input', 'ein MCP-Server bittet um Eingaben', 'un servidor MCP pide datos', 'un serveur MCP demande des informations', 'um servidor MCP pede dados'],
  'czeka na Twoją odpowiedź': ['waiting for your answer', 'wartet auf deine Antwort', 'espera tu respuesta', 'attend votre réponse', 'aguarda a sua resposta'],
  'przerwane': ['interrupted', 'unterbrochen', 'interrumpido', 'interrompu', 'interrompido'],
  'kod wyjścia {code}': ['exit code {code}', 'Exit-Code {code}', 'código de salida {code}', 'code de sortie {code}', 'código de saída {code}'],
  'CLI zakończył działanie': ['the CLI has ended', 'die CLI wurde beendet', 'la CLI terminó', 'la CLI s’est arrêtée', 'a CLI terminou'],
  'CLI zakończył działanie (kod {code})': ['the CLI has ended (code {code})', 'die CLI wurde beendet (Code {code})', 'la CLI terminó (código {code})', 'la CLI s’est arrêtée (code {code})', 'a CLI terminou (código {code})'],
  'zakończony (kod {code})': ['exited (code {code})', 'beendet (Code {code})', 'finalizado (código {code})', 'terminé (code {code})', 'terminado (código {code})'],
  // The tooltip of the mark of a tab or a project: how many cells are in a state (stateMessages.ts).
  '{state} (komórki: {count})': ['{state} (cells: {count})', '{state} (Zellen: {count})', '{state} (celdas: {count})', '{state} (cellules : {count})', '{state} (células: {count})'],
} as const;
