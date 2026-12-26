// The panel about an agent.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const agentPanelMessages = {
  'W czym pomaga': ['What it helps with', 'Wobei er hilft', 'En qué ayuda', 'À quoi il sert', 'Em que ajuda'],
  'Zmień wygląd': ['Change the look', 'Aussehen ändern', 'Cambiar el aspecto', 'Changer l\'apparence', 'Mudar o aspeto'],
  'Zrób własnego na tej podstawie': ['Make your own from this one', 'Eigenen daraus machen', 'Crear uno propio a partir de este', 'Créer le vôtre à partir de celui-ci', 'Criar o teu a partir deste'],
  'Ten czat': ['This chat', 'Dieser Chat', 'Este chat', 'Ce chat', 'Este chat'],
  'Zużycie': ['Usage', 'Verbrauch', 'Consumo', 'Consommation', 'Consumo'],
  '{tokens} tokenów': ['{tokens} tokens', '{tokens} Tokens', '{tokens} tokens', '{tokens} tokens', '{tokens} tokens'],
  'Otwórz edytor agenta': ['Open the agent editor', 'Agenten-Editor öffnen', 'Abrir el editor del agente', 'Ouvrir l\'éditeur de l\'agent', 'Abrir o editor do agente'],
  'Opis dla innych agentów': ['Description for other agents', 'Beschreibung für andere Agenten', 'Descripción para otros agentes', 'Description pour les autres agents', 'Descrição para outros agentes'],
  'Niezapisane ustawienia agenta: {name}': ['Unsaved settings of the agent: {name}', 'Nicht gespeicherte Einstellungen des Agenten: {name}', 'Ajustes sin guardar del agente: {name}', 'Réglages non enregistrés de l\'agent : {name}', 'Definições não guardadas do agente: {name}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
