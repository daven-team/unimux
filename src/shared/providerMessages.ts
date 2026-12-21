// The provider registry: built-in, custom and endpoint providers, their install, login and model settings.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const providerMessages = {
  // A cell whose provider is unknown to this build, turned off or behind the feature switch (Task CL-1b).
  'Dostawca {name} jest niedostępny. Komórka uruchomiła zwykłą powłokę.': ['The {name} provider is unavailable. The cell started a plain shell.', 'Der Anbieter {name} ist nicht verfügbar. Die Zelle hat eine normale Shell gestartet.', 'El proveedor {name} no está disponible. La celda ha iniciado un shell normal.', 'Le fournisseur {name} est indisponible. La cellule a lancé un shell ordinaire.', 'O fornecedor {name} está indisponível. A célula iniciou uma shell normal.'],
  // The installed version is on the blocklist: the cell still starts (Task PR-3c).
  '{name} {version} ma znane problemy: {reason}. Zaktualizuj, gdy możesz.': ['{name} {version} has known problems: {reason}. Update when you can.', '{name} {version} hat bekannte Probleme: {reason}. Aktualisiere, sobald du kannst.', '{name} {version} tiene problemas conocidos: {reason}. Actualiza cuando puedas.', '{name} {version} a des problèmes connus : {reason}. Mettez à jour dès que possible.', '{name} {version} tem problemas conhecidos: {reason}. Atualize quando puder.'],
  '{name} (niedostępny)': ['{name} (unavailable)', '{name} (nicht verfügbar)', '{name} (no disponible)', '{name} (indisponible)', '{name} (indisponível)'],
  // The Providers page of Settings (Task PR-3d).
  'Domyślny dostawca': ['Default provider', 'Standardanbieter', 'Proveedor predeterminado', 'Fournisseur par défaut', 'Fornecedor predefinido'],
  'Nowe komórki i nowi agenci zaczynają od tego dostawcy.': ['New cells and new agents start with this provider.', 'Neue Zellen und neue Agenten starten mit diesem Anbieter.', 'Las celdas y los agentes nuevos empiezan con este proveedor.', 'Les nouvelles cellules et les nouveaux agents démarrent avec ce fournisseur.', 'As novas células e os novos agentes começam com este fornecedor.'],
  'Dostawca': ['Provider', 'Anbieter', 'Proveedor', 'Fournisseur', 'Fornecedor'],
  'Model': ['Model', 'Modell', 'Modelo', 'Modèle', 'Modelo'],
  'Domyślny model dostawcy': ["The provider's default model", 'Standardmodell des Anbieters', 'Modelo predeterminado del proveedor', 'Modèle par défaut du fournisseur', 'Modelo predefinido do fornecedor'],
  'Nieprawidłowa nazwa modelu': ['Invalid model name', 'Ungültiger Modellname', 'Nombre de modelo no válido', 'Nom de modèle non valide', 'Nome de modelo inválido'],
  'Połączeni': ['Connected', 'Verbunden', 'Conectados', 'Connectés', 'Ligados'],
  'Inni dostawcy': ['Other providers', 'Andere Anbieter', 'Otros proveedores', 'Autres fournisseurs', 'Outros fornecedores'],
  'Własne polecenia i punkty końcowe': ['Custom commands and endpoints', 'Eigene Befehle und Endpunkte', 'Comandos y puntos de conexión propios', 'Commandes et points de terminaison personnalisés', 'Comandos e pontos de extremidade próprios'],
  'Szukaj dostawcy': ['Search providers', 'Anbieter suchen', 'Buscar proveedor', 'Rechercher un fournisseur', 'Procurar fornecedor'],
  'Nie masz jeszcze połączonych dostawców': ['You have no connected providers yet', 'Du hast noch keine verbundenen Anbieter', 'Aún no tienes proveedores conectados', "Vous n'avez pas encore de fournisseur connecté", 'Ainda não tem fornecedores ligados'],
  'Włącz dostawcę z listy poniżej.': ['Turn on a provider from the list below.', 'Schalte einen Anbieter aus der Liste unten ein.', 'Activa un proveedor de la lista de abajo.', 'Activez un fournisseur dans la liste ci-dessous.', 'Ative um fornecedor da lista abaixo.'],
  'Brak wyników dla „{query}”': ['No results for “{query}”', 'Keine Treffer für „{query}“', 'Sin resultados para «{query}»', 'Aucun résultat pour « {query} »', 'Sem resultados para “{query}”'],
  'Nie udało się wczytać dostawców.': ['Could not load the providers.', 'Die Anbieter konnten nicht geladen werden.', 'No se pudieron cargar los proveedores.', "Impossible de charger les fournisseurs.", 'Não foi possível carregar os fornecedores.'],
  'Włącz {name}': ['Turn on {name}', '{name} einschalten', 'Activar {name}', 'Activer {name}', 'Ativar {name}'],
  'Zatrzymaj sesje tego dostawcy, aby go wyłączyć.': ["Stop this provider's sessions to turn it off.", 'Beende die Sitzungen dieses Anbieters, um ihn auszuschalten.', 'Detén las sesiones de este proveedor para desactivarlo.', 'Arrêtez les sessions de ce fournisseur pour le désactiver.', 'Pare as sessões deste fornecedor para o desativar.'],
  // Provider statuses ("Wyłączony" and "Błąd" are in messages.ts and alertMessages.ts).
  'Połączony': ['Connected', 'Verbunden', 'Conectado', 'Connecté', 'Ligado'],
  'Łączenie': ['Connecting', 'Verbindung wird hergestellt', 'Conectando', 'Connexion en cours', 'A ligar'],
  'Wymaga logowania': ['Sign-in needed', 'Anmeldung nötig', 'Requiere iniciar sesión', 'Connexion requise', 'Requer início de sessão'],
  'Nie zainstalowano': ['Not installed', 'Nicht installiert', 'No instalado', 'Non installé', 'Não instalado'],
  'Dostępna aktualizacja': ['Update available', 'Update verfügbar', 'Actualización disponible', 'Mise à jour disponible', 'Atualização disponível'],
  'Wymagana aktualizacja': ['Update required', 'Update erforderlich', 'Actualización necesaria', 'Mise à jour requise', 'Atualização necessária'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
