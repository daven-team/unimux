/** The workflows of the gallery: their steps, and the texts of the steps in every language of the app. */
import type { MessageKey } from '../../../../shared/i18n';
import type { Language } from '../../../../shared/languages';

export type WorkflowId = 'review-before-commit' | 'plan-approve-build' | 'release-notes';

/** `text` of a prompt is what the agent is told, of an approval and a notification what the user reads; the others have only a title. */
interface StepText { title: string; text?: string }

/** The steps of a gallery workflow: a start by hand, and never a script. */
export type StarterStep =
  | { kind: 'prompt'; id: string; outputs: string }
  | { kind: 'condition'; id: string; expr: string }
  | { kind: 'approval'; id: string }
  | { kind: 'notify'; id: string }
  | { kind: 'branch'; id: string; expr: string; thenSteps: readonly StarterStep[]; elseSteps: readonly StarterStep[] };

export interface StarterWorkflow {
  /** The variables a run is asked for at its start, and what goes into them. */
  inputs: readonly { name: string; about: MessageKey }[];
  /** It works on what is not committed, so its runs never take a worktree. */
  inProjectFolder?: true;
  steps: readonly StarterStep[];
  /** By language, then by the id of the step. */
  texts: Readonly<Record<Language, Readonly<Record<string, StepText>>>>;
}

export const WORKFLOWS: Readonly<Record<WorkflowId, StarterWorkflow>> = {
  'review-before-commit': {
    inputs: [],
    inProjectFolder: true,
    steps: [
      { kind: 'prompt', id: 'review', outputs: 'problems: int\nfindings: text' },
      {
        kind: 'branch',
        id: 'any',
        expr: 'problems > 0',
        thenSteps: [
          { kind: 'approval', id: 'agree' },
          { kind: 'prompt', id: 'fix', outputs: 'report: text\ntests_passed?: yes/no' },
        ],
        elseSteps: [{ kind: 'notify', id: 'clean' }],
      },
    ],
    texts: {
      pl: {
        review: {
          title: 'Przegląd zmian',
          text: `Sprawdź zmiany w tym projekcie, których nie ma jeszcze w commicie: git status, git diff HEAD i nowe pliki. Niczego nie zmieniaj.

Szukaj problemów, które naprawdę mogą wystąpić: zły wynik, utrata danych, nieobsłużony błąd, pominięte miejsce, brak testu dla nowego zachowania. Zanim coś zapiszesz, sprawdź w kodzie, czy nie jest już zabezpieczone. Styl pomiń.

W odpowiedzi problems podaj, ile rzeczy trzeba poprawić przed commitem. W findings opisz każdą: plik i wiersz, kiedy wystąpi, proponowana poprawka. Jeśli nie ma żadnej, napisz w findings, co zostało sprawdzone, a jeśli nie było żadnych takich zmian, napisz właśnie to.`,
        },
        any: { title: 'Czy jest co poprawiać' },
        agree: {
          title: 'Zgoda na poprawki',
          text: `Do poprawienia przed commitem: {{problems}}

{{findings}}

Zatwierdź, aby agent to poprawił; w komentarzu możesz napisać, co ma pominąć. Odrzuć, aby zakończyć bez zmian.`,
        },
        fix: {
          title: 'Poprawki',
          text: `Użytkownik zgodził się na poprawienie tych problemów:

{{findings}}

Popraw tylko je, każdy najmniejszą zmianą. Jeśli któryś okaże się fałszywym alarmem, zostaw kod i napisz dlaczego. Potem uruchom testy tego, co zmieniasz. Nie rób commita.

W odpowiedzi report napisz, co zostało poprawione, co nie i jakie testy były uruchomione. W tests_passed podaj ich wynik, jeśli były.`,
        },
        clean: {
          title: 'Nic do poprawienia',
          text: `Przegląd skończony, agent nie ma nic do poprawienia.

{{findings}}`,
        },
      },
      en: {
        review: {
          title: 'Review of the changes',
          text: `Check the changes in this project that are not committed yet: git status, git diff HEAD and the new files. Do not change anything.

Look for problems that can really happen: a wrong result, lost data, an error nobody handles, a place that was missed, new behaviour without a test. Before you write one down, check in the code that it is not covered already. Leave out style.

In the answer problems give how many things have to be fixed before the commit. In findings describe each one: file and line, when it happens, the proposed fix. If there are none, write in findings what you checked, and if there were no such changes at all, write just that.`,
        },
        any: { title: 'Is there anything to fix' },
        agree: {
          title: 'Permission to fix',
          text: `To fix before the commit: {{problems}}

{{findings}}

Approve to let the agent fix this; in the comment you can say what to leave out. Reject to end without changes.`,
        },
        fix: {
          title: 'Fixes',
          text: `The user agreed that you fix these problems:

{{findings}}

Fix only these, each with the smallest change. If one turns out to be a false alarm, leave the code and write why. Then run the tests of what you change. Do not commit.

In the answer report write what was fixed, what was not and which tests you ran. In tests_passed give their result, if there were any.`,
        },
        clean: {
          title: 'Nothing to fix',
          text: `The review is finished and the agent has nothing to fix.

{{findings}}`,
        },
      },
      de: {
        review: {
          title: 'Prüfung der Änderungen',
          text: `Prüfe die Änderungen in diesem Projekt, die noch nicht im Commit sind: git status, git diff HEAD und die neuen Dateien. Ändere nichts.

Suche nach Problemen, die wirklich auftreten können: ein falsches Ergebnis, verlorene Daten, ein Fehler, den niemand behandelt, eine übersehene Stelle, neues Verhalten ohne Test. Bevor du etwas aufschreibst, prüfe im Code, ob es nicht schon abgesichert ist. Stil lässt du weg.

In der Antwort problems steht, wie viele Dinge vor dem Commit korrigiert werden müssen. In findings beschreibst du jedes: Datei und Zeile, wann es auftritt, die vorgeschlagene Korrektur. Gibt es keine, schreibe in findings, was du geprüft hast, und gab es gar keine solchen Änderungen, schreibe genau das.`,
        },
        any: { title: 'Gibt es etwas zu korrigieren' },
        agree: {
          title: 'Zustimmung zu den Korrekturen',
          text: `Vor dem Commit zu korrigieren: {{problems}}

{{findings}}

Gib es frei, damit der Agent das korrigiert; im Kommentar kannst du schreiben, was er auslassen soll. Lehne ab, um ohne Änderungen zu enden.`,
        },
        fix: {
          title: 'Korrekturen',
          text: `Der Benutzer hat zugestimmt, dass du diese Probleme korrigierst:

{{findings}}

Korrigiere nur diese, jedes mit der kleinsten Änderung. Stellt sich eines als Fehlalarm heraus, lass den Code und schreibe warum. Führe danach die Tests zu dem aus, was du änderst. Mache keinen Commit.

In der Antwort report steht, was korrigiert wurde, was nicht und welche Tests gelaufen sind. In tests_passed gibst du ihr Ergebnis an, falls es welche gab.`,
        },
        clean: {
          title: 'Nichts zu korrigieren',
          text: `Die Prüfung ist fertig, der Agent hat nichts zu korrigieren.

{{findings}}`,
        },
      },
      es: {
        review: {
          title: 'Revisión de los cambios',
          text: `Revisa los cambios de este proyecto que aún no están en un commit: git status, git diff HEAD y los archivos nuevos. No cambies nada.

Busca problemas que puedan ocurrir de verdad: un resultado incorrecto, datos perdidos, un error que nadie trata, un lugar olvidado, un comportamiento nuevo sin prueba. Antes de anotar algo, comprueba en el código que no esté ya cubierto. Deja fuera el estilo.

En la respuesta problems indica cuántas cosas hay que corregir antes del commit. En findings describe cada una: archivo y línea, cuándo ocurre, la corrección propuesta. Si no hay ninguna, escribe en findings lo que has comprobado, y si no había ningún cambio de ese tipo, escribe justo eso.`,
        },
        any: { title: 'Si hay algo que corregir' },
        agree: {
          title: 'Permiso para corregir',
          text: `Para corregir antes del commit: {{problems}}

{{findings}}

Aprueba para que el agente lo corrija; en el comentario puedes decir qué debe dejar fuera. Rechaza para terminar sin cambios.`,
        },
        fix: {
          title: 'Correcciones',
          text: `El usuario ha aceptado que corrijas estos problemas:

{{findings}}

Corrige solo estos, cada uno con el cambio más pequeño. Si alguno resulta ser una falsa alarma, deja el código y escribe por qué. Después ejecuta las pruebas de lo que cambies. No hagas commit.

En la respuesta report escribe qué se ha corregido, qué no y qué pruebas has ejecutado. En tests_passed indica su resultado, si las hubo.`,
        },
        clean: {
          title: 'Nada que corregir',
          text: `La revisión ha terminado y el agente no tiene nada que corregir.

{{findings}}`,
        },
      },
      fr: {
        review: {
          title: 'Revue des changements',
          text: `Vérifie les changements de ce projet qui ne sont pas encore dans un commit : git status, git diff HEAD et les nouveaux fichiers. Ne change rien.

Cherche les problèmes qui peuvent vraiment se produire : un résultat faux, des données perdues, une erreur que personne ne traite, un endroit oublié, un nouveau comportement sans test. Avant d'en noter un, vérifie dans le code qu'il n'est pas déjà couvert. Laisse le style de côté.

Dans la réponse problems, indique combien de choses sont à corriger avant le commit. Dans findings, décris chacune : fichier et ligne, quand cela se produit, la correction proposée. S'il n'y en a aucune, écris dans findings ce que tu as vérifié, et s'il n'y avait aucun changement de ce genre, écris justement cela.`,
        },
        any: { title: 'Y a-t-il quelque chose à corriger' },
        agree: {
          title: 'Accord pour corriger',
          text: `À corriger avant le commit : {{problems}}

{{findings}}

Approuvez pour que l'agent corrige ; dans le commentaire, vous pouvez dire ce qu'il doit laisser. Rejetez pour terminer sans changement.`,
        },
        fix: {
          title: 'Corrections',
          text: `L'utilisateur accepte que tu corriges ces problèmes :

{{findings}}

Corrige seulement ceux-là, chacun avec le plus petit changement. Si l'un d'eux se révèle être une fausse alerte, laisse le code et écris pourquoi. Lance ensuite les tests de ce que tu changes. Ne fais pas de commit.

Dans la réponse report, écris ce qui est corrigé, ce qui ne l'est pas et quels tests ont été lancés. Dans tests_passed, donne leur résultat, s'il y en a eu.`,
        },
        clean: {
          title: 'Rien à corriger',
          text: `La revue est terminée et l'agent n'a rien à corriger.

{{findings}}`,
        },
      },
      pt: {
        review: {
          title: 'Revisão das alterações',
          text: `Verifique as alterações deste projeto que ainda não estão num commit: git status, git diff HEAD e os ficheiros novos. Não altere nada.

Procure problemas que possam mesmo acontecer: um resultado errado, dados perdidos, um erro que ninguém trata, um lugar esquecido, um comportamento novo sem teste. Antes de anotar algum, confirme no código que ainda não está protegido. Deixe de fora o estilo.

Na resposta problems indique quantas coisas é preciso corrigir antes do commit. Em findings descreva cada uma: ficheiro e linha, quando acontece, a correção proposta. Se não houver nenhuma, escreva em findings o que verificou e, se não havia nenhuma alteração desse tipo, escreva precisamente isso.`,
        },
        any: { title: 'Há algo para corrigir' },
        agree: {
          title: 'Autorização para corrigir',
          text: `Para corrigir antes do commit: {{problems}}

{{findings}}

Aprove para o agente corrigir; no comentário pode dizer o que deve ficar de fora. Rejeite para terminar sem alterações.`,
        },
        fix: {
          title: 'Correções',
          text: `O utilizador concordou que corrija estes problemas:

{{findings}}

Corrija só estes, cada um com a alteração mais pequena. Se algum for um falso alarme, deixe o código e escreva porquê. Depois execute os testes do que alterar. Não faça commit.

Na resposta report escreva o que foi corrigido, o que não foi e que testes executou. Em tests_passed indique o resultado, se os houve.`,
        },
        clean: {
          title: 'Nada para corrigir',
          text: `A revisão terminou e o agente não tem nada para corrigir.

{{findings}}`,
        },
      },
    },
  },
  'plan-approve-build': {
    inputs: [{ name: 'task', about: 'co agent ma zrobić i po czym poznasz, że jest gotowe' }],
    steps: [
      { kind: 'prompt', id: 'plan', outputs: 'plan: text' },
      { kind: 'approval', id: 'agree' },
      { kind: 'prompt', id: 'build', outputs: 'finished: yes/no\nreport: text' },
      {
        kind: 'branch',
        id: 'halted',
        expr: 'not finished',
        thenSteps: [
          { kind: 'approval', id: 'decide' },
          { kind: 'prompt', id: 'go_on', outputs: 'report: text' },
        ],
        elseSteps: [],
      },
      { kind: 'prompt', id: 'check', outputs: 'result: text\ntests_passed?: yes/no' },
    ],
    texts: {
      pl: {
        plan: {
          title: 'Plan',
          text: `Przygotuj plan tego zadania. Nie zmieniaj jeszcze żadnych plików.

Zadanie: {{task}}

Przeczytaj kod, którego to dotyczy, i zasady projektu. W odpowiedzi plan podaj: cel jednym zdaniem, kroki w kolejności z plikami, które zmienią, sposób sprawdzenia wyniku, ryzyka, założenia i to, co zostaje poza zakresem. Pisz tak, żeby dało się to ocenić w dwie minuty.`,
        },
        agree: {
          title: 'Zgoda na plan',
          text: `{{plan}}

Zatwierdź, aby agent to wykonał; komentarz dostanie razem z planem. Odrzuć, jeśli coś ma być inaczej, i uruchom przepływ jeszcze raz z dokładniejszym opisem.`,
        },
        build: {
          title: 'Wykonanie',
          text: `Użytkownik zgodził się na ten plan:

{{plan}}

Wykonaj go krok po kroku i nie wychodź poza jego zakres. Dodaj testy dla nowego zachowania. Jeśli coś w planie okaże się błędne, zrób najmniejsze potrzebne odstępstwo i je zapisz. Jeśli trzeba by zmienić cel albo usunąć dane, zatrzymaj się przed tym. Nie rób commita.

W odpowiedzi finished podaj yes, gdy cały plan jest wykonany, albo no, gdy się zatrzymujesz. W report napisz, co jest zrobione, z plikami, oraz każde odstępstwo od planu i jego powód. Gdy się zatrzymujesz, zacznij od tego, co Cię zatrzymało, i zaproponuj, jak iść dalej.`,
        },
        halted: { title: 'Czy agent się zatrzymał' },
        decide: {
          title: 'Decyzja, jak iść dalej',
          text: `Agent zatrzymał się w trakcie planu:

{{report}}

Zatwierdź, aby zrobił to, co proponuje; w komentarzu możesz zdecydować inaczej. Odrzuć, aby zakończyć. To, co już zrobił, zostaje w plikach.`,
        },
        go_on: {
          title: 'Dokończenie',
          text: `Praca nad planem zatrzymała się, a użytkownik zgodził się na to, co proponuje ten raport:

{{report}}

Dokończ plan w tym zakresie:

{{plan}}

Jeśli potrzeba jeszcze czegoś, na co nie ma zgody, pomiń to i zapisz. Nie rób commita.

W odpowiedzi report podaj stan całej pracy: co jest zrobione, z plikami, każde odstępstwo od planu i jego powód oraz co zostało pominięte.`,
        },
        check: {
          title: 'Sprawdzenie',
          text: `Sprawdź gotowe zmiany tak, jakby zrobił je ktoś inny. Plan był taki:

{{plan}}

Raport z wykonania:

{{report}}

Przeczytaj cały diff i porównaj go z planem. Uruchom testy i sprawdzenie typów, jeśli projekt je ma. Popraw to, co nie działa albo odbiega od planu bez powodu, i sprawdź jeszcze raz. Nie rób tego, co raport zostawia do decyzji użytkownika. Usuń pozostałości po pracy. Nie rób commita.

W odpowiedzi result napisz, czy plan jest wykonany, co było uruchomione i z jakim wynikiem oraz co zostaje dla użytkownika. W tests_passed podaj wynik testów, jeśli były.`,
        },
      },
      en: {
        plan: {
          title: 'Plan',
          text: `Prepare a plan for this task. Do not change any files yet.

Task: {{task}}

Read the code it is about and the rules of the project. In the answer plan give: the goal in one sentence, the steps in order with the files they change, how the result will be checked, the risks, your assumptions and what stays out of scope. Write it so that it can be judged in two minutes.`,
        },
        agree: {
          title: 'Permission for the plan',
          text: `{{plan}}

Approve to let the agent carry it out; it gets your comment with the plan. Reject if something should be different, and run the workflow again with a more exact description.`,
        },
        build: {
          title: 'Work',
          text: `The user agreed to this plan:

{{plan}}

Carry it out step by step and stay within its scope. Add tests for new behaviour. If something in the plan turns out to be wrong, deviate as little as needed and note it. If the goal would have to change or data would have to be deleted, stop before that. Do not commit.

In the answer finished give yes when the whole plan is carried out, or no when you stop. In report write what is done, with the files, and every deviation from the plan with its reason. When you stop, begin with what stopped you and propose how to go on.`,
        },
        halted: { title: 'Did the agent stop' },
        decide: {
          title: 'Decision how to go on',
          text: `The agent stopped in the middle of the plan:

{{report}}

Approve to let it do what it proposes; in the comment you can decide otherwise. Reject to end. What it has done already stays in the files.`,
        },
        go_on: {
          title: 'Rest of the work',
          text: `The work on the plan stopped, and the user agreed to what this report proposes:

{{report}}

Finish the plan within that:

{{plan}}

If something else is needed that nobody agreed to, leave it out and note it. Do not commit.

In the answer report give the state of the whole work: what is done, with the files, every deviation from the plan with its reason, and what was left out.`,
        },
        check: {
          title: 'Check',
          text: `Check the finished changes as if somebody else had made them. This was the plan:

{{plan}}

The report of the work:

{{report}}

Read the whole diff and compare it with the plan. Run the tests and the type check if the project has them. Fix what does not work or differs from the plan without a reason, and check again. Do not do what the report leaves for the user to decide. Remove what is left over from the work. Do not commit.

In the answer result write whether the plan is carried out, what you ran with what result, and what is left for the user. In tests_passed give the result of the tests, if there were any.`,
        },
      },
      de: {
        plan: {
          title: 'Plan',
          text: `Bereite einen Plan für diese Aufgabe vor. Ändere noch keine Dateien.

Aufgabe: {{task}}

Lies den Code, um den es geht, und die Regeln des Projekts. In der Antwort plan stehen: das Ziel in einem Satz, die Schritte in ihrer Reihenfolge mit den Dateien, die sie ändern, wie das Ergebnis geprüft wird, die Risiken, deine Annahmen und was nicht dazugehört. Schreibe so, dass man es in zwei Minuten beurteilen kann.`,
        },
        agree: {
          title: 'Zustimmung zum Plan',
          text: `{{plan}}

Gib es frei, damit der Agent das ausführt; deinen Kommentar bekommt er mit dem Plan. Lehne ab, wenn etwas anders sein soll, und starte den Workflow mit einer genaueren Beschreibung noch einmal.`,
        },
        build: {
          title: 'Umsetzung',
          text: `Der Benutzer hat diesem Plan zugestimmt:

{{plan}}

Setze ihn Schritt für Schritt um und bleibe in seinem Rahmen. Füge Tests für neues Verhalten hinzu. Stellt sich etwas im Plan als falsch heraus, weiche nur so weit ab wie nötig und halte es fest. Müsste sich das Ziel ändern oder müssten Daten gelöscht werden, höre davor auf. Mache keinen Commit.

In der Antwort finished steht yes, wenn der ganze Plan umgesetzt ist, oder no, wenn du aufhörst. In report steht, was erledigt ist, mit den Dateien, und jede Abweichung vom Plan mit ihrem Grund. Wenn du aufhörst, beginne mit dem, was dich aufgehalten hat, und schlage vor, wie es weitergeht.`,
        },
        halted: { title: 'Hat der Agent aufgehört' },
        decide: {
          title: 'Entscheidung, wie es weitergeht',
          text: `Der Agent hat mitten im Plan aufgehört:

{{report}}

Gib es frei, damit er tut, was er vorschlägt; im Kommentar kannst du anders entscheiden. Lehne ab, um zu enden. Was er schon getan hat, bleibt in den Dateien.`,
        },
        go_on: {
          title: 'Rest der Arbeit',
          text: `Die Arbeit am Plan wurde unterbrochen, und der Benutzer hat dem zugestimmt, was dieser Bericht vorschlägt:

{{report}}

Führe den Plan in diesem Rahmen zu Ende:

{{plan}}

Ist noch etwas nötig, dem niemand zugestimmt hat, lass es aus und halte es fest. Mache keinen Commit.

In der Antwort report steht der Stand der ganzen Arbeit: was erledigt ist, mit den Dateien, jede Abweichung vom Plan mit ihrem Grund und was ausgelassen wurde.`,
        },
        check: {
          title: 'Kontrolle',
          text: `Prüfe die fertigen Änderungen so, als hätte sie jemand anderes gemacht. Das war der Plan:

{{plan}}

Der Bericht über die Umsetzung:

{{report}}

Lies den ganzen Diff und vergleiche ihn mit dem Plan. Führe die Tests und die Typprüfung aus, falls das Projekt sie hat. Korrigiere, was nicht funktioniert oder ohne Grund vom Plan abweicht, und prüfe noch einmal. Tu nichts, was der Bericht dem Benutzer zur Entscheidung überlässt. Entferne Reste der Arbeit. Mache keinen Commit.

In der Antwort result steht, ob der Plan umgesetzt ist, was mit welchem Ergebnis gelaufen ist und was für den Benutzer übrig bleibt. In tests_passed gibst du das Ergebnis der Tests an, falls es welche gab.`,
        },
      },
      es: {
        plan: {
          title: 'Plan',
          text: `Prepara un plan para esta tarea. No cambies todavía ningún archivo.

Tarea: {{task}}

Lee el código al que afecta y las reglas del proyecto. En la respuesta plan indica: el objetivo en una frase, los pasos en orden con los archivos que cambian, cómo se comprobará el resultado, los riesgos, lo que supones y lo que queda fuera. Escríbelo de modo que se pueda valorar en dos minutos.`,
        },
        agree: {
          title: 'Permiso para el plan',
          text: `{{plan}}

Aprueba para que el agente lo lleve a cabo; recibirá tu comentario junto con el plan. Rechaza si algo debe ser distinto y ejecuta el flujo de nuevo con una descripción más exacta.`,
        },
        build: {
          title: 'Ejecución',
          text: `El usuario ha aceptado este plan:

{{plan}}

Llévalo a cabo paso a paso y no salgas de su alcance. Añade pruebas para el comportamiento nuevo. Si algo del plan resulta ser incorrecto, desvíate lo mínimo necesario y anótalo. Si hubiera que cambiar el objetivo o borrar datos, detente antes de hacerlo. No hagas commit.

En la respuesta finished indica yes cuando todo el plan esté cumplido, o no cuando te detengas. En report escribe lo que está hecho, con los archivos, y cada desvío del plan con su motivo. Si te detienes, empieza por lo que te ha detenido y propón cómo seguir.`,
        },
        halted: { title: 'Si el agente se ha detenido' },
        decide: {
          title: 'Decisión sobre cómo seguir',
          text: `El agente se ha detenido a mitad del plan:

{{report}}

Aprueba para que haga lo que propone; en el comentario puedes decidir otra cosa. Rechaza para terminar. Lo que ya ha hecho se queda en los archivos.`,
        },
        go_on: {
          title: 'Resto del trabajo',
          text: `El trabajo del plan se detuvo y el usuario ha aceptado lo que propone este informe:

{{report}}

Termina el plan dentro de eso:

{{plan}}

Si hace falta algo más que nadie ha aceptado, déjalo fuera y anótalo. No hagas commit.

En la respuesta report indica el estado de todo el trabajo: lo que está hecho, con los archivos, cada desvío del plan con su motivo y lo que se ha dejado fuera.`,
        },
        check: {
          title: 'Comprobación',
          text: `Comprueba los cambios terminados como si los hubiera hecho otra persona. Este era el plan:

{{plan}}

El informe de la ejecución:

{{report}}

Lee todo el diff y compáralo con el plan. Ejecuta las pruebas y la comprobación de tipos si el proyecto las tiene. Corrige lo que no funcione o se aparte del plan sin motivo, y comprueba otra vez. No hagas lo que el informe deja a la decisión del usuario. Quita los restos del trabajo. No hagas commit.

En la respuesta result escribe si el plan está cumplido, qué has ejecutado y con qué resultado, y qué queda para el usuario. En tests_passed indica el resultado de las pruebas, si las hubo.`,
        },
      },
      fr: {
        plan: {
          title: 'Plan',
          text: `Prépare un plan pour cette tâche. Ne change encore aucun fichier.

Tâche : {{task}}

Lis le code concerné et les règles du projet. Dans la réponse plan, donne : l'objectif en une phrase, les étapes dans l'ordre avec les fichiers qu'elles changent, la façon de vérifier le résultat, les risques, ce que tu supposes et ce qui reste en dehors. Écris-le pour qu'on puisse en juger en deux minutes.`,
        },
        agree: {
          title: 'Accord sur le plan',
          text: `{{plan}}

Approuvez pour que l'agent l'exécute ; il reçoit votre commentaire avec le plan. Rejetez si quelque chose doit être différent, puis relancez le workflow avec une description plus précise.`,
        },
        build: {
          title: 'Réalisation',
          text: `L'utilisateur a accepté ce plan :

{{plan}}

Exécute-le étape par étape sans sortir de son périmètre. Ajoute des tests pour le nouveau comportement. Si quelque chose dans le plan se révèle faux, écarte-t'en le moins possible et note-le. S'il fallait changer l'objectif ou supprimer des données, arrête-toi avant. Ne fais pas de commit.

Dans la réponse finished, donne yes quand tout le plan est réalisé, ou no quand tu t'arrêtes. Dans report, écris ce qui est fait, avec les fichiers, et chaque écart par rapport au plan avec sa raison. Quand tu t'arrêtes, commence par ce qui t'a arrêté et propose une suite.`,
        },
        halted: { title: "L'agent s'est-il arrêté" },
        decide: {
          title: 'Décision pour la suite',
          text: `L'agent s'est arrêté au milieu du plan :

{{report}}

Approuvez pour qu'il fasse ce qu'il propose ; dans le commentaire, vous pouvez en décider autrement. Rejetez pour terminer. Ce qu'il a déjà fait reste dans les fichiers.`,
        },
        go_on: {
          title: 'Reste du travail',
          text: `Le travail sur le plan s'est arrêté, et l'utilisateur a accepté ce que propose ce rapport :

{{report}}

Termine le plan dans ce cadre :

{{plan}}

S'il faut encore autre chose que personne n'a accepté, laisse-le de côté et note-le. Ne fais pas de commit.

Dans la réponse report, donne l'état de tout le travail : ce qui est fait, avec les fichiers, chaque écart par rapport au plan avec sa raison, et ce qui a été laissé de côté.`,
        },
        check: {
          title: 'Vérification',
          text: `Vérifie les changements terminés comme si quelqu'un d'autre les avait faits. Voici le plan :

{{plan}}

Le rapport de la réalisation :

{{report}}

Lis tout le diff et compare-le au plan. Lance les tests et la vérification des types si le projet en a. Corrige ce qui ne marche pas ou s'écarte du plan sans raison, puis vérifie encore. Ne fais pas ce que le rapport laisse à la décision de l'utilisateur. Enlève les restes du travail. Ne fais pas de commit.

Dans la réponse result, écris si le plan est réalisé, ce que tu as lancé et avec quel résultat, et ce qui reste à l'utilisateur. Dans tests_passed, donne le résultat des tests, s'il y en a eu.`,
        },
      },
      pt: {
        plan: {
          title: 'Plano',
          text: `Prepare um plano para esta tarefa. Não altere ainda nenhum ficheiro.

Tarefa: {{task}}

Leia o código em causa e as regras do projeto. Na resposta plan indique: o objetivo numa frase, os passos por ordem com os ficheiros que alteram, como o resultado vai ser verificado, os riscos, o que supõe e o que fica de fora. Escreva de modo a poder ser avaliado em dois minutos.`,
        },
        agree: {
          title: 'Autorização do plano',
          text: `{{plan}}

Aprove para o agente o executar; ele recebe o seu comentário com o plano. Rejeite se algo deve ser diferente e execute o fluxo outra vez com uma descrição mais exata.`,
        },
        build: {
          title: 'Execução',
          text: `O utilizador concordou com este plano:

{{plan}}

Execute-o passo a passo e não saia do seu âmbito. Adicione testes para o comportamento novo. Se algo no plano estiver errado, desvie-se o mínimo necessário e anote-o. Se fosse preciso mudar o objetivo ou apagar dados, pare antes disso. Não faça commit.

Na resposta finished indique yes quando todo o plano estiver cumprido, ou no quando parar. Em report escreva o que está feito, com os ficheiros, e cada desvio do plano com o seu motivo. Se parar, comece pelo que o fez parar e proponha como continuar.`,
        },
        halted: { title: 'O agente parou' },
        decide: {
          title: 'Decisão sobre como continuar',
          text: `O agente parou a meio do plano:

{{report}}

Aprove para ele fazer o que propõe; no comentário pode decidir de outra forma. Rejeite para terminar. O que já fez fica nos ficheiros.`,
        },
        go_on: {
          title: 'Resto do trabalho',
          text: `O trabalho no plano parou e o utilizador concordou com o que este relatório propõe:

{{report}}

Termine o plano dentro disso:

{{plan}}

Se for preciso mais alguma coisa com que ninguém concordou, deixe-a de fora e anote-a. Não faça commit.

Na resposta report indique o estado de todo o trabalho: o que está feito, com os ficheiros, cada desvio do plano com o seu motivo e o que ficou de fora.`,
        },
        check: {
          title: 'Verificação',
          text: `Verifique as alterações terminadas como se outra pessoa as tivesse feito. O plano era este:

{{plan}}

O relatório da execução:

{{report}}

Leia o diff inteiro e compare-o com o plano. Execute os testes e a verificação de tipos, se o projeto os tiver. Corrija o que não funciona ou se afasta do plano sem motivo e verifique outra vez. Não faça o que o relatório deixa para o utilizador decidir. Retire os restos do trabalho. Não faça commit.

Na resposta result escreva se o plano está cumprido, o que executou e com que resultado, e o que fica para o utilizador. Em tests_passed indique o resultado dos testes, se os houve.`,
        },
      },
    },
  },
  'release-notes': {
    inputs: [{ name: 'since', about: 'tag albo commit, od którego zacząć; puste = od ostatniego tagu' }],
    steps: [
      { kind: 'prompt', id: 'collect', outputs: 'changes: int\nfacts: text' },
      { kind: 'condition', id: 'any', expr: 'changes > 0' },
      { kind: 'prompt', id: 'draft', outputs: 'notes: text' },
      { kind: 'approval', id: 'agree' },
      { kind: 'prompt', id: 'save', outputs: 'file: text' },
    ],
    texts: {
      pl: {
        collect: {
          title: 'Zebranie zmian',
          text: `Zbierz z historii git zmiany do notatek wydania. Niczego nie zmieniaj.

Od (tag lub commit, puste = od ostatniego tagu): "{{since}}"
Do: HEAD

Jeśli po słowie Od nic nie ma, zacznij od ostatniego tagu, a gdy nie ma tagów, weź 50 ostatnich commitów. Przy commitach z niejasnym tytułem zajrzyj do zmian. Zostaw to, co zauważy ktoś, kto używa programu; pracę wewnętrzną pomiń.

W odpowiedzi changes podaj liczbę takich zmian. W facts podaj zakres, a potem każdą zmianę w jednym wierszu z jej commitem. Osobno oznacz te, które wymagają działania od użytkownika.`,
        },
        any: { title: 'Czy są zmiany do opisania' },
        draft: {
          title: 'Szkic notatek',
          text: `Napisz notatki wydania z tych faktów:

{{facts}}

Zajrzyj do wcześniejszych notatek w projekcie i trzymaj się ich języka, układu i długości. Pisz dla ludzi, którzy używają programu: co mogą teraz zrobić i co przestało przeszkadzać. Na początku daj to, co wymaga działania. Nie dopisuj niczego, czego nie ma w faktach.

W odpowiedzi notes podaj gotowy tekst.`,
        },
        agree: {
          title: 'Zgoda na notatki',
          text: `{{notes}}

Zatwierdź, aby zapisać ten tekst w projekcie. Odrzuć, aby niczego nie zapisywać; szkic zostaje w wątku agenta i tam możesz poprosić o zmiany.`,
        },
        save: {
          title: 'Zapis',
          text: `Użytkownik zatwierdził te notatki:

{{notes}}

Zapisz je bez zmian tam, gdzie projekt trzyma notatki wydań. Jeśli nie ma takiego miejsca, utwórz plik RELEASE_NOTES.md; jeśli ten już istnieje, dopisz notatki na jego początku. Nie rób commita, nie twórz tagu i niczego nie publikuj.

W odpowiedzi file podaj ścieżkę pliku.`,
        },
      },
      en: {
        collect: {
          title: 'Collecting the changes',
          text: `Collect the changes for the release notes from the git history. Do not change anything.

From (tag or commit, empty = the latest tag): "{{since}}"
To: HEAD

If there is nothing after From, begin at the latest tag, and without tags take the last 50 commits. Where the title of a commit is unclear, look at its changes. Keep what somebody who uses the program will notice and leave out internal work.

In the answer changes give the number of such changes. In facts give the range, then each change in one line with its commit. Mark those that need the user to do something.`,
        },
        any: { title: 'Are there changes to describe' },
        draft: {
          title: 'Draft of the notes',
          text: `Write the release notes from these facts:

{{facts}}

Look at earlier notes in the project and keep to their language, layout and length. Write for the people who use the program: what they can do now and what no longer gets in their way. Begin with what needs action. Add nothing that is not in the facts.

In the answer notes give the finished text.`,
        },
        agree: {
          title: 'Permission for the notes',
          text: `{{notes}}

Approve to save this text in the project. Reject to save nothing; the draft stays in the thread of the agent, where you can ask for changes.`,
        },
        save: {
          title: 'Saving',
          text: `The user approved these notes:

{{notes}}

Save them unchanged where the project keeps its release notes. If there is no such place, create the file RELEASE_NOTES.md; if it exists already, put the notes at its beginning. Do not commit, do not create a tag and do not publish anything.

In the answer file give the path of the file.`,
        },
      },
      de: {
        collect: {
          title: 'Änderungen sammeln',
          text: `Sammle aus dem Git-Verlauf die Änderungen für die Versionshinweise. Ändere nichts.

Von (Tag oder Commit, leer = ab dem letzten Tag): "{{since}}"
Bis: HEAD

Steht nach Von nichts, beginne beim letzten Tag, und ohne Tags nimm die letzten 50 Commits. Ist der Titel eines Commits unklar, sieh dir seine Änderungen an. Behalte, was jemand bemerkt, der das Programm benutzt, und lass interne Arbeit weg.

In der Antwort changes steht die Zahl dieser Änderungen. In facts steht der Bereich und dann jede Änderung in einer Zeile mit ihrem Commit. Markiere die, bei denen der Benutzer etwas tun muss.`,
        },
        any: { title: 'Gibt es Änderungen zu beschreiben' },
        draft: {
          title: 'Entwurf der Hinweise',
          text: `Schreibe die Versionshinweise aus diesen Fakten:

{{facts}}

Sieh dir frühere Hinweise im Projekt an und halte dich an ihre Sprache, ihren Aufbau und ihre Länge. Schreibe für die Menschen, die das Programm benutzen: was sie jetzt tun können und was sie nicht mehr stört. Beginne mit dem, wofür man etwas tun muss. Füge nichts hinzu, was nicht in den Fakten steht.

In der Antwort notes steht der fertige Text.`,
        },
        agree: {
          title: 'Zustimmung zu den Hinweisen',
          text: `{{notes}}

Gib es frei, um diesen Text im Projekt zu speichern. Lehne ab, um nichts zu speichern; der Entwurf bleibt im Thread des Agenten, dort kannst du um Änderungen bitten.`,
        },
        save: {
          title: 'Speichern',
          text: `Der Benutzer hat diese Hinweise freigegeben:

{{notes}}

Speichere sie unverändert dort, wo das Projekt seine Versionshinweise aufbewahrt. Gibt es keinen solchen Ort, lege die Datei RELEASE_NOTES.md an; gibt es sie schon, setze die Hinweise an ihren Anfang. Mache keinen Commit, lege keinen Tag an und veröffentliche nichts.

In der Antwort file steht der Pfad der Datei.`,
        },
      },
      es: {
        collect: {
          title: 'Reunir los cambios',
          text: `Reúne del historial de git los cambios para las notas de la versión. No cambies nada.

Desde (etiqueta o commit, vacío = la última etiqueta): "{{since}}"
Hasta: HEAD

Si no hay nada después de Desde, empieza en la última etiqueta, y si no hay etiquetas toma los últimos 50 commits. Si el título de un commit no está claro, mira sus cambios. Conserva lo que notará quien usa el programa y deja fuera el trabajo interno.

En la respuesta changes indica el número de esos cambios. En facts indica el rango y después cada cambio en una línea con su commit. Marca los que exigen que el usuario haga algo.`,
        },
        any: { title: 'Si hay cambios que describir' },
        draft: {
          title: 'Borrador de las notas',
          text: `Escribe las notas de la versión a partir de estos hechos:

{{facts}}

Mira las notas anteriores del proyecto y sigue su idioma, su estructura y su extensión. Escribe para quienes usan el programa: qué pueden hacer ahora y qué ha dejado de molestarles. Empieza por lo que exige una acción. No añadas nada que no esté en los hechos.

En la respuesta notes indica el texto terminado.`,
        },
        agree: {
          title: 'Permiso para las notas',
          text: `{{notes}}

Aprueba para guardar este texto en el proyecto. Rechaza para no guardar nada; el borrador se queda en el hilo del agente, donde puedes pedir cambios.`,
        },
        save: {
          title: 'Guardar',
          text: `El usuario ha aprobado estas notas:

{{notes}}

Guárdalas sin cambios donde el proyecto tiene sus notas de versión. Si no hay un lugar así, crea el archivo RELEASE_NOTES.md; si ya existe, pon las notas al principio. No hagas commit, no crees una etiqueta y no publiques nada.

En la respuesta file indica la ruta del archivo.`,
        },
      },
      fr: {
        collect: {
          title: 'Collecte des changements',
          text: `Rassemble dans l'historique git les changements pour les notes de version. Ne change rien.

De (tag ou commit, vide = le dernier tag) : "{{since}}"
À : HEAD

S'il n'y a rien après De, commence au dernier tag, et sans tag prends les 50 derniers commits. Si le titre d'un commit n'est pas clair, regarde ses changements. Garde ce que remarquera quelqu'un qui utilise le programme et laisse de côté le travail interne.

Dans la réponse changes, donne le nombre de ces changements. Dans facts, donne la plage, puis chaque changement sur une ligne avec son commit. Signale ceux qui demandent une action de l'utilisateur.`,
        },
        any: { title: 'Y a-t-il des changements à décrire' },
        draft: {
          title: 'Brouillon des notes',
          text: `Écris les notes de version à partir de ces faits :

{{facts}}

Regarde les notes précédentes du projet et garde leur langue, leur structure et leur longueur. Écris pour les personnes qui utilisent le programme : ce qu'elles peuvent faire maintenant et ce qui ne les gêne plus. Commence par ce qui demande une action. N'ajoute rien qui ne soit pas dans les faits.

Dans la réponse notes, donne le texte terminé.`,
        },
        agree: {
          title: 'Accord sur les notes',
          text: `{{notes}}

Approuvez pour enregistrer ce texte dans le projet. Rejetez pour ne rien enregistrer ; le brouillon reste dans le fil de l'agent, où vous pouvez demander des changements.`,
        },
        save: {
          title: 'Enregistrement',
          text: `L'utilisateur a approuvé ces notes :

{{notes}}

Enregistre-les telles quelles là où le projet garde ses notes de version. S'il n'y a pas d'endroit prévu, crée le fichier RELEASE_NOTES.md ; s'il existe déjà, place les notes au début. Ne fais pas de commit, ne crée pas de tag et ne publie rien.

Dans la réponse file, donne le chemin du fichier.`,
        },
      },
      pt: {
        collect: {
          title: 'Reunir as alterações',
          text: `Reúna no histórico do git as alterações para as notas da versão. Não altere nada.

De (etiqueta ou commit, vazio = a última etiqueta): "{{since}}"
Até: HEAD

Se não houver nada depois de De, comece na última etiqueta e, se não houver etiquetas, use os últimos 50 commits. Se o título de um commit não for claro, veja as suas alterações. Mantenha o que será notado por quem usa o programa e deixe de fora o trabalho interno.

Na resposta changes indique o número dessas alterações. Em facts indique o intervalo e depois cada alteração numa linha com o seu commit. Assinale as que exigem uma ação do utilizador.`,
        },
        any: { title: 'Há alterações para descrever' },
        draft: {
          title: 'Rascunho das notas',
          text: `Escreva as notas da versão a partir destes factos:

{{facts}}

Veja as notas anteriores do projeto e siga a sua língua, estrutura e extensão. Escreva para quem usa o programa: o que pode fazer agora e o que deixou de incomodar. Comece pelo que exige uma ação. Não acrescente nada que não esteja nos factos.

Na resposta notes indique o texto terminado.`,
        },
        agree: {
          title: 'Autorização das notas',
          text: `{{notes}}

Aprove para guardar este texto no projeto. Rejeite para não guardar nada; o rascunho fica no tópico do agente, onde pode pedir alterações.`,
        },
        save: {
          title: 'Guardar',
          text: `O utilizador aprovou estas notas:

{{notes}}

Guarde-as sem alterações onde o projeto tem as suas notas de versão. Se não houver um lugar assim, crie o ficheiro RELEASE_NOTES.md; se já existir, ponha as notas no início. Não faça commit, não crie uma etiqueta e não publique nada.

Na resposta file indique o caminho do ficheiro.`,
        },
      },
    },
  },
};
