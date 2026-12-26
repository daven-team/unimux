// The tab "Zadania" (AutomationPanel.tsx): why a task does not move, and what can be done with it. Its newer texts: teamCalmMessages.ts.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const teamPanelMessages = {
  'Zakończone': ['Done', 'Erledigt', 'Terminadas', 'Terminées', 'Concluídas'],
  'Wszyscy agenci': ['All agents', 'Alle Agenten', 'Todos los agentes', 'Tous les agents', 'Todos os agentes'],
  'czeka na zadania: {n}': ['waits for tasks: {n}', 'wartet auf Aufgaben: {n}', 'espera tareas: {n}', 'attend des tâches : {n}', 'espera tarefas: {n}'],
  'Czeka na': ['Waits for', 'Wartet auf', 'Espera a', 'Attend', 'Espera por'],
  'Kopiuj wynik': ['Copy result', 'Ergebnis kopieren', 'Copiar resultado', 'Copier le résultat', 'Copiar resultado'],
  'Skopiowano wynik.': ['Result copied.', 'Ergebnis kopiert.', 'Resultado copiado.', 'Résultat copié.', 'Resultado copiado.'],
  'Przydziel ponownie': ['Assign again', 'Erneut zuweisen', 'Asignar de nuevo', 'Attribuer à nouveau', 'Atribuir de novo'],
  'Nieprzeczytane: {n}': ['Unread: {n}', 'Ungelesen: {n}', 'Sin leer: {n}', 'Non lus : {n}', 'Por ler: {n}'],
  'Otwarte zadania: {n}': ['Open tasks: {n}', 'Offene Aufgaben: {n}', 'Tareas abiertas: {n}', 'Tâches ouvertes : {n}', 'Tarefas abertas: {n}'],
  // Why a task is stuck (teamPanel.ts taskStuck) with the one-click fixes.
  'Agent zakończył działanie': ['Agent ended', 'Agent beendet', 'El agente terminó', 'L’agent s’est arrêté', 'O agente terminou'],
  'Agent zakończył działanie (kod {code})': ['Agent ended (code {code})', 'Agent beendet (Code {code})', 'El agente terminó (código {code})', 'L’agent s’est arrêté (code {code})', 'O agente terminou (código {code})'],
  'Agent zamknięty': ['Agent closed', 'Agent geschlossen', 'Agente cerrado', 'Agent fermé', 'Agente fechado'],
  'Uruchom ponownie wszystkich': ['Restart all', 'Alle neu starten', 'Reiniciar todos', 'Tout redémarrer', 'Reiniciar todos'],
  'Pokaż agenta': ['Show agent', 'Agent zeigen', 'Mostrar agente', 'Afficher l’agent', 'Mostrar agente'],
  'Anuluj zadania': ['Cancel tasks', 'Aufgaben abbrechen', 'Cancelar tareas', 'Annuler les tâches', 'Cancelar tarefas'],
  'Przydziel komu': ['Assign to', 'Zuweisen an', 'Asignar a', 'Attribuer à', 'Atribuir a'],
  'Uruchamiam ponownie: {name}': ['Restarting: {name}', 'Wird neu gestartet: {name}', 'Reiniciando: {name}', 'Redémarrage : {name}', 'A reiniciar: {name}'],
  'Przydzielono: {name}': ['Assigned to {name}', 'Zugewiesen an {name}', 'Asignada a {name}', 'Attribuée à {name}', 'Atribuída a {name}'],
  '{name} (zamknięta siatka)': ['{name} (closed grid)', '{name} (geschlossenes Raster)', '{name} (cuadrícula cerrada)', '{name} (grille fermée)', '{name} (grelha fechada)'],
} as const;
