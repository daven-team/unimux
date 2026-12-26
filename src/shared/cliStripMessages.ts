// The strip of tabs, the start page and the chip of an update.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const cliStripMessages = {
  // The chip of an update.
  'Aktualizuj': ['Update', 'Aktualisieren', 'Actualizar', 'Mettre à jour', 'Atualizar'],
  'Pobieram {percent}%': ['Downloading {percent}%', 'Lädt {percent}%', 'Descargando {percent}%', 'Téléchargement {percent}%', 'A transferir {percent}%'],
  'Błąd aktualizacji': ['Update failed', 'Update fehlgeschlagen', 'Error de actualización', 'Échec de la mise à jour', 'Erro na atualização'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
