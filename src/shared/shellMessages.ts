// The app shell of 1.3.0: the CLI / Agent mode switch, the rail pins and the shell chrome around both modes.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const shellMessages = {
  // SH-1.1: the mode switch in the title bar, its shortcut, the palette entries and the intro card.
  'Tryb pracy': ['Work mode', 'Arbeitsmodus', 'Modo de trabajo', 'Mode de travail', 'Modo de trabalho'],
  'CLI': ['CLI', 'CLI', 'CLI', 'CLI', 'CLI'],
  'Przełącz tryb Agent / CLI': ['Switch between Agent and CLI mode', 'Zwischen Agent- und CLI-Modus wechseln', 'Cambiar entre el modo Agente y CLI', 'Basculer entre le mode Agent et CLI', 'Alternar entre o modo Agente e CLI'],
  'Przełącz na tryb Agent': ['Switch to Agent mode', 'Zum Agent-Modus wechseln', 'Cambiar al modo Agente', 'Passer en mode Agent', 'Mudar para o modo Agente'],
  'Przełącz na tryb CLI': ['Switch to CLI mode', 'Zum CLI-Modus wechseln', 'Cambiar al modo CLI', 'Passer en mode CLI', 'Mudar para o modo CLI'],
  'Nowość: tryb Agent': ['New: Agent mode', 'Neu: Agent-Modus', 'Novedad: modo Agente', 'Nouveau : mode Agent', 'Novidade: modo Agente'],
  'Rozmawiaj z agentami w czacie, bez terminala. Gridy działają dalej w trybie CLI.': [
    'Talk to your agents in a chat, without a terminal. Your grids keep running in CLI mode.',
    'Sprich mit deinen Agenten in einem Chat, ohne Terminal. Deine Grids laufen im CLI-Modus weiter.',
    'Habla con tus agentes en un chat, sin terminal. Tus grids siguen funcionando en el modo CLI.',
    'Discutez avec vos agents dans un chat, sans terminal. Vos grilles continuent de tourner en mode CLI.',
    'Converse com seus agentes em um chat, sem terminal. Seus grids continuam rodando no modo CLI.',
  ],
  'Wypróbuj': ['Try it', 'Ausprobieren', 'Probar', 'Essayer', 'Experimentar'],
  'Nie teraz': ['Not now', 'Nicht jetzt', 'Ahora no', 'Pas maintenant', 'Agora não'],
  // SH-1.2: the Agent workspace placeholder (plan 06 replaces the content, the keys stay).
  'Tryb Agent': ['Agent mode', 'Agent-Modus', 'Modo Agente', 'Mode Agent', 'Modo Agente'],
  // SH-2.1: the rail pages, the "..." menu and the tile menu (plans 06 to 11 reuse the page names, never re-add them).
  'Biblioteka': ['Library', 'Bibliothek', 'Biblioteca', 'Bibliothèque', 'Biblioteca'],
  'Wątki': ['Threads', 'Threads', 'Hilos', 'Fils', 'Threads'],
  'Pulpit': ['Dashboard', 'Dashboard', 'Panel', 'Tableau de bord', 'Painel'],
  'Użycie': ['Usage', 'Nutzung', 'Uso', 'Utilisation', 'Uso'],
  'Harmonogram': ['Schedule', 'Zeitplan', 'Programación', 'Planification', 'Agendamento'],
  'Przepływy pracy': ['Workflows', 'Workflows', 'Flujos de trabajo', 'Workflows', 'Fluxos de trabalho'],
  'Umiejętności': ['Skills', 'Skills', 'Habilidades', 'Compétences', 'Habilidades'],
  'Serwery MCP': ['MCP servers', 'MCP-Server', 'Servidores MCP', 'Serveurs MCP', 'Servidores MCP'],
  'Więcej': ['More', 'Mehr', 'Más', 'Plus', 'Mais'],
  'Przypnij': ['Pin', 'Anheften', 'Fijar', 'Épingler', 'Afixar'],
  'Przypnij: {page}': ['Pin: {page}', 'Anheften: {page}', 'Fijar: {page}', 'Épingler : {page}', 'Afixar: {page}'],
  'Odepnij: {page}': ['Unpin: {page}', 'Lösen: {page}', 'Desfijar: {page}', 'Désépingler : {page}', 'Desafixar: {page}'],
  // SH-3.4: the limit rings in the rail and their hover card (the rest of its texts are in usageMessages).
  '7 dni (Opus)': ['7 days (Opus)', '7 Tage (Opus)', '7 días (Opus)', '7 jours (Opus)', '7 dias (Opus)'],
  '7 dni (Sonnet)': ['7 days (Sonnet)', '7 Tage (Sonnet)', '7 días (Sonnet)', '7 jours (Sonnet)', '7 dias (Sonnet)'],
  'Dziennie': ['Daily', 'Täglich', 'Por día', 'Par jour', 'Por dia'],
  'Miesięcznie': ['Monthly', 'Monatlich', 'Mensual', 'Mensuel', 'Mensal'],
  'Kredyty': ['Credits', 'Guthaben', 'Créditos', 'Crédits', 'Créditos'],
  'Dodatkowe użycie': ['Extra usage', 'Zusätzliche Nutzung', 'Uso adicional', 'Utilisation supplémentaire', 'Uso adicional'],
  '{used} z {limit}': ['{used} of {limit}', '{used} von {limit}', '{used} de {limit}', '{used} sur {limit}', '{used} de {limit}'],
  'Saldo: {balance}': ['Balance: {balance}', 'Kontostand: {balance}', 'Saldo: {balance}', 'Solde : {balance}', 'Saldo: {balance}'],
  'Bez limitu': ['Unlimited', 'Unbegrenzt', 'Sin límite', 'Illimité', 'Sem limite'],
  '{provider}: zostało {percent}%': ['{provider}: {percent}% left', '{provider}: {percent}% übrig', '{provider}: queda {percent}%', '{provider} : {percent}% restants', '{provider}: {percent}% restantes'],
  '{provider}: brak danych o limitach': ['{provider}: no limit data yet', '{provider}: noch keine Limitdaten', '{provider}: aún no hay datos de límites', '{provider} : pas encore de données de limites', '{provider}: ainda sem dados de limites'],
  'Inni dostawcy: {count}': ['Other providers: {count}', 'Andere Anbieter: {count}', 'Otros proveedores: {count}', 'Autres fournisseurs : {count}', 'Outros provedores: {count}'],
  'Otwórz Użycie': ['Open Usage', 'Nutzung öffnen', 'Abrir Uso', 'Ouvrir Utilisation', 'Abrir Uso'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
