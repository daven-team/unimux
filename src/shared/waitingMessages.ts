// "Czeka na Ciebie" (1.0.9): the list of cells that need the user (shared/waiting.ts, WaitingPanel.tsx).
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const waitingMessages = {
  'Czeka na Ciebie': ['Waiting for you', 'Wartet auf dich', 'Esperándote', 'Vous attend', 'À sua espera'],
  'skończył, nieprzeczytane': ['finished, not seen yet', 'fertig, noch nicht gesehen', 'terminó, sin ver', 'terminé, pas encore vu', 'terminou, ainda não visto'],
  'teraz': ['now', 'jetzt', 'ahora', 'maintenant', 'agora'],
  '{n} min': ['{n} min', '{n} Min.', '{n} min', '{n} min', '{n} min'],
  '{n} godz.': ['{n} h', '{n} Std.', '{n} h', '{n} h', '{n} h'],
  '{n} d': ['{n} d', '{n} T.', '{n} d', '{n} j', '{n} d'],
  'Następna komórka, która czeka na Ciebie': ['Next cell waiting for you', 'Nächste Zelle, die auf dich wartet', 'Siguiente celda que te espera', 'Cellule suivante qui vous attend', 'Próxima célula à sua espera'],
  'Poprzednia komórka, która czeka na Ciebie': ['Previous cell waiting for you', 'Vorherige Zelle, die auf dich wartet', 'Celda anterior que te espera', 'Cellule précédente qui vous attend', 'Célula anterior à sua espera'],
  'Nic na Ciebie nie czeka.': ['Nothing is waiting for you.', 'Nichts wartet auf dich.', 'Nada te está esperando.', 'Rien ne vous attend.', 'Nada está à sua espera.'],
} as const;
