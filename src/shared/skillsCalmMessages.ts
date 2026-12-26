// The page of the skills, and the ready skills, prompts and workflows where such a thing is made.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const skillsCalmMessages = {
  // The page.
  'Naucz agentów swoich sposobów': ['Teach agents your ways', 'Bring Agenten deine Arbeitsweise bei', 'Enseña a los agentes tu forma de trabajar', 'Apprenez vos méthodes aux agents', 'Ensine aos agentes a sua forma de trabalhar'],
  'Umiejętność to instrukcja, po którą agent sam sięga, gdy jej potrzebuje.': ['A skill is an instruction an agent reaches for by itself when it needs it.', 'Ein Skill ist eine Anleitung, zu der ein Agent von selbst greift, wenn er sie braucht.', 'Una habilidad es una instrucción a la que el agente recurre solo cuando la necesita.', 'Une compétence est une instruction que l\'agent va chercher lui-même quand il en a besoin.', 'Uma habilidade é uma instrução a que o agente recorre sozinho quando precisa dela.'],
  'Gotowe umiejętności': ['Ready-made skills', 'Fertige Skills', 'Habilidades listas', 'Compétences prêtes', 'Habilidades prontas'],
  'Dodano umiejętność: {name}': ['Skill added: {name}', 'Skill hinzugefügt: {name}', 'Habilidad añadida: {name}', 'Compétence ajoutée : {name}', 'Habilidade adicionada: {name}'],
  'Zrób wersję dla projektu': ['Make a version for the project', 'Eine Version für das Projekt erstellen', 'Crear una versión para el proyecto', 'Créer une version pour le projet', 'Criar uma versão para o projeto'],
  'Ktoś zmienił kopię dla {providers}.': ['Someone changed the copy for {providers}.', 'Jemand hat die Kopie für {providers} geändert.', 'Alguien cambió la copia para {providers}.', 'Quelqu\'un a modifié la copie pour {providers}.', 'Alguém alterou a cópia para {providers}.'],

  // The editor.
  'Czego ma nauczyć agenta?': ['What should it teach the agent?', 'Was soll er dem Agenten beibringen?', '¿Qué debe enseñar al agente?', 'Que doit-elle apprendre à l\'agent ?', 'O que deve ensinar ao agente?'],
  'Napisz, czego ma nauczyć agenta': ['Write what it should teach the agent', 'Schreib, was er dem Agenten beibringen soll', 'Escribe qué debe enseñar al agente', 'Écrivez ce qu\'elle doit apprendre à l\'agent', 'Escreva o que deve ensinar ao agente'],
  'Kiedy po nią sięgnąć i co wtedy zrobić': ['When to reach for it and what to do then', 'Wann er gebraucht wird und was dann zu tun ist', 'Cuándo recurrir a ella y qué hacer entonces', 'Quand s\'en servir et que faire alors', 'Quando recorrer a ela e o que fazer então'],
  'Czytają ją: {providers}': ['Read by: {providers}', 'Gelesen von: {providers}', 'La leen: {providers}', 'Lue par : {providers}', 'Lida por: {providers}'],

  // The ready prompts and workflows.
  'Gotowe prompty': ['Ready-made prompts', 'Fertige Prompts', 'Prompts listos', 'Prompts prêts', 'Prompts prontos'],
  'Gotowe przepływy pracy': ['Ready-made workflows', 'Fertige Workflows', 'Flujos de trabajo listos', 'Workflows prêts', 'Fluxos de trabalho prontos'],

  // The Library.
  'Miejsce na notatki i prompty': ['A place for notes and prompts', 'Ein Platz für Notizen und Prompts', 'Un lugar para notas y prompts', 'Un endroit pour vos notes et prompts', 'Um lugar para notas e prompts'],
  'Kliknij prompt, a trafi do rozmowy.': ['Click a prompt and it goes into the conversation.', 'Klick auf einen Prompt, und er landet im Gespräch.', 'Haz clic en un prompt y pasará a la conversación.', 'Cliquez sur un prompt et il arrive dans la conversation.', 'Clique num prompt e ele vai para a conversa.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
