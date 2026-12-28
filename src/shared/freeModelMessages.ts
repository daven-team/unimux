// A provider that works without an account: its models that cost nothing, and what a sign-in adds.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const freeModelMessages = {
  // On the account row of the page of the provider.
  'Darmowe modele działają bez konta': ['The free models work without an account', 'Die kostenlosen Modelle funktionieren ohne Konto', 'Los modelos gratuitos funcionan sin cuenta', 'Les modèles gratuits fonctionnent sans compte', 'Os modelos gratuitos funcionam sem conta'],
  // After its install.
  'Możesz zaczynać: darmowe modele działają bez konta.': ['You can start: the free models work without an account.', 'Du kannst loslegen: Die kostenlosen Modelle funktionieren ohne Konto.', 'Puedes empezar: los modelos gratuitos funcionan sin cuenta.', 'Vous pouvez commencer : les modèles gratuits fonctionnent sans compte.', 'Pode começar: os modelos gratuitos funcionam sem conta.'],
  // Below the list of the free models.
  'Po zalogowaniu dojdą płatne modele.': ['Sign in to add the paid models.', 'Nach der Anmeldung kommen die kostenpflichtigen Modelle dazu.', 'Al iniciar sesión se añaden los modelos de pago.', 'Connectez-vous pour ajouter les modèles payants.', 'Ao iniciar sessão, juntam-se os modelos pagos.'],
  // In a chat whose model only an account has.
  'Ten model wymaga konta w {provider}. Darmowe działają bez niego.': ['This model needs an account with {provider}. The free ones work without it.', 'Dieses Modell braucht ein Konto bei {provider}. Die kostenlosen funktionieren ohne.', 'Este modelo necesita una cuenta de {provider}. Los gratuitos funcionan sin ella.', 'Ce modèle nécessite un compte {provider}. Les modèles gratuits fonctionnent sans.', 'Este modelo precisa de uma conta {provider}. Os gratuitos funcionam sem ela.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
