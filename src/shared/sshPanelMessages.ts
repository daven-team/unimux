// The hosts, the keys and SFTP.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const sshPanelMessages = {
  // the panel and its forms
  'Otwórz siatkę': ['Open grid', 'Raster öffnen', 'Abrir cuadrícula', 'Ouvrir la grille', 'Abrir grelha'],
  'Otwórz grupę jako siatkę': ['Open a group as a grid', 'Gruppe als Raster öffnen', 'Abrir un grupo como cuadrícula', 'Ouvrir un groupe en grille', 'Abrir um grupo como grelha'],
  'Tylko do zamknięcia aplikacji': ['Only until the app closes', 'Nur bis zum Beenden der App', 'Solo hasta cerrar la aplicación', 'Seulement jusqu’à la fermeture de l’application', 'Só até fechar a aplicação'],
  'Niezapisane zmiany: {name}': ['Unsaved changes: {name}', 'Nicht gespeicherte Änderungen: {name}', 'Cambios sin guardar: {name}', 'Modifications non enregistrées : {name}', 'Alterações por guardar: {name}'],
  'Obecny klucz prywatny zostanie usunięty z sejfu. Nazwa i hosty, które go używają, zostają.': [
    'The current private key is removed from the vault. The name and the hosts that use it stay.',
    'Der aktuelle private Schlüssel wird aus dem Tresor entfernt. Der Name und die Hosts, die ihn verwenden, bleiben.',
    'La clave privada actual se elimina del almacén. El nombre y los hosts que la usan se mantienen.',
    'La clé privée actuelle est retirée du coffre. Le nom et les hôtes qui l’utilisent sont conservés.',
    'A chave privada atual é removida do cofre. O nome e os hosts que a usam mantêm-se.',
  ],
  // SFTP
  'Ten komputer': ['This computer', 'Dieser Computer', 'Este equipo', 'Cet ordinateur', 'Este computador'],
  'Zmieniono': ['Modified', 'Geändert', 'Modificado', 'Modifié', 'Modificado'],
  '{count} element': ['{count} item', '{count} Element', '{count} elemento', '{count} élément', '{count} item'],
  '{count} elementy': ['{count} items', '{count} Elemente', '{count} elementos', '{count} éléments', '{count} itens'],
  '{count} elementów': ['{count} items', '{count} Elemente', '{count} elementos', '{count} éléments', '{count} itens'],
  '{count} zaznaczony': ['{count} selected', '{count} ausgewählt', '{count} seleccionado', '{count} sélectionné', '{count} selecionado'],
  '{count} zaznaczone': ['{count} selected', '{count} ausgewählt', '{count} seleccionados', '{count} sélectionnés', '{count} selecionados'],
  '{count} zaznaczonych': ['{count} selected', '{count} ausgewählt', '{count} seleccionados', '{count} sélectionnés', '{count} selecionados'],
  'wysyłam {done} z {files}': ['sending {done} of {files}', 'sende {done} von {files}', 'enviando {done} de {files}', 'envoi {done} sur {files}', 'a enviar {done} de {files}'],
  'pobieram {done} z {files}': ['downloading {done} of {files}', 'lade {done} von {files}', 'descargando {done} de {files}', 'téléchargement {done} sur {files}', 'a transferir {done} de {files}'],
  'transfery: {done} z {files}': ['transfers: {done} of {files}', 'Übertragungen: {done} von {files}', 'transferencias: {done} de {files}', 'transferts : {done} sur {files}', 'transferências: {done} de {files}'],
  'nieudane: {count}': ['failed: {count}', 'fehlgeschlagen: {count}', 'con error: {count}', 'en échec : {count}', 'com erro: {count}'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
