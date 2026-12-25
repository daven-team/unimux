// What an agent does now, the folded steps of a finished turn, and the menus of a message and of a chat.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const liveLineMessages = {
  'Myśli': ['Thinking', 'Denkt nach', 'Pensando', 'Réfléchit', 'A pensar'],
  'Pisze odpowiedź': ['Writing the answer', 'Schreibt die Antwort', 'Escribiendo la respuesta', 'Écrit la réponse', 'A escrever a resposta'],
  'Skraca rozmowę, żeby zmieściła się w modelu': ['Shortening the conversation so it fits the model', 'Kürzt das Gespräch, damit es ins Modell passt', 'Acortando la conversación para que quepa en el modelo', 'Raccourcit la conversation pour qu\'elle tienne dans le modèle', 'A encurtar a conversa para caber no modelo'],
  'Zapytanie się nie udało, próbuje ponownie ({attempt} z {max})': ['The request failed, trying again ({attempt} of {max})', 'Die Anfrage ist fehlgeschlagen, neuer Versuch ({attempt} von {max})', 'La solicitud ha fallado, reintentando ({attempt} de {max})', 'La requête a échoué, nouvel essai ({attempt} sur {max})', 'O pedido falhou, a tentar de novo ({attempt} de {max})'],
  'Zapytanie się nie udało, próbuje ponownie ({attempt})': ['The request failed, trying again ({attempt})', 'Die Anfrage ist fehlgeschlagen, neuer Versuch ({attempt})', 'La solicitud ha fallado, reintentando ({attempt})', 'La requête a échoué, nouvel essai ({attempt})', 'O pedido falhou, a tentar de novo ({attempt})'],
  'Uruchamia testy': ['Running tests', 'Führt Tests aus', 'Ejecutando pruebas', 'Lance les tests', 'A executar testes'],
  'Instaluje pakiety': ['Installing packages', 'Installiert Pakete', 'Instalando paquetes', 'Installe des paquets', 'A instalar pacotes'],
  'Uruchamia {name}': ['Running {name}', 'Führt {name} aus', 'Ejecutando {name}', 'Lance {name}', 'A executar {name}'],
  'Uruchamia polecenie': ['Running a command', 'Führt einen Befehl aus', 'Ejecutando un comando', 'Lance une commande', 'A executar um comando'],
  'Czyta {name}': ['Reading {name}', 'Liest {name}', 'Leyendo {name}', 'Lit {name}', 'A ler {name}'],
  'Zmienia {name}': ['Changing {name}', 'Ändert {name}', 'Cambiando {name}', 'Modifie {name}', 'A alterar {name}'],
  'Zmienia pliki': ['Changing files', 'Ändert Dateien', 'Cambiando archivos', 'Modifie des fichiers', 'A alterar ficheiros'],
  'Zmienia pliki: {count}': ['Changing files: {count}', 'Ändert Dateien: {count}', 'Cambiando archivos: {count}', 'Modifie des fichiers : {count}', 'A alterar ficheiros: {count}'],
  'Szuka w plikach': ['Searching the files', 'Sucht in den Dateien', 'Buscando en los archivos', 'Cherche dans les fichiers', 'A procurar nos ficheiros'],
  'Szuka w internecie': ['Searching the web', 'Sucht im Internet', 'Buscando en internet', 'Cherche sur Internet', 'A procurar na internet'],
  'Używa {name}': ['Using {name}', 'Verwendet {name}', 'Usando {name}', 'Utilise {name}', 'A usar {name}'],
  'Czeka na subagenta: {name}': ['Waiting for the subagent: {name}', 'Wartet auf den Subagenten: {name}', 'Esperando al subagente: {name}', 'Attend le sous-agent : {name}', 'À espera do subagente: {name}'],
  'Krok planu: {text}': ['Step of the plan: {text}', 'Schritt des Plans: {text}', 'Paso del plan: {text}', 'Étape du plan : {text}', 'Passo do plano: {text}'],
  // The one row of the steps of a finished turn.
  'Zajęło {time}': ['Worked for {time}', 'Hat {time} gearbeitet', 'Trabajó {time}', 'A travaillé {time}', 'Trabalhou {time}'],
  'kroki: {count}': ['steps: {count}', 'Schritte: {count}', 'pasos: {count}', 'étapes : {count}', 'passos: {count}'],
  'nieudane: {count}': ['failed: {count}', 'fehlgeschlagen: {count}', 'fallidos: {count}', 'échouées : {count}', 'falhados: {count}'],
  // Of a long turn whose first steps are not loaded.
  'nieudane: co najmniej {count}': ['failed: at least {count}', 'fehlgeschlagen: mindestens {count}', 'fallidos: al menos {count}', 'échouées : au moins {count}', 'falhados: pelo menos {count}'],
  'Kroki zakończonej tury': ['Steps of a finished turn', 'Schritte eines beendeten Durchgangs', 'Pasos de un turno terminado', 'Étapes d\'un tour terminé', 'Passos de uma interação terminada'],
  'Gdy agent skończy, jego kroki są jednym wierszem, który otwiera kliknięcie. Odpowiedź oraz obrazy i pliki, które Ci przekazał, zostają na widoku. Zmiany w plikach zobaczysz po otwarciu wiersza.': ['When the agent is done, its steps are one row that a click opens. The answer and the pictures and files it handed to you stay in sight. Open the row to see the changes in files.', 'Wenn der Agent fertig ist, sind seine Schritte eine Zeile, die ein Klick öffnet. Die Antwort sowie Bilder und Dateien, die er dir übergeben hat, bleiben sichtbar. Änderungen an Dateien siehst du, wenn du die Zeile öffnest.', 'Cuando el agente termina, sus pasos son una sola fila que se abre con un clic. La respuesta y las imágenes y los archivos que te entregó quedan a la vista. Abre la fila para ver los cambios en los archivos.', 'Quand l\'agent a fini, ses étapes tiennent sur une ligne qu\'un clic ouvre. La réponse ainsi que les images et les fichiers qu\'il vous a remis restent visibles. Ouvrez la ligne pour voir les modifications des fichiers.', 'Quando o agente termina, os seus passos são uma única linha que um clique abre. A resposta e as imagens e os ficheiros que ele lhe entregou ficam à vista. Abra a linha para ver as alterações nos ficheiros.'],
  'Zwinięte': ['Folded', 'Eingeklappt', 'Plegados', 'Repliées', 'Recolhidos'],
  'Rozwinięte': ['Open', 'Ausgeklappt', 'Desplegados', 'Dépliées', 'Expandidos'],
  // Menus.
  'Cytuj': ['Quote', 'Zitieren', 'Citar', 'Citer', 'Citar'],
  'Więcej, {time}': ['More, {time}', 'Mehr, {time}', 'Más, {time}', 'Plus, {time}', 'Mais, {time}'],
  'Zapisz jako umiejętność': ['Save as a skill', 'Als Skill speichern', 'Guardar como habilidad', 'Enregistrer comme compétence', 'Guardar como habilidade'],
  'Zrób z tego agenta': ['Make an agent of it', 'Einen Agenten daraus machen', 'Crear un agente con esto', 'En faire un agent', 'Criar um agente a partir disto'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
