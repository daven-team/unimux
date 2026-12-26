// The databases: the tree, the table, the keys of Redis and the panel beside them.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const dataViewMessages = {
  // The tree.
  'Pokaż schematy systemowe': ['Show system schemas', 'Systemschemas anzeigen', 'Mostrar esquemas del sistema', 'Afficher les schémas système', 'Mostrar esquemas do sistema'],
  'Nie udało się wczytać': ['Could not load', 'Laden fehlgeschlagen', 'No se pudo cargar', 'Chargement impossible', 'Não foi possível carregar'],
  'Klucz główny': ['Primary key', 'Primärschlüssel', 'Clave principal', 'Clé primaire', 'Chave primária'],

  // A connection.
  'Połącz się z bazą danych': ['Connect to a database', 'Mit einer Datenbank verbinden', 'Conéctate a una base de datos', 'Se connecter à une base de données', 'Ligar a uma base de dados'],
  'Rodzaj bazy': ['Kind of database', 'Art der Datenbank', 'Tipo de base de datos', 'Type de base de données', 'Tipo de base de dados'],
  'Baza': ['Database', 'Datenbank', 'Base de datos', 'Base', 'Base de dados'],
  'Przez SSH': ['Through SSH', 'Über SSH', 'A través de SSH', 'Via SSH', 'Através de SSH'],
  'Szyfrowanie': ['Encryption', 'Verschlüsselung', 'Cifrado', 'Chiffrement', 'Encriptação'],
  'Niezapisane połączenie: {name}': ['Unsaved connection: {name}', 'Nicht gespeicherte Verbindung: {name}', 'Conexión sin guardar: {name}', 'Connexion non enregistrée : {name}', 'Ligação por guardar: {name}'],
  'Nie udało się połączyć z {name}': ['Could not connect to {name}', 'Verbindung mit {name} fehlgeschlagen', 'No se pudo conectar con {name}', 'Connexion à {name} impossible', 'Não foi possível ligar a {name}'],
  'Łączenie…': ['Connecting…', 'Verbindung wird hergestellt…', 'Conectando…', 'Connexion…', 'A ligar…'],
  'Informacje o połączeniu': ['Connection details', 'Verbindungsdetails', 'Detalles de la conexión', 'Détails de la connexion', 'Detalhes da ligação'],
  'Ostatni odczyt': ['Last read', 'Zuletzt gelesen', 'Última lectura', 'Dernière lecture', 'Última leitura'],
  'Tylko odczyt po ponownym połączeniu': ['Read-only after reconnecting', 'Nach erneutem Verbinden schreibgeschützt', 'Solo lectura tras reconectar', 'Lecture seule après reconnexion', 'Só de leitura após voltar a ligar'],
  'Adres widziany z serwera SSH': ['The address as the SSH server sees it', 'Adresse aus Sicht des SSH-Servers', 'La dirección vista desde el servidor SSH', 'Adresse vue depuis le serveur SSH', 'O endereço visto a partir do servidor SSH'],
  'Tylko odczyt': ['Read-only', 'Schreibgeschützt', 'Solo lectura', 'Lecture seule', 'Só de leitura'],

  // The rows of a table.
  'Filtr': ['Filter', 'Filter', 'Filtro', 'Filtre', 'Filtro'],
  'Filtr: {example}': ['Filter: {example}', 'Filter: {example}', 'Filtro: {example}', 'Filtre : {example}', 'Filtro: {example}'],
  'Wyczyść filtr': ['Clear filter', 'Filter löschen', 'Quitar el filtro', 'Effacer le filtre', 'Limpar filtro'],
  'Wiersz': ['Row', 'Zeile', 'Fila', 'Ligne', 'Linha'],
  'Duplikuj wiersze': ['Duplicate rows', 'Zeilen duplizieren', 'Duplicar filas', 'Dupliquer les lignes', 'Duplicar linhas'],
  'Usuń wiersz': ['Delete row', 'Zeile löschen', 'Eliminar fila', 'Supprimer la ligne', 'Eliminar linha'],
  'Przywróć wiersz': ['Restore row', 'Zeile wiederherstellen', 'Restaurar fila', 'Restaurer la ligne', 'Restaurar linha'],
  'Tabela jest pusta': ['The table is empty', 'Die Tabelle ist leer', 'La tabla está vacía', 'La table est vide', 'A tabela está vazia'],
  'Eksportuj': ['Export', 'Exportieren', 'Exportar', 'Exporter', 'Exportar'],
  '{from}-{to} z {count}': ['{from}-{to} of {count}', '{from}-{to} von {count}', '{from}-{to} de {count}', '{from}-{to} sur {count}', '{from}-{to} de {count}'],
  '{from}-{to} z około {count}': ['{from}-{to} of about {count}', '{from}-{to} von etwa {count}', '{from}-{to} de unas {count}', '{from}-{to} sur environ {count}', '{from}-{to} de cerca de {count}'],
  '1 wiersz': ['1 row', '1 Zeile', '1 fila', '1 ligne', '1 linha'],
  '{n} wiersze': ['{n} rows', '{n} Zeilen', '{n} filas', '{n} lignes', '{n} linhas'],
  '{n} wierszy': ['{n} rows', '{n} Zeilen', '{n} filas', '{n} lignes', '{n} linhas'],
  '1 zmiana': ['1 change', '1 Änderung', '1 cambio', '1 modification', '1 alteração'],
  '{n} zmiany': ['{n} changes', '{n} Änderungen', '{n} cambios', '{n} modifications', '{n} alterações'],
  '{n} zmian': ['{n} changes', '{n} Änderungen', '{n} cambios', '{n} modifications', '{n} alterações'],

  // SQL.
  'Uruchom cały skrypt': ['Run the whole script', 'Ganzes Skript ausführen', 'Ejecutar todo el script', 'Exécuter tout le script', 'Executar o script completo'],
  'Zapisuj dopiero po zatwierdzeniu': ['Save only after a commit', 'Erst nach Bestätigung speichern', 'Guardar solo al confirmar', 'Enregistrer après validation seulement', 'Guardar só após confirmação'],
  'Transakcja otwarta': ['Transaction open', 'Transaktion offen', 'Transacción abierta', 'Transaction ouverte', 'Transação aberta'],
  'Transakcja przerwana': ['Transaction failed', 'Transaktion abgebrochen', 'Transacción interrumpida', 'Transaction interrompue', 'Transação interrompida'],
  'Zatwierdź zmiany': ['Commit changes', 'Änderungen bestätigen', 'Confirmar cambios', 'Valider les modifications', 'Confirmar alterações'],
  'Wycofaj': ['Roll back', 'Zurückrollen', 'Revertir', 'Annuler la transaction', 'Reverter'],
  'Wiersz {line}, znak {column}': ['Line {line}, character {column}', 'Zeile {line}, Zeichen {column}', 'Línea {line}, carácter {column}', 'Ligne {line}, caractère {column}', 'Linha {line}, carácter {column}'],
  'Więcej wierszy nie mieści się w tym widoku': ['This view cannot hold more rows', 'Diese Ansicht fasst nicht mehr Zeilen', 'En esta vista no caben más filas', 'Cette vue ne peut pas contenir plus de lignes', 'Não cabem mais linhas nesta vista'],
  'Dalsze wiersze pominięto': ['Further rows were left out', 'Weitere Zeilen wurden ausgelassen', 'Se omitieron más filas', 'Les lignes suivantes ont été omises', 'As linhas seguintes foram omitidas'],
  'Uruchom ponownie, aby wczytać więcej': ['Run it again to load more', 'Zum Laden weiterer Zeilen erneut ausführen', 'Ejecútalo de nuevo para cargar más', 'Relancez pour en charger plus', 'Execute de novo para carregar mais'],
  // Redis.
  'Pokaż puste bazy': ['Show empty databases', 'Leere Datenbanken anzeigen', 'Mostrar bases de datos vacías', 'Afficher les bases vides', 'Mostrar bases de dados vazias'],
  '1 klucz': ['1 key', '1 Schlüssel', '1 clave', '1 clé', '1 chave'],
  '{n} klucze': ['{n} keys', '{n} Schlüssel', '{n} claves', '{n} clés', '{n} chaves'],
  '{n} kluczy': ['{n} keys', '{n} Schlüssel', '{n} claves', '{n} clés', '{n} chaves'],
  'Szukaj: {example}': ['Search: {example}', 'Suchen: {example}', 'Buscar: {example}', 'Rechercher : {example}', 'Procurar: {example}'],
  'Typ klucza': ['Key type', 'Schlüsseltyp', 'Tipo de clave', 'Type de clé', 'Tipo de chave'],
  'Łączę ponownie…': ['Reconnecting…', 'Verbindung wird wiederhergestellt…', 'Volviendo a conectar…', 'Reconnexion…', 'A ligar de novo…'],
  'Łączę ponownie, zmiany są zachowane': ['Reconnecting, your changes are kept', 'Verbindung wird wiederhergestellt, deine Änderungen bleiben erhalten', 'Volviendo a conectar, tus cambios se conservan', 'Reconnexion, vos modifications sont conservées', 'A ligar de novo, as tuas alterações mantêm-se'],
  'Otwórz klucze': ['Open the keys', 'Schlüssel öffnen', 'Abrir las claves', 'Ouvrir les clés', 'Abrir as chaves'],
  'Subskrybuj': ['Subscribe', 'Abonnieren', 'Suscribirse', 'S’abonner', 'Subscrever'],

  'Zapisuj historię': ['Keep the history', 'Verlauf speichern', 'Guardar el historial', 'Conserver l’historique', 'Guardar o histórico'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
