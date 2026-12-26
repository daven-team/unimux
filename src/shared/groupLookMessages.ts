// Groups in the conversation, and what the look at the running app asked for in smaller places.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const groupLookMessages = {
  // What unimux or another agent wrote to an agent, in one line.
  'Zadanie od Ciebie: {title}': ['Task from you: {title}', 'Aufgabe von dir: {title}', 'Tarea tuya: {title}', 'Tâche de votre part : {title}', 'Tarefa sua: {title}'],
  'Zadanie od {name}: {title}': ['Task from {name}: {title}', 'Aufgabe von {name}: {title}', 'Tarea de {name}: {title}', 'Tâche de {name} : {title}', 'Tarefa de {name}: {title}'],
  'Zadanie od {name}': ['Task from {name}', 'Aufgabe von {name}', 'Tarea de {name}', 'Tâche de {name}', 'Tarefa de {name}'],
  'Zadanie od unimux': ['Task from unimux', 'Aufgabe von unimux', 'Tarea de unimux', 'Tâche de unimux', 'Tarefa do unimux'],
  'Nowe zadanie: {title}': ['New task: {title}', 'Neue Aufgabe: {title}', 'Tarea nueva: {title}', 'Nouvelle tâche : {title}', 'Nova tarefa: {title}'],
  'Nowe zadanie dla agenta': ['New task for the agent', 'Neue Aufgabe für den Agenten', 'Tarea nueva para el agente', 'Nouvelle tâche pour l’agent', 'Nova tarefa para o agente'],
  'Nowe zadania i wiadomości': ['New tasks and messages', 'Neue Aufgaben und Nachrichten', 'Tareas y mensajes nuevos', 'Nouvelles tâches et nouveaux messages', 'Novas tarefas e mensagens'],
  'Wiadomość od Ciebie': ['Message from you', 'Nachricht von dir', 'Mensaje tuyo', 'Message de votre part', 'Mensagem sua'],
  'Wiadomość od {name}': ['Message from {name}', 'Nachricht von {name}', 'Mensaje de {name}', 'Message de {name}', 'Mensagem de {name}'],
  'Nowa wiadomość dla agenta': ['New message for the agent', 'Neue Nachricht für den Agenten', 'Mensaje nuevo para el agente', 'Nouveau message pour l’agent', 'Nova mensagem para o agente'],
  'Koniec czekania: {name}': ['Done waiting: {name}', 'Warten beendet: {name}', 'Fin de la espera: {name}', 'Fin de l’attente : {name}', 'Fim da espera: {name}'],
  'Minął czas czekania: {name}': ['Waiting timed out: {name}', 'Wartezeit abgelaufen: {name}', 'Se agotó la espera: {name}', 'Délai d’attente dépassé : {name}', 'O tempo de espera terminou: {name}'],
  'Odpowiedzi: {names}': ['Answers: {names}', 'Antworten: {names}', 'Respuestas: {names}', 'Réponses : {names}', 'Respostas: {names}'],
  'Automatyzacja: {text}': ['Automation: {text}', 'Automatisierung: {text}', 'Automatización: {text}', 'Automatisation : {text}', 'Automatização: {text}'],
  'Od {name}: {text}': ['From {name}: {text}', 'Von {name}: {text}', 'De {name}: {text}', 'De {name} : {text}', 'De {name}: {text}'],
  'Od unimux: {text}': ['From unimux: {text}', 'Von unimux: {text}', 'De unimux: {text}', 'De unimux : {text}', 'Do unimux: {text}'],
  // The copy of the files an archived chat left.
  'Zmiany tego agenta czekają w osobnej kopii plików, na gałęzi {branch}.': ['This agent’s changes are waiting in a separate copy of the files, on the branch {branch}.', 'Die Änderungen dieses Agenten warten in einer eigenen Kopie der Dateien, im Branch {branch}.', 'Los cambios de este agente esperan en una copia aparte de los archivos, en la rama {branch}.', 'Les modifications de cet agent attendent dans une copie séparée des fichiers, sur la branche {branch}.', 'As alterações deste agente aguardam numa cópia separada dos ficheiros, no ramo {branch}.'],
  // A step of an agent that is over.
  'Uruchomiono testy': ['Ran the tests', 'Tests ausgeführt', 'Pruebas ejecutadas', 'Tests lancés', 'Testes executados'],
  'Zainstalowano pakiety': ['Installed packages', 'Pakete installiert', 'Paquetes instalados', 'Paquets installés', 'Pacotes instalados'],
  'Uruchomiono {name}': ['Ran {name}', '{name} ausgeführt', 'Se ejecutó {name}', '{name} lancé', '{name} executado'],
  'Uruchomiono polecenie': ['Ran a command', 'Befehl ausgeführt', 'Comando ejecutado', 'Commande lancée', 'Comando executado'],
  'Nie uruchomiono polecenia': ['The command was not run', 'Befehl nicht ausgeführt', 'No se ejecutó el comando', 'Commande non lancée', 'O comando não foi executado'],
  'Zmieniono {name}': ['Changed {name}', '{name} geändert', 'Se cambió {name}', '{name} modifié', '{name} alterado'],
  'Nie zmieniono {name}': ['{name} was not changed', '{name} nicht geändert', 'No se cambió {name}', '{name} non modifié', '{name} não foi alterado'],
  'Zmieniono pliki': ['Changed files', 'Dateien geändert', 'Archivos cambiados', 'Fichiers modifiés', 'Ficheiros alterados'],
  'Zmieniono pliki: {count}': ['Changed files: {count}', 'Geänderte Dateien: {count}', 'Archivos cambiados: {count}', 'Fichiers modifiés : {count}', 'Ficheiros alterados: {count}'],
  'Nie zmieniono plików': ['No files were changed', 'Keine Dateien geändert', 'No se cambió ningún archivo', 'Aucun fichier modifié', 'Nenhum ficheiro alterado'],
  'Przeczytano {name}': ['Read {name}', '{name} gelesen', 'Se leyó {name}', '{name} lu', '{name} lido'],
  'Nie przeczytano {name}': ['{name} was not read', '{name} nicht gelesen', 'No se leyó {name}', '{name} non lu', '{name} não foi lido'],
  'Przeszukano pliki': ['Searched the files', 'Dateien durchsucht', 'Archivos buscados', 'Fichiers parcourus', 'Ficheiros pesquisados'],
  'Użyto {name}': ['Used {name}', '{name} verwendet', 'Se usó {name}', '{name} utilisé', '{name} utilizado'],
  'Przeszukano internet': ['Searched the web', 'Internet durchsucht', 'Búsqueda en internet', 'Recherche sur Internet', 'Pesquisa na internet'],
  'Subagent: {name}': ['Subagent: {name}', 'Subagent: {name}', 'Subagente: {name}', 'Sous-agent : {name}', 'Subagente: {name}'],
  'Namysł': ['Thought', 'Überlegung', 'Reflexión', 'Réflexion', 'Reflexão'],
  // Without the encryption of the system.
  'Klucze i hasła znikną po zamknięciu aplikacji': ['Keys and passwords go when the app is closed', 'Schlüssel und Passwörter verschwinden beim Schließen der App', 'Las claves y las contraseñas desaparecerán al cerrar la aplicación', 'Les clés et les mots de passe disparaîtront à la fermeture de l’application', 'As chaves e as palavras-passe desaparecem ao fechar a aplicação'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
