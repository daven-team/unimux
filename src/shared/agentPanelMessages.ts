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
  'Nowe czaty z tym agentem: {model}': ['New chats with this agent: {model}', 'Neue Chats mit diesem Agenten: {model}', 'Chats nuevos con este agente: {model}', 'Nouveaux chats avec cet agent : {model}', 'Novos chats com este agente: {model}'],
  'Nowe czaty z tym agentem zaczną z {next}. Ten czat zostaje przy {provider}.': ['New chats with this agent will start with {next}. This chat stays with {provider}.', 'Neue Chats mit diesem Agenten beginnen mit {next}. Dieser Chat bleibt bei {provider}.', 'Los chats nuevos con este agente empezarán con {next}. Este chat sigue con {provider}.', 'Les nouveaux chats avec cet agent commenceront avec {next}. Ce chat reste avec {provider}.', 'Os novos chats com este agente começarão com {next}. Este chat continua com {provider}.'],
  'Dotyczy też nowych czatów z tym agentem i jego automatyzacji.': ['It also applies to new chats with this agent and to its automations.', 'Das gilt auch für neue Chats mit diesem Agenten und für seine Automatisierungen.', 'También se aplica a los chats nuevos con este agente y a sus automatizaciones.', 'Cela vaut aussi pour les nouveaux chats avec cet agent et pour ses automatisations.', 'Também se aplica aos novos chats com este agente e às suas automatizações.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
