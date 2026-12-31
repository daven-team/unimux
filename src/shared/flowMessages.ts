// The canvas of the automations with steps (1.3.1). The Polish key, then English, German, Spanish, French and Portuguese.
export const flowMessages = {
  // The canvas and its tools.
  'Kanwa': ['Canvas', 'Arbeitsfläche', 'Lienzo', 'Canevas', 'Tela'],
  'Ułóż kroki na kanwie': ['Lay out the steps on a canvas', 'Schritte auf der Arbeitsfläche anordnen', 'Organiza los pasos en un lienzo', 'Disposer les étapes sur un canevas', 'Organizar os passos numa tela'],
  'Narzędzia kanwy': ['Canvas tools', 'Werkzeuge der Arbeitsfläche', 'Herramientas del lienzo', 'Outils du canevas', 'Ferramentas da tela'],
  'Pokaż w pełnym rozmiarze': ['Show at full size', 'In voller Größe zeigen', 'Mostrar a tamaño real', 'Afficher en taille réelle', 'Mostrar em tamanho real'],
  'Uporządkuj': ['Tidy up', 'Aufräumen', 'Ordenar', 'Ranger', 'Organizar'],
  'Ponów zmianę': ['Redo', 'Wiederholen', 'Rehacer', 'Rétablir', 'Refazer'],
  'Dodaj krok': ['Add a step', 'Schritt hinzufügen', 'Añadir un paso', 'Ajouter une étape', 'Adicionar um passo'],
  'Dodaj krok tutaj': ['Add a step here', 'Schritt hier einfügen', 'Añadir un paso aquí', 'Ajouter une étape ici', 'Adicionar um passo aqui'],
  'Usunięto krok.': ['Step removed.', 'Schritt entfernt.', 'Paso eliminado.', 'Étape supprimée.', 'Passo removido.'],
  'Albo zacznij od gotowego': ['Or start with a ready one', 'Oder mit einer fertigen beginnen', 'O empieza con una ya hecha', 'Ou partez d’un modèle', 'Ou comece por uma pronta'],
  'Zacznij od gotowego': ['Start with a ready one', 'Mit einer fertigen beginnen', 'Empieza con una ya hecha', 'Partir d’un modèle', 'Começar por uma pronta'],
  // What the kinds of steps do, in the menu that adds one.
  'Daje polecenie agentowi i czeka na odpowiedź.': ['Gives an agent a task and waits for the answer.', 'Gibt einem Agenten eine Aufgabe und wartet auf die Antwort.', 'Da una tarea a un agente y espera la respuesta.', 'Confie une tâche à un agent et attend la réponse.', 'Dá uma tarefa a um agente e espera pela resposta.'],
  'Pyta Cię, czy iść dalej.': ['Asks you whether to go on.', 'Fragt dich, ob es weitergehen soll.', 'Te pregunta si debe seguir.', 'Vous demande s’il faut continuer.', 'Pergunta-lhe se deve continuar.'],
  'Pokazuje Ci wiadomość i idzie dalej.': ['Shows you a message and goes on.', 'Zeigt dir eine Nachricht und macht weiter.', 'Te muestra un mensaje y sigue.', 'Vous affiche un message et continue.', 'Mostra-lhe uma mensagem e continua.'],
  'Idzie dalej tylko wtedy, gdy warunek jest spełniony.': ['Goes on only when the condition is met.', 'Macht nur weiter, wenn die Bedingung erfüllt ist.', 'Sigue solo si se cumple la condición.', 'Continue seulement si la condition est remplie.', 'Só continua se a condição for cumprida.'],
  'Wybiera jedną z dwóch dróg.': ['Takes one of two ways.', 'Nimmt einen von zwei Wegen.', 'Toma uno de dos caminos.', 'Prend l’un des deux chemins.', 'Segue um de dois caminhos.'],
  'Uruchamia program w folderze projektu.': ['Runs a program in the project folder.', 'Startet ein Programm im Projektordner.', 'Ejecuta un programa en la carpeta del proyecto.', 'Lance un programme dans le dossier du projet.', 'Executa um programa na pasta do projeto.'],
  // A node that has nothing in it yet.
  'Podaj warunek.': ['Enter a condition.', 'Gib eine Bedingung ein.', 'Escribe una condición.', 'Saisissez une condition.', 'Indique uma condição.'],
  'Napisz, o co zapytać.': ['Write what to ask.', 'Schreib, was gefragt werden soll.', 'Escribe qué preguntar.', 'Écrivez la question à poser.', 'Escreva o que perguntar.'],
  'Napisz treść powiadomienia.': ['Write the notification.', 'Schreib die Benachrichtigung.', 'Escribe la notificación.', 'Écrivez la notification.', 'Escreva a notificação.'],
  'Podaj program.': ['Enter a program.', 'Gib ein Programm an.', 'Indica un programa.', 'Indiquez un programme.', 'Indique um programa.'],
  // The node that starts a flow.
  'Start': ['Start', 'Start', 'Inicio', 'Départ', 'Início'],
  'O porze': ['At a set time', 'Zu einer festen Zeit', 'A una hora fija', 'À heure fixe', 'A uma hora marcada'],
  'Treść wywołania jest w zmiennej {example}.': ['What the call sends is in the variable {example}.', 'Was der Aufruf mitschickt, steht in der Variable {example}.', 'Lo que envía la llamada está en la variable {example}.', 'Ce que l’appel envoie est dans la variable {example}.', 'O que a chamada envia está na variável {example}.'],
  'Przy samodzielnym starcie nikt nie poda: {names}.': ['When it starts by itself, nobody gives: {names}.', 'Beim automatischen Start gibt niemand an: {names}.', 'Si se inicia solo, nadie indica: {names}.', 'Au démarrage automatique, personne ne donne : {names}.', 'Se iniciar sozinho, ninguém indica: {names}.'],
  'Zapyta o: {names}': ['Asks for: {names}', 'Fragt nach: {names}', 'Pregunta por: {names}', 'Demande : {names}', 'Pergunta por: {names}'],
  'Rusza, gdy naciśniesz przycisk.': ['Starts when you press the button.', 'Startet, wenn du auf die Schaltfläche klickst.', 'Empieza cuando pulsas el botón.', 'Démarre quand vous appuyez sur le bouton.', 'Começa quando carrega no botão.'],
  'Włączona': ['On', 'Eingeschaltet', 'Activada', 'Activée', 'Ligada'],
  'Wyłączona': ['Off', 'Ausgeschaltet', 'Desactivada', 'Désactivée', 'Desligada'],
  'Włączyć tę automatyzację?': ['Turn this automation on?', 'Diese Automatisierung einschalten?', '¿Activar esta automatización?', 'Activer cette automatisation ?', 'Ligar esta automatização?'],
  'Sama nie ruszy, dopóki jej nie włączysz.': ['It does not start by itself until you turn it on.', 'Sie startet erst von selbst, wenn du sie einschaltest.', 'No empezará sola hasta que la actives.', 'Elle ne démarrera pas seule tant que vous ne l’activez pas.', 'Não começa sozinha enquanto não a ligar.'],
  // Runs on the canvas.
  'Uruchomienia': ['Runs', 'Ausführungen', 'Ejecuciones', 'Exécutions', 'Execuções'],
  'Uruchom krok': ['Run this step', 'Schritt ausführen', 'Ejecutar el paso', 'Exécuter l’étape', 'Executar o passo'],
  'Tylko ten krok': ['Only this step', 'Nur dieser Schritt', 'Solo este paso', 'Cette étape seulement', 'Só este passo'],
  'Ponów od tego kroku': ['Retry from this step', 'Ab diesem Schritt wiederholen', 'Reintentar desde este paso', 'Reprendre à partir de cette étape', 'Repetir a partir deste passo'],
  'Nie udało się. Otwórz, aby zobaczyć dlaczego.': ['It failed. Open it to see why.', 'Fehlgeschlagen. Öffne ihn, um den Grund zu sehen.', 'Ha fallado. Ábrelo para ver por qué.', 'Échec. Ouvrez-la pour voir pourquoi.', 'Falhou. Abra para ver porquê.'],
  'Ukryj stan uruchomienia': ['Hide the state of the run', 'Stand der Ausführung ausblenden', 'Ocultar el estado de la ejecución', 'Masquer l’état de l’exécution', 'Ocultar o estado da execução'],
// What the app answers when a step or a run cannot begin.
  'Tego kroku już nie ma.': ['This step is not there any more.', 'Diesen Schritt gibt es nicht mehr.', 'Este paso ya no existe.', 'Cette étape n’existe plus.', 'Este passo já não existe.'],
  'Tego uruchomienia nie można ponowić.': ['This run cannot be retried.', 'Diese Ausführung lässt sich nicht wiederholen.', 'Esta ejecución no se puede reintentar.', 'Cette exécution ne peut pas être reprise.', 'Esta execução não pode ser repetida.'],
  'Ten krok potrzebuje wartości zmiennych.': ['This step needs values for its variables.', 'Dieser Schritt braucht Werte für seine Variablen.', 'Este paso necesita valores para sus variables.', 'Cette étape a besoin de valeurs pour ses variables.', 'Este passo precisa de valores para as suas variáveis.'],
  // Saving by itself.
  'Zapisuję...': ['Saving...', 'Wird gespeichert...', 'Guardando...', 'Enregistrement...', 'A guardar...'],
  'Niezapisane: pokaż, czego brakuje': ['Not saved: show what is missing', 'Nicht gespeichert: zeigen, was fehlt', 'Sin guardar: mostrar qué falta', 'Non enregistré : voir ce qui manque', 'Não guardado: mostrar o que falta'],
  'Zmień nazwę: {name}': ['Rename: {name}', 'Umbenennen: {name}', 'Cambiar el nombre: {name}', 'Renommer : {name}', 'Mudar o nome: {name}'],
  'Kopia jest na liście automatyzacji.': ['The copy is in the list of automations.', 'Die Kopie ist in der Liste der Automatisierungen.', 'La copia está en la lista de automatizaciones.', 'La copie est dans la liste des automatisations.', 'A cópia está na lista de automatizações.'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
