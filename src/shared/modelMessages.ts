// The models of the providers and what stands in the way of a list.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const modelMessages = {
  // The button of the picker, for a screen reader and its tooltip.
  'Model: {name}': ['Model: {name}', 'Modell: {name}', 'Modelo: {name}', 'Modèle : {name}', 'Modelo: {name}'],
  'Model: {name}, wysiłek: {effort}': ['Model: {name}, effort: {effort}', 'Modell: {name}, Aufwand: {effort}', 'Modelo: {name}, esfuerzo: {effort}', 'Modèle : {name}, effort : {effort}', 'Modelo: {name}, esforço: {effort}'],
  'Wybór modelu': ['Choice of the model', 'Modellauswahl', 'Elección del modelo', 'Choix du modèle', 'Escolha do modelo'],
  // Shown only while nobody knows which model the program takes by itself.
  'Model domyślny': ['Default model', 'Standardmodell', 'Modelo predeterminado', 'Modèle par défaut', 'Modelo predefinido'],
  // The row that takes a choice back, with the model the program takes by itself.
  'Model domyślny ({name})': ['Default model ({name})', 'Standardmodell ({name})', 'Modelo predeterminado ({name})', 'Modèle par défaut ({name})', 'Modelo predefinido ({name})'],
  'Domyślny ({name})': ['Default ({name})', 'Standard ({name})', 'Predeterminado ({name})', 'Par défaut ({name})', 'Predefinido ({name})'],
  '{name}, kontekst 1M': ['{name}, 1M context', '{name}, 1M Kontext', '{name}, contexto 1M', '{name}, contexte 1M', '{name}, contexto 1M'],
  // Quiet words at the end of a row.
  'Darmowy': ['Free', 'Kostenlos', 'Gratis', 'Gratuit', 'Gratuito'],
  'domyślny': ['default', 'Standard', 'predeterminado', 'par défaut', 'predefinido'],
  'niedostępny na liście': ['not in the list', 'nicht in der Liste', 'no está en la lista', 'absent de la liste', 'não está na lista'],

  'Szukaj modelu': ['Search models', 'Modell suchen', 'Buscar modelo', 'Rechercher un modèle', 'Procurar modelo'],
  'Brak modelu „{query}”': ['No model “{query}”', 'Kein Modell „{query}“', 'Ningún modelo «{query}»', 'Aucun modèle « {query} »', 'Nenhum modelo «{query}»'],
  'Użyj „{name}”': ['Use “{name}”', '„{name}“ verwenden', 'Usar «{name}»', 'Utiliser « {name} »', 'Usar «{name}»'],
  'Wpisz część nazwy, aby zawęzić listę': ['Type part of a name to narrow the list', 'Gib einen Teil des Namens ein, um die Liste einzugrenzen', 'Escribe parte del nombre para acotar la lista', 'Saisissez une partie du nom pour réduire la liste', 'Escreva parte do nome para reduzir a lista'],
  'Wczytuję modele…': ['Loading models…', 'Modelle werden geladen…', 'Cargando modelos…', 'Chargement des modèles…', 'A carregar modelos…'],
  'Nie udało się wczytać listy modeli.': ['The list of models could not be loaded.', 'Die Modellliste konnte nicht geladen werden.', 'No se pudo cargar la lista de modelos.', 'La liste des modèles n’a pas pu être chargée.', 'Não foi possível carregar a lista de modelos.'],
  'Zaloguj się, aby wybrać model.': ['Sign in to choose a model.', 'Melde dich an, um ein Modell zu wählen.', 'Inicia sesión para elegir un modelo.', 'Connectez-vous pour choisir un modèle.', 'Inicie sessão para escolher um modelo.'],
  '{name} wymaga aktualizacji.': ['{name} needs an update.', '{name} braucht ein Update.', '{name} necesita una actualización.', '{name} doit être mis à jour.', '{name} precisa de uma atualização.'],
  // The plus at the end of the providers in the picker.
  'Dodaj dostawcę': ['Add a provider', 'Anbieter hinzufügen', 'Añadir proveedor', 'Ajouter un fournisseur', 'Adicionar fornecedor'],
  // On the row of a turn whose model the provider refused.
  'Wybierz inny model': ['Choose another model', 'Anderes Modell wählen', 'Elegir otro modelo', 'Choisir un autre modèle', 'Escolher outro modelo'],

  // How much a model thinks before it answers.
  'Wysiłek': ['Effort', 'Aufwand', 'Esfuerzo', 'Effort', 'Esforço'],
  'Bez namysłu': ['No thinking', 'Ohne Nachdenken', 'Sin pensar', 'Sans réflexion', 'Sem pensar'],
  'Minimalny': ['Minimal', 'Minimal', 'Mínimo', 'Minimal', 'Mínimo'],
  'Niski': ['Low', 'Niedrig', 'Bajo', 'Faible', 'Baixo'],
  'Średni': ['Medium', 'Mittel', 'Medio', 'Moyen', 'Médio'],
  'Wysoki': ['High', 'Hoch', 'Alto', 'Élevé', 'Alto'],
  'Bardzo wysoki': ['Very high', 'Sehr hoch', 'Muy alto', 'Très élevé', 'Muito alto'],
  'Maksymalny': ['Maximum', 'Maximal', 'Máximo', 'Maximal', 'Máximo'],
  'Ultra': ['Ultra', 'Ultra', 'Ultra', 'Ultra', 'Ultra'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
