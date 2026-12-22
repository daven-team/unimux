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
} as const satisfies Record<string, readonly [string, string, string, string, string]>;
