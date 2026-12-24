/** The prompts of the gallery in every language of the app. They become the user's own text, so they are content, not interface. */
import type { Language } from '../../../../shared/languages';

export type PromptId = 'project-tour' | 'review-changes' | 'find-cause' | 'plan-first' | 'split-commits' | 'handover';

/** `{{name}}` is a variable of the library: unimux asks for it when the prompt is sent. */
export const PROMPT_TEXTS: Readonly<Record<PromptId, Readonly<Record<Language, string>>>> = {
  'project-tour': {
    pl: `Poznaj ten projekt i przygotuj mnie do pracy w nim. Niczego nie zmieniaj.

Przeczytaj README, instrukcje dla agentów, pliki konfiguracji i główne moduły. Potem napisz:
1. Co robi ten program i dla kogo, w dwóch zdaniach.
2. Z jakich części się składa i jak przechodzą przez nie dane.
3. Jak go uruchomić, przetestować i zbudować: dokładne polecenia z plików projektu. Oznacz te, których nie udało się sprawdzić.
4. Jakich zasad trzymają się autorzy.
5. Trzy miejsca, w których najłatwiej coś zepsuć, i dlaczego.

Przy każdym wniosku podaj plik. To, czego nie da się ustalić z kodu, wypisz jako pytania do mnie.`,
    en: `Get to know this project and prepare me to work on it. Do not change anything.

Read the README, the instructions for agents, the configuration files and the main modules. Then write:
1. What this program does and for whom, in two sentences.
2. Which parts it has and how data moves through them.
3. How to run, test and build it: the exact commands from the files of the project. Mark those you could not check.
4. Which rules the authors follow.
5. Three places where it is easiest to break something, and why.

Name the file behind each statement. List what the code cannot tell you as questions for me.`,
    de: `Lerne dieses Projekt kennen und bereite mich auf die Arbeit daran vor. Ändere nichts.

Lies die README, die Anweisungen für Agenten, die Konfigurationsdateien und die wichtigsten Module. Schreibe dann:
1. Was dieses Programm tut und für wen, in zwei Sätzen.
2. Aus welchen Teilen es besteht und wie die Daten hindurchlaufen.
3. Wie man es startet, testet und baut: die genauen Befehle aus den Dateien des Projekts. Markiere, was du nicht prüfen konntest.
4. An welche Regeln sich die Autoren halten.
5. Drei Stellen, an denen man am leichtesten etwas kaputt macht, und warum.

Nenne zu jeder Aussage die Datei. Was der Code nicht verrät, schreibst du als Fragen an mich auf.`,
    es: `Conoce este proyecto y prepárame para trabajar en él. No cambies nada.

Lee el README, las instrucciones para agentes, los archivos de configuración y los módulos principales. Después escribe:
1. Qué hace este programa y para quién, en dos frases.
2. De qué partes se compone y cómo pasan los datos por ellas.
3. Cómo ejecutarlo, probarlo y compilarlo: los comandos exactos de los archivos del proyecto. Marca los que no hayas podido comprobar.
4. Qué reglas siguen los autores.
5. Tres lugares en los que es más fácil romper algo, y por qué.

Indica el archivo que respalda cada afirmación. Lo que el código no permita saber, escríbelo como preguntas para mí.`,
    fr: `Découvre ce projet et prépare-moi à y travailler. Ne change rien.

Lis le README, les instructions pour les agents, les fichiers de configuration et les modules principaux. Écris ensuite :
1. Ce que fait ce programme et pour qui, en deux phrases.
2. De quelles parties il se compose et comment les données y circulent.
3. Comment le lancer, le tester et le compiler : les commandes exactes des fichiers du projet. Signale celles que tu n'as pas pu vérifier.
4. Quelles règles suivent les auteurs.
5. Trois endroits où il est le plus facile de casser quelque chose, et pourquoi.

Indique le fichier qui appuie chaque affirmation. Ce que le code ne permet pas de savoir, écris-le sous forme de questions pour moi.`,
    pt: `Conheça este projeto e prepare-me para trabalhar nele. Não altere nada.

Leia o README, as instruções para agentes, os ficheiros de configuração e os módulos principais. Depois escreva:
1. O que este programa faz e para quem, em duas frases.
2. De que partes é composto e como os dados passam por elas.
3. Como o executar, testar e compilar: os comandos exatos dos ficheiros do projeto. Assinale os que não conseguiu verificar.
4. Que regras os autores seguem.
5. Três lugares onde é mais fácil estragar algo, e porquê.

Indique o ficheiro que sustenta cada afirmação. O que o código não permite saber, escreva como perguntas para mim.`,
  },
  'review-changes': {
    pl: `Sprawdź zmiany w tym projekcie, których nie ma jeszcze w commicie, także nowe pliki. Niczego nie poprawiaj.

Szukaj błędów, które naprawdę mogą wystąpić: zły wynik, utrata danych, nieobsłużony błąd, pominięte miejsce, które też trzeba było zmienić, brak testu dla nowego zachowania. Styl i formatowanie pomiń. Zanim coś zgłosisz, sprawdź w kodzie, czy nie jest już zabezpieczone.

Dla każdego problemu podaj plik i wiersz, przykład, kiedy wystąpi, i najmniejszą poprawkę. Zacznij od najpoważniejszych. Na końcu napisz jednym zdaniem, czy można robić commit, i wymień to, czego nie udało się sprawdzić.`,
    en: `Check the changes in this project that are not committed yet, new files included. Do not fix anything.

Look for mistakes that can really happen: a wrong result, lost data, an error nobody handles, a place that needed the same change and was missed, new behaviour without a test. Leave out style and formatting. Before you report something, check in the code that it is not covered already.

For each problem give the file and line, an example of when it happens and the smallest fix. Start with the most serious ones. End with one sentence that says whether this can be committed, and name what you could not check.`,
    de: `Prüfe die Änderungen in diesem Projekt, die noch nicht im Commit sind, auch neue Dateien. Korrigiere nichts.

Suche nach Fehlern, die wirklich auftreten können: ein falsches Ergebnis, verlorene Daten, ein Fehler, den niemand behandelt, eine übersehene Stelle, die dieselbe Änderung gebraucht hätte, neues Verhalten ohne Test. Stil und Formatierung lässt du weg. Bevor du etwas meldest, prüfe im Code, ob es nicht schon abgesichert ist.

Nenne zu jedem Problem Datei und Zeile, ein Beispiel, wann es auftritt, und die kleinste Korrektur. Beginne mit den schwersten. Schreibe am Ende in einem Satz, ob man committen kann, und nenne, was du nicht prüfen konntest.`,
    es: `Revisa los cambios de este proyecto que aún no están en un commit, incluidos los archivos nuevos. No corrijas nada.

Busca errores que puedan ocurrir de verdad: un resultado incorrecto, datos perdidos, un error que nadie trata, un lugar olvidado que necesitaba el mismo cambio, un comportamiento nuevo sin prueba. Deja fuera el estilo y el formato. Antes de avisar de algo, comprueba en el código que no esté ya cubierto.

Para cada problema indica el archivo y la línea, un ejemplo de cuándo ocurre y la corrección más pequeña. Empieza por los más graves. Termina con una frase que diga si se puede hacer el commit, y nombra lo que no hayas podido comprobar.`,
    fr: `Vérifie les changements de ce projet qui ne sont pas encore dans un commit, nouveaux fichiers compris. Ne corrige rien.

Cherche les erreurs qui peuvent vraiment se produire : un résultat faux, des données perdues, une erreur que personne ne traite, un endroit oublié qui avait besoin du même changement, un nouveau comportement sans test. Laisse de côté le style et la mise en forme. Avant de signaler quelque chose, vérifie dans le code que ce n'est pas déjà couvert.

Pour chaque problème, donne le fichier et la ligne, un exemple de situation où il se produit et la plus petite correction. Commence par les plus graves. Termine par une phrase qui dit si l'on peut faire le commit, et cite ce que tu n'as pas pu vérifier.`,
    pt: `Verifique as alterações deste projeto que ainda não estão num commit, incluindo ficheiros novos. Não corrija nada.

Procure erros que possam mesmo acontecer: um resultado errado, dados perdidos, um erro que ninguém trata, um lugar esquecido que precisava da mesma alteração, um comportamento novo sem teste. Deixe de fora o estilo e a formatação. Antes de comunicar algo, confirme no código que ainda não está protegido.

Para cada problema indique o ficheiro e a linha, um exemplo de quando acontece e a correção mais pequena. Comece pelos mais graves. Termine com uma frase que diga se já se pode fazer o commit, e indique o que não conseguiu verificar.`,
  },
  'find-cause': {
    pl: `Znajdź przyczynę tego błędu:

{{błąd}}

Najpierw go odtwórz, najlepiej testem, który nie przechodzi. Jeśli się nie da, powiedz to wprost i zbierz dowody z logów, kodu i historii zmian. Idź od miejsca, w którym widać zły wynik, do miejsca, w którym powstaje.

Opisz przyczynę w dwóch lub trzech zdaniach i podaj dowód. Oddziel to, co wiesz, od tego, co zakładasz. Potem zaproponuj najmniejszą poprawkę i sprawdź, czy ten sam błąd nie występuje w innych miejscach. Zapytaj mnie, zanim zmienisz kod.`,
    en: `Find the cause of this bug:

{{bug}}

Reproduce it first, best with a test that fails. If that is not possible, say so and collect evidence from the logs, the code and the history. Go from the place where the wrong result shows to the place where it is made.

Describe the cause in two or three sentences and give the proof. Keep what you know apart from what you assume. Then propose the smallest fix and check whether the same mistake exists elsewhere. Ask me before you change the code.`,
    de: `Finde die Ursache dieses Fehlers:

{{Fehler}}

Stelle ihn zuerst nach, am besten mit einem Test, der fehlschlägt. Wenn das nicht geht, sage es offen und sammle Belege aus den Logs, dem Code und dem Verlauf. Gehe von der Stelle, an der das falsche Ergebnis zu sehen ist, zu der Stelle, an der es entsteht.

Beschreibe die Ursache in zwei oder drei Sätzen und gib den Beleg an. Trenne, was du weißt, von dem, was du annimmst. Schlage dann die kleinste Korrektur vor und prüfe, ob derselbe Fehler auch an anderen Stellen steckt. Frage mich, bevor du den Code änderst.`,
    es: `Encuentra la causa de este error:

{{error}}

Primero reprodúcelo, mejor con una prueba que falle. Si no es posible, dilo claramente y reúne pruebas de los registros, el código y el historial. Ve desde el lugar donde se ve el resultado incorrecto hasta el lugar donde se produce.

Describe la causa en dos o tres frases y da la prueba. Separa lo que sabes de lo que supones. Después propón la corrección más pequeña y comprueba si el mismo error está en otros lugares. Pregúntame antes de cambiar el código.`,
    fr: `Trouve la cause de ce bug :

{{bug}}

Reproduis-le d'abord, de préférence avec un test qui échoue. Si ce n'est pas possible, dis-le clairement et rassemble des preuves dans les journaux, le code et l'historique. Pars de l'endroit où l'on voit le mauvais résultat et remonte jusqu'à celui où il naît.

Décris la cause en deux ou trois phrases et donne la preuve. Sépare ce que tu sais de ce que tu supposes. Propose ensuite la plus petite correction et vérifie si la même erreur existe ailleurs. Demande-moi avant de changer le code.`,
    pt: `Encontre a causa deste erro:

{{erro}}

Primeiro reproduza-o, de preferência com um teste que falhe. Se não for possível, diga-o claramente e reúna provas nos registos, no código e no histórico. Vá do lugar onde se vê o resultado errado até ao lugar onde ele nasce.

Descreva a causa em duas ou três frases e dê a prova. Separe o que sabe do que supõe. Depois proponha a correção mais pequena e verifique se o mesmo erro existe noutros lugares. Pergunte-me antes de alterar o código.`,
  },
  'plan-first': {
    pl: `Przygotuj plan tego zadania. Nie zmieniaj jeszcze żadnych plików.

{{zadanie}}

Najpierw przeczytaj kod, którego to dotyczy, i zasady projektu. Potem napisz:
1. Cel jednym zdaniem, tak jak go rozumiesz.
2. Kroki w kolejności, każdy z plikami, które zmieni.
3. Jak sprawdzisz, że działa, łącznie z testami.
4. Ryzyka: zapisane dane, publiczne interfejsy, inne miejsca, które z tego korzystają.
5. Co świadomie zostaje poza zakresem.
6. Pytania, na które tylko ja mogę odpowiedzieć, każde z Twoją propozycją.

Jeśli widzisz prostszą drogę do tego samego celu, zacznij od niej. Poczekaj na moją zgodę, zanim zaczniesz.`,
    en: `Prepare a plan for this task. Do not change any files yet.

{{task}}

First read the code it is about and the rules of the project. Then write:
1. The goal in one sentence, the way you understand it.
2. The steps in order, each with the files it will change.
3. How you will check that it works, tests included.
4. The risks: stored data, public interfaces, other places that use this.
5. What stays out of scope on purpose.
6. The questions only I can answer, each with your proposal.

If you see a simpler way to the same goal, start with it. Wait for my yes before you begin.`,
    de: `Bereite einen Plan für diese Aufgabe vor. Ändere noch keine Dateien.

{{Aufgabe}}

Lies zuerst den Code, um den es geht, und die Regeln des Projekts. Schreibe dann:
1. Das Ziel in einem Satz, so wie du es verstehst.
2. Die Schritte in ihrer Reihenfolge, jeweils mit den Dateien, die sich ändern.
3. Wie du prüfst, dass es funktioniert, auch mit Tests.
4. Die Risiken: gespeicherte Daten, öffentliche Schnittstellen, andere Stellen, die das nutzen.
5. Was bewusst nicht dazugehört.
6. Die Fragen, die nur ich beantworten kann, jeweils mit deinem Vorschlag.

Wenn du einen einfacheren Weg zum selben Ziel siehst, beginne damit. Warte auf mein Ja, bevor du anfängst.`,
    es: `Prepara un plan para esta tarea. No cambies todavía ningún archivo.

{{tarea}}

Primero lee el código al que afecta y las reglas del proyecto. Después escribe:
1. El objetivo en una frase, tal como lo entiendes.
2. Los pasos en orden, cada uno con los archivos que cambiará.
3. Cómo comprobarás que funciona, pruebas incluidas.
4. Los riesgos: datos guardados, interfaces públicas, otros lugares que usan esto.
5. Lo que queda fuera a propósito.
6. Las preguntas que solo yo puedo responder, cada una con tu propuesta.

Si ves un camino más sencillo hacia el mismo objetivo, empieza por él. Espera mi aprobación antes de empezar.`,
    fr: `Prépare un plan pour cette tâche. Ne change encore aucun fichier.

{{tâche}}

Lis d'abord le code concerné et les règles du projet. Écris ensuite :
1. L'objectif en une phrase, tel que tu le comprends.
2. Les étapes dans l'ordre, chacune avec les fichiers qu'elle changera.
3. Comment tu vérifieras que cela fonctionne, tests compris.
4. Les risques : données enregistrées, interfaces publiques, autres endroits qui s'en servent.
5. Ce qui reste volontairement en dehors.
6. Les questions auxquelles moi seul peux répondre, chacune avec ta proposition.

Si tu vois un chemin plus simple vers le même but, commence par lui. Attends mon accord avant de commencer.`,
    pt: `Prepare um plano para esta tarefa. Não altere ainda nenhum ficheiro.

{{tarefa}}

Primeiro leia o código em causa e as regras do projeto. Depois escreva:
1. O objetivo numa frase, tal como o entende.
2. Os passos por ordem, cada um com os ficheiros que vai alterar.
3. Como vai verificar que funciona, incluindo testes.
4. Os riscos: dados guardados, interfaces públicas, outros lugares que usam isto.
5. O que fica de fora de propósito.
6. As perguntas a que só eu posso responder, cada uma com a sua proposta.

Se vir um caminho mais simples para o mesmo objetivo, comece por ele. Espere pela minha aprovação antes de começar.`,
  },
  'split-commits': {
    pl: `Podziel zmiany w tym projekcie, których nie ma jeszcze w commicie, na sensowne commity.

Przeczytaj cały diff, nowe pliki i ostatnie wiadomości commitów, żeby przejąć ich styl. Jeden commit to jeden powód: przeniesienia, formatowanie, poprawka i nowa funkcja osobno. Każdy powinien działać sam.

Najpierw pokaż mi propozycję: kolejność, pliki w każdym commicie i jego wiadomość. Wypisz też to, co nie powinno trafić do repozytorium (logi, ustawienia lokalne, klucze), i zmiany, których pochodzenia nie znasz. Zrób commity dopiero po mojej zgodzie. Niczego nie wypychaj.`,
    en: `Split the changes in this project that are not committed yet into sensible commits.

Read the whole diff, the new files and the latest commit messages, so you can match their style. One commit has one reason: moves, formatting, a fix and a new feature go apart. Each one should work on its own.

Show me the proposal first: the order, the files in each commit and its message. Also list what should not go into the repository (logs, local settings, keys) and changes whose origin you do not know. Commit only after I agree. Do not push anything.`,
    de: `Teile die Änderungen in diesem Projekt, die noch nicht im Commit sind, in sinnvolle Commits auf.

Lies den ganzen Diff, die neuen Dateien und die letzten Commit-Nachrichten, damit du ihren Stil übernimmst. Ein Commit hat einen Grund: Verschiebungen, Formatierung, eine Korrektur und eine neue Funktion kommen getrennt. Jeder sollte für sich funktionieren.

Zeige mir zuerst den Vorschlag: die Reihenfolge, die Dateien in jedem Commit und seine Nachricht. Nenne auch, was nicht ins Repository gehört (Logs, lokale Einstellungen, Schlüssel), und Änderungen, deren Herkunft du nicht kennst. Committe erst, wenn ich zustimme. Pushe nichts.`,
    es: `Divide en commits con sentido los cambios de este proyecto que aún no están en un commit.

Lee todo el diff, los archivos nuevos y los últimos mensajes de commit para seguir su estilo. Un commit tiene un motivo: los traslados, el formato, una corrección y una función nueva van por separado. Cada uno debería funcionar por sí solo.

Muéstrame primero la propuesta: el orden, los archivos de cada commit y su mensaje. Indica también lo que no debería ir al repositorio (registros, ajustes locales, claves) y los cambios cuyo origen no conozcas. Haz los commits solo cuando yo esté de acuerdo. No hagas push de nada.`,
    fr: `Répartis en commits cohérents les changements de ce projet qui ne sont pas encore dans un commit.

Lis tout le diff, les nouveaux fichiers et les derniers messages de commit pour suivre leur style. Un commit a une seule raison : les déplacements, la mise en forme, une correction et une nouvelle fonction vont séparément. Chacun devrait fonctionner seul.

Montre-moi d'abord la proposition : l'ordre, les fichiers de chaque commit et son message. Indique aussi ce qui ne devrait pas aller dans le dépôt (journaux, réglages locaux, clés) et les changements dont tu ne connais pas l'origine. Ne fais les commits qu'après mon accord. Ne pousse rien.`,
    pt: `Divida em commits com sentido as alterações deste projeto que ainda não estão num commit.

Leia o diff inteiro, os ficheiros novos e as últimas mensagens de commit para seguir o seu estilo. Um commit tem um motivo: mudanças de lugar, formatação, uma correção e uma função nova vão em separado. Cada um deve funcionar sozinho.

Mostre-me primeiro a proposta: a ordem, os ficheiros de cada commit e a sua mensagem. Indique também o que não deve ir para o repositório (registos, definições locais, chaves) e as alterações cuja origem não conhece. Faça os commits só depois de eu concordar. Não faça push de nada.`,
  },
  handover: {
    pl: `Napisz notatkę dla osoby albo agenta, który przejmie tę pracę i nie widział tej rozmowy.

Uwzględnij:
1. Cel i to, po czym poznać, że jest osiągnięty.
2. Co jest zrobione, z plikami, i co z tego jest sprawdzone (jakim poleceniem lub testem, z jakim wynikiem).
3. Co jest zaczęte i w jakim stanie.
4. Decyzje i ich powody, także drogi, które się nie sprawdziły.
5. Pułapki, na które trzeba uważać.
6. Następny krok, tak dokładnie, żeby można było zacząć od razu.

Sprawdź stan w plikach i w git, nie pisz z pamięci. Nie pisz, że coś działa, jeśli nie zostało to sprawdzone. Pomiń hasła i klucze. Zmieść się na jednej stronie.`,
    en: `Write a note for the person or agent who takes over this work and has not seen this conversation.

Include:
1. The goal and how to tell that it is reached.
2. What is done, with the files, and what of it is checked (with which command or test, with what result).
3. What is started and in what state it is.
4. The decisions and their reasons, also the ways that did not work.
5. The traps to watch out for.
6. The next step, exact enough to begin right away.

Check the state in the files and in git, do not write from memory. Do not say that something works if it was not checked. Leave out passwords and keys. Keep it to one page.`,
    de: `Schreibe eine Notiz für die Person oder den Agenten, der diese Arbeit übernimmt und dieses Gespräch nicht gesehen hat.

Sie enthält:
1. Das Ziel und woran man erkennt, dass es erreicht ist.
2. Was fertig ist, mit den Dateien, und was davon geprüft ist (mit welchem Befehl oder Test, mit welchem Ergebnis).
3. Was angefangen ist und in welchem Zustand.
4. Die Entscheidungen und ihre Gründe, auch die Wege, die nicht funktioniert haben.
5. Die Fallen, auf die man achten muss.
6. Den nächsten Schritt, so genau, dass man sofort anfangen kann.

Prüfe den Stand in den Dateien und in Git, schreibe nicht aus dem Gedächtnis. Behaupte nicht, dass etwas funktioniert, wenn es nicht geprüft wurde. Lass Passwörter und Schlüssel weg. Bleib bei einer Seite.`,
    es: `Escribe una nota para la persona o el agente que continúe este trabajo y no haya visto esta conversación.

Incluye:
1. El objetivo y cómo saber que se ha alcanzado.
2. Lo que está hecho, con los archivos, y qué parte está comprobada (con qué comando o prueba y con qué resultado).
3. Lo que está empezado y en qué estado.
4. Las decisiones y sus motivos, también los caminos que no funcionaron.
5. Las trampas que hay que vigilar.
6. El siguiente paso, tan exacto que se pueda empezar enseguida.

Comprueba el estado en los archivos y en git, no escribas de memoria. No digas que algo funciona si no se ha comprobado. Deja fuera contraseñas y claves. Que quepa en una página.`,
    fr: `Écris une note pour la personne ou l'agent qui reprendra ce travail et n'a pas vu cette conversation.

Elle contient :
1. L'objectif et comment savoir qu'il est atteint.
2. Ce qui est fait, avec les fichiers, et ce qui en est vérifié (avec quelle commande ou quel test, avec quel résultat).
3. Ce qui est commencé et dans quel état.
4. Les décisions et leurs raisons, y compris les pistes qui n'ont pas marché.
5. Les pièges à surveiller.
6. L'étape suivante, assez précise pour commencer tout de suite.

Vérifie l'état dans les fichiers et dans git, n'écris pas de mémoire. Ne dis pas que quelque chose fonctionne si cela n'a pas été vérifié. Laisse de côté les mots de passe et les clés. Tiens-toi à une page.`,
    pt: `Escreva uma nota para a pessoa ou o agente que vai continuar este trabalho e não viu esta conversa.

Inclua:
1. O objetivo e como saber que foi alcançado.
2. O que está feito, com os ficheiros, e o que disso está verificado (com que comando ou teste, com que resultado).
3. O que está começado e em que estado.
4. As decisões e os seus motivos, também os caminhos que não resultaram.
5. As armadilhas a que é preciso ter atenção.
6. O próximo passo, tão exato que se possa começar logo.

Verifique o estado nos ficheiros e no git, não escreva de memória. Não diga que algo funciona se não foi verificado. Deixe de fora palavras-passe e chaves. Limite-se a uma página.`,
  },
};
