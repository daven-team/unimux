// The faces of the agents at the edge of the screen.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const dockMessages = {
  // The switch in the menu bar and in the palette.
  'Pokaż lub ukryj dok agentów': ['Show or hide the agent dock', 'Agenten-Dock ein- oder ausblenden', 'Mostrar u ocultar el dock de agentes', 'Afficher ou masquer le dock des agents', 'Mostrar ou ocultar a doca de agentes'],
  // There is nobody to show in it yet.
  'Dok pojawi się z pierwszym czatem': ['The dock appears with your first chat', 'Das Dock erscheint mit deinem ersten Chat', 'El dock aparecerá con tu primer chat', 'Le dock apparaîtra avec votre premier chat', 'A doca aparece com o seu primeiro chat'],
  // The dock was asked for a chat with an agent of such a project.
  'Projektu tego agenta nie ma już w unimuxie': ['This agent’s project is no longer in unimux', 'Das Projekt dieses Agenten ist nicht mehr in unimux', 'El proyecto de este agente ya no está en unimux', 'Le projet de cet agent n’est plus dans unimux', 'O projeto deste agente já não está no unimux'],
  // An agent and its state, like "Anna: Working".
  '{name}: {state}': ['{name}: {state}', '{name}: {state}', '{name}: {state}', '{name} : {state}', '{name}: {state}'],
  'Terminale': ['Terminals', 'Terminals', 'Terminales', 'Terminaux', 'Terminais'],
  'Terminale pracują: {n}': ['Terminals working: {n}', 'Arbeitende Terminals: {n}', 'Terminales trabajando: {n}', 'Terminaux en cours : {n}', 'Terminais a trabalhar: {n}'],
  'Terminale czekają na Ciebie: {n}': ['Terminals waiting for you: {n}', 'Terminals, die auf dich warten: {n}', 'Terminales que te esperan: {n}', 'Terminaux qui vous attendent : {n}', 'Terminais à sua espera: {n}'],
  'Przypnij': ['Pin', 'Anheften', 'Fijar', 'Épingler', 'Afixar'],
  'Usuń z doku': ['Remove from the dock', 'Aus dem Dock entfernen', 'Quitar del dock', 'Retirer du dock', 'Remover da doca'],
  'Wyłącz dok': ['Turn off the dock', 'Dock ausschalten', 'Desactivar el dock', 'Désactiver le dock', 'Desativar a doca'],
  'Twoi agenci są też tutaj': ['Your agents are here too', 'Deine Agenten sind auch hier', 'Tus agentes también están aquí', 'Vos agents sont aussi ici', 'Os seus agentes também estão aqui'],
  'Dok jest wyłączony. Włączysz go w menu Widok.': ['The dock is off. Turn it on in the View menu.', 'Das Dock ist aus. Im Menü Ansicht schaltest du es ein.', 'El dock está desactivado. Actívalo en el menú Ver.', 'Le dock est désactivé. Activez-le dans le menu Affichage.', 'A doca está desativada. Ative-a no menu Ver.'],
  'Dok jest ukryty. Wcześniej pokażesz go w menu Widok.': ['The dock is hidden. Show it sooner in the View menu.', 'Das Dock ist ausgeblendet. Im Menü Ansicht zeigst du es früher an.', 'El dock está oculto. Muéstralo antes en el menú Ver.', 'Le dock est masqué. Affichez-le plus tôt dans le menu Affichage.', 'A doca está oculta. Mostre-a mais cedo no menu Ver.'],
  'Czat jest otwarty': ['Chat is open', 'Chat ist geöffnet', 'El chat está abierto', 'Le chat est ouvert', 'O chat está aberto'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
