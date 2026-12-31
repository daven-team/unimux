// The main chat of an agent, its threads and the page of all threads (1.3.1). The Polish key, then English, German, Spanish, French and Portuguese.
export const threadsMessages = {
  'Wybierz, na czym mają działać agenci': ['Choose what your agents run on', 'Wähle, womit deine Agenten arbeiten', 'Elige con qué trabajan tus agentes', 'Choisissez avec quoi vos agents travaillent', 'Escolha com que trabalham os seus agentes'],
  'Dodaj pierwszego agenta': ['Add your first agent', 'Füge deinen ersten Agenten hinzu', 'Añade tu primer agente', 'Ajoutez votre premier agent', 'Adicione o seu primeiro agente'],
  'Tu pojawią się Twoi agenci.': ['Your agents will appear here.', 'Hier erscheinen deine Agenten.', 'Aquí aparecerán tus agentes.', 'Vos agents apparaîtront ici.', 'Os seus agentes aparecerão aqui.'],
  'Czat bez agenta': ['Chat without an agent', 'Chat ohne Agenten', 'Chat sin agente', 'Discussion sans agent', 'Chat sem agente'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
