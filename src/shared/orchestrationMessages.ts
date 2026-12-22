// Orchestration: routines, workflows, waits and helper agents.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const orchestrationMessages = {
  // What `validate` of the crate `unimux-routines` answers.
  'Nazwa jest wymagana.': ['A name is required.', 'Ein Name ist erforderlich.', 'El nombre es obligatorio.', 'Le nom est obligatoire.', 'O nome é obrigatório.'],
  'Polecenie jest wymagane.': ['A prompt is required.', 'Ein Prompt ist erforderlich.', 'El prompt es obligatorio.', 'Le prompt est obligatoire.', 'O prompt é obrigatório.'],
  'Interwał musi mieć od 10 minut do 7 dni.': ['The interval must be from 10 minutes to 7 days.', 'Das Intervall muss zwischen 10 Minuten und 7 Tagen liegen.', 'El intervalo debe ser de 10 minutos a 7 días.', 'L’intervalle doit être compris entre 10 minutes et 7 jours.', 'O intervalo deve ser de 10 minutos a 7 dias.'],
  'Niepoprawne wyrażenie cron.': ['The cron expression is not valid.', 'Der Cron-Ausdruck ist ungültig.', 'La expresión cron no es válida.', 'L’expression cron n’est pas valide.', 'A expressão cron não é válida.'],
  'Niepoprawna godzina (GG:MM).': ['The time is not valid (HH:MM).', 'Die Uhrzeit ist ungültig (HH:MM).', 'La hora no es válida (HH:MM).', 'L’heure n’est pas valide (HH:MM).', 'A hora não é válida (HH:MM).'],
  'Niepoprawny dzień.': ['The day is not valid.', 'Der Tag ist ungültig.', 'El día no es válido.', 'Le jour n’est pas valide.', 'O dia não é válido.'],
  'Nieznana strefa czasowa.': ['Unknown time zone.', 'Unbekannte Zeitzone.', 'Zona horaria desconocida.', 'Fuseau horaire inconnu.', 'Fuso horário desconhecido.'],
  'Limit uruchomień na dzień: od 1 do 96.': ['Runs per day: from 1 to 96.', 'Ausführungen pro Tag: 1 bis 96.', 'Ejecuciones por día: de 1 a 96.', 'Exécutions par jour : de 1 à 96.', 'Execuções por dia: de 1 a 96.'],
  // What `validate_workflow` answers besides the first two.
  'Wybierz agenta albo profil CLI.': ['Choose an agent or a CLI profile.', 'Wähle einen Agenten oder ein CLI-Profil.', 'Elige un agente o un perfil de CLI.', 'Choisissez un agent ou un profil CLI.', 'Escolha um agente ou um perfil de CLI.'],
  'Skrypt jest wymagany.': ['A script is required.', 'Ein Skript ist erforderlich.', 'El script es obligatorio.', 'Le script est obligatoire.', 'O script é obrigatório.'],
  'Każdy krok musi mieć inny identyfikator.': ['Every step needs its own id.', 'Jeder Schritt braucht eine eigene ID.', 'Cada paso debe tener un identificador distinto.', 'Chaque étape doit avoir un identifiant différent.', 'Cada etapa deve ter um identificador diferente.'],
  'Przepływ pracy może mieć najwyżej 100 kroków.': ['A workflow can have at most 100 steps.', 'Ein Workflow kann höchstens 100 Schritte haben.', 'Un flujo de trabajo puede tener como máximo 100 pasos.', 'Un workflow peut avoir au maximum 100 étapes.', 'Um fluxo de trabalho pode ter no máximo 100 etapas.'],
  'Rozgałęzienia można zagnieździć najwyżej 4 razy.': ['Branches can be nested at most 4 times.', 'Verzweigungen können höchstens 4-mal verschachtelt werden.', 'Las bifurcaciones se pueden anidar como máximo 4 veces.', 'Les branches peuvent être imbriquées au maximum 4 fois.', 'As ramificações podem ser aninhadas no máximo 4 vezes.'],
  'Niepoprawny warunek.': ['The condition is not valid.', 'Die Bedingung ist ungültig.', 'La condición no es válida.', 'La condition n’est pas valide.', 'A condição não é válida.'],
  'Niepoprawna lista odpowiedzi (nazwa: typ).': ['The list of answers is not valid (name: type).', 'Die Liste der Antworten ist ungültig (Name: Typ).', 'La lista de respuestas no es válida (nombre: tipo).', 'La liste des réponses n’est pas valide (nom : type).', 'A lista de respostas não é válida (nome: tipo).'],
  'Niepoprawna nazwa zmiennej.': ['The variable name is not valid.', 'Der Variablenname ist ungültig.', 'El nombre de la variable no es válido.', 'Le nom de la variable n’est pas valide.', 'O nome da variável não é válido.'],
  'Kroki dla komórki CLI nie mają typowanych odpowiedzi.': ['Steps for a CLI cell have no typed answers.', 'Schritte für eine CLI-Zelle haben keine typisierten Antworten.', 'Los pasos para una celda de CLI no tienen respuestas tipadas.', 'Les étapes pour une cellule CLI n’ont pas de réponses typées.', 'As etapas para uma célula de CLI não têm respostas tipadas.'],
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
