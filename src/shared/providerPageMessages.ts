// The page of the providers.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const providerPageMessages = {
  // The list.
  'Nowi agenci i czaty': ['New agents and chats', 'Neue Agenten und Chats', 'Agentes y chats nuevos', 'Nouveaux agents et chats', 'Novos agentes e chats'],
  'Twoi dostawcy': ['Your providers', 'Deine Anbieter', 'Tus proveedores', 'Vos fournisseurs', 'Os seus fornecedores'],
  'Własne polecenie': ['Your own command', 'Eigener Befehl', 'Comando propio', 'Votre propre commande', 'Comando próprio'],
  'Własny adres API': ['Your own API address', 'Eigene API-Adresse', 'Dirección de API propia', "Votre propre adresse d'API", 'Endereço de API próprio'],
  'Edytuj adres API': ['Edit the API address', 'API-Adresse bearbeiten', 'Editar la dirección de API', "Modifier l'adresse d'API", 'Editar o endereço de API'],
  'Klucz dodasz za chwilę. Zostaw puste, gdy nie jest potrzebny.': [
    'You add the key in a moment. Leave this empty when no key is needed.',
    'Den Schlüssel fügst du gleich hinzu. Lass das Feld leer, wenn keiner nötig ist.',
    'Añadirás la clave enseguida. Déjalo vacío si no hace falta.',
    "Vous ajouterez la clé dans un instant. Laissez vide si elle n'est pas nécessaire.",
    'Adiciona a chave já a seguir. Deixe vazio se não for necessária.',
  ],
  'Użyj': ['Use', 'Verwenden', 'Usar', 'Utiliser', 'Usar'],
  'Nie używaj': ["Don't use", 'Nicht verwenden', 'No usar', 'Ne pas utiliser', 'Não usar'],
  'Nie znaleziono programu': ['Program not found', 'Programm nicht gefunden', 'Programa no encontrado', 'Programme introuvable', 'Programa não encontrado'],
  // The installed version and the newest one.
  '{from} do {to}': ['{from} to {to}', '{from} auf {to}', '{from} a {to}', '{from} vers {to}', '{from} para {to}'],
  // The account and the API key.
  'Zalogowano': ['Signed in', 'Angemeldet', 'Sesión iniciada', 'Connecté', 'Sessão iniciada'],
  'Nie zalogowano': ['Not signed in', 'Nicht angemeldet', 'Sin sesión iniciada', 'Non connecté', 'Sem sessão iniciada'],
  // The account while an API key is used in its place.
  'Nieużywane': ['Not in use', 'Nicht verwendet', 'No se usa', 'Non utilisé', 'Não utilizada'],
  'Brak klucza': ['No key', 'Kein Schlüssel', 'Sin clave', 'Aucune clé', 'Sem chave'],
  'Klucz zapisany': ['Key saved', 'Schlüssel gespeichert', 'Clave guardada', 'Clé enregistrée', 'Chave guardada'],
  'Klucz działa zamiast konta. Płacisz według cennika API.': [
    'The key is used instead of the account. You pay the API prices.',
    'Der Schlüssel gilt statt des Kontos. Du zahlst nach der API-Preisliste.',
    'La clave se usa en lugar de la cuenta. Pagas según las tarifas de la API.',
    "La clé est utilisée à la place du compte. Vous payez au tarif de l'API.",
    'A chave é usada em vez da conta. Paga segundo os preços da API.',
  ],
  'Dodaj klucz': ['Add a key', 'Schlüssel hinzufügen', 'Añadir una clave', 'Ajouter une clé', 'Adicionar uma chave'],
  'Usunąć klucz API?': ['Remove the API key?', 'API-Schlüssel entfernen?', '¿Quitar la clave de API?', "Supprimer la clé d'API ?", 'Remover a chave de API?'],
  'Nie udało się zapisać klucza. Spróbuj ponownie.': ['Could not save the key. Try again.', 'Der Schlüssel konnte nicht gespeichert werden. Versuche es erneut.', 'No se pudo guardar la clave. Inténtalo de nuevo.', "La clé n'a pas pu être enregistrée. Réessayez.", 'Não foi possível guardar a chave. Tente novamente.'],
  'Nie udało się usunąć klucza. Spróbuj ponownie.': ['Could not remove the key. Try again.', 'Der Schlüssel konnte nicht entfernt werden. Versuche es erneut.', 'No se pudo quitar la clave. Inténtalo de nuevo.', "La clé n'a pas pu être supprimée. Réessayez.", 'Não foi possível remover a chave. Tente novamente.'],
  // The version.
  'Program': ['Program', 'Programm', 'Programa', 'Programme', 'Programa'],
  'Sprawdź': ['Check', 'Prüfen', 'Comprobar', 'Vérifier', 'Verificar'],
  'Zaktualizuj do {version}': ['Update to {version}', 'Auf {version} aktualisieren', 'Actualizar a {version}', 'Mettre à jour vers {version}', 'Atualizar para {version}'],
  'Jest na tym komputerze': ['On this computer', 'Auf diesem Computer vorhanden', 'Está en este equipo', 'Présent sur cet ordinateur', 'Está neste computador'],
  'To najnowsza wersja': ['This is the newest version', 'Das ist die neueste Version', 'Es la versión más reciente', "C'est la version la plus récente", 'É a versão mais recente'],
  'Nie udało się sprawdzić, czy jest nowsza': ['Could not check for a newer one', 'Es ließ sich nicht prüfen, ob es eine neuere gibt', 'No se pudo comprobar si hay una más reciente', "Impossible de vérifier s'il y en a une plus récente", 'Não foi possível verificar se há uma mais recente'],
  // Behind "Zaawansowane": how many things the user set there.
  'ustawiono {count}': ['{count} set', '{count} gesetzt', '{count} configurados', '{count} définis', '{count} definidos'],
  // The sign-in window of Claude and Codex.
  'Najpierw zainstaluj {name}.': ['Install {name} first.', 'Installiere zuerst {name}.', 'Primero instala {name}.', "Installez d'abord {name}.", 'Instale primeiro {name}.'],
  'Dodano konto {email}. Używać go w Claude Code?': ['{email} was added. Use this account in Claude Code?', '{email} wurde hinzugefügt. Dieses Konto in Claude Code verwenden?', 'Se ha añadido {email}. ¿Usar esta cuenta en Claude Code?', 'Le compte {email} a été ajouté. Utiliser ce compte dans Claude Code ?', 'A conta {email} foi adicionada. Usar esta conta no Claude Code?'],
  'Dodano konto. Używać go w Claude Code?': ['The account was added. Use it in Claude Code?', 'Das Konto wurde hinzugefügt. In Claude Code verwenden?', 'Se ha añadido la cuenta. ¿Usarla en Claude Code?', 'Le compte a été ajouté. L\'utiliser dans Claude Code ?', 'A conta foi adicionada. Usá-la no Claude Code?'],
  'Używaj tego konta': ['Use this account', 'Dieses Konto verwenden', 'Usar esta cuenta', 'Utiliser ce compte', 'Usar esta conta'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
