// The faces of the agents at the edge of the screen.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const dockMessages = {
  // The switch in the menu bar and in the palette.
  'Pokaż lub ukryj dok agentów': ['Show or hide the agent dock', 'Agenten-Dock ein- oder ausblenden', 'Mostrar u ocultar el dock de agentes', 'Afficher ou masquer le dock des agents', 'Mostrar ou ocultar a doca de agentes'],
  // An agent and its state, like "Anna: Working".
  '{name}: {state}': ['{name}: {state}', '{name}: {state}', '{name}: {state}', '{name} : {state}', '{name}: {state}'],
  'Terminale': ['Terminals', 'Terminals', 'Terminales', 'Terminaux', 'Terminais'],
  'Terminale pracują: {n}': ['Terminals working: {n}', 'Arbeitende Terminals: {n}', 'Terminales trabajando: {n}', 'Terminaux en cours : {n}', 'Terminais a trabalhar: {n}'],
  'Terminale czekają na Ciebie: {n}': ['Terminals waiting for you: {n}', 'Terminals, die auf dich warten: {n}', 'Terminales que te esperan: {n}', 'Terminaux qui vous attendent : {n}', 'Terminais à sua espera: {n}'],
  'Przypnij': ['Pin', 'Anheften', 'Fijar', 'Épingler', 'Afixar'],
  'Usuń z doku': ['Remove from the dock', 'Aus dem Dock entfernen', 'Quitar del dock', 'Retirer du dock', 'Remover da doca'],
  'Ukryj dok': ['Hide the dock', 'Dock ausblenden', 'Ocultar el dock', 'Masquer le dock', 'Ocultar a doca'],
  'Twoi agenci są też tutaj': ['Your agents are here too', 'Deine Agenten sind auch hier', 'Tus agentes también están aquí', 'Vos agents sont aussi ici', 'Os seus agentes também estão aqui'],
  'Dok jest ukryty. Pokażesz go w menu Widok.': ['The dock is hidden. Show it again in the View menu.', 'Das Dock ist ausgeblendet. Im Menü Ansicht zeigst du es wieder an.', 'El dock está oculto. Muéstralo de nuevo en el menú Ver.', 'Le dock est masqué. Affichez-le à nouveau dans le menu Affichage.', 'A doca está oculta. Mostre-a novamente no menu Ver.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
