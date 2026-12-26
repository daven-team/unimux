// The list of agents and chats.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const chatListMessages = {
  // The second line of a row.
  'Ty: {text}': ['You: {text}', 'Du: {text}', 'Tú: {text}', 'Vous : {text}', 'Você: {text}'],
  'Pracuje z {n} agentami': ['Working with {n} agents', 'Arbeitet mit {n} Agenten', 'Trabaja con {n} agentes', 'Travaille avec {n} agents', 'A trabalhar com {n} agentes'],
  'Pracuje z 1 agentem': ['Working with 1 agent', 'Arbeitet mit 1 Agenten', 'Trabaja con 1 agente', 'Travaille avec 1 agent', 'A trabalhar com 1 agente'],
  'Agent niespodziewanie się zamknął': ['The agent closed unexpectedly', 'Der Agent wurde unerwartet beendet', 'El agente se cerró inesperadamente', 'L’agent s’est fermé de façon inattendue', 'O agente fechou-se inesperadamente'],
  // The name of a row for screen readers.
  '{name}, potrzebuje Ciebie': ['{name}, needs you', '{name}, braucht dich', '{name}, te necesita', '{name}, a besoin de vous', '{name}, precisa de si'],
  'Utwórz pierwszego agenta': ['Create your first agent', 'Ersten Agenten erstellen', 'Crea tu primer agente', 'Créer votre premier agent', 'Criar o primeiro agente'],
  'Starsze ({count})': ['Older ({count})', 'Ältere ({count})', 'Anteriores ({count})', 'Plus anciens ({count})', 'Mais antigos ({count})'],
  'Archiwum ({count})': ['Archive ({count})', 'Archiv ({count})', 'Archivo ({count})', 'Archives ({count})', 'Arquivo ({count})'],
  'Pokaż wszystkie': ['Show all', 'Alle anzeigen', 'Mostrar todos', 'Tout afficher', 'Mostrar todos'],
  'jeszcze {n}': ['{n} more', '{n} weitere', '{n} más', '{n} de plus', 'mais {n}'],
  'Wszystko przeczytane': ['All caught up', 'Alles gelesen', 'Todo leído', 'Tout est lu', 'Tudo lido'],
  'Oznacz wszystkie jako przeczytane': ['Mark all as read', 'Alle als gelesen markieren', 'Marcar todos como leídos', 'Tout marquer comme lu', 'Marcar todos como lidos'],
  'Nie udało się wczytać czatów': ['The chats could not be loaded', 'Die Chats konnten nicht geladen werden', 'No se pudieron cargar los chats', 'Impossible de charger les chats', 'Não foi possível carregar os chats'],
  'Uruchom w terminalu': ['Start in a terminal', 'Im Terminal starten', 'Iniciar en un terminal', 'Lancer dans un terminal', 'Iniciar num terminal'],
  'Wybierz projekt': ['Choose a project', 'Projekt wählen', 'Elegir proyecto', 'Choisir un projet', 'Escolher projeto'],
  'Czaty': ['Chats', 'Chats', 'Chats', 'Chats', 'Chats'],
  // Groups of agents.
  'Edytuj grupę': ['Edit group', 'Gruppe bearbeiten', 'Editar grupo', 'Modifier le groupe', 'Editar grupo'],
  'Prowadzący tej grupy jest niedostępny. Wybierz innego.': ['The lead of this group is unavailable. Pick another one.', 'Die Leitung dieser Gruppe ist nicht verfügbar. Wähle eine andere.', 'Quien dirige este grupo no está disponible. Elige a otro.', 'Celui qui dirige ce groupe n’est pas disponible. Choisissez-en un autre.', 'Quem dirige este grupo não está disponível. Escolha outro.'],
  'Usunąć grupę „{name}”?': ['Remove the group “{name}”?', 'Gruppe „{name}“ entfernen?', '¿Eliminar el grupo «{name}»?', 'Supprimer le groupe « {name} » ?', 'Remover o grupo “{name}”?'],
  'Jej czaty trafią do archiwum.': ['Its chats go to the archive.', 'Ihre Chats kommen ins Archiv.', 'Sus chats irán al archivo.', 'Ses chats iront dans les archives.', 'Os seus chats vão para o arquivo.'],
  // The chats that the end of unimux cut off.
  'Przerwane: {count}': ['Interrupted: {count}', 'Unterbrochen: {count}', 'Interrumpidos: {count}', 'Interrompus : {count}', 'Interrompidos: {count}'],
  'Kontynuuj wszystkie': ['Continue all', 'Alle fortsetzen', 'Continuar todos', 'Tout reprendre', 'Continuar todos'],
  'Kontynuować przerwane czaty ({count})?': ['Continue the interrupted chats ({count})?', 'Unterbrochene Chats fortsetzen ({count})?', '¿Continuar los chats interrumpidos ({count})?', 'Reprendre les chats interrompus ({count}) ?', 'Continuar os chats interrompidos ({count})?'],
  'Mają pełny dostęp do komputera: {names}.': ['They have full access to the computer: {names}.', 'Sie haben vollen Zugriff auf den Computer: {names}.', 'Tienen acceso completo al equipo: {names}.', 'Ils ont un accès complet à l’ordinateur : {names}.', 'Têm acesso total ao computador: {names}.'],
  'Mają pytanie bez odpowiedzi: {names}.': ['They have an unanswered question: {names}.', 'Sie haben eine unbeantwortete Frage: {names}.', 'Tienen una pregunta sin responder: {names}.', 'Ils ont une question sans réponse : {names}.', 'Têm uma pergunta sem resposta: {names}.'],
  'Nie udało się wznowić: {names}.': ['Could not be continued: {names}.', 'Konnte nicht fortgesetzt werden: {names}.', 'No se pudo continuar: {names}.', 'Reprise impossible : {names}.', 'Não foi possível continuar: {names}.'],
  // The command palette.
  'Czat': ['Chat', 'Chat', 'Chat', 'Chat', 'Chat'],
  'Nowy czat z: {agent}': ['New chat with: {agent}', 'Neuer Chat mit: {agent}', 'Nuevo chat con: {agent}', 'Nouveau chat avec : {agent}', 'Novo chat com: {agent}'],
  // The agents that other agents started, from the menu and the palette.
  'Zatrzymaj agentów uruchomionych przez agentów': ['Stop agents started by agents', 'Von Agenten gestartete Agenten stoppen', 'Detener los agentes iniciados por agentes', 'Arrêter les agents lancés par des agents', 'Parar os agentes iniciados por agentes'],
  'Twoje czaty i komórki pracują dalej.': ['Your own chats and cells keep working.', 'Deine eigenen Chats und Zellen arbeiten weiter.', 'Tus propios chats y celdas siguen trabajando.', 'Vos propres chats et cellules continuent.', 'Os seus próprios chats e células continuam a trabalhar.'],
  // Archiving by hand.
  'Zarchiwizowano': ['Archived', 'Archiviert', 'Archivado', 'Archivé', 'Arquivado'],
  // The dots of the Agent / CLI switch.
  'Ktoś czeka na Ciebie': ['Someone is waiting for you', 'Jemand wartet auf dich', 'Alguien te espera', 'Quelqu’un vous attend', 'Alguém espera por si'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
