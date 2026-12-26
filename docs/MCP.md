# Agenci i lokalny MCP

Każda komórka Claude Code i Codex łączy się z lokalnym serwerem MCP unimux i dostaje **narzędzia unimux** (projekty, gridy, SSH, bazy danych, git, pliki, Biblioteka, użycie i inne), dopóki włączony jest przełącznik **Ustawienia > Agenci > Narzędzia unimux dla agentów** (domyślnie włączony, zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)). Praca zespołowa (zadania, wiadomości, delegowanie) jest opcjonalna i zależy od roli komórki. Nowy grid domyślnie ma **Bez roli**: agenci zachowują oryginalne prompty startowe i nie dostają instrukcji delegowania. Istniejące gridy nie dostają automatycznie ról. Od 1.3.0 narzędzia unimux dostają też wątki [trybu Agent](#tryb-agent), także te u innych dostawców.

## Włączenie

W oknie „Nowy grid” wybierz rolę dla wybranych komórek:

- **Bez roli** - zwykły agent, bez narzędzi zespołu i bez instrukcji delegowania. Przy włączonym przełączniku **Narzędzia unimux dla agentów** ma narzędzia unimux oraz `get_context` i `help`; przy wyłączonym nie łączy się z serwerem unimux.
- **Wykonawca** - własne zadania, raportowanie wyników, wiadomości do agentów projektu i prompty z Biblioteki.
- **Koordynator** - dodatkowo tworzenie gridów, presetów i przydzielanie zadań innym agentom.

Można mieszać wszystkie warianty w jednym gridzie. Role zapisują się w presetach. PowerShell i inne zwykłe powłoki oraz komórki SSH nie korzystają z MCP.

Claude Code i Codex otrzymują konfigurację lokalnego serwera przy uruchamianiu komórki z rolą, a przy włączonym przełączniku także komórki bez roli. Rolę można później zmienić w panelu **AI → Agenci** albo menu komórki. Aplikacja proponuje zastosowanie roli i restart w jednym kroku, ze wznowieniem zapisanej sesji. Jeśli sesja nie jest jeszcze znana, informuje o rozpoczęciu nowej rozmowy. Można też odłożyć restart. Wybranie „Bez roli” odbiera narzędzia zespołu; przy wyłączonym przełączniku odbiera cały dostęp, a restart usuwa konfigurację z klienta.

Panel rozróżnia wymagany restart, skonfigurowane MCP oczekujące na agenta i faktyczne połączenie. Sam działający serwer nie oznacza, że agent już załadował narzędzia: „MCP działa” pojawia się dopiero, gdy klient agenta pobrał listę narzędzi albo wywołał narzędzie, i znika po 10 minutach bez takiego żądania. Gdy serwer MCP nie wystartował (np. przez oprogramowanie zabezpieczające), aplikacja ponawia start dwa razy, a w panelu jest przycisk **Spróbuj ponownie**.

## Narzędzia unimux dla agentów

Agent uruchomiony w unimux może zarządzać samym unimux tak, jak użytkownik robi to myszką: wygenerować klucz SSH, dodać i skonfigurować host, dopisać klucz na serwerze, połączyć się i otworzyć host w gridzie; dodać połączenia z bazami danych i je otworzyć; zrobić init, clone, commit i push w gicie; tworzyć i otwierać projekty i gridy; pisać notatki i prompty w Bibliotece; sprawdzić użycie i koszt; dodać karty na Pulpicie; uruchomić innych agentów i poczekać na zdarzenie z zewnątrz. Wystarczy poprosić agenta zwykłymi słowami, np. „Wygeneruj klucz SSH, dodaj serwer 10.0.0.5 z użytkownikiem deploy, wgraj na niego klucz i otwórz go w nowym gridzie”.

Każda grupa to jedno narzędzie z polem `action`. `help` z `topic` równym nazwie grupy opisuje pola każdej akcji z przykładem; temat `ssh` zawiera przejście „SSH od zera” (`generateKey`, `addHost`, `installKey`, `test`, `open`). Pozostałe tematy: `workflow`, `tasks`, `grids`, `snippets` i `limits` o pracy zespołu, `charts` o formacie wykresów i `dashboard-scripts` o skryptach odświeżania kart Pulpitu. Wyniki to zwięzły JSON jak w pozostałych narzędziach (identyfikatory, nazwy, `next` przy listach, limit 60 000 znaków).

| Narzędzie | Co agent może zrobić |
| --- | --- |
| `projects` | Lista i szczegóły projektów (`list`, `get`), utworzenie (`create`: `name`, `path`, opcjonalnie kolor, ikona i `createFolder`), zmiana nazwy, koloru, ikony i ścieżki (`update`), usunięcie z unimux (`remove`; pliki zostają na dysku), pokazanie projektu (`open`), foldery projektów (`folderCreate`, `folderRename`, `folderRemove`) i przeniesienie projektu (`move`) |
| `grids` | Lista gridów wszystkich projektów z komórkami, profilami, rolami i hostami SSH (`list`), pokazanie gridu (`open`), przywrócenie zamkniętego gridu z Historii (`restore`). Tworzenie, rozbudowa, zmiana nazwy i zamykanie zostają w `create_grid`, `update_grid` i `close_grid` (zob. niżej) |
| `ssh` | Hosty (`hosts`, `getHost`, `addHost`, `updateHost`, `removeHost`), klucze (`keys` z kluczami publicznymi i odciskami, `generateKey` z typem Ed25519 (domyślnie) albo RSA, `updateKey`, `removeKey`), tożsamości (`identities`, `addIdentity`, `updateIdentity`, `removeIdentity`), znane hosty (`knownHosts`, `forgetKnownHost`). `test` łączy się z hostem, uwierzytelnia i rozłącza. `installKey` dopisuje klucz publiczny do `~/.ssh/authorized_keys` na serwerze, tylko gdy tego klucza jeszcze tam nie ma (brakujący `~/.ssh` powstaje z uprawnieniami 700, plik z 600), i ustawia go jako klucz hosta. `open` otwiera komórkę połączoną z hostem w podanym gridzie albo w nowym gridzie projektu agenta i ją pokazuje |
| `databases` | Lista, szczegóły, dodanie (Postgres, MySQL / MariaDB, SQLite, Redis), zmiana, usunięcie, duplikat i test połączenia (`list`, `get`, `add`, `update`, `remove`, `duplicate`, `test`), karta bazy (`open`), nowy plik SQLite (`createSqlite`). `query` wykonuje zapytanie SQL albo polecenie Redis: tylko do odczytu (według tej samej reguły co połączenie oznaczone jako tylko do odczytu) od razu, w sesji tylko do odczytu także po stronie serwera, z przyciętym wynikiem; każde inne, a także zapytanie PostgreSQL wywołujące funkcję działającą poza odczytem (`setval`, `nextval`, `pg_terminate_backend`, `lo_*` i podobne), po zgodzie użytkownika |
| `git` | `status`, `log`, `diff`, `branches`, `init`, `clone` (opcjonalnie dodaje projekt), `stage`, `unstage`, `commit`, `fetch`, `pull`, `push`, `checkout`, worktree (`worktrees`, `createWorktree`, `removeWorktree`), `githubStatus` i `publish` (nowe repozytorium na GitHubie; wymaga logowania do GitHuba wykonanego przez użytkownika w unimux, agent nie może go rozpocząć). Działa w folderze komórki agenta (jej worktree albo folderze startowym), chyba że agent poda `projectId` lub `path` znanego worktree |
| `notes` | Od 1.3.0 na żadnej liście narzędzi, bo jego pracę wykonuje `library`; nadal można je wywołać. Lista, odczyt, utworzenie (`projectId: "current"` to projekt agenta), zmiana, dopisanie tekstu (`append`), usunięcie i pokazanie w panelu Notatek (`list`, `get`, `create`, `update`, `append`, `remove`, `open`) |
| `snippets` | Od 1.3.0 na żadnej liście narzędzi, gdy przełącznik jest włączony, bo jego pracę wykonuje `library`; nadal można je wywołać. `list`, `get`, `save` i `remove` dla każdego agenta; `apply` (przydziela śledzone zadanie) zostaje dla koordynatora i najpierw pokazuje Ci treść. Agent, który nie jest koordynatorem, nadpisuje snippet albo zapisuje snippet wysyłany automatycznie (`autoSend`) po zgodzie użytkownika |
| `files` | `open` otwiera plik projektu albo lokalny w edytorze jako kartę albo obok gridu (`beside`) |

Nowe w 1.3.0:

| Narzędzie | Akcje | Kiedy unimux Cię pyta |
| --- | --- | --- |
| `usage` | `limits` (okna limitów logowania, z którego korzysta każde CLI, bez adresów e-mail i zapisanych kont), `summary` (`days` 7, 30 albo 90, `by` dostawca, model, projekt, agent albo dzień; koszt w cenach API, tokeny, trafienia w cache), `session` (własna sesja agenta). `scope: "all"` obejmuje wszystkie projekty, tylko dla agenta uruchomionego przez Ciebie | Nigdy, tylko odczyt |
| `library` | Notatki i prompty Biblioteki: `list` (`query`, `kind`, `tag`, `projectId`), `read`, `create`, `update`, `delete`, `send` (wstawia tekst elementu do kolejki komórki agenta albo wątku) | `delete`; `send`, także do samego agenta, z pokazaną treścią; zmiana tekstu promptu przez agenta, który nie jest koordynatorem |
| `threads` | Wcześniejsze wątki trybu Agent z własnego projektu agenta: `search` (do 5 wyników z fragmentami po 400 znaków), `read` (do 8000 znaków naraz, `cursor` czyta dalej). Wyniki narzędzi i rozumowanie są pomijane, a dane logowania maskowane | Nigdy, tylko odczyt |
| `agents` | Definicje agentów: `list`, `read`, `create`, `update`, `delete`; wątki agentów w trybie Agent: `start`, `stop`, `status` (zob. [Agenci uruchamiający agentów](#agenci-uruchamiający-agentów)) | Zawsze, z pokazaną zmianą: `create` z uprawnieniami, serwerami MCP albo innym dostawcą niż własny, `update` instrukcji, pliku, który czyta też Claude Code, albo taki, po którym agent może więcej, oraz `delete` (odrzucane, gdy agent pracuje). Każde inne `create` i zmiana umiejętności, z których agent korzysta, gdy drugi przełącznik jest włączony. `start` w przypadkach opisanych niżej |
| `skills` | Umiejętności (`SKILL.md`) projektu i Twoje własne: `list`, `read`, `create`, `update`, `enable`, `disable`, `delete` | `create`, `update` i `enable` poza projektem agenta (Twoje własne umiejętności, inny projekt), zawsze i z pokazaną treścią; w jego własnym projekcie też, gdy drugi przełącznik jest włączony; `disable`, `delete` |
| `mcpServers` | [Twoje własne serwery MCP](#twoje-własne-serwery-mcp): `list` (nazwy, sposób połączenia i to, czy są włączone; nigdy polecenie, adres ani zmienna), `test`, `enable`, `disable`, `requestAdd` (otwiera wypełniony formularz; sekrety wpisujesz i zapisujesz Ty) | `enable`, `disable`; samo `requestAdd` niczego nie zapisuje, a `test` wyłączonego serwera jest odrzucany |
| `dashboard` | Karty i strony Pulpitu: `list`, `add`, `update`, `move`, `resize`, `remove`, `setRefresh`, `pages` (`op`: `list`, `read`, `create`, `update`, `remove`; Markdown albo HTML; `update` z `replace` zmienia jeden fragment). Agent zmienia tylko to, co sam dodał; wszystkie przebiegi zadania z harmonogramu mają wspólne karty i strony. Format wykresów opisuje [dashboard-charts.md](dashboard-charts.md) | `setRefresh` zawsze: widzisz skrypt razem z plikami kodu obok niego i zezwalasz dokładnie na tę treść, a każda jej zmiana pyta od nowa |
| `waits` | `create` (`name`, `timeoutMinutes`), `list`, `close` (zob. [Oczekiwania](#oczekiwania)) | `create`, tylko gdy oczekiwanie uruchamia przepływ pracy, w którym agent ma pełny dostęp |
| `routines` | Harmonogram projektu agenta: `list`, `create`, `update`, `delete`, `runNow` (zob. [Harmonogram i przepływy pracy](#harmonogram-i-przepływy-pracy)) | `create`, `update` i `delete`, zawsze; `runNow`, gdy wystartowałby agent z pełnym dostępem |
| `workflows` | Przepływy pracy projektu agenta: `list`, `status`, `run`, `create` | `create`, zawsze, z pokazanym każdym krokiem; `run`, zawsze, gdy agent któregoś kroku ma pełny dostęp, z wartościami, które dostanie |
| `chat` | `show` (`paths`, od 1 do 10 plików, `caption`): agent pokazuje obraz albo oddaje plik w swoim czacie (zob. [Obrazy i pliki od agenta](#obrazy-i-pliki-od-agenta)). Tylko w trybie Agent | Gdy plik leży poza projektem albo może zawierać hasła lub klucze |

**Nie każde narzędzie jest na liście.** Definicje narzędzi kosztują tokeny w każdej rozmowie, więc każdy klient dostaje własną listę, a resztę znajduje przez `unimux_more`: `search` (`query`) szuka narzędzi, `describe` (`name`) pokazuje akcje i pola jednego z nich, a `call` (`name`, `arguments`) uruchamia je z tymi samymi pytaniami, limitami i wpisami w Aktywności co wywołanie bezpośrednie.

| Klient | Na liście | Przez `unimux_more` |
| --- | --- | --- |
| Claude Code | `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library` | `threads`, `skills`, `mcpServers`, `agents`, `dashboard`, `routines`, `workflows`, `waits` |
| Codex i pozostali agenci (ACP) | `projects`, `grids`, `library`, `usage` | cała reszta |

Wątek trybu Agent ma na liście także `chat`; wątek kanału Dyrygenta woła je przez `unimux_more`.

`get_context`, `help` i narzędzia zespołu danej roli są zawsze na liście.

**Zakres.** Narzędzia unimux działają na wszystkich projektach, bo tworzenie i otwieranie projektów jest ich celem. Domyślnym projektem jest projekt komórki agenta (także dla `ssh` `open` bez `gridId`). `threads`, `waits`, `routines` i `workflows` działają tylko w projekcie agenta. Narzędzia zespołu nadal widzą tylko własny projekt. Agent nie może usunąć własnego projektu ani zamknąć własnego gridu.

**Gridy i zespoły.** Przy włączonym przełączniku `create_grid`, `update_grid` i `close_grid` są dostępne dla każdej komórki, z opcjonalnym `projectId`. Komórki w `create_grid` mogą mieć `sshHostId` i `dir` (folder względny wobec katalogu projektu albo bezwzględny, ale wewnątrz projektu; folder poza projektem jest odrzucany); `save_preset` zachowuje oba pola. Agent, który nie jest koordynatorem, tworzy zwykłe komórki (bez roli i promptu, np. host SSH albo powłokę) bez pytania; komórki z rolą albo promptem wymagają zgody użytkownika i liczą się do limitu **Najwięcej agentów naraz** z **Ustawienia > Agenci**, jednego wspólnego dla wszystkich agentów, którzy nie są koordynatorami. Taki agent nigdy nie uruchamia koordynatora: komórki z rolą `coordinator` (także z presetu) są odrzucane, tak samo `grids restore` zarchiwizowanego gridu z koordynatorem; przywrócenie innego zarchiwizowanego zespołu pyta jak `create_grid`. Koordynator działa jak dotąd. `close_grid` pyta użytkownika zawsze, gdy w gridzie coś jeszcze działa: agent, powłoka albo sesja SSH.

**Tak samo jak w interfejsie.** Akcja przez MCP daje ten sam stan co ta sama akcja kliknięta w aplikacji: te same walidacje, normalizacja i limity. Błędy wracają jako czytelny tekst, z którym agent może coś zrobić (np. "Port must be 1-65535"). Akcje `open` pokazują wynik (przełączają główne okno), a `create_grid` nadal tworzy grid w tle. Identyczne wywołanie w trakcie pierwszego albo ponowienie z tymi samymi argumentami w ciągu 5 minut po tym, jak klient zrezygnował, dostaje pierwszą odpowiedź zamiast uruchamiać akcję drugi raz; wywołanie, którego odpowiedź dotarła, nigdy nie jest powtarzane z pamięci, więc drugi `push` albo `commit` naprawdę się wykonuje. Długie akcje (`clone`, `installKey`, `test`, `query`, `publish`) raportują postęp, gdy klient o to prosi, i dają się anulować.

**Czego nie ma.** Konta Claude (dodawanie, usuwanie, przełączanie, logowanie) są celowo niedostępne. Ustawienia aplikacji, aktualizacje, alerty, monitor i wyszukiwanie w historii rozmów CLI też nie (`threads` szuka tylko w trybie Agent). Pliki projektu agent edytuje własnymi narzędziami; przez MCP tylko je otwiera.

### Obrazy i pliki od agenta

Poproś agenta w trybie Agent o zrzut ekranu, wykres albo raport, a zobaczysz go w czacie. Agent woła `chat` `show`; unimux robi własną kopię pliku, więc oryginał można potem usunąć. PNG, JPG, GIF i WebP (do 20 MB) widać od razu, każdy inny plik (do 100 MB) to karta. Wywołanie pokazuje wszystkie pliki albo żaden, a ten sam plik w jednej turze pojawia się raz.

- **Bez pytania:** pliki z folderu wątku, jego worktree i projektu, oraz obrazy z folderu tymczasowego systemu i obrazy, które wygenerował Codex. Gdy projektem jest cały folder domowy albo dysk, bez pytania przechodzą tylko obrazy.
- **unimux pyta, za każdym razem i z pełną ścieżką:** pliki z innych miejsc oraz takie, które mogą zawierać hasła lub klucze (`.env`, `*.env`, `*.pem`, `*.key`, `id_*`, `credentials*`, magazyny kluczy, `.git/config`, foldery `.ssh`, `.aws`, `.claude`, `.codex` i podobne), także w projekcie. Plik zmieniony w czasie pytania nie jest pokazywany. Bez odpowiedzi nic nie jest pokazywane, a agent dowiaduje się, że nikt nie odpowiedział, a nie że odmówiłeś. Gdy działa harmonogram lub przepływ pracy, nikt nie odpowie, więc taki plik jest wtedy odrzucany; gdy sam napiszesz w tym wątku, unimux zapyta.
- **Gdy automatyzacja jest wstrzymana**, wszystko to działa jak zwykle.
- **Nigdy:** dane samego unimux i pliki z innego komputera.

Agent bez narzędzi unimux (Pi albo wyłączony przełącznik) dostaje wskazówkę, żeby wstawić obraz albo link do pliku w swojej odpowiedzi.

### Tryb Agent

Wątek trybu Agent to agent jak komórka, z takimi różnicami:

- **Własny token.** Ma go każdy wątek; ponowny start jego sesji tworzy nowy token i unieważnia poprzedni. Archiwizacja wątku odbiera token i usuwa jego pliki.
- **Narzędzia.** Wątek dostaje narzędzia unimux bez `create_grid`, `update_grid` i `close_grid`, które dotyczą komórek z terminalem: innych agentów uruchamia przez `agents`. Nie ma narzędzi zespołu, z wyjątkiem kanału Dyrygenta, w którym wątek pracuje jako koordynator albo wykonawca.
- **Pytania o zgodę.** Wątek Claude ma jeszcze jedno narzędzie, `approval`: wywołuje je sam Claude Code, gdy narzędzie wymaga zgody, a odpowiada karta w czacie (zezwól albo odmów). Komórki z terminalem i inni dostawcy nigdy go nie widzą; Codex i agenci ACP pytają przez własny protokół. Wątek Claude bez pytania używa `help`, `get_context`, wyszukiwania i opisów w `unimux_more` oraz akcji, które tylko czytają własne listy unimux: `list`, `get`, `read`, `search`, `status` w `projects`, `grids`, `usage`, `threads`, `skills`, `agents`, `dashboard` i `routines` oraz `list` w `workflows`. Pytanie zostaje, gdy miałyby podać treść z innego projektu, przed czytaniem Biblioteki i stanu przebiegu przepływu (w Twoich notatkach i w tym, co wpisujesz, może być hasło) oraz przed wszystkim, co coś zmienia, uruchamia albo wysyła lub dotyczy serwerów, baz danych, gita albo plików. Codex w ogóle nie pyta o te narzędzia; agenci ACP nie mówią w pewny sposób, o czyje narzędzie chodzi, więc przy nich pytanie jest zawsze.
- **Co agent wie o czacie.** Przed instrukcjami agenta unimux dopisuje kilka zdań: kim jest, w jakim języku pisać i jak pokazać obraz, plik albo wykres. W Codexie Twoje własne `developer_instructions` zostają przed nimi. Pozostali dostawcy (ACP) dostają je razem z pierwszą wiadomością; gdy jest nią polecenie, na przykład `/init`, przychodzą z pierwszą wiadomością po nim, więc zadanie z harmonogramu, którego jedyną treścią jest takie polecenie, działa bez własnych instrukcji agenta.
- **Jak dociera token.** Claude czyta go z prywatnego pliku `--mcp-config` wątku (`chat/mcp/<wątek>.json`), Codex dostaje go potokiem do swojego app servera, a agent ACP w protokole. Agent ACP, który przyjmuje tylko serwery MCP typu stdio, uruchamia zamiast tego `unimux --mcp-stdio-bridge <plik>`, który przekazuje wiadomości do działającej aplikacji; token jest w tym pliku (`chat/bridge/<wątek>.token`). Oba pliki mają uprawnienia 0600 na macOS i Linuksie, a na Windows leżą w profilu użytkownika. Token nigdy nie trafia do wiersza poleceń.

Dostawcy inni niż Claude Code i Codex dostają narzędzia unimux tylko w trybie Agent, nie w komórkach z terminalem. Pi w ogóle nie przyjmuje serwerów MCP.

### Agenci uruchamiający agentów

`agents` `start` otwiera wątek trybu Agent z agentem i promptem, `status` mówi, jak mu idzie, ile kosztował i, gdy ma własny worktree, podaje jego gałąź i folder, a `stop` kończy wątek uruchomiony przez agenta (nigdy Twój). **Ustawienia > Tryb Agent > Agenci uruchamiani przez agentów** zawiera limity, liczone osobno dla każdego projektu:

| Limit | Domyślnie | Zakres |
| --- | --- | --- |
| Najwięcej agentów w projekcie (działające wątki i komórki agentów) | 8 | 1-32 |
| Najgłębsze zagnieżdżenie (agent uruchomiony przez Ciebie to poziom 0) | 2 | 0-2 |
| Uruchomień na minutę | 6 | 1-60 |
| Uruchomień na dzień | 60 | 1-1000 |

Ponad limitem i przy wstrzymanej automatyzacji start jest odrzucany. unimux zawsze najpierw pyta Ciebie, gdy agenta, który prosi, sam uruchomił agent, gdy nowy działa u innego dostawcy, gdy dostałby wyższe uprawnienia, gdy miałby pracować w innym projekcie oraz na drugim poziomie zagnieżdżenia. Okno pokazuje projekt, dostawcę, model, uprawnienia i cały prompt, i rusza dokładnie to: gdy agent w tym czasie się zmienił, nie startuje nic. Agent w komórce, której profil nie mówi, jakie ma uprawnienia, liczy się jak taki, który pyta o wszystko. Agent nigdy nie może dać innemu pełnego dostępu. Agent z pliku w projekcie dostaje najwyżej Twoje domyślne uprawnienia i nigdy pełnego dostępu, ktokolwiek go uruchamia; gdy jego dostawca nikogo nie pyta (Pi), nie wystartuje w trybie Agent, dopóki nie zduplikujesz go do swoich agentów. W folderze projektu, któremu jeszcze nie ufasz, start jest odrzucany bez pytania: folder potwierdzasz tylko Ty, własną wiadomością w czacie (**Ustawienia > Tryb Agent > Zaufane foldery** pokazują te, które potwierdzasz). **Zatrzymaj wszystkich agentów** na tablicy wątków i w menu Plik zatrzymuje wszystko, co uruchomili agenci, wątki i komórki; Twoje wątki i komórki działają dalej. Agenci pomocniczy pracują we własnym git worktree, dopóki włączone jest **Ustawienia > Agenci > Osobny worktree dla agentów pomocniczych**.

### Oczekiwania

Przez `waits` agent czeka na zdarzenie spoza unimux (zadanie CI, skrypt wdrożenia, długi build) bez odpytywania. `create` zwraca polecenie, które trzeba dać skryptowi; agent kończy turę, a polecenie budzi go wiadomością:

```sh
unimux --notify <id oczekiwania> [--payload-file <ścieżka>]
```

Odpowiedź `create` zawiera pełną ścieżkę aplikacji, a na Windows także wiersz dla PowerShella (`powershell`), który czeka na koniec polecenia tylko dzięki `| Out-Host` na końcu. Dane to tekst do 64 KB, z czego 16 KB trafia do agenta, w ogrodzonym bloku oznaczonym jako dane z zewnątrz, a nie polecenia. Polecenie działa na tym komputerze, gdy unimux jest uruchomiony, i nigdy nie uruchamia aplikacji. Kody wyjścia: 0 przekazano, 1 złe argumenty albo plik danych, 2 odmowa, 3 unimux nie działa. Port i token, z których korzysta, są w prywatnym pliku (`hooks/notify.token`), który znika po zamknięciu unimux, i otwierają tylko tę jedną drogę.

Oczekiwanie budzi agenta raz, a po `timeoutMinutes` (od 1 do 10 080, czyli 7 dni) kończy się wiadomością, że nic nie przyszło. Projekt może mieć 50 otwartych oczekiwań. Przy wstrzymanej automatyzacji żaden agent nie jest budzony; wiadomość przychodzi po wznowieniu. Oczekiwanie, którego nazwa uruchamia przepływ pracy (wyzwalacz `wait:<nazwa>`), najpierw pyta Ciebie, gdy agent tego przepływu ma pełny dostęp.

### Harmonogram i przepływy pracy

`routines` i `workflows` działają na stronach Harmonogram i Przepływy pracy projektu agenta. Nic nie rusza samo o swojej godzinie, dopóki nie włączysz harmonogramu (**Uruchamiaj zadania z harmonogramu**); do tego czasu odrzucane jest też `runNow`, a przepływy pracy startują tylko ręcznie albo przez `run`. Agent nie może ustawić skryptu sprawdzającego ani dać pełnego dostępu. Skrypt z kroku przepływu działa dopiero po Twojej zgodzie na jego dokładną treść, razem z plikami kodu obok niego, a na krok z zatwierdzeniem odpowiadasz tylko Ty. Twój komentarz przy zatwierdzeniu dostaje agent następnego kroku.

`run` przyjmuje wartość dla każdego wejścia, które przepływ deklaruje, i odrzuca każdą inną. To, co podaje agent, trafia do agentów kroków w bloku pod ich promptem, oznaczonym jako dane, a nie polecenia; dane z oczekiwania też. Gdy agent któregoś kroku ma pełny dostęp, unimux pyta Cię przed każdym przebiegiem uruchamianym przez agenta i pokazuje wartości. Pytają też `runNow` zadania, po którym rusza taki przepływ, i `create` oczekiwania, które go uruchamia, i wymieniają każdy taki przepływ, także z innego projektu, jeśli rusza po tym zadaniu. Zgoda dotyczy tego, co było widać: gdy oczekiwanie się obudzi albo zadanie się skończy, a przepływ został w tym czasie zmieniony lub dodany albo kolejny jego agent dostał pełny dostęp, ten przepływ nie wystartuje, a unimux powie o tym. Tak samo jest przed każdym krokiem przebiegu, który wywołał agent, niezależnie od tego, jak długo czekał: agent, który od tego czasu dostał pełny dostęp, nie wystartuje, a przebieg się nie powiedzie. Możesz uruchomić go ręcznie; agent, który czekał, i tak zostanie obudzony. Przebiegi uruchamiane przez Ciebie albo z harmonogramu nie pytają. W folderze, któremu jeszcze nie ufasz, zadanie z harmonogramu albo krok z agentem trybu Agent kończy się błędem, który to mówi; nigdy nie potwierdza folderu za Ciebie. Format kroków opisuje `help` z tematem `workflows`.

Dwa narzędzia istnieją tylko w wątkach uruchomionych przez automatyzację, każde tylko dla własnego przebiegu:

- `routine_no_update` (`runId`): kończy przebieg cichego zadania, które nie znalazło nic nowego, bez publikowania odpowiedzi.
- `workflow_answer` (`runId`, `stepId`, `values`): podaje typowane odpowiedzi, o które prosi krok przepływu; następne kroki używają ich jako zmiennych.

### Twoje własne serwery MCP

**Ustawienia > Serwery MCP** daje agentom Twoje własne serwery MCP (najwyżej 50): polecenie (stdio) albo adres (HTTP), zwykłe zmienne środowiskowe, sekrety i nagłówki. Serwer można ograniczyć do projektów, agentów i profili, a definicja agenta może wymienić serwery, których potrzebuje. **Testuj** uruchamia serwer i pokazuje jego narzędzia. Zmiany działają od następnego uruchomienia komórki albo wątku. Przełącznik **Narzędzia unimux dla agentów** nie dotyczy tych serwerów.

| Agent | Jak dostaje serwery |
| --- | --- |
| Claude Code (komórki i wątki) | W tym samym pliku `--mcp-config` co unimux; sekret jest tam zapisany jako `${NAZWA}` |
| Codex (komórki i wątki) | Jako ustawienia `mcp_servers.<nazwa>`, które podają nazwę zmiennej z sekretem. Serwer z sekretem albo zmienną systemu wewnątrz polecenia, argumentów, adresu lub zwykłej zmiennej jest pomijany z powiadomieniem, bo Codex nie potrafi go wstawić. Serwer o nazwie, którą ma już serwer w `config.toml` Codexa, dostaje w Codexie nazwę z końcówką `-unimux`: Codex połączyłby inaczej oba wpisy w jeden. Gdy to ten sam serwer (na przykład zaimportowany z Codexa), Codex używa tylko własnego wpisu |
| Agenci ACP (tryb Agent) | W żądaniu sesji, przez stdin agenta; serwery HTTP tylko wtedy, gdy agent je przyjmuje |

Sekrety leżą zaszyfrowane w sejfie (`mcp-servers/vault.json`) i trafiają do Claude Code i Codexa wyłącznie jako zmienne środowiskowe procesu agenta, nigdy do pliku ani wiersza poleceń. Agent może odczytać zmienne własnego procesu, więc daj serwerowi tylko taki dostęp, jakiego potrzebuje. Dwa serwery, które chcą tej samej zmiennej sekretnej, nie działają razem: drugi jest pomijany z powiadomieniem.

**Importuj** odczytuje serwery, które masz już w Claude Code, w `.mcp.json` projektu albo w Codexie. Pliki są tylko czytane, nigdy zmieniane; wartości zmiennych i nagłówków oraz rozpoznane sekrety nie są kopiowane, a zaimportowane serwery są na początku wyłączone. Agent może zaproponować serwer przez `mcpServers` `requestAdd`: otwiera się wypełniony formularz, a sekrety i decyzja należą do Ciebie.

### Ustawienia

**Ustawienia > Agenci** ma dwa przełączniki i listę funkcji:

- **Narzędzia unimux dla agentów** (domyślnie włączony). Wyłączony: komórka bez roli nie dostaje narzędzi unimux, komórki z rolą mają tylko narzędzia zespołu, a wątki trybu Agent tylko `approval` i narzędzia własnego przebiegu. Działające komórki przyjmują zmianę przy następnym starcie (panel Agenci pokazuje „Wymaga restartu”, aplikacja niczego nie restartuje sama); wywołania komórki bez roli uruchomionej przed wyłączeniem są od razu odrzucane.
- **Pytaj przed usuwaniem, pushem i zapisem na serwerach** (domyślnie włączony). Wyłączony pomija okna zgody opisane niżej, z wyjątkiem tych, które pytają zawsze.
- **Funkcje PostgreSQL, które zawsze pytają o zgodę** (domyślnie pusta, `settings.agentSqlAskFunctions`). Własne funkcje, których wywołanie w `query` na PostgreSQL pyta jak zapis, oprócz wbudowanej listy pokazanej pod polem (tej listy nie da się skrócić ani wyłączyć). Jedna nazwa w wierszu albo po przecinku, bez schematu (`http_get`, nie `net.http_get`: nazwy są porównywane bez schematu); `nazwa*` obejmuje każdą funkcję zaczynającą się od `nazwa`. Wielkość liter nie ma znaczenia; wpis, który nie jest samą nazwą, jest pomijany (najwyżej 200 wpisów po 63 znaki). Lista działa od następnego wywołania, bez restartu agenta. Żadne narzędzie MCP nie zmienia ustawień, więc agent nie może jej skrócić.

### Bezpieczeństwo

**Sekrety nie przechodzą przez MCP.** Żadna akcja nie przyjmuje ani nie zwraca haseł, haseł kluczy, kluczy prywatnych, kodów jednorazowych, tokenów GitHuba ani zawartości sejfu. Wyniki mówią tylko, czy hasło jest zapisane (`hasPassword`). Wywołanie z takim polem jest odrzucane i niczego nie zapisuje. Odczyt i eksport klucza prywatnego oraz zapis haseł SSH i baz danych nie są dostępne przez MCP. Klucz publiczny jest zwracany, bo agent może potrzebować wkleić go do GitHuba albo na serwer.

**Gdy potrzebny jest sekret** (hasło hosta albo odpowiedź keyboard-interactive przy `test` i `installKey`, nieznany klucz hosta, hasło klucza, hasło bazy przy `test` i `query`, gdy nie jest zapisane), główne okno unimux pokazuje własne okno z tymi samymi pytaniami co karta komórki SSH (klucz hosta z odciskiem, hasło, hasło klucza, keyboard-interactive), nazwą agenta, który pyta, i przy SSH serwerem z adresem, portem i użytkownikiem, do którego idzie logowanie. Hasło wpisuje użytkownik w tym oknie; opcja zapamiętania zapisuje je w tych samych sejfach co zwykle. Wywołanie czeka na odpowiedź i zwraca agentowi tylko wynik. Brak odpowiedzi przez 5 minut anuluje pytanie. Akcje `open` pytają jak dotąd w karcie komórki albo karcie bazy.

**Okno zgody.** Przed akcją, która usuwa, wysyła coś na zewnątrz albo zapisuje na serwerze, główne okno pokazuje agenta (nazwę i kolor), akcję i jej cel zwykłymi słowami oraz wszystkie dane, które podał agent (długi tekst się przewija), z przyciskami **Zezwól** i **Odmów**. Okno nie zabiera fokusu innemu programowi: miga jego przycisk na pasku zadań i przychodzi powiadomienie, zgodnie z ustawieniami powiadomień i godzinami ciszy. Kliknięcie go tylko pokazuje okno. Bez odpowiedzi przez 2 minuty nic się nie dzieje, a okno mówi, co wygasło. Po odmowie narzędzie zwraca `{denied: true}`, żeby agent mógł powiedzieć o tym użytkownikowi; gdy nikt nie odpowiedział, jest tam też `reason`, żeby agent nie wziął tego za Twoją decyzję. Okno działa tak samo dla Claude Code i Codexa (to nie elicitation MCP). Agent w trybie Agent pyta kartą w swoim czacie. Karta czeka tak długo jak inne prośby w tym czacie i znika, gdy zatrzymasz agenta, a to, co napiszesz przy **Odmów**, dociera do niego. Claude Code nie pyta drugi raz o to, o co pyta unimux. Osobno pojawiają się tylko pytania o zaufanie do repozytorium, o hasło i o klucz hosta: dotyczą dostępu, a nie samej czynności, a hasło i klucz hosta zawsze mają okno. Pytania wymagają:

- każde usunięcie (projektu, folderu projektów, hosta, klucza, tożsamości, połączenia z bazą, notatki, snippetu albo promptu, umiejętności, worktree) i zapomnienie klucza hosta; własne karty i strony Pulpitu agent usuwa bez pytania;
- `push` i `publish` (pytanie pokazuje folder i gałąź, a przy `push` także adres, na który idzie, i liczbę commitów, gdy gałąź jest już na serwerze; gdy przed wysłaniem coś z tego albo same commity się zmienią, nic nie zostaje wysłane), `checkout` przy niezacommitowanych zmianach, `clone` i `init` do niepustego folderu;
- `close_grid` gridu, w którym coś jeszcze działa (agenci, powłoki, sesje SSH), i komórki zespołu tworzone albo przywracane z Historii przez agenta, który nie jest koordynatorem, razem z promptami, z którymi startują, także tymi, które czekają w ich kolejkach;
- zapis szablonu (`save_preset`), którego komórki mają prompty (to pytanie i pytanie o komórki zespołu podają profil każdego agenta i mówią, gdy ma pełny dostęp);
- zmianę folderu projektu (zawsze, gdy ten folder ma już inny projekt, leży w nim albo go obejmuje);
- nadpisanie snippetu albo tekstu promptu, zmianę nazwy promptu wysyłanego automatycznie i zapis snippetu wysyłanego automatycznie (`autoSend`) przez agenta, który nie jest koordynatorem (nowy zapisuje się bez pytania, a każdy zapis trafia do Aktywności);
- wysłanie elementu Biblioteki do agenta, także do siebie, i przydzielenie snippetu jako zadania (`apply`), z całą treścią (zawsze, gdy odbiorca jest w innym projekcie albo może więcej niż nadawca, a pytanie o tym mówi); utworzenie, zmiana, włączenie albo wyłączenie umiejętności; nowa definicja agenta; oraz włączenie lub wyłączenie jednego z Twoich serwerów MCP;
- zawsze, także przy wyłączonym drugim przełączniku: nowe, zmienione albo usunięte zadanie z harmonogramu i nowy przepływ pracy (uruchamiają agentów później, bez Ciebie), przebieg, w którym agent ma pełny dostęp, oczekiwanie albo harmonogram, po którym rusza taki przepływ (jedno pytanie o całość), umiejętność utworzona, zmieniona albo włączona poza projektem agenta, nowy albo zmieniony skrypt odświeżania karty Pulpitu, opisane wyżej zmiany definicji agentów, start agenta, który wymaga Twojej zgody (zob. [Agenci uruchamiający agentów](#agenci-uruchamiający-agentów)), `installKey` (zapis na serwerze), `query`, które nie jest tylko do odczytu (okno pokazuje samo zapytanie albo polecenie; zapytanie Postgres, które wywołuje funkcję działającą poza odczytem, np. `pg_terminate_backend`, `dblink`, `pg_read_file` albo funkcja wykonująca SQL z tekstu jak `query_to_xml`, albo funkcję z listy **Funkcje PostgreSQL, które zawsze pytają o zgodę**, też pyta, także gdy nazwę ukrywa komentarz albo gdy funkcja jest wywołana jak pole wiersza (`t.f`, `(wiersz).f`: PostgreSQL czyta to jak `f(t)`, więc nazwa po kropce liczy się jak wywołanie, także nazwa tabeli albo kolumny); zapis, którego unimux nie umie pewnie odczytać, np. `E'...'` z ukośnikiem albo niedomknięty cudzysłów, też pyta), git w folderze, któremu unimux jeszcze nie ufa (zgoda na zaufanie), polecenie startowe hosta (`addHost` / `updateHost` z `startupCommand`, okno pokazuje polecenie: uruchamia się na serwerze przy każdym połączeniu), `addHost` / `updateHost`, po którym zapisane hasło SSH trafiłoby na nowy adres albo port lub host logowałby się innym loginem z zapisanym hasłem (dodana albo odebrana tożsamość, także przez `removeIdentity`), przeniesienie hosta SSH, przez który tuneluje połączenie z bazą z zapisanym hasłem (hasło szłoby przez nowy serwer), `update` połączenia z bazą, po którym zapisane hasło trafiłoby na inny adres, do innego użytkownika, z innym TLS albo przez inny tunel, oraz wyłączenie trybu tylko do odczytu połączenia z bazą. Gdy unimux nie może w tej chwili odczytać sejfu haseł, uznaje hasło za zapisane i pyta.

**Co powstaje bez pytania.** Agent zapisuje notatkę, nowy prompt, projekt albo połączenie z bazą bez pytania. unimux pyta, gdy coś ma później tego użyć: pytanie pokazuje to, co w tej chwili zadziała (treść promptu, adres serwera, plik bazy), a gdy zmieni się to w czasie pytania, nic się nie dzieje i agent musi zapytać jeszcze raz. Gdy Claude Code zostawia pytanie unimux, unimux zadaje je także wtedy, gdy w międzyczasie zmieniły się okoliczności. Wywołanie, które przychodzi po ponad 10 minutach, jest odrzucane.

**Wstrzymaj automatyzację** blokuje też każdą zmianę przez narzędzia unimux; odczyty działają dalej.

**Aktywność.** Każda zmiana przez narzędzia unimux trafia na listę **Aktywność** w panelu AI: który agent, co, na czym i z jakim wynikiem (wykonano, odmowa, błąd).

**Długie akcje.** Codex dostaje `tool_timeout_sec=600`, żeby zgoda i `clone` albo `push` zmieściły się w jednym wywołaniu; w trybie Agent Codex i Claude Code czekają tak długo, jak trwają dwa pytania jedno po drugim. Jeśli klient i tak zrezygnuje po zgodzie użytkownika, akcja kończy się mimo to: wynik trafia do Aktywności, a komórce z rolą zespołu także jako wiadomość do jej skrzynki MCP. Komórka bez roli nie ma skrzynki: późny wynik poznaje, ponawiając to samo wywołanie (ponowienie zwraca pierwszy wynik, zob. niżej), i w Aktywności. Akcje, których nie można bezpiecznie powtórzyć (`push`, `publish`, zapis w bazie, `installKey`), nigdy nie są uruchamiane drugi raz przez ponowienie: ponowienie w ciągu 5 minut po rezygnacji klienta dostaje pierwszy wynik albo informację, że akcja nadal trwa.

## Praca z zespołem

Przycisk **AI** otwiera panel agentów, zadań, wiadomości i aktywności. Zadania mają statusy kolejki, pracy, blokady, ukończenia i anulowania. Wynik może zawierać podsumowanie, pliki, gałąź, commit i informacje o testach. Wiadomości mają potwierdzenie przeczytania. Dane zapisują się razem ze stanem aplikacji.

Zadania i wiadomości trafiają do trwałej skrzynki MCP. `read_inbox` odczytuje własne zadania i nieprzeczytane wiadomości razem; `acknowledge: true` zbiorczo potwierdza zwrócone wiadomości. Domyślnie zwraca tylko otwarte zadania (`closed: true` dodaje zamknięte). Wiadomość dłuższa niż 8000 znaków wraca przycięta, ze znacznikiem, i pozostaje nieprzeczytana; całą pobiera się z `full: true` (to ją potwierdza). Gdy nie ma pracy, agent używa `wait_for` zamiast odpytywać serwer: wywołanie czeka do `timeoutSec` (najwyżej 600 s dla Claude Code, 170 s dla Codexa i 45 s dla innych klientów) i wraca od razu, gdy pojawi się nieprzeczytana wiadomość albo zadanie gotowe do startu, których agent jeszcze nie widział (elementy zwrócone przez `read_inbox` lub wcześniejsze `wait_for` nie budzą ponownie, więc `read_inbox` i `wait_for` nie tworzą pętli; zablokowane zadanie liczy się jako nowe, gdy jego zależności się ukończą; restart komórki zapomina, co pokazano). Z `taskIds` koordynator czeka na ukończenie, zablokowanie lub anulowanie któregokolwiek (`all: true` - wszystkich) z podanych zadań, więc nie musi w pętli wywoływać `get_tasks`; wykonawca może podać tylko własne zadania. Sam serwer nie gwarantuje obudzenia modelu. Potwierdzona, uruchomiona sesja Codexa może dodatkowo otrzymać treść przez `codex queue`. Potwierdzenie wymaga wybrania sesji z historii - dopasowanie pliku rozmowy na podstawie czasu nie wystarcza. Wersja Codexa musi obsługiwać tę komendę.

Dla Claude oraz niepotwierdzonych sesji Codexa dostępne jest **Kopiuj prompt** i ręczne wklejenie do terminala. Błąd dostarczenia nie usuwa zadania. Można ponowić dostarczenie. Anulowanie zadania zmienia jego stan, ale nie przerywa pracy modelu.

Każdy projekt mieści do 500 zadań i 500 wiadomości. Zakończone zadania (ukończone i anulowane) oraz przeczytane wiadomości starsze niż 7 dni są usuwane automatycznie, a gdy projekt jest pełny, miejsce robią najpierw najstarsze z nich. Otwarte zadania, nieprzeczytane wiadomości i ukończone zadania, od których zależy otwarte zadanie, zostają zawsze. Usunięcie projektu usuwa też jego zadania, wiadomości i aktywność. W zakładkach **Zadania** i **Wiadomości** można usunąć pojedynczy zakończony element albo wszystkie naraz (**Usuń zakończone**, **Usuń przeczytane**).

Prompt startowy komórki z rolą tworzy śledzone zadanie i zawiera instrukcję raportowania wyniku. Bez roli prompt pozostaje zwykłym tekstem. Grid utworzony przez agenta działa w tle, bez zmiany aktywnej zakładki. Tworzenie agentów zużywa limity modeli, dlatego **Ustawienia > Agenci > Zespół AI: koordynator** decyduje, kiedy koordynator deleguje: **Sam, gdy się opłaca** (domyślnie: duże zadanie, które dzieli się na niezależne części, trafia do zespołu tworzonego przez koordynatora, małe robi sam i zawsze mówi, co oddał) albo **Tylko na prośbę**, oraz najwięcej agentów naraz (domyślnie 4). Zasady trafiają do agenta przez instrukcje systemowe przy uruchomieniu.

**Wstrzymaj automatyzację** blokuje nowe operacje agentów oraz automatyczne dostarczanie. Nadal można odczytywać skrzynki i raportować wyniki trwających zadań. Bezpośrednie utworzenie gridu przez użytkownika pozostaje dostępne.

## Narzędzia

Koordynator może rozbudować bieżący grid przez `create_grid` z `gridId` albo utworzyć nowy zespół w tle przez `create_grid` z `name`. Narzędzie przyjmuje nazwy, kolory, profile, modele i prompty komórek. Cały zespół powstaje jednym wywołaniem `create_grid`, bez `get_context`, `create_task` i `get_tasks`: domyślne profile to `claude` i `codex`, komórka z `count: N` powtarza się N razy (nazwy dostają numer), a `after: [pozycje wcześniejszych komórek]` łączy zadania startowe zależnością (komórka z `role` i `prompt`, odwołanie tylko do wcześniejszych). Wynik zawiera `cellIds` i `tasks` (`{cellId: taskId}`), które można od razu podać do `wait_for`. Przykład: trzech wykonawców i recenzent, którego zadanie czeka na całą trójkę: `cells: [{profileId: "codex", role: "worker", name: "Dev", count: 3, prompt: "..."}, {profileId: "claude", role: "worker", name: "Review", prompt: "...", after: [0, 1, 2]}]`. `update_grid` zmienia nazwę gridu (jego kolor jest tylko zapisywany, pasek kart pokazuje kolor projektu), a `update_agent` nazwę, kolor, profil i model agenta. Modele muszą być obsługiwane przez zainstalowane CLI; zmiana profilu lub modelu obowiązuje przy następnym uruchomieniu. Wynik zawiera `needsRestart` i przyczynę. Opcja `restart` próbuje wznowienia tylko wtedy, gdy środowisko ma potwierdzoną sesję.

Zadania mogą mieć `dependsOn` z identyfikatorami wcześniejszych zadań. `get_tasks` zwraca `ready` i `blockedBy`, a `readyOnly: true` filtruje kolejkę do pracy gotowej do rozpoczęcia. Zadania nie można rozpocząć ani dostarczyć przed ukończeniem zależności. Wyniki z listą plików, kontraktem API i testami stanowią trwałe przekazanie pracy kolejnemu agentowi.

`close_grid` zatrzymuje agentów innego gridu i przenosi go do Historii, zachowując rozmowy i worktree. Niezakończone zadania wymagają `cancelTasks: true` i zostaną anulowane. Koordynator nie może zamknąć własnego gridu przez MCP.

Przykład polecenia: „Dodaj Backend i Reviewer do tego gridu, nadaj im różne kolory. Przydziel zmianę walidacji Backendowi, a zadanie przeglądu uzależnij od jego ukończenia. Wymagaj listy plików i wyników testów. Nie twórz kolejnego gridu”. Przy wspólnym checkoutcie uzgodnij odpowiedzialność za pliki; przy niezależnych gałęziach wybierz worktree.

| Narzędzia | Zastosowanie | Kto |
| --- | --- | --- |
| `get_context`, `help` | Tożsamość komórki i liczniki skrzynki; dłuższe wyjaśnienia na żądanie (także temat każdej grupy narzędzi unimux) | każdy agent z MCP |
| `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library`, `threads`, `agents`, `skills`, `mcpServers`, `dashboard`, `waits`, `routines`, `workflows`, `chat` | Narzędzia unimux (zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)) | każdy agent, gdy przełącznik jest włączony |
| `unimux_more` | `search`, `describe` i `call` dla narzędzi unimux, których nie ma na liście klienta | każdy agent, gdy przełącznik jest włączony |
| `notes`, `snippets` | Nazwy z 1.2.8 dla `library`: wywoływalne, bez wypisywania. `snippets` pokazuje też presety zespołów (`list`) i przydziela śledzone zadanie (`apply`, tylko koordynator); przy wyłączonym przełączniku koordynator nadal ma je na liście | każdy agent, gdy przełącznik jest włączony |
| `approval` | Pytania o zgodę wątku Claude; wywołuje je sam Claude Code | wątki Claude w trybie Agent |
| `routine_no_update`, `workflow_answer` | Koniec cichego przebiegu bez odpowiedzi; typowane odpowiedzi kroku przepływu pracy | wątek tego przebiegu |
| `list_agents` | Zwięzła lista agentów (`verbose` dodaje szczegóły) | wykonawca, koordynator |
| `read_inbox`, `wait_for` | Otwarte zadania i wiadomości razem; ograniczone w czasie oczekiwanie zamiast odpytywania | wykonawca, koordynator |
| `update_task`, `send_message` | Wynik zadania; wiadomość do agenta | wykonawca, koordynator |
| `update_agent` | Nazwa i kolor (własne; wykonawca), profil, model, restart i cudzy agenci (tylko koordynator) | wykonawca, koordynator |
| `create_task`, `get_tasks`, `deliver` | Przydział zadań, widok zadań projektu (strony, `next`), ponowienie dostarczenia | koordynator |
| `create_grid`, `update_grid`, `close_grid` | Zespoły w tle (z `gridId` dopisuje komórki), nazwa gridu (kolor tylko zapisywany), archiwizacja; opcjonalne `projectId` | koordynator; każda komórka, gdy przełącznik jest włączony (zespół od agenta, który nie jest koordynatorem, za zgodą użytkownika i nigdy z koordynatorem) |
| `save_preset` | Presety | koordynator |

Lista narzędzi zależy od roli: wykonawca nie dostaje narzędzi koordynatora (`create_task`, `get_tasks`, `deliver`, `save_preset`, a przy wyłączonym przełączniku także `create_grid`, `update_grid`, `close_grid`) ani ich schematów, a jego `update_agent` oferuje tylko nazwę i kolor. Agent bez roli nie dostaje żadnych narzędzi zespołu ani instrukcji delegowania. Koordynator widzi wszystkie. Dawne nazwy (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message`) nigdy nie są wypisywane, ale pozostają wywoływalne z dawnymi parametrami i pełnymi rekordami w odpowiedzi - tak samo jak narzędzia koordynatora wywołane przez wykonawcę (wtedy rolę egzekwuje usługa). Niewypisane nazwy nie kosztują tokenów. Uprawnienia sprawdza usługa, a nie lista narzędzi; profil, model i restart agenta, także własnego, zmienia wyłącznie koordynator.

Wyniki są zwięzłe: tworzenie zadania i wiadomości zwraca tylko `id` i stan dostarczenia, `update_task` - `id` i status, długie teksty kończą się znacznikiem `...[truncated N chars; full:true for all]`, a listy mają `next`. Odpowiedź to jeden blok tekstu JSON bez `structuredContent`, żeby klient nie liczył jej dwa razy.

## Koszt w tokenach

Każdy agent z włączonym MCP płaci za definicje narzędzi i instrukcje w każdej rozmowie; przy włączonym przełączniku **Narzędzia unimux dla agentów** dotyczy to każdej komórki Claude Code i Codex oraz każdego wątku trybu Agent. Narzędzia unimux są pogrupowane (jedno narzędzie z polem `action` na grupę), te spoza listy klienta czekają za `unimux_more`, a agent bez roli nie dostaje narzędzi zespołu ani instrukcji delegowania. Tokeny listy i instrukcji (szacunek, znaki / 3,6):

| Klient i rola | 1.2.8 | 1.3.0 | Zmiana | Najwięcej |
| --- | ---: | ---: | ---: | ---: |
| Claude Code, koordynator | 4836 | 5200 | +7,5% | 5561 |
| Claude Code, wykonawca | 4226 | 4608 | +9,0% | 4859 |
| Claude Code, bez roli | 3402 | 3784 | +11,2% | 3912 |
| Claude Code, wątek trybu Agent | - | 3065 | -9,9% | 3912 |
| Codex i ACP, koordynator | 4836 | 3693 | -23,6% | 5319 |
| Codex i ACP, wykonawca | 4226 | 3100 | -26,6% | 4648 |
| Codex i ACP, bez roli | 3402 | 2276 | -33,1% | 3742 |
| Codex i ACP, wątek trybu Agent | - | 1558 | -54,2% | 3742 |

W 1.2.8 nie było trybu Agent, więc jego wątki są porównane z komórką bez roli. Budżet to najwyżej 15% ponad 1.2.8 dla Claude Code i 10% dla Codexa i agentów ACP; pilnuje go `test/mcp-budget.test.ts`. Przy wyłączonym przełączniku listy są takie jak w 1.2.8: koordynator płaci ok. 2370 tokenów, wykonawca ok. 1110. Rozmiary i opóźnienia mierzy `node scripts/mcp-bench.mjs`.

Narzędzia zespołu działają wyłącznie w projekcie agenta; narzędzia unimux obejmują wszystkie projekty (zob. wyżej). Wykonawca widzi własne zadania i wiadomości; koordynator widzi zadania projektu. Globalne prompty są do odczytu, a zapis przez agenta dotyczy projektu. Zmiany ról i pauza są dostępne wyłącznie użytkownikowi.

Serwer Streamable HTTP nasłuchuje tylko na `127.0.0.1`, na losowym porcie. Każda komórka ma osobny token, unieważniany po zakończeniu lub restarcie komórki albo utracie roli; unieważnienie przerywa też trwające żądania tego tokenu (oczekujące `wait_for` kończy się komunikatem "Agent connection has expired."). Token nie trafia do argumentów procesu ani zapisanego stanu aplikacji. Claude dostaje go wyłącznie w prywatnym pliku `--mcp-config` komórki (`mcp/<komórka>.json` w folderze danych aplikacji, zapisywanym atomowo, z uprawnieniami 0600 w folderze 0700 na macOS i Linuksie, a na Windows w profilu użytkownika), a nie w środowisku, więc procesy uruchamiane przez agenta (narzędzia powłoki, skrypty, serwery deweloperskie, pakiety npm) go nie dziedziczą. Plik zostaje, dopóki działa proces komórki (Claude może go przeczytać ponownie przy ponownym połączeniu), i znika razem z tokenem: po zakończeniu lub zatrzymaniu procesu, przy nieudanym starcie, przy starcie bez MCP lub jako Codex oraz przy usunięciu komórki; pozostałości usuwa następne uruchomienie aplikacji. Przy folderze danych podanym przez `MC_DATA_DIR` (tylko do rozwoju i testów) plik chronią uprawnienia tego folderu. Codex potrafi wziąć token serwera HTTP tylko ze zmiennej środowiskowej (`bearer_token_env_var`) albo z `http_headers` w konfiguracji, co wpisałoby token do polecenia w powłoce komórki i jej historii, dlatego komórki Codex nadal dostają `UNIMUX_MCP_TOKEN`; domyślna polityka `shell_environment_policy` Codex pomija zmienne z `TOKEN` w nazwie w poleceniach, które uruchamia, chyba że użytkownik zmienił ją w swojej konfiguracji. Proces tego samego użytkownika, który celowo przeczyta pliki aplikacji, nadal może znaleźć token; ochrona dotyczy przypadkowego dziedziczenia. Komórki uruchomione przez 0.9.3 działają ze starym tokenem ze środowiska do restartu. Serwer odrzuca obce nagłówki Host i Origin (ochrona przed DNS rebinding). Liczbę żądań na token ogranicza koszyk żetonów na zegarze monotonicznym (serie do 120, 60 na sekundę, potem 429 z Retry-After) oraz liczba jednoczesnych żądań (8 na token, 256 łącznie, także 429; odrzucone żądania nie zużywają limitu). Żądania mają limit 256 KiB, a grid do 20 komórek. Gridy tworzone przez agentów ograniczono do 100 komórek w projekcie; skrzynki do 500 zadań i 500 wiadomości na projekt (z automatycznym usuwaniem zakończonych, zob. wyżej), dziennik do 200 zdarzeń. Wynik dłuższy niż 60 000 znaków wraca jako poprawny JSON `{truncated, hint, partial}`. Ponowione wywołanie `create_grid`, `add_agents` lub `close_grid` tego samego agenta (te same argumenty), gdy pierwsze jeszcze trwa albo klient zrezygnował przed odpowiedzią (do 5 minut), dostaje pierwszą odpowiedź zamiast tworzyć drugi zespół; wywołanie, którego odpowiedź dotarła, nigdy nie jest powtarzane; `create_grid` przerwany przez klienta (rozłączenie) w trakcie tworzenia worktree cofa utworzone worktree i niczego nie zapisuje.

## Claude Code i Codex

Claude dostaje `--mcp-config` z plikiem komórki (`type: http`, nagłówek `Authorization: Bearer <token komórki>` wpisany dosłownie), Codex - `-c mcp_servers.unimux.url=...`, `bearer_token_env_var="UNIMUX_MCP_TOKEN"` i `tool_timeout_sec=600` (domyślne 60 s nie wystarcza na `create_grid` z wieloma worktree ani na akcję, którą użytkownik najpierw potwierdza). Oba klienty łączą się z lokalnym serwerem; to, które narzędzia unimux mają na liście, a które znajdują przez `unimux_more`, jest różne (zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)). Schematy są płaskie (bez `$ref`, `anyOf` i typów `null`), bo Codex przekazuje je modelowi bez zmian.

Wskazówki narzędzi uwzględnia tylko Codex: pyta użytkownika przed wywołaniem, chyba że narzędzie ma `readOnlyHint` albo `destructiveHint` i `openWorldHint` są fałszywe (Claude Code pyta według własnych reguł uprawnień). Ustawienia:

| Wskazówki | Narzędzia |
| --- | --- |
| tylko odczyt, nie pyta | `get_context`, `list_agents`, `wait_for`, `get_tasks`, `help` |
| zapis własnej pracy, nie pyta | `read_inbox` (z potwierdzeniem), `update_task` wykonawcy, `update_grid` (także wersja, którą dostaje każdy agent przy włączonym przełączniku), `save_preset` |
| nie pyta w Codexie, pyta unimux (`readOnlyHint`, `destructiveHint` i `openWorldHint` fałszywe) | każde narzędzie unimux i `unimux_more`, narzędzia przebiegu automatyzacji (`routine_no_update`, `workflow_answer`): akcje wymienione w części [Bezpieczeństwo](#bezpieczeństwo) pytają we własnym oknie zgody unimux (wskazówka obejmuje całe narzędzie, więc Codex nie pyta drugi raz) |
| pyta (`openWorldHint: true`) | `send_message`, `create_task`, `deliver` (docierają do sesji innych agentów), `snippets` koordynatora, na liście tylko przy wyłączonym przełączniku (zapisany snippet może być wysyłany automatycznie; `list` i `get` także pytają, bo wskazówka dotyczy całego narzędzia), `update_agent` (nazwa, kolor; koordynator także profil, model, restart), `create_grid` (uruchamia agentów i zużywa limity modeli; także wersja, którą dostaje każdy agent przy włączonym przełączniku) |
| pyta (`destructiveHint: true`) | `close_grid` (także wersja, którą dostaje każdy agent przy włączonym przełączniku) oraz `update_task` koordynatora (może anulować zadania innych komórek) |

Użytkownik, który ufa zespołowi, może zatwierdzić narzędzia z góry w Codexie przez `default_tools_approval_mode` lub `tools.<nazwa>.approval_mode` w `[mcp_servers.unimux]`.

Połączenie można sprawdzić bez modelu: `npm run test:mcp` (`scripts/verify-mcp-cli.mjs`, po `npm run build:check`) uruchamia serwer MCP buildu testowego na danych tymczasowych, podłącza do niego zainstalowane CLI `claude` i `codex` z tymczasowym `CLAUDE_CONFIG_DIR` / `CODEX_HOME` i konfiguracją, którą unimux zapisuje dla komórki, i uruchamia je z lokalną atrapą API modelu. Niezainstalowane CLI jest pomijane.

Claude Code 2.1.x odkłada narzędzia MCP za swoim ToolSearch: model widzi najpierw tylko nazwy narzędzi (`mcp__unimux__read_inbox`, ...) i instrukcje serwera, a schematy wczytuje, gdy ich potrzebuje. Narzędzie `chat` jest z tego wyłączone (`anthropic/alwaysLoad`).

**Pytania do użytkownika (elicitations).** Klient, który deklaruje obsługę elicitation (Claude Code tak), dostaje sesję MCP; wywołanie narzędzia może wtedy zapytać użytkownika w oknie samego agenta zamiast zakończyć się błędem:

- `close_grid` na gridzie z niedokończonymi zadaniami pyta, czy je anulować i zamknąć grid (bez pytania potrzebne jest `cancelTasks: true`).
- `send_message`, `create_task`, `snippets` `apply` i `update_agent` przyjmują dokładną nazwę agenta zamiast ID komórki; gdy kilku agentów ma tę nazwę, użytkownik wybiera jednego.

Odrzucone albo nieodebrane pytanie (2 minuty; `claude -p` zawsze odrzuca) kończy wywołanie błędem i niczego nie zmienia. Klienci bez elicitation zostają przy bezstanowym połączeniu i dotychczasowych odpowiedziach.

**Zadania MCP (tasks).** `wait_for` obsługuje zadania (`execution.taskSupport: "optional"`, MCP 2025-11-25): klient z ich obsługą może uruchomić je jako zadanie, które odpytuje (`tasks/get`, `tasks/result`, `tasks/cancel`), i czekać do 3600 s. Zadanie należy do tokenu komórki (inne komórki go nie widzą) i kończy się z restartem komórki. Claude Code 2.1.310 i Codex 0.162 jeszcze nie tworzą zadań, więc korzystają ze zwykłego wywołania.

## Migracja z 0.6.7

Zamierzone zmiany dla klientów wywołujących dawne narzędzia po nazwie:

- Odpowiedź to jeden blok tekstu JSON; `structuredContent` (`{ "result": ... }`) zniknęło.
- Wypisane narzędzia zwracają zwięzłe kształty: `get_context` (`cellId`, `name`, `role`, `project`, liczniki `inbox`; profile tylko z `profiles: true`), `list_agents` (`{ agents, grids }` zamiast tablicy; szczegóły z `verbose`), `read_inbox` (tylko otwarte zadania bez `closed: true`, zamiast `hasMoreTasks`/`hasMoreMessages` jest `more`, brak `createdAt`/`projectId`; `acknowledgedMessageIds` zostaje), `get_tasks` (koordynator: `{ tasks, next }`, wiersze bez promptów bez `verbose`), `create_task`, `send_message`, `update_task`, `update_agent`, `create_grid`, `close_grid`, `update_grid`, `save_preset`, `snippets` (zwięzłe potwierdzenia zamiast zapisanego rekordu).
- `read_inbox` przyjmuje dawne parametry (`limit` do 100, `offset`, `openOnly`); `get_tasks` przyjmuje `limit` do 100; domyślna strona to 20 i 25 zamiast 50.
- `read_inbox` z `acknowledge: true` zostawia przycięte długie wiadomości jako nieprzeczytane.
- Wykonawca nie zmienia już własnego profilu, modelu ani nie restartuje się; `wait_for` dotyczy tylko jego własnych zadań.
- Niewypisane nazwy (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message` oraz narzędzia koordynatora wywołane przez wykonawcę) zachowują dawne parametry i odpowiedzi.

## Sprawdzenie zmian

```sh
npm run typecheck
npm test
npm run test:automation
```

`test/mcp-docs.test.ts` nie przechodzi, gdy na tej stronie brakuje narzędzia z listy albo tematu `help`, a `test/mcp-budget.test.ts`, gdy lista narzędzi przekracza swój budżet tokenów. Po zmianie narzędzi uruchom `node scripts/mcp-bench.mjs --write-dump` i popraw tabelę w części [Koszt w tokenach](#koszt-w-tokenach).

`npm run test:automation` buduje build testowy i uruchamia `scripts/smoke-automation.mjs` w osobnym katalogu tymczasowym z atrapami Claude/Codexa, bez wywoływania modeli. Sprawdza prawdziwe połączenie MCP, formularze, zadania, wyniki, wiadomości, pauzę, tworzenie zwykłego gridu bez MCP i zapis danych. Zrzuty ekranu pozostawia w katalogu wskazanym w wyniku testu. Wymaga Node.js 22 lub nowszego oraz sesji graficznej (okno pozostaje poza ekranem).
