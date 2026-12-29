// The page of the agents and skills: the user's own ones and the ready ones by what they are for ('Na co dzień' is in agentPanelMessages.ts).
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const readyMessages = {
  'Agenci i umiejętności': ['Agents and skills', 'Agenten und Skills', 'Agentes y habilidades', 'Agents et compétences', 'Agentes e habilidades'],
  'Szukaj agentów i umiejętności': ['Search agents and skills', 'Agenten und Skills suchen', 'Buscar agentes y habilidades', 'Rechercher des agents et des compétences', 'Procurar agentes e habilidades'],
  'Twoi agenci': ['Your agents', 'Deine Agenten', 'Tus agentes', 'Vos agents', 'Os seus agentes'],
  'Twoje umiejętności': ['Your skills', 'Deine Skills', 'Tus habilidades', 'Vos compétences', 'As suas habilidades'],
  // What the ready ones are for.
  'Kod': ['Code', 'Code', 'Código', 'Code', 'Código'],
  'Strony i wygląd': ['Pages and design', 'Seiten und Design', 'Páginas y diseño', 'Pages et design', 'Páginas e design'],
  'Teksty': ['Writing', 'Texte', 'Textos', 'Textes', 'Textos'],
  'Dane': ['Data', 'Daten', 'Datos', 'Données', 'Dados'],
  'Praca i agenci': ['Work and agents', 'Arbeit und Agenten', 'Trabajo y agentes', 'Travail et agents', 'Trabalho e agentes'],
  // A card and what it opens.
  'Dodano': ['Added', 'Hinzugefügt', 'Añadido', 'Ajouté', 'Adicionado'],
  'Dodaj i napisz': ['Add and write', 'Hinzufügen und schreiben', 'Añadir y escribir', 'Ajouter et écrire', 'Adicionar e escrever'],
  'Zmień przed dodaniem': ['Change before adding', 'Vor dem Hinzufügen ändern', 'Cambiar antes de añadir', 'Modifier avant d’ajouter', 'Alterar antes de adicionar'],
  // All ready agents, from the few on the page of a new one.
  'Zobacz wszystkich': ['See all', 'Alle ansehen', 'Ver todos', 'Tout voir', 'Ver todos'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
