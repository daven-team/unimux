// The browser beside a chat (1.3.1): the panel, its bar, Settings and the questions about what an agent does there
// (mcp_app/browser.rs). Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const browserMessages = {
  // The panel.
  'Przeglądarka': ['Browser', 'Browser', 'Navegador', 'Navigateur', 'Navegador'],
  'Wpisz adres': ['Type an address', 'Adresse eingeben', 'Escribe una dirección', 'Saisissez une adresse', 'Escreva um endereço'],
  'Możesz też poprosić agenta, żeby coś tu otworzył.': ['You can also ask the agent to open something here.', 'Du kannst auch den Agenten bitten, hier etwas zu öffnen.', 'También puedes pedir al agente que abra algo aquí.', 'Vous pouvez aussi demander à l’agent d’ouvrir quelque chose ici.', 'Também pode pedir ao agente que abra algo aqui.'],
  'Otwórz w mojej przeglądarce': ['Open in my browser', 'In meinem Browser öffnen', 'Abrir en mi navegador', 'Ouvrir dans mon navigateur', 'Abrir no meu navegador'],
  'Co robił agent': ['What the agent did', 'Was der Agent getan hat', 'Qué hizo el agente', 'Ce que l’agent a fait', 'O que o agente fez'],
  'Wyczyść dane przeglądarki': ['Clear browser data', 'Browserdaten löschen', 'Borrar los datos del navegador', 'Effacer les données du navigateur', 'Limpar os dados do navegador'],
  'Zamknij przeglądarkę': ['Close the browser', 'Browser schließen', 'Cerrar el navegador', 'Fermer le navigateur', 'Fechar o navegador'],
  // The bar.
  '{name} steruje przeglądarką': ['{name} is using the browser', '{name} steuert den Browser', '{name} usa el navegador', '{name} utilise le navigateur', '{name} está a usar o navegador'],
  'Masz przeglądarkę. Agent czeka.': ['You have the browser. The agent is waiting.', 'Du hast den Browser. Der Agent wartet.', 'Tienes el navegador. El agente espera.', 'Vous avez le navigateur. L’agent attend.', 'Tem o navegador. O agente está à espera.'],
  '{name} prosi: zaloguj się na {site}': ['{name} asks you to sign in to {site}', '{name} bittet dich, dich bei {site} anzumelden', '{name} te pide que inicies sesión en {site}', '{name} vous demande de vous connecter à {site}', '{name} pede-lhe que inicie sessão em {site}'],
  '{name} prosi: wpisz kod na {site}': ['{name} asks you to type a code on {site}', '{name} bittet dich, auf {site} einen Code einzugeben', '{name} te pide que escribas un código en {site}', '{name} vous demande de saisir un code sur {site}', '{name} pede-lhe que escreva um código em {site}'],
  '{name} prosi: dokończ płatność na {site}': ['{name} asks you to finish the payment on {site}', '{name} bittet dich, die Zahlung auf {site} abzuschließen', '{name} te pide que termines el pago en {site}', '{name} vous demande de terminer le paiement sur {site}', '{name} pede-lhe que conclua o pagamento em {site}'],
  '{name} prosi: potwierdź na {site}, że jesteś człowiekiem': ['{name} asks you to confirm on {site} that you are human', '{name} bittet dich, auf {site} zu bestätigen, dass du ein Mensch bist', '{name} te pide que confirmes en {site} que eres una persona', '{name} vous demande de confirmer sur {site} que vous êtes humain', '{name} pede-lhe que confirme em {site} que é uma pessoa'],
  '{name} prosi: zrób ten krok na {site}': ['{name} asks you to do this step on {site}', '{name} bittet dich, diesen Schritt auf {site} zu machen', '{name} te pide que hagas este paso en {site}', '{name} vous demande de faire cette étape sur {site}', '{name} pede-lhe que faça este passo em {site}'],
  'Zatrzymano. Napisz do agenta, aby pozwolić mu działać dalej.': ['Stopped. Write to the agent to let it go on.', 'Gestoppt. Schreib dem Agenten, damit er weitermachen kann.', 'Detenido. Escribe al agente para que pueda seguir.', 'Arrêté. Écrivez à l’agent pour qu’il puisse continuer.', 'Parado. Escreva ao agente para o deixar continuar.'],
  'Przejmij': ['Take over', 'Übernehmen', 'Tomar el control', 'Prendre la main', 'Assumir'],
  'Oddaj agentowi': ['Give it back to the agent', 'Dem Agenten zurückgeben', 'Devolver al agente', 'Rendre à l’agent', 'Devolver ao agente'],
  'Wróć do czatu': ['Back to the chat', 'Zurück zum Chat', 'Volver al chat', 'Revenir au chat', 'Voltar ao chat'],
  // Settings.
  'Agenci mogą używać przeglądarki w unimux': ['Agents may use the browser in unimux', 'Agenten dürfen den Browser in unimux verwenden', 'Los agentes pueden usar el navegador de unimux', 'Les agents peuvent utiliser le navigateur dans unimux', 'Os agentes podem usar o navegador no unimux'],
  // The questions.
  '{name} chce otworzyć stronę {site}': ['{name} wants to open {site}', '{name} möchte {site} öffnen', '{name} quiere abrir {site}', '{name} veut ouvrir {site}', '{name} quer abrir {site}'],
  '{name} chce klikać i pisać na stronie {site}': ['{name} wants to click and type on {site}', '{name} möchte auf {site} klicken und schreiben', '{name} quiere hacer clic y escribir en {site}', '{name} veut cliquer et écrire sur {site}', '{name} quer clicar e escrever em {site}'],
  '{name} chce wysłać dane na {site}': ['{name} wants to send data to {site}', '{name} möchte Daten an {site} senden', '{name} quiere enviar datos a {site}', '{name} veut envoyer des données à {site}', '{name} quer enviar dados para {site}'],
  '{name} chce nacisnąć „{button}” na {site}, gdzie jesteś zalogowany': ['{name} wants to press “{button}” on {site}, where you are signed in', '{name} möchte „{button}“ auf {site} drücken, wo du angemeldet bist', '{name} quiere pulsar «{button}» en {site}, donde tienes la sesión iniciada', '{name} veut appuyer sur « {button} » sur {site}, où vous êtes connecté', '{name} quer premir «{button}» em {site}, onde tem a sessão iniciada'],
  '{name} chce wysłać plik „{file}” na {site}': ['{name} wants to send the file “{file}” to {site}', '{name} möchte die Datei „{file}“ an {site} senden', '{name} quiere enviar el archivo «{file}» a {site}', '{name} veut envoyer le fichier « {file} » à {site}', '{name} quer enviar o ficheiro «{file}» para {site}'],
  '{name} chce pobrać plik „{file}” z {site}': ['{name} wants to download the file “{file}” from {site}', '{name} möchte die Datei „{file}“ von {site} herunterladen', '{name} quiere descargar el archivo «{file}» de {site}', '{name} veut télécharger le fichier « {file} » depuis {site}', '{name} quer transferir o ficheiro «{file}» de {site}'],
  '{name} chce otworzyć stronę z tego komputera: {site}': ['{name} wants to open a page from this computer: {site}', '{name} möchte eine Seite von diesem Computer öffnen: {site}', '{name} quiere abrir una página de este ordenador: {site}', '{name} veut ouvrir une page de cet ordinateur : {site}', '{name} quer abrir uma página deste computador: {site}'],
  'Do końca tej tury': ['Until the end of this turn', 'Bis zum Ende dieses Durchgangs', 'Hasta el final de este turno', 'Jusqu’à la fin de ce tour', 'Até ao fim desta interação'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
