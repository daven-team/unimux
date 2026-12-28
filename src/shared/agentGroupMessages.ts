// The groups in the list of agents, and the project of a chat.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const agentGroupMessages = {
  // The menus of an agent and of a group.
  'Do grupy': ['Move to group', 'In eine Gruppe', 'Mover a un grupo', 'Mettre dans un groupe', 'Mover para um grupo'],
  'Wyjmij z grupy': ['Take out of the group', 'Aus der Gruppe nehmen', 'Sacar del grupo', 'Retirer du groupe', 'Tirar do grupo'],
  'Kto prowadzi': ['Who leads', 'Wer leitet', 'Quién dirige', 'Qui dirige', 'Quem lidera'],
  'Rozwiąż grupę': ['Disband group', 'Gruppe auflösen', 'Disolver el grupo', 'Dissoudre le groupe', 'Desfazer o grupo'],
  'Rozwiązać grupę „{name}”?': ['Disband the group “{name}”?', 'Gruppe „{name}“ auflösen?', '¿Disolver el grupo «{name}»?', 'Dissoudre le groupe « {name} » ?', 'Desfazer o grupo «{name}»?'],
  'Agenci wrócą na listę, a czaty grupy trafią do archiwum.': [
    'The agents go back to the list, and the chats of the group go to the archive.',
    'Die Agenten kehren in die Liste zurück, und die Chats der Gruppe kommen ins Archiv.',
    'Los agentes vuelven a la lista y los chats del grupo van al archivo.',
    'Les agents reviennent dans la liste et les chats du groupe vont dans les archives.',
    'Os agentes voltam à lista e os chats do grupo vão para o arquivo.',
  ],
  'Przeciągnij tu agentów': ['Drag agents here', 'Agenten hierher ziehen', 'Arrastra agentes aquí', 'Glissez des agents ici', 'Arraste agentes para aqui'],
  // What happened.
  'Teraz prowadzi: {name}': ['Now leading: {name}', 'Jetzt leitet: {name}', 'Ahora dirige: {name}', 'Dirige maintenant : {name}', 'Agora lidera: {name}'],
  'Nie udało się rozwiązać grupy: {error}': ['The group was not disbanded: {error}', 'Die Gruppe wurde nicht aufgelöst: {error}', 'No se disolvió el grupo: {error}', 'Le groupe n’a pas été dissous : {error}', 'O grupo não foi desfeito: {error}'],
  'W grupie może być najwyżej {count} agentów': ['A group can have at most {count} agents', 'Eine Gruppe kann höchstens {count} Agenten haben', 'Un grupo puede tener como máximo {count} agentes', 'Un groupe peut compter au plus {count} agents', 'Um grupo pode ter no máximo {count} agentes'],
  'Ten agent działa tylko w swoim projekcie, a ta grupa w innym': [
    'This agent only works in its own project, and this group works in another one',
    'Dieser Agent arbeitet nur in seinem Projekt, und diese Gruppe in einem anderen',
    'Este agente solo trabaja en su proyecto y este grupo en otro',
    'Cet agent ne travaille que dans son projet, et ce groupe dans un autre',
    'Este agente só trabalha no seu projeto, e este grupo noutro',
  ],
  // Where a row went, for screen readers.
  '{name}: miejsce {n} z {count}': ['{name}: place {n} of {count}', '{name}: Platz {n} von {count}', '{name}: puesto {n} de {count}', '{name} : place {n} sur {count}', '{name}: lugar {n} de {count}'],
  '{name}: w grupie {group}': ['{name}: in the group {group}', '{name}: in der Gruppe {group}', '{name}: en el grupo {group}', '{name} : dans le groupe {group}', '{name}: no grupo {group}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
