// The settings registry (section and group titles) and the settings search: the search field, results and empty states.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key. The group title "Aplikacja" is in
// monitorMessages, "Agenci" in automationMessages.
export const settingsSearchMessages = {
  'Dostawcy': ['Providers', 'Anbieter', 'Proveedores', 'Fournisseurs', 'Fornecedores'],
  'Wygląd': ['Appearance', 'Darstellung', 'Apariencia', 'Apparence', 'Aparência'],
  'Wyniki wyszukiwania': ['Search results', 'Suchergebnisse', 'Resultados de la búsqueda', 'Résultats de la recherche', 'Resultados da pesquisa'],
  '{count} ustawień': ['{count} settings', '{count} Einstellungen', '{count} ajustes', '{count} paramètres', '{count} definições'],
  '{count} ustawienia': ['{count} settings', '{count} Einstellungen', '{count} ajustes', '{count} paramètres', '{count} definições'],
  '{count} ustawienie': ['{count} setting', '{count} Einstellung', '{count} ajuste', '{count} paramètre', '{count} definição'],
  // The names of rows in 1.2.8 and everyday words, only to find a row by.
  'Język aplikacji': ['App language', 'Sprache der App', 'Idioma de la aplicación', 'Langue de l’application', 'Idioma da aplicação'],
  'Linki otwierane bez pytania': ['Links opened without asking', 'Links ohne Nachfrage öffnen', 'Enlaces que se abren sin preguntar', 'Liens ouverts sans demander', 'Ligações abertas sem perguntar'],
  'Gęstość interfejsu': ['Interface density', 'Oberflächendichte', 'Densidad de la interfaz', 'Densité de l’interface', 'Densidade da interface'],
  'Rozmiar czcionki terminala (nowe komórki)': ['Terminal font size (new cells)', 'Terminalschriftgröße (neue Zellen)', 'Tamaño de fuente del terminal (nuevas celdas)', 'Taille de police du terminal (nouvelles cellules)', 'Tamanho da letra do terminal (novas células)'],
  'Historia przewijania terminala': ['Terminal scrollback', 'Terminal-Verlauf (Scrollback)', 'Historial del terminal (scrollback)', 'Historique du terminal (défilement)', 'Histórico do terminal (scrollback)'],
  'Narzędzia unimux dla agentów': ['unimux tools for agents', 'unimux-Werkzeuge für Agenten', 'Herramientas de unimux para agentes', 'Outils unimux pour les agents', 'Ferramentas do unimux para agentes'],
  'Funkcje PostgreSQL, które zawsze pytają o zgodę': ['PostgreSQL functions that always ask for permission', 'PostgreSQL-Funktionen, die immer um Erlaubnis fragen', 'Funciones de PostgreSQL que siempre piden permiso', 'Fonctions PostgreSQL qui demandent toujours l’autorisation', 'Funções do PostgreSQL que pedem sempre autorização'],
  'Kopie dla innych CLI': ['Copies for other CLIs', 'Kopien für andere CLIs', 'Copias para otras CLI', 'Copies pour les autres CLI', 'Cópias para outras CLI'],
  'Wstrzymaj wszystkie skrypty odświeżania': ['Pause all refresh scripts', 'Alle Aktualisierungsskripte pausieren', 'Pausar todos los scripts de actualización', 'Suspendre tous les scripts d’actualisation', 'Pausar todos os scripts de atualização'],
  'Zapomnij zapamiętane hasła kluczy': ['Forget remembered key passphrases', 'Gemerkte Schlüssel-Passphrasen vergessen', 'Olvidar las frases de contraseña recordadas', 'Oublier les phrases secrètes mémorisées', 'Esquecer as frases-passe memorizadas'],
  'Wyczyść całą historię poleceń': ['Clear all command history', 'Gesamten Befehlsverlauf leeren', 'Borrar todo el historial de comandos', 'Effacer tout l’historique des commandes', 'Limpar todo o histórico de comandos'],
  'Domyślne uprawnienia nowych wątków': ['Default permission of new threads', 'Standardberechtigung neuer Threads', 'Permiso predeterminado de los hilos nuevos', 'Autorisation par défaut des nouveaux fils', 'Permissão predefinida dos novos tópicos'],
  'Kroki zakończonej tury': ['Steps of a finished turn', 'Schritte eines beendeten Durchgangs', 'Pasos de un turno terminado', 'Étapes d\'un tour terminé', 'Passos de uma interação terminada'],
  'Ostrzeżenia o limitach i Switcher kont': ['Limit warnings and the account switcher', 'Limitwarnungen und Konto-Switcher', 'Avisos de límite y switcher de cuentas', 'Alertes de limite et switcher de comptes', 'Avisos de limite e switcher de contas'],
  'scrollback': ['scrollback', 'scrollback', 'scrollback', 'scrollback', 'scrollback'],
  'narzędzia': ['tools', 'Werkzeuge', 'herramientas', 'outils', 'ferramentas'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
