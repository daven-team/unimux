// The panel about an agent.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const agentPanelMessages = {
  'W czym pomaga': ['What it helps with', 'Wobei er hilft', 'En qué ayuda', 'À quoi il sert', 'Em que ajuda'],
  'Ten tekst należy do gotowego agenta, więc jest w języku aplikacji. Każdy inny zostanie tak, jak go wpiszesz.': [
    'This text belongs to the ready agent, so it is in the language of the app. Any other one stays as you type it.',
    'Dieser Text gehört zum fertigen Agenten und steht deshalb in der Sprache der App. Jeder andere bleibt so, wie du ihn eingibst.',
    'Este texto es del agente ya preparado, por eso está en el idioma de la aplicación. Cualquier otro se queda como lo escribas.',
    'Ce texte appartient à l’agent prêt à l’emploi, il est donc dans la langue de l’application. Tout autre texte reste tel que vous le saisissez.',
    'Este texto pertence ao agente pronto, por isso está no idioma da aplicação. Qualquer outro fica como o escreveres.',
  ],
  'Zmień wygląd': ['Change the look', 'Aussehen ändern', 'Cambiar el aspecto', 'Changer l\'apparence', 'Mudar o aspeto'],
  'Zrób własnego na tej podstawie': ['Make your own from this one', 'Eigenen daraus machen', 'Crear uno propio a partir de este', 'Créer le vôtre à partir de celui-ci', 'Criar o seu a partir deste'],
  'Ten czat': ['This chat', 'Dieser Chat', 'Este chat', 'Ce chat', 'Este chat'],
  'Zużycie': ['Usage', 'Verbrauch', 'Consumo', 'Consommation', 'Consumo'],
  '{tokens} tokenów': ['{tokens} tokens', '{tokens} Tokens', '{tokens} tokens', '{tokens} tokens', '{tokens} tokens'],
  'Otwórz edytor agenta': ['Open the agent editor', 'Agenten-Editor öffnen', 'Abrir el editor del agente', 'Ouvrir l\'éditeur de l\'agent', 'Abrir o editor do agente'],
  'Opis dla innych agentów': ['Description for other agents', 'Beschreibung für andere Agenten', 'Descripción para otros agentes', 'Description pour les autres agents', 'Descrição para outros agentes'],
  'Niezapisane ustawienia agenta: {name}': ['Unsaved settings of the agent: {name}', 'Nicht gespeicherte Einstellungen des Agenten: {name}', 'Ajustes sin guardar del agente: {name}', 'Réglages non enregistrés de l\'agent : {name}', 'Definições não guardadas do agente: {name}'],
  'Nowe czaty z tym agentem: {model}': ['New chats with this agent: {model}', 'Neue Chats mit diesem Agenten: {model}', 'Chats nuevos con este agente: {model}', 'Nouveaux chats avec cet agent : {model}', 'Novos chats com este agente: {model}'],
  'Nowe czaty z tym agentem zaczną z {next}. Ten czat zostaje przy {provider}.': ['New chats with this agent will start with {next}. This chat stays with {provider}.', 'Neue Chats mit diesem Agenten beginnen mit {next}. Dieser Chat bleibt bei {provider}.', 'Los chats nuevos con este agente empezarán con {next}. Este chat sigue con {provider}.', 'Les nouveaux chats avec cet agent commenceront avec {next}. Ce chat reste avec {provider}.', 'Os novos chats com este agente começarão com {next}. Este chat continua com {provider}.'],
  'Dotyczy też nowych czatów z tym agentem i jego automatyzacji.': ['It also applies to new chats with this agent and to its automations.', 'Das gilt auch für neue Chats mit diesem Agenten und für seine Automatisierungen.', 'También se aplica a los chats nuevos con este agente y a sus automatizaciones.', 'Cela vaut aussi pour les nouveaux chats avec cet agent et pour ses automatisations.', 'Também se aplica aos novos chats com este agente e às suas automatizações.'],
  // The headings of its groups. 'Na co dzień' is also a kind of ready agents.
  'Praca': ['Work', 'Arbeit', 'Trabajo', 'Travail', 'Trabalho'],
  'Kim jest i co umie': ['Who it is', 'Wer er ist und was er kann', 'Quién es y qué sabe hacer', 'Qui il est et ce qu’il sait faire', 'Quem é e o que sabe fazer'],
  'Na co dzień': ['Day to day', 'Im Alltag', 'El día a día', 'Au quotidien', 'No dia a dia'],
  // Its rows and their values; a value has little room: about 95 px, less beside a longer name.
  'Nazwa i wygląd': ['Name and look', 'Name und Aussehen', 'Nombre y aspecto', 'Nom et apparence', 'Nome e aspeto'],
  'Przy limicie': ['At the limit', 'Beim Limit', 'En el límite', 'Limite atteinte', 'No limite'],
  'Zapyta': ['Asks', 'Fragt', 'Pregunta', 'Demande', 'Pergunta'],
  'Wznowi sam': ['Auto-resumes', 'Setzt selbst fort', 'Sigue solo', 'Repart seul', 'Retoma sozinho'],
  'Użycie, 30 dni': ['Usage, 30 days', 'Nutzung, 30 Tage', 'Uso, 30 días', 'Utilisation, 30 jours', 'Uso, 30 dias'],
  'Ilu naraz': ['At the same time', 'Gleichzeitig', 'A la vez', 'En même temps', 'Em simultâneo'],
  // Its pages.
  'Zatrzymaj się i zapytaj': ['Stop and ask', 'Anhalten und fragen', 'Parar y preguntar', 'S’arrêter et demander', 'Parar e perguntar'],
  'Wznów, gdy limit się odnowi': ['Resume when the limit resets', 'Weitermachen, sobald das Limit zurückgesetzt ist', 'Seguir cuando se renueve el límite', 'Reprendre quand la limite se renouvelle', 'Retomar quando o limite se renovar'],
  'Tym głosem agent czyta odpowiedzi i mówi w rozmowie.': ['The agent reads its answers and talks in this voice.', 'Mit dieser Stimme liest der Agent seine Antworten vor und spricht in der Unterhaltung.', 'Con esta voz el agente lee sus respuestas y habla en la conversación.', 'Avec cette voix, l’agent lit ses réponses et parle dans la conversation.', 'Com esta voz, o agente lê as suas respostas e fala na conversa.'],
  'Ten agent nie ma jeszcze automatyzacji': ['This agent has no automations yet', 'Dieser Agent hat noch keine Automatisierungen', 'Este agente aún no tiene automatizaciones', 'Cet agent n’a pas encore d’automatisation', 'Este agente ainda não tem automações'],
  // The first tasks.
  'Pierwsze zadanie {n}': ['First task {n}', 'Erste Aufgabe {n}', 'Primera tarea {n}', 'Première tâche {n}', 'Primeira tarefa {n}'],
  'Pusty czat z tym agentem pokaże je do kliknięcia.': ['An empty chat with this agent shows them to click.', 'Ein leerer Chat mit diesem Agenten zeigt sie zum Anklicken.', 'Un chat vacío con este agente las muestra para hacer clic.', 'Un chat vide avec cet agent les propose en un clic.', 'Um chat vazio com este agente mostra-as para clicar.'],
  // A group.
  '{count} agentów, prowadzi {name}': ['{count} agents, led by {name}', '{count} Agenten, Leitung: {name}', '{count} agentes, dirige {name}', '{count} agents, dirigés par {name}', '{count} agentes, lidera {name}'],
  'Niech prowadzi': ['Make the lead', 'Leitung übergeben', 'Que dirija', 'Confier la direction', 'Passar a liderança'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
