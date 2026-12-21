// The usage ledger: the Usage page, plans, costs and charts.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const usageLedgerMessages = {
  // US-3.1: the controls of the Usage page ('Użycie', '7 dni', 'Okres', 'Wszystkie projekty' and 'Wszyscy agenci' are in other tables).
  '30 dni': ['30 days', '30 Tage', '30 días', '30 jours', '30 dias'],
  '90 dni': ['90 days', '90 Tage', '90 días', '90 jours', '90 dias'],
  'Koszt': ['Cost', 'Kosten', 'Coste', 'Coût', 'Custo'],
  'Tokeny': ['Tokens', 'Tokens', 'Tokens', 'Tokens', 'Tokens'],
  'Wszyscy dostawcy': ['All providers', 'Alle Anbieter', 'Todos los proveedores', 'Tous les fournisseurs', 'Todos os fornecedores'],
  // The six figures.
  'Wartość według cen API': ['API-equivalent value', 'Wert nach API-Preisen', 'Valor a precios de API', 'Valeur aux prix API', 'Valor a preços de API'],
  'Przetworzone tokeny': ['Tokens processed', 'Verarbeitete Tokens', 'Tokens procesados', 'Tokens traités', 'Tokens processados'],
  'Trafienia w cache': ['Cache hit rate', 'Cache-Trefferquote', 'Aciertos de caché', 'Taux de cache', 'Acertos de cache'],
  'Faktycznie płacisz': ['Actually paid', 'Tatsächlich bezahlt', 'Pagado realmente', 'Réellement payé', 'Pago de facto'],
  'Oszczędność na planach': ['Saved with your plans', 'Mit deinen Plänen gespart', 'Ahorro con tus planes', 'Économie avec vos forfaits', 'Poupança com os planos'],
  'Wartość za 1 $': ['Value per $1', 'Wert pro 1 $', 'Valor por 1 $', 'Valeur pour 1 $', 'Valor por 1 $'],
  'nieznane': ['unknown', 'unbekannt', 'desconocido', 'inconnu', 'desconhecido'],
  // Where the numbers start and what they leave out.
  'Historia od {date}': ['History from {date}', 'Verlauf ab {date}', 'Historial desde {date}', 'Historique depuis le {date}', 'Histórico desde {date}'],
  'Wczytywanie historii: {done} z {total} plików': [
    'Reading history: {done} of {total} files',
    'Verlauf wird gelesen: {done} von {total} Dateien',
    'Leyendo el historial: {done} de {total} archivos',
    "Lecture de l'historique : {done} fichiers sur {total}",
    'A ler o histórico: {done} de {total} ficheiros',
  ],
  'Niektóre tury dostawców {providers} nie mają danych o tokenach; sumy ich nie obejmują.': [
    'Some turns of {providers} have no token data; the totals do not include them.',
    'Einige Durchläufe von {providers} haben keine Token-Daten; die Summen enthalten sie nicht.',
    'Algunos turnos de {providers} no tienen datos de tokens; los totales no los incluyen.',
    "Certains tours de {providers} n'ont pas de données de tokens ; les totaux ne les incluent pas.",
    'Alguns turnos de {providers} não têm dados de tokens; os totais não os incluem.',
  ],
  'Niektóre modele nie mają cen ({models}); koszt ich nie obejmuje.': [
    'Some models have no price ({models}); the cost does not include them.',
    'Einige Modelle haben keinen Preis ({models}); die Kosten enthalten sie nicht.',
    'Algunos modelos no tienen precio ({models}); el coste no los incluye.',
    "Certains modèles n'ont pas de prix ({models}) ; le coût ne les inclut pas.",
    'Alguns modelos não têm preço ({models}); o custo não os inclui.',
  ],
  'Dziennik użycia zapisała nowsza wersja unimux; pokazuję go bez zmian.': [
    'A newer unimux version wrote the usage log; it is shown unchanged.',
    'Eine neuere unimux-Version hat das Nutzungsprotokoll geschrieben; es wird unverändert angezeigt.',
    'Una versión más reciente de unimux escribió el registro de uso; se muestra sin cambios.',
    "Une version plus récente d'unimux a écrit le journal d'utilisation ; il est affiché tel quel.",
    'Uma versão mais recente do unimux escreveu o registo de uso; é mostrado sem alterações.',
  ],
  'Brak danych o użyciu w tym okresie': ['No usage data in this period', 'Keine Nutzungsdaten in diesem Zeitraum', 'No hay datos de uso en este periodo', "Aucune donnée d'utilisation sur cette période", 'Sem dados de uso neste período'],
  'Dane pochodzą z rozmów agentów na tym komputerze.': [
    'The data comes from agent conversations on this computer.',
    'Die Daten stammen aus den Agenten-Unterhaltungen auf diesem Computer.',
    'Los datos provienen de las conversaciones de los agentes en este equipo.',
    'Les données proviennent des conversations des agents sur cet ordinateur.',
    'Os dados vêm das conversas dos agentes neste computador.',
  ],
  // How the estimates are made.
  'O tych szacunkach': ['About these estimates', 'Über diese Schätzungen', 'Acerca de estas estimaciones', 'À propos de ces estimations', 'Sobre estas estimativas'],
  'Kwoty to wartość według cenników API dostawców, a nie rachunek.': [
    "Amounts are the value at the providers' API list prices, not a bill.",
    'Die Beträge sind der Wert nach den API-Listenpreisen der Anbieter, keine Rechnung.',
    'Los importes son el valor según los precios de lista de las API de los proveedores, no una factura.',
    'Les montants sont la valeur aux prix publics des API des fournisseurs, pas une facture.',
    'Os valores seguem os preços de tabela das API dos fornecedores; não são uma fatura.',
  ],
  'Nie obejmują podatków, opłat za narzędzia i wyszukiwanie w sieci ani cen regionalnych.': [
    'They exclude taxes, tool and web search fees and regional prices.',
    'Steuern, Gebühren für Werkzeuge und Websuche sowie regionale Preise sind nicht enthalten.',
    'No incluyen impuestos, tarifas de herramientas y búsqueda web ni precios regionales.',
    'Ils excluent les taxes, les frais des outils et de la recherche web et les prix régionaux.',
    'Não incluem impostos, taxas de ferramentas e de pesquisa na web nem preços regionais.',
  ],
  'Odczyty z cache są tańsze. Trafienia w cache to odczyty z cache podzielone przez całe wejście: odczyty, nowe tokeny i zapisy do cache.': [
    'Cache reads cost less. The cache hit rate is cache reads divided by all input: reads, new tokens and cache writes.',
    'Cache-Lesezugriffe kosten weniger. Die Cache-Trefferquote ist der Anteil der Cache-Lesezugriffe an der gesamten Eingabe: Lesezugriffe, neue Tokens und Cache-Schreibzugriffe.',
    'Las lecturas de caché cuestan menos. Los aciertos de caché son las lecturas de caché divididas entre toda la entrada: lecturas, tokens nuevos y escrituras en caché.',
    "Les lectures du cache coûtent moins cher. Le taux de cache est la part des lectures du cache dans toute l'entrée : lectures, nouveaux tokens et écritures dans le cache.",
    'As leituras de cache custam menos. Os acertos de cache são as leituras de cache divididas por toda a entrada: leituras, tokens novos e escritas na cache.',
  ],
  'Ceny sprawdzone {date}. Źródła:': [
    'Prices verified on {date}. Sources:',
    'Preise geprüft am {date}. Quellen:',
    'Precios verificados el {date}. Fuentes:',
    'Prix vérifiés le {date}. Sources :',
    'Preços verificados em {date}. Fontes:',
  ],
  'Modele bez ceny nie są wyceniane.': ['Models without a price are not priced.', 'Modelle ohne Preis werden nicht bewertet.', 'Los modelos sin precio no se valoran.', 'Les modèles sans prix ne sont pas chiffrés.', 'Os modelos sem preço não são avaliados.'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
