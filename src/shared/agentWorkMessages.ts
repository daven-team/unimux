// Texts of the combined agent notifications and of the "agents are working" close confirmation. Each row: English, German,
// Spanish, French, Portuguese.
export const agentWorkMessages = {
  'Gotowe ({count}): {names}': ['Done ({count}): {names}', 'Fertig ({count}): {names}', 'Listo ({count}): {names}', 'Terminé ({count}) : {names}', 'Concluído ({count}): {names}'],
  'Potrzebują Cię ({count}): {names}': ['Need you ({count}): {names}', 'Brauchen dich ({count}): {names}', 'Te necesitan ({count}): {names}', 'Ont besoin de vous ({count}) : {names}', 'Precisam de si ({count}): {names}'],
  'Błąd ({count}): {names}': ['Error ({count}): {names}', 'Fehler ({count}): {names}', 'Error ({count}): {names}', 'Erreur ({count}) : {names}', 'Erro ({count}): {names}'],
  'Zamknąć zakładkę, w której pracują agenci?': ['Close a tab where agents are working?', 'Einen Tab schließen, in dem Agenten arbeiten?', '¿Cerrar una pestaña en la que trabajan agentes?', 'Fermer un onglet où des agents travaillent ?', 'Fechar um separador onde há agentes a trabalhar?'],
  'Zamknąć pracującego agenta?': ['Close a working agent?', 'Einen arbeitenden Agenten schließen?', '¿Cerrar un agente que está trabajando?', 'Fermer un agent en cours de travail ?', 'Fechar um agente que está a trabalhar?'],
  'Pracujący agenci ({count}): {names}. Ich praca zostanie przerwana.': ['Working agents ({count}): {names}. Their work will be cut off.', 'Arbeitende Agenten ({count}): {names}. Ihre Arbeit wird abgebrochen.', 'Agentes trabajando ({count}): {names}. Su trabajo se interrumpirá.', 'Agents en cours de travail ({count}) : {names}. Leur travail sera interrompu.', 'Agentes a trabalhar ({count}): {names}. O trabalho deles será interrompido.'],
  'Czekające przepływy pracy ({count}): {names}. Zostaną anulowane.': ['Waiting workflows ({count}): {names}. They will be cancelled.', 'Wartende Workflows ({count}): {names}. Sie werden abgebrochen.', 'Flujos de trabajo en espera ({count}): {names}. Se cancelarán.', 'Workflows en attente ({count}) : {names}. Ils seront annulés.', 'Fluxos de trabalho em espera ({count}): {names}. Serão cancelados.'],
  'Zamknij mimo to': ['Close anyway', 'Trotzdem schließen', 'Cerrar de todos modos', 'Fermer quand même', 'Fechar mesmo assim'],
  'Nie pytaj ponownie': ['Do not ask again', 'Nicht mehr fragen', 'No volver a preguntar', 'Ne plus demander', 'Não perguntar novamente'],
  'Pytaj przed zamknięciem pracujących agentów': ['Ask before closing working agents', 'Vor dem Schließen arbeitender Agenten fragen', 'Preguntar antes de cerrar agentes que trabajan', 'Demander avant de fermer des agents au travail', 'Perguntar antes de fechar agentes a trabalhar'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
