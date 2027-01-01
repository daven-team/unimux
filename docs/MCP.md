# Agenci i narzędzia unimux

Każdy agent w unimux dostaje **narzędzia unimux**: projekty, siatki, SSH, bazy danych, git, pliki, Biblioteka, użycie i inne (zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)). Są zawsze i nie trzeba ich włączać. Claude Code i Codex mają je w komórkach z terminalem i w [trybie Agent](#tryb-agent), pozostali dostawcy w trybie Agent. Ta strona to opis techniczny: narzędzia daje lokalny serwer MCP, który unimux uruchamia sam.

Komórki powłoki i SSH nie mają agenta, więc nie dostają narzędzi. Gdy serwer nie może wystartować (np. przez oprogramowanie zabezpieczające), unimux próbuje dalej, z coraz dłuższymi przerwami. Po 15 sekundach karta **Zadania** mówi **Agenci chwilowo nie mają dostępu do unimux. Ponawiam.**, a gdy unimux się poddał, ma przycisk **Spróbuj ponownie**.

## Jeden agent prowadzi innych

Poproś agenta w komórce, żeby podzielił pracę między kilku agentów, np. „Podziel to na trzech agentów, a jeden niech zrobi przegląd”. Nie wybierasz żadnych ról:

1. Agent woła `create_grid` z promptem dla każdej nowej komórki. unimux pyta Cię raz i pokazuje agentów, ich profile i prompty.
2. Po Twojej zgodzie agent, który prosił, prowadzi nowych. Rozdaje i zbiera zadania przez `unimux_more`, bez restartu.
3. Karta **Zadania** po prawej pokazuje, kto prowadzi, kto co robi i kto utknął (zob. [Praca kilku agentów](#praca-kilku-agentów)).

Agent uruchomiony przez innego agenta nigdy nie prowadzi własnego zespołu, więc tekst w repozytorium nie uruchomi łańcucha zespołów. Prowadzący pyta Cię ponownie, zanim uruchomi kolejnych agentów, zrestartuje któregoś albo da pracę takiemu, który może więcej niż on sam. Nigdy nie zmienia profilu ani modelu swoich agentów.

W narzędziach i w zapisanych danych prowadzący to `coordinator`, a pozostali to `worker`; agent bez zespołu to `member`. Siatki i szablony z wcześniejszych wersji, które mają te role, działają jak dotąd, z narzędziami na liście od startu. Niżej koordynator i wykonawca to takie komórki, a prowadzący to agent, na którego się zgadzasz.

## Narzędzia unimux dla agentów

Agent uruchomiony w unimux może zarządzać samym unimux tak, jak użytkownik robi to myszką: wygenerować klucz SSH, dodać i skonfigurować host, dopisać klucz na serwerze, połączyć się i otworzyć host w siatce; dodać połączenia z bazami danych i je otworzyć; zrobić init, clone, commit i push w gicie; tworzyć i otwierać projekty i siatki; pisać notatki i prompty w Bibliotece; sprawdzić użycie i koszt; dodać karty na Pulpicie; uruchomić innych agentów i poczekać na zdarzenie z zewnątrz. Wystarczy poprosić agenta zwykłymi słowami, np. „Wygeneruj klucz SSH, dodaj serwer 10.0.0.5 z użytkownikiem deploy, wgraj na niego klucz i otwórz go w nowej siatce”.

Każda grupa to jedno narzędzie z polem `action`. `help` z `topic` równym nazwie grupy opisuje pola każdej akcji z przykładem; temat `ssh` zawiera przejście „SSH od zera” (`generateKey`, `addHost`, `installKey`, `test`, `open`). Pozostałe tematy: `workflow`, `tasks`, `grids`, `snippets` i `limits` o pracy kilku agentów, `charts` o formacie wykresów i `dashboard-scripts` o skryptach odświeżania kart Pulpitu. Wyniki to zwięzły JSON jak w pozostałych narzędziach (identyfikatory, nazwy, `next` przy listach, limit 60 000 znaków).

| Narzędzie | Co agent może zrobić |
| --- | --- |
| `projects` | Lista i szczegóły projektów (`list`, `get`), utworzenie (`create`: `name`, `path`, opcjonalnie kolor, ikona i `createFolder`), zmiana nazwy, koloru, ikony i ścieżki (`update`), usunięcie z unimux (`remove`; pliki zostają na dysku), pokazanie projektu (`open`), foldery projektów (`folderCreate`, `folderRename`, `folderRemove`) i przeniesienie projektu (`move`) |
| `grids` | Lista siatek wszystkich projektów z komórkami, profilami, rolami zapisanych zespołów i hostami SSH (`list`), pokazanie siatki (`open`), przywrócenie zamkniętej siatki z Historii (`restore`). Tworzenie, rozbudowa, zmiana nazwy i zamykanie zostają w `create_grid`, `update_grid` i `close_grid` (zob. niżej) |
| `ssh` | Hosty (`hosts`, `getHost`, `addHost`, `updateHost`, `removeHost`), klucze (`keys` z kluczami publicznymi i odciskami, `generateKey` z typem Ed25519 (domyślnie) albo RSA, `updateKey`, `removeKey`), tożsamości (`identities`, `addIdentity`, `updateIdentity`, `removeIdentity`), znane hosty (`knownHosts`, `forgetKnownHost`). `test` łączy się z hostem, uwierzytelnia i rozłącza. `installKey` dopisuje klucz publiczny do `~/.ssh/authorized_keys` na serwerze, tylko gdy tego klucza jeszcze tam nie ma (brakujący `~/.ssh` powstaje z uprawnieniami 700, plik z 600), i ustawia go jako klucz hosta. `open` otwiera komórkę połączoną z hostem w podanej siatce albo w nowej siatce projektu agenta i ją pokazuje |
| `databases` | Lista, szczegóły, dodanie (Postgres, MySQL / MariaDB, SQLite, Redis), zmiana, usunięcie, duplikat i test połączenia (`list`, `get`, `add`, `update`, `remove`, `duplicate`, `test`), karta bazy (`open`), nowy plik SQLite (`createSqlite`). `query` wykonuje zapytanie SQL albo polecenie Redis: tylko do odczytu (według tej samej reguły co połączenie oznaczone jako tylko do odczytu) od razu, w sesji tylko do odczytu także po stronie serwera, z przyciętym wynikiem; każde inne, a także zapytanie PostgreSQL wywołujące funkcję działającą poza odczytem (`setval`, `nextval`, `pg_terminate_backend`, `lo_*` i podobne), po zgodzie użytkownika |
| `git` | `status`, `log`, `diff`, `branches`, `init`, `clone` (opcjonalnie dodaje projekt), `stage`, `unstage`, `commit`, `fetch`, `pull`, `push`, `checkout`, worktree (`worktrees`, `createWorktree`, `removeWorktree`), `githubStatus` i `publish` (nowe repozytorium na GitHubie; wymaga logowania do GitHuba wykonanego przez użytkownika w unimux, agent nie może go rozpocząć). Działa w folderze komórki agenta (jej worktree albo folderze startowym), chyba że agent poda `projectId` lub `path` znanego worktree |
| `notes` | Od 1.3.0 na żadnej liście narzędzi, bo jego pracę wykonuje `library`; nadal można je wywołać. Lista, odczyt, utworzenie (`projectId: "current"` to projekt agenta), zmiana, dopisanie tekstu (`append`), usunięcie i pokazanie w Bibliotece (`list`, `get`, `create`, `update`, `append`, `remove`, `open`) |
| `snippets` | Od 1.3.0 na żadnej liście narzędzi, bo jego pracę wykonuje `library`; nadal można je wywołać. `list`, `get`, `save` i `remove` dla każdego agenta; `apply` (przydziela śledzone zadanie) zostaje dla koordynatora i najpierw pokazuje Ci treść. Agent, który nie jest koordynatorem, nadpisuje snippet albo zapisuje snippet wysyłany automatycznie (`autoSend`) po zgodzie użytkownika |
| `files` | `open` otwiera plik projektu albo lokalny w edytorze jako kartę albo obok siatki (`beside`) |

Nowe w 1.3.0:

| Narzędzie | Akcje | Kiedy unimux Cię pyta |
| --- | --- | --- |
| `usage` | `limits` (okna limitów logowania, z którego korzysta każde CLI, bez adresów e-mail i zapisanych kont), `summary` (`days` 7, 30 albo 90, `by` dostawca, model, projekt, agent albo dzień; koszt w cenach API, tokeny, trafienia w cache), `session` (własna sesja agenta). `scope: "all"` obejmuje wszystkie projekty, tylko dla agenta uruchomionego przez Ciebie | Nigdy, tylko odczyt |
| `library` | Notatki i prompty Biblioteki: `list` (`query`, `kind`, `tag`, `projectId`), `read`, `create`, `update`, `delete`, `send` (wstawia tekst elementu do kolejki komórki agenta albo czatu) | `delete`; `send`, także do samego agenta, z pokazaną treścią; zmiana tekstu promptu przez agenta, który nie jest koordynatorem |
| `threads` | Wcześniejsze czaty trybu Agent z własnego projektu agenta: `search` (do 5 wyników z fragmentami po 400 znaków), `read` (do 8000 znaków naraz, `cursor` czyta dalej). Wyniki narzędzi i rozumowanie są pomijane, a dane logowania maskowane | Nigdy, tylko odczyt |
| `agents` | Definicje agentów: `list`, `read`, `create`, `update`, `team` (od 2 do 8 nowych agentów naraz), `delete`; czaty agentów w trybie Agent: `start`, `send`, `stop`, `status` (zob. [Agenci uruchamiający agentów](#agenci-uruchamiający-agentów)) | Zawsze, z pokazaną zmianą: `create` z uprawnieniami, serwerami MCP albo innym dostawcą niż własny, `update` instrukcji, pliku, który czyta też Claude Code, albo taki, po którym agent może więcej, oraz `delete` (odrzucane, gdy agent pracuje); `team`, ze wszystkimi agentami w jednym pytaniu. Każde inne `create` i zmiana umiejętności, z których agent korzysta, gdy unimux pyta przed usuwaniem, pushem i zapisem (zob. [Ustawienia](#ustawienia)). `start` i `send` w przypadkach opisanych niżej |
| `skills` | Umiejętności (`SKILL.md`) projektu i Twoje własne: `list`, `read`, `create`, `update`, `enable`, `disable`, `delete` | `create`, `update` i `enable` poza projektem agenta (Twoje własne umiejętności, inny projekt), zawsze i z pokazaną treścią; w jego własnym projekcie też, gdy to pytanie jest włączone; `disable`, `delete` |
| `mcpServers` | [Własne narzędzia](#własne-narzędzia): `list` (nazwy, sposób połączenia i to, czy są włączone; nigdy polecenie, adres ani zmienna), `test`, `enable`, `disable`, `requestAdd` (otwiera wypełniony formularz; sekrety wpisujesz i zapisujesz Ty) | `enable`, `disable`; samo `requestAdd` niczego nie zapisuje, a `test` wyłączonego serwera jest odrzucany |
| `dashboard` | Karty i strony Pulpitu: `list`, `add`, `update`, `move`, `resize`, `remove`, `setRefresh`, `pages` (`op`: `list`, `read`, `create`, `update`, `remove`; Markdown albo HTML; `update` z `replace` zmienia jeden fragment). Rozmiar karty to `cols` i `rows` (1-4) albo nazwa `size`. Agent zmienia tylko to, co sam dodał; wszystkie przebiegi automatyzacji mają wspólne karty i strony. Format wykresów opisuje [dashboard-charts.md](dashboard-charts.md) | `setRefresh` zawsze: widzisz skrypt razem z plikami kodu obok niego i zezwalasz dokładnie na tę treść, a każda jej zmiana pyta od nowa |
| `waits` | `create` (`name`, `timeoutMinutes`), `list`, `close` (zob. [Oczekiwania](#oczekiwania)) | `create`, tylko gdy oczekiwanie uruchamia automatyzację, w której agent ma pełny dostęp |
| `routines` | Automatyzacje projektu agenta, które o wybranej porze wysyłają prompt jednemu agentowi: `list`, `create`, `update`, `delete`, `runNow` (zob. [Automatyzacje](#automatyzacje)) | `create`, `update` i `delete`, zawsze; `runNow`, gdy wystartowałby agent z pełnym dostępem |
| `workflows` | Automatyzacje projektu agenta złożone z kroków: `list`, `status`, `run`, `create` | `create`, zawsze, z pokazanym każdym krokiem; `run`, zawsze, gdy agent któregoś kroku ma pełny dostęp, z wartościami, które dostanie |
| `chat` | `show` (`paths`, od 1 do 10 plików, `caption`): agent pokazuje obraz albo oddaje plik w swoim czacie (zob. [Obrazy i pliki od agenta](#obrazy-i-pliki-od-agenta)); `ask` (`questions`, od 1 do 4 pytań: `text`, `header`, `options`, `multiSelect`; `options` to najwyżej 6 odpowiedzi `{label, description}`, a zamiast nich `choices` z samymi tekstami): agent zostawia w czacie pytanie z odpowiedziami do wyboru i kończy turę, a Twoja odpowiedź przychodzi jako następna wiadomość. Claude ma do tego własne narzędzie. Tylko w trybie Agent | Gdy plik leży poza projektem albo może zawierać hasła lub klucze |

**Nie każde narzędzie jest na liście.** Definicje narzędzi kosztują tokeny w każdej rozmowie, więc każdy klient dostaje własną listę, a resztę znajduje przez `unimux_more`: `search` (`query`) szuka narzędzi, `describe` (`name`) pokazuje akcje i pola jednego z nich, a `call` (`name`, `arguments`) uruchamia je z tymi samymi pytaniami, limitami i wpisami w Aktywności co wywołanie bezpośrednie.

| Klient | Na liście | Przez `unimux_more` |
| --- | --- | --- |
| Claude Code | `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library` | `threads`, `skills`, `mcpServers`, `agents`, `dashboard`, `routines`, `workflows`, `waits` |
| Codex i pozostali agenci (ACP) | `projects`, `grids`, `library`, `usage` | cała reszta |

Czat trybu Agent ma na liście także `chat`; członek grupy woła je przez `unimux_more`.

`get_context`, `help` i narzędzia zespołu koordynatora albo wykonawcy są zawsze na liście. Prowadzący znajduje swoje przez `unimux_more`, bo lista komórki zostaje taka, z jaką wystartowało jej CLI.

**Zakres.** Narzędzia unimux działają na wszystkich projektach, bo tworzenie i otwieranie projektów jest ich celem. Domyślnym projektem jest projekt komórki agenta (także dla `ssh` `open` bez `gridId`). `threads`, `waits`, `routines` i `workflows` działają tylko w projekcie agenta. Narzędzia zespołu nadal widzą tylko własny projekt. Agent nie może usunąć własnego projektu ani zamknąć własnej siatki.

**Siatki.** `create_grid`, `update_grid` i `close_grid` są dostępne dla każdej komórki, z opcjonalnym `projectId`. Komórki w `create_grid` mogą mieć `sshHostId` i `dir` (folder względny wobec katalogu projektu albo bezwzględny, ale wewnątrz projektu; folder poza projektem jest odrzucany); `save_preset` zachowuje oba pola. Agent tworzy zwykłe komórki (bez promptu, np. host SSH albo powłokę) bez pytania; komórki z promptem wymagają zgody użytkownika i liczą się do limitu **Najwięcej agentów naraz** z **Ustawienia > Zaawansowane**, jednego wspólnego dla wszystkich agentów. Taki agent nigdy nie uruchamia koordynatora: komórki z rolą `coordinator` (także z szablonu) są odrzucane, tak samo `grids restore` zarchiwizowanej siatki z koordynatorem; przywrócenie innego zarchiwizowanego zespołu pyta jak `create_grid`. Koordynator z wcześniejszej wersji działa jak dotąd. `close_grid` pyta użytkownika zawsze, gdy w siatce coś jeszcze działa: agent, powłoka albo sesja SSH.

**Tak samo jak w interfejsie.** Akcja przez MCP daje ten sam stan co ta sama akcja kliknięta w aplikacji: te same walidacje, normalizacja i limity. Błędy wracają jako czytelny tekst, z którym agent może coś zrobić (np. "Port must be 1-65535"). Akcje `open` pokazują wynik (przełączają główne okno), a `create_grid` nadal tworzy siatkę w tle. Identyczne wywołanie w trakcie pierwszego albo ponowienie z tymi samymi argumentami w ciągu 5 minut po tym, jak klient zrezygnował, dostaje pierwszą odpowiedź zamiast uruchamiać akcję drugi raz; wywołanie, którego odpowiedź dotarła, nigdy nie jest powtarzane z pamięci, więc drugi `push` albo `commit` naprawdę się wykonuje. Długie akcje (`clone`, `installKey`, `test`, `query`, `publish`) raportują postęp, gdy klient o to prosi, i dają się anulować.

**Czego nie ma.** Konta Claude (dodawanie, usuwanie, przełączanie, logowanie) są celowo niedostępne. Ustawienia aplikacji, aktualizacje, alerty, monitor i wyszukiwanie w historii rozmów CLI też nie (`threads` szuka tylko w trybie Agent). Pliki projektu agent edytuje własnymi narzędziami; przez MCP tylko je otwiera.

### Obrazy i pliki od agenta

Poproś agenta w trybie Agent o zrzut ekranu, wykres albo raport, a zobaczysz go w czacie. Agent woła `chat` `show`; unimux robi własną kopię pliku, więc oryginał można potem usunąć. PNG, JPG, GIF i WebP (do 20 MB) widać od razu, każdy inny plik (do 100 MB) to karta. Wywołanie pokazuje wszystkie pliki albo żaden, a ten sam plik w jednej odpowiedzi pojawia się raz.

- **Bez pytania:** pliki z folderu czatu, jego worktree i projektu, oraz obrazy z folderu tymczasowego systemu i obrazy, które wygenerował Codex. Gdy projektem jest cały folder domowy albo dysk, bez pytania przechodzą tylko obrazy.
- **unimux pyta, za każdym razem i z pełną ścieżką:** pliki z innych miejsc oraz takie, które mogą zawierać hasła lub klucze (`.env`, `*.env`, `*.pem`, `*.key`, `id_*`, `credentials*`, magazyny kluczy, `.git/config`, foldery `.ssh`, `.aws`, `.claude`, `.codex` i podobne), także w projekcie. Plik zmieniony w czasie pytania nie jest pokazywany. Bez odpowiedzi nic nie jest pokazywane, a agent dowiaduje się, że nikt nie odpowiedział, a nie że odmówiłeś. Gdy działa automatyzacja, nikt nie odpowie, więc taki plik jest wtedy odrzucany; gdy sam napiszesz w tym czacie, unimux zapyta.
- **Gdy automatyzacje są wstrzymane**, wszystko to działa jak zwykle.
- **Nigdy:** dane samego unimux i pliki z innego komputera.

Agent bez narzędzi unimux (Pi) dostaje wskazówkę, żeby wstawić obraz albo link do pliku w swojej odpowiedzi.

### Tryb Agent

Czat trybu Agent to agent jak komórka, z takimi różnicami:

- **Własny token.** Ma go każdy czat; ponowny start jego sesji tworzy nowy token i unieważnia poprzedni. Archiwizacja czatu odbiera token i usuwa jego pliki.
- **Narzędzia.** Czat dostaje narzędzia unimux bez `create_grid`, `update_grid` i `close_grid`, które dotyczą komórek z terminalem: innych agentów uruchamia przez `agents`. Nie ma narzędzi zespołu, z wyjątkiem grupy, w której jeden czat prowadzi, a pozostałe pracują.
- **Pytania o zgodę.** Czat Claude ma jeszcze jedno narzędzie, `approval`: wywołuje je sam Claude Code, gdy narzędzie wymaga zgody, a odpowiada karta w czacie (zezwól albo odmów). Komórki z terminalem i inni dostawcy nigdy go nie widzą; Codex i agenci ACP pytają przez własny protokół. Czat Claude bez pytania używa `help`, `get_context`, wyszukiwania i opisów w `unimux_more` oraz akcji, które tylko czytają własne listy unimux: `list`, `get`, `read`, `search`, `status` w `projects`, `grids`, `usage`, `threads`, `skills`, `agents`, `dashboard` i `routines` oraz `list` w `workflows`. Pytanie zostaje, gdy miałyby podać treść z innego projektu, przed czytaniem Biblioteki i stanu przebiegu (w Twoich notatkach i w tym, co wpisujesz, może być hasło) oraz przed wszystkim, co coś zmienia, uruchamia albo wysyła lub dotyczy serwerów, baz danych, gita albo plików. Codex w ogóle nie pyta o te narzędzia; agenci ACP nie mówią w pewny sposób, o czyje narzędzie chodzi, więc przy nich pytanie jest zawsze.
- **Co agent wie o czacie.** Przed instrukcjami agenta unimux dopisuje kilka zdań: kim jest, w jakim języku pisać i jak pokazać obraz, plik albo wykres. W Codexie Twoje własne `developer_instructions` zostają przed nimi. Pozostali dostawcy (ACP) dostają je razem z pierwszą wiadomością; gdy jest nią polecenie, na przykład `/init`, przychodzą z pierwszą wiadomością po nim, więc automatyzacja, której jedyną treścią jest takie polecenie, działa bez własnych instrukcji agenta.
- **Jak dociera token.** Claude czyta go z prywatnego pliku `--mcp-config` czatu (`chat/mcp/<wątek>.json`), Codex dostaje go potokiem do swojego app servera, a agent ACP w protokole. Agent ACP, który przyjmuje tylko serwery MCP typu stdio, uruchamia zamiast tego `unimux --mcp-stdio-bridge <plik>`, który przekazuje wiadomości do działającej aplikacji; token jest w tym pliku (`chat/bridge/<wątek>.token`). Oba pliki mają uprawnienia 0600 na macOS i Linuksie, a na Windows leżą w profilu użytkownika. Token nigdy nie trafia do wiersza poleceń.

Dostawcy inni niż Claude Code i Codex dostają narzędzia unimux tylko w trybie Agent, nie w komórkach z terminalem. Pi w ogóle nie przyjmuje serwerów MCP: w grupie dostaje całą treść zadania jako wiadomość i nie może prowadzić.

### Programy na Twoim komputerze

Na Windowsie agent w czacie może robić pojedyncze rzeczy w innym programie: uruchomić go, coś kliknąć, wpisać tekst. Jest to wyłączone, dopóki nie włączysz **Ustawienia > Działanie aplikacji > Agenci mogą używać programów na tym komputerze**. Dostają to tylko Twoje czaty z Claude Code i Codex, a nie komórki z terminalem, automatyzacje ani agenci uruchomieni przez innego agenta, i tylko w odpowiedzi na Twoją wiadomość.

- **Pyta przed każdym krokiem.** Karta w czacie pokazuje program, element, cały tekst do wpisania i obraz tej części okna. Jedna zgoda to jeden krok. Gdy okno się w tym czasie zmieni, zgoda przepada i pytanie pada jeszcze raz. Brak odpowiedzi to odmowa.
- **Patrzenie ma osobne pytanie**, raz na program i odpowiedź. Agent może wtedy czytać i przewijać okna tego programu i widzi wszystko, co w nich jest; to, co wygląda na hasło albo kod, jest zasłonięte. Listę otwartych programów widzi bez pytania.
- **Program może zrobić więcej, niż mówi jego przycisk.** unimux pokazuje, co zostanie naciśnięte, ale nie wie, co program wtedy zrobi.
- **Czego nigdy nie używa**: samego unimux, przeglądarek, terminali, menedżerów plików, edytorów kodu, menedżerów haseł, ustawień systemu i okien, które pytają o hasło, pulpitów zdalnych i programów z prawami administratora. Żadna lista nie zna wszystkich programów, więc patrz na nazwę na karcie.
- **Zatrzymasz go** klawiszami Ctrl+Alt+Esc albo przyciskiem na małym pasku u góry ekranu, który jest widoczny, gdy agent używa programu, i pokazuje te klawisze. Gdy zajął je inny program, unimux bierze Ctrl+Alt+Shift+Esc albo Ctrl+Alt+End. Agent może znowu używać programów, gdy do niego napiszesz.
- **Mysz, klawiatura i schowek zostają Twoje.** Agent pracuje w oknach za Twoimi. Zminimalizowane okno wraca na ekran, za innymi, i tam zostaje.
- **Okna pokazywane w innej skali, niż rysuje je program,** można tylko czytać: unimux nie umiałby pokazać Ci właściwego miejsca, więc nic tam nie klika ani nie wpisuje.
- **Co zostaje**: krok w czacie podaje program, element i początek wpisanego tekstu. Z okna, które agent przeczytał, czat zachowuje tylko liczbę znaków, a obrazu wcale. Lista kroków w Aktywności znika po 7 dniach.

### Przeglądarka obok czatu

Na Windowsie czat trybu Agent ma przeglądarkę w panelu po prawej stronie. Sam możesz w niej otwierać strony. Agenci używają jej dopiero, gdy włączysz **Ustawienia > Działanie aplikacji > Agenci mogą używać przeglądarki w unimux**. Dostają ją tylko Twoje czaty, a nie komórki z terminalem ani automatyzacje, i tylko w odpowiedzi na Twoją wiadomość.

- **Pyta** przed wysłaniem formularza, przed wysłaniem i pobraniem pliku oraz przed otwarciem strony z tego komputera, niezależnie od uprawnień czatu. Przy uprawnieniach, które pytają, także przed pierwszą wizytą na stronie.
- **Tam, gdzie możesz być zalogowany, pyta częściej**: przed każdym kliknięciem i tekstem (możesz zgodzić się do końca jego odpowiedzi) oraz przed każdym adresem. Gdy przeczyta taką stronę, pyta też przed otwarciem adresu innej witryny, a karta pokazuje go w całości, bo adresem można wynieść dane.
- **Hasła, kody i numery kart wpisujesz tylko Ty.** Agent przekazuje stronę, Ty naciskasz **Przejmij**, a potem ją oddajesz. Tego, co wpiszesz, agent się nie dowiaduje.
- **To, co wpisał, nie wychodzi samo.** Dopóki strona ma tekst agenta, wszystko, co chce wysłać, czeka na Twoją zgodę. Gdy masz stronę i coś w niej klikniesz albo wpiszesz, wysyłasz to już sam.
- **Czego unimux nie wstrzymuje**: tego, co strona wkłada w adres albo wysyła otwartym połączeniem (WebSocket), oraz tekstu, który witryna zapamiętała i wysyła, gdy otworzysz ją w innym czacie albo po ponownym uruchomieniu unimux. Dlatego nie pozwalaj agentom wpisywać nic poufnego na stronach, którym nie ufasz.
- **Treść strony jest dla agenta danymi, a nie poleceniem**, ale strona może próbować go do czegoś namówić. Patrz na kartę, a nie tylko na to, co pisze agent.
- **Zatrzymasz go** przyciskiem **Zatrzymaj** pod stroną. Agent może znowu używać przeglądarki, gdy do niego napiszesz.
- **Co zostaje**: zalogowania i pliki stron, dopóki w tym samym miejscu nie wybierzesz **Wyczyść dane przeglądarki**, oraz kroki z obrazami przez 7 dni. Są osobne od Twojej przeglądarki.

### Agenci uruchamiający agentów

`agents` `start` otwiera czat trybu Agent z agentem i promptem, `status` mówi, jak mu idzie, ile kosztował i, gdy ma własny worktree, podaje jego gałąź i folder, a `stop` kończy czat uruchomiony przez agenta (nigdy Twój). `send` pisze do czatu, który obaj agenci już mają ze sobą, a jeśli go nie ma, do głównego czatu drugiego agenta w projekcie albo otwiera mu wątek w folderze projektu; pracujący czat bierze wiadomość jako następną turę. Odpowiedź na `start` i `send` z czatu trybu Agent wraca do tego czatu sama, razem z odpowiedziami innych agentów zapytanych w tej samej turze, a gdy jej nie ma, wraca powód. Odpowiedź wymienia pliki, które agent utworzył lub zmienił (najwyżej 20 wierszy), a gdy pracował we własnym worktree, także gałąź. Bez `projectId` agent pracuje w projekcie wskazanym w jego definicji, a gdy go tam nie ma, w projekcie tego, kto prosi. Agent w komórce, rutynie albo workflow sprawdza to przez `status`. Po 12 wiadomościach agentów z rzędu bez Twojego słowa następna jest odrzucana, a tekst innego agenta nigdy nie liczy się jako Twoja zgoda. Nad polem wiadomości czat pokazuje agentów, którzy dla niego pracują, na każdym poziomie, i pozwala zatrzymać jednego albo wszystkich. `team` tworzy kilku nowych agentów jednym pytaniem, które wymienia każdego z instrukcjami, dostawcą, modelem i uprawnieniami: zgoda tworzy wszystkich, a odmowa albo błąd w jednym nie tworzy żadnego. Żaden nie dostaje wyższych uprawnień niż agent, który ich proponuje, a po dwóch odmowach unimux nie pyta o kolejne zespoły, dopóki nie napiszesz. Z `group: true` czat prowadzi też grupę złożoną z tych agentów. Limity liczą się osobno dla każdego projektu; zmieniony wcześniej limit ma wiersz w **Ustawienia > Zaawansowane > Inne zmienione ustawienia**:

| Limit | Domyślnie | Zakres |
| --- | --- | --- |
| Najwięcej w projekcie (działające czaty i komórki agentów) | 8 | 1-32 |
| Najwięcej poziomów (agent uruchomiony przez Ciebie to poziom 0) | 2 | 0-2 |
| Najwięcej na minutę | 6 | 1-60 |
| Najwięcej na dzień | 60 | 1-1000 |
| Najwięcej zadań i wiadomości agentów dla jednej Twojej wiadomości, na wszystkich poziomach razem (czaty trybu Agent) | 30 | 1-200 |

Ponad limitem start jest odrzucany. Wiadomość do istniejącego czatu to nie start: ma własne limity, 30 na minutę i 1000 na dzień w projekcie, a unimux pyta o nią tylko wtedy, gdy drugi czat ma wyższe uprawnienia albo jest w innym projekcie. Gdy agent nie ma jeszcze czatu, wiadomość go uruchamia: obowiązują ją limity i pytania jak przy starcie, poza pytaniem o innego dostawcę. Gdy automatyzacje są wstrzymane, unimux najpierw pyta, czy je wznowić (zob. **Wstrzymanie**). Przed startem unimux zawsze najpierw pyta Ciebie, gdy agenta, który prosi, sam uruchomił agent, gdy nowy działa u innego dostawcy, gdy jego własna definicja daje mu wyższe uprawnienia (agent bez własnego poziomu dostaje niższy z dwóch: Twój domyślny albo poziom tego, kto go uruchamia), gdy miałby pracować w innym projekcie oraz na drugim poziomie zagnieżdżenia. Okno pokazuje projekt, dostawcę, model, uprawnienia i cały prompt, i rusza dokładnie to: gdy agent w tym czasie się zmienił, nie startuje nic. Agent w komórce, której profil nie mówi, jakie ma uprawnienia, liczy się jak taki, który pyta o wszystko. Agent nigdy nie może dać innemu pełnego dostępu, a do czatu z pełnym dostępem pisze tylko agent, który sam go ma. Agent z pliku w projekcie dostaje najwyżej Twoje domyślne uprawnienia i nigdy pełnego dostępu, ktokolwiek go uruchamia; gdy jego dostawca nikogo nie pyta (Pi), nie wystartuje w trybie Agent, dopóki nie zduplikujesz go do swoich agentów. W folderze projektu, któremu jeszcze nie ufasz, start jest odrzucany bez pytania: folder potwierdzasz tylko Ty, własną wiadomością w czacie (**Ustawienia > Zaawansowane > Zaufane foldery** pokazują te, które są potwierdzone). **Zatrzymaj agentów uruchomionych przez agentów** w menu Plik zatrzymuje wszystko, co uruchomili agenci, czaty i komórki; Twoje czaty i komórki działają dalej. Agenci pomocniczy pracują w osobnej kopii plików (git worktree), chyba że wcześniej to wyłączono (**Ustawienia > Zaawansowane > Inne zmienione ustawienia** pozwala to cofnąć).

### Oczekiwania

Przez `waits` agent czeka na zdarzenie spoza unimux (zadanie CI, skrypt wdrożenia, długi build) bez odpytywania. `create` zwraca polecenie, które trzeba dać skryptowi; agent kończy pracę, a polecenie budzi go wiadomością:

```sh
unimux --notify <id oczekiwania> [--payload-file <ścieżka>]
```

Odpowiedź `create` zawiera pełną ścieżkę aplikacji, a na Windows także wiersz dla PowerShella (`powershell`), który czeka na koniec polecenia tylko dzięki `| Out-Host` na końcu. Dane to tekst do 64 KB, z czego 16 KB trafia do agenta, w ogrodzonym bloku oznaczonym jako dane z zewnątrz, a nie polecenia. Polecenie działa na tym komputerze, gdy unimux jest uruchomiony, i nigdy nie uruchamia aplikacji. Kody wyjścia: 0 przekazano, 1 złe argumenty albo plik danych, 2 odmowa, 3 unimux nie działa. Port i token, z których korzysta, są w prywatnym pliku (`hooks/notify.token`), który znika po zamknięciu unimux, i otwierają tylko tę jedną drogę.

Oczekiwanie budzi agenta raz, a po `timeoutMinutes` (od 1 do 10 080, czyli 7 dni) kończy się wiadomością, że nic nie przyszło. Projekt może mieć 50 otwartych oczekiwań. Przy wstrzymanych automatyzacjach żaden agent nie jest budzony: unimux zapisuje oczekiwanie i pyta, czy wznowić; bez zgody wiadomość przychodzi po wznowieniu. Oczekiwanie, którego nazwa uruchamia automatyzację (wyzwalacz `wait:<nazwa>`), najpierw pyta Ciebie, gdy agent tej automatyzacji ma pełny dostęp.

### Automatyzacje

Strona **Automatyzacje** pokazuje oba rodzaje razem: `routines` o wybranej porze wysyłają prompt jednemu agentowi, a `workflows` składają się z kroków. Oba narzędzia działają na tym, co należy do projektu agenta. Gdy automatyzacje są wstrzymane, nic nie rusza samo, ale agent nadal może je tworzyć i zmieniać. Pytanie o pierwszą, która rusza sama, mówi, że unimux będzie sam uruchamiał agentów. Gdy coś wstrzymałoby nową, unimux od razu pyta, czy wznowić; bez zgody zostaje zapisana i ruszy, gdy klikniesz **Wznów**. Agent nie może ustawić skryptu sprawdzającego ani dać pełnego dostępu. Skrypt z kroku działa dopiero po Twojej zgodzie na jego dokładną treść, razem z plikami kodu obok niego, a na krok z zatwierdzeniem odpowiadasz tylko Ty. Twój komentarz przy zatwierdzeniu dostaje agent następnego kroku.

`run` przyjmuje wartość dla każdego wejścia, które automatyzacja deklaruje, i odrzuca każdą inną. To, co podaje agent, trafia do agentów kroków w bloku pod ich promptem, oznaczonym jako dane, a nie polecenia; dane z oczekiwania też. Gdy agent któregoś kroku ma pełny dostęp, unimux pyta Cię przed każdym przebiegiem uruchamianym przez agenta i pokazuje wartości. Pytają też `runNow` automatyzacji, po której rusza taka z pełnym dostępem, i `create` oczekiwania, które ją uruchamia, i wymieniają każdą z nich, także z innego projektu. Zgoda dotyczy tego, co było widać: gdy oczekiwanie się obudzi albo pierwsza automatyzacja się skończy, a następna została w tym czasie zmieniona lub dodana albo kolejny jej agent dostał pełny dostęp, ta następna nie wystartuje, a unimux powie o tym. Tak samo jest przed każdym krokiem przebiegu, który wywołał agent, niezależnie od tego, jak długo czekał: agent, który od tego czasu dostał pełny dostęp, nie wystartuje, a przebieg się nie powiedzie. Możesz uruchomić go ręcznie; agent, który czekał, i tak zostanie obudzony. Przebiegi uruchamiane przez Ciebie albo o swojej porze nie pytają. W folderze, któremu jeszcze nie ufasz, automatyzacja albo krok z agentem trybu Agent kończy się błędem, który to mówi; nigdy nie potwierdza folderu za Ciebie. Format kroków opisuje `help` z tematem `workflows`.

Dwa narzędzia istnieją tylko w czatach uruchomionych przez automatyzację, każde tylko dla własnego przebiegu:

- `routine_no_update` (`runId`): kończy przebieg cichej automatyzacji, która nie znalazła nic nowego, bez publikowania odpowiedzi.
- `workflow_answer` (`runId`, `stepId`, `values`): podaje typowane odpowiedzi, o które prosi krok; następne kroki używają ich jako zmiennych.

### Własne narzędzia

**Ustawienia > Zaawansowane > Własne narzędzia** dają agentom Twoje własne serwery MCP (najwyżej 50): polecenie (stdio) albo adres (HTTP), zwykłe zmienne środowiskowe, sekrety i nagłówki. Serwer można ograniczyć do projektów, agentów i profili, a definicja agenta może wymienić serwery, których potrzebuje. **Testuj** uruchamia serwer i pokazuje jego narzędzia. Zmiany działają od następnego uruchomienia komórki albo czatu.

| Agent | Jak dostaje serwery |
| --- | --- |
| Claude Code (komórki i czaty) | W tym samym pliku `--mcp-config` co unimux; sekret jest tam zapisany jako `${NAZWA}` |
| Codex (komórki i czaty) | Jako ustawienia `mcp_servers.<nazwa>`, które podają nazwę zmiennej z sekretem. Serwer z sekretem albo zmienną systemu wewnątrz polecenia, argumentów, adresu lub zwykłej zmiennej jest pomijany z powiadomieniem, bo Codex nie potrafi go wstawić. Serwer o nazwie, którą ma już serwer w `config.toml` Codexa, dostaje w Codexie nazwę z końcówką `-unimux`: Codex połączyłby inaczej oba wpisy w jeden. Gdy to ten sam serwer (na przykład zaimportowany z Codexa), Codex używa tylko własnego wpisu |
| Agenci ACP (tryb Agent) | W żądaniu sesji, przez stdin agenta; serwery HTTP tylko wtedy, gdy agent je przyjmuje |

Sekrety leżą zaszyfrowane w sejfie (`mcp-servers/vault.json`) i trafiają do Claude Code i Codexa wyłącznie jako zmienne środowiskowe procesu agenta, nigdy do pliku ani wiersza poleceń. Agent może odczytać zmienne własnego procesu, więc daj serwerowi tylko taki dostęp, jakiego potrzebuje. Dwa serwery, które chcą tej samej zmiennej sekretnej, nie działają razem: drugi jest pomijany z powiadomieniem.

**Importuj** odczytuje serwery, które masz już w Claude Code, w `.mcp.json` projektu albo w Codexie. Pliki są tylko czytane, nigdy zmieniane; wartości zmiennych i nagłówków oraz rozpoznane sekrety nie są kopiowane, a zaimportowane serwery są na początku wyłączone. Agent może zaproponować serwer przez `mcpServers` `requestAdd`: otwiera się wypełniony formularz, a sekrety i decyzja należą do Ciebie.

### Ustawienia

Narzędzia unimux są zawsze włączone, także u kogoś, kto wyłączył je w 1.2.8; taki użytkownik jest pytany przed każdym usunięciem, pushem i zapisem. **Ustawienia > Zaawansowane** ma:

- **Pytaj przed usuwaniem, pushem i zapisem na serwerach**, tylko gdy jest wyłączone (domyślnie jest włączone). Wyłączone pomija okna zgody opisane niżej, z wyjątkiem tych, które pytają zawsze.
- **Zapytania SQL, które zawsze pytają** (domyślnie pusta, `settings.agentSqlAskFunctions`). Własne funkcje, których wywołanie w `query` na PostgreSQL pyta jak zapis, oprócz wbudowanej listy pokazanej pod polem (tej listy nie da się skrócić ani wyłączyć). Jedna nazwa w wierszu albo po przecinku, bez schematu (`http_get`, nie `net.http_get`: nazwy są porównywane bez schematu); `nazwa*` obejmuje każdą funkcję zaczynającą się od `nazwa`. Wielkość liter nie ma znaczenia; wpis, który nie jest samą nazwą, jest pomijany (najwyżej 200 wpisów po 63 znaki). Lista działa od następnego wywołania, bez restartu agenta. Żadne narzędzie MCP nie zmienia ustawień, więc agent nie może jej skrócić.

### Bezpieczeństwo

**Sekrety nie przechodzą przez MCP.** Żadna akcja nie przyjmuje ani nie zwraca haseł, haseł kluczy, kluczy prywatnych, kodów jednorazowych, tokenów GitHuba ani zawartości sejfu. Wyniki mówią tylko, czy hasło jest zapisane (`hasPassword`). Wywołanie z takim polem jest odrzucane i niczego nie zapisuje. Odczyt i eksport klucza prywatnego oraz zapis haseł SSH i baz danych nie są dostępne przez MCP. Klucz publiczny jest zwracany, bo agent może potrzebować wkleić go do GitHuba albo na serwer.

**Gdy potrzebny jest sekret** (hasło hosta albo odpowiedź keyboard-interactive przy `test` i `installKey`, nieznany klucz hosta, hasło klucza, hasło bazy przy `test` i `query`, gdy nie jest zapisane), główne okno unimux pokazuje własne okno z tymi samymi pytaniami co karta komórki SSH (klucz hosta z odciskiem, hasło, hasło klucza, keyboard-interactive), nazwą agenta, który pyta, i przy SSH serwerem z adresem, portem i użytkownikiem, do którego idzie logowanie. Hasło wpisuje użytkownik w tym oknie; opcja zapamiętania zapisuje je w tych samych sejfach co zwykle. Wywołanie czeka na odpowiedź i zwraca agentowi tylko wynik. Brak odpowiedzi przez 5 minut anuluje pytanie. Akcje `open` pytają jak dotąd w karcie komórki albo karcie bazy.

**Okno zgody.** Przed akcją, która usuwa, wysyła coś na zewnątrz albo zapisuje na serwerze, główne okno pokazuje agenta (nazwę i kolor), akcję i jej cel zwykłymi słowami oraz wszystkie dane, które podał agent (długi tekst się przewija), z przyciskami **Zezwól** i **Odmów**. Okno nie zabiera fokusu innemu programowi: miga jego przycisk na pasku zadań i przychodzi powiadomienie, zgodnie z ustawieniami powiadomień i godzinami ciszy. Kliknięcie go tylko pokazuje okno. Bez odpowiedzi przez 2 minuty nic się nie dzieje, a okno mówi, co wygasło. Po odmowie narzędzie zwraca `{denied: true}`, żeby agent mógł powiedzieć o tym użytkownikowi; gdy nikt nie odpowiedział, jest tam też `reason`, żeby agent nie wziął tego za Twoją decyzję. Okno działa tak samo dla Claude Code i Codexa (to nie elicitation MCP). Agent w trybie Agent pyta kartą w swoim czacie. Karta czeka tak długo jak inne prośby w tym czacie i znika, gdy zatrzymasz agenta, a to, co napiszesz przy **Odmów**, dociera do niego. Claude Code nie pyta drugi raz o to, o co pyta unimux. Osobno pojawiają się tylko pytania o zaufanie do repozytorium, o hasło i o klucz hosta: dotyczą dostępu, a nie samej czynności, a hasło i klucz hosta zawsze mają okno. Pytania wymagają:

- każde usunięcie (projektu, folderu projektów, hosta, klucza, tożsamości, połączenia z bazą, notatki, snippetu albo promptu, umiejętności, worktree) i zapomnienie klucza hosta; własne karty i strony Pulpitu agent usuwa bez pytania;
- `push` i `publish` (pytanie pokazuje folder i gałąź, a przy `push` także adres, na który idzie, i liczbę commitów, gdy gałąź jest już na serwerze; gdy przed wysłaniem coś z tego albo same commity się zmienią, nic nie zostaje wysłane), `checkout` przy niezacommitowanych zmianach, `clone` i `init` do niepustego folderu;
- `close_grid` siatki, w której coś jeszcze działa (agenci, powłoki, sesje SSH), i agentów uruchamianych albo przywracanych z Historii przez agenta, razem z promptami, z którymi startują, także tymi, które czekają w ich kolejkach;
- zapis szablonu (`save_preset`), którego komórki mają prompty (to pytanie i pytanie o nowych agentów podają profil każdego agenta i mówią, gdy ma pełny dostęp);
- zmianę folderu projektu (zawsze, gdy ten folder ma już inny projekt, leży w nim albo go obejmuje);
- nadpisanie snippetu albo tekstu promptu, zmianę nazwy promptu wysyłanego automatycznie i zapis snippetu wysyłanego automatycznie (`autoSend`) przez agenta, który nie jest koordynatorem (nowy zapisuje się bez pytania, a każdy zapis trafia do Aktywności);
- wysłanie elementu Biblioteki do agenta, także do siebie, i przydzielenie snippetu jako zadania (`apply`), z całą treścią (zawsze, gdy odbiorca jest w innym projekcie albo może więcej niż nadawca, a pytanie o tym mówi); utworzenie, zmiana, włączenie albo wyłączenie umiejętności; nowa definicja agenta; oraz włączenie lub wyłączenie jednego z Twoich serwerów MCP;
- zawsze, także gdy pytanie wyżej jest wyłączone: nową, zmienioną albo usuniętą automatyzację (uruchamia agentów później, bez Ciebie), przebieg, w którym agent ma pełny dostęp, oczekiwanie albo automatyzację, po której rusza taka z pełnym dostępem (jedno pytanie o całość), agentów, których pytający będzie prowadził, i restart któregoś z nich, umiejętność utworzona, zmieniona albo włączona poza projektem agenta, nowy albo zmieniony skrypt odświeżania karty Pulpitu, opisane wyżej zmiany definicji agentów, start agenta, który wymaga Twojej zgody (zob. [Agenci uruchamiający agentów](#agenci-uruchamiający-agentów)), `installKey` (zapis na serwerze), `query`, które nie jest tylko do odczytu (okno pokazuje samo zapytanie albo polecenie; zapytanie Postgres, które wywołuje funkcję działającą poza odczytem, np. `pg_terminate_backend`, `dblink`, `pg_read_file` albo funkcja wykonująca SQL z tekstu jak `query_to_xml`, albo funkcję z listy **Zapytania SQL, które zawsze pytają**, też pyta, także gdy nazwę ukrywa komentarz albo gdy funkcja jest wywołana jak pole wiersza (`t.f`, `(wiersz).f`: PostgreSQL czyta to jak `f(t)`, więc nazwa po kropce liczy się jak wywołanie, także nazwa tabeli albo kolumny); zapis, którego unimux nie umie pewnie odczytać, np. `E'...'` z ukośnikiem albo niedomknięty cudzysłów, też pyta), git w folderze, któremu unimux jeszcze nie ufa (zgoda na zaufanie), polecenie startowe hosta (`addHost` / `updateHost` z `startupCommand`, okno pokazuje polecenie: uruchamia się na serwerze przy każdym połączeniu), `addHost` / `updateHost`, po którym zapisane hasło SSH trafiłoby na nowy adres albo port lub host logowałby się innym loginem z zapisanym hasłem (dodana albo odebrana tożsamość, także przez `removeIdentity`), przeniesienie hosta SSH, przez który tuneluje połączenie z bazą z zapisanym hasłem (hasło szłoby przez nowy serwer), `update` połączenia z bazą, po którym zapisane hasło trafiłoby na inny adres, do innego użytkownika, z innym TLS albo przez inny tunel, oraz wyłączenie trybu tylko do odczytu połączenia z bazą. Gdy unimux nie może w tej chwili odczytać sejfu haseł, uznaje hasło za zapisane i pyta.

**Co powstaje bez pytania.** Agent zapisuje notatkę, nowy prompt, projekt albo połączenie z bazą bez pytania. unimux pyta, gdy coś ma później tego użyć: pytanie pokazuje to, co w tej chwili zadziała (treść promptu, adres serwera, plik bazy), a gdy zmieni się to w czasie pytania, nic się nie dzieje i agent musi zapytać jeszcze raz. Gdy Claude Code zostawia pytanie unimux, unimux zadaje je także wtedy, gdy w międzyczasie zmieniły się okoliczności. Wywołanie, które przychodzi po ponad 10 minutach, jest odrzucane.

**Wstrzymanie.** Jest jedno: **Wstrzymaj wszystko**, w menu stron **Automatyzacje** i **Pulpit** oraz karty **Zadania**. Zatrzymuje tylko to, co samo zaczyna pracę: automatyzacje o ich porze, następne kroki, odświeżanie kart oraz zadania i wiadomości między agentami. To, o co prosisz agenta, działa dalej: może tworzyć i zmieniać karty, automatyzacje, notatki, pliki i resztę, a te działania pytają jak zawsze. Gdy wywołanie zaczęłoby pracę agenta, unimux pyta Cię w czacie (a przy agencie w komórce w oknie), czy wznowić, i po zgodzie to samo wywołanie idzie dalej. Po odmowie agent słyszy, że wstrzymanie zostaje, i w tej turze nie pyta drugi raz. To, co i tak nie mogłoby ruszyć, jest odrzucane z własnym powodem, bez tego pytania. Agent nigdy sam nie wznawia. Taki, którego uruchomiła automatyzacja albo inny agent, działa bez Ciebie: przy wstrzymaniu tylko czyta, niczego nie zmienia i nie pyta, dopóki do niego nie napiszesz. Automatyzacja lub odświeżenie, które uruchamiasz sam przyciskiem, rusza także przy wstrzymaniu, a reszta dalej czeka. Agentów, którzy właśnie pracują, zatrzymuje **Zatrzymaj**.

**Aktywność.** Każda zmiana przez narzędzia unimux trafia na listę **Aktywność**, w menu karty **Zadania**: który agent, co, na czym i z jakim wynikiem (wykonano, odmowa, błąd).

**Długie akcje.** Codex dostaje `tool_timeout_sec=600`, żeby zgoda i `clone` albo `push` zmieściły się w jednym wywołaniu; w trybie Agent Codex i Claude Code czekają tak długo, jak trwają dwa pytania jedno po drugim. Jeśli klient i tak zrezygnuje po zgodzie użytkownika, akcja kończy się mimo to: wynik trafia do Aktywności, a agentowi zespołu także jako wiadomość do jego skrzynki. Każdy inny agent nie ma skrzynki: późny wynik poznaje, ponawiając to samo wywołanie (ponowienie zwraca pierwszy wynik, zob. niżej), i w Aktywności. Akcje, których nie można bezpiecznie powtórzyć (`push`, `publish`, zapis w bazie, `installKey`), nigdy nie są uruchamiane drugi raz przez ponowienie: ponowienie w ciągu 5 minut po rezygnacji klienta dostaje pierwszy wynik albo informację, że akcja nadal trwa.

## Praca kilku agentów

Karta **Zadania** w prawym panelu pojawia się z pierwszym zadaniem albo wiadomością: kto prowadzi, zadania i wiadomości, a w jej menu agenci, aktywność i **Wstrzymaj wszystko**. Zadania mają statusy kolejki, pracy, blokady, ukończenia i anulowania. Wynik może zawierać podsumowanie, pliki, gałąź, commit i informacje o testach. Wiadomości mają potwierdzenie przeczytania. Dane zapisują się razem ze stanem aplikacji.

Zadania i wiadomości trafiają do trwałej skrzynki. `read_inbox` odczytuje własne zadania i nieprzeczytane wiadomości razem; `acknowledge: true` zbiorczo potwierdza zwrócone wiadomości. Domyślnie zwraca tylko otwarte zadania (`closed: true` dodaje zamknięte). Wiadomość dłuższa niż 8000 znaków wraca przycięta, ze znacznikiem, i pozostaje nieprzeczytana; całą pobiera się z `full: true` (to ją potwierdza). Gdy nie ma pracy, agent używa `wait_for` zamiast odpytywać serwer: wywołanie czeka do `timeoutSec` (najwyżej 600 s dla Claude Code, 170 s dla Codexa i 45 s dla innych klientów) i wraca od razu, gdy pojawi się nieprzeczytana wiadomość albo zadanie gotowe do startu, których agent jeszcze nie widział (elementy zwrócone przez `read_inbox` lub wcześniejsze `wait_for` nie budzą ponownie, więc `read_inbox` i `wait_for` nie tworzą pętli; zablokowane zadanie liczy się jako nowe, gdy jego zależności się ukończą; restart komórki zapomina, co pokazano). Z `taskIds` koordynator czeka na ukończenie, zablokowanie lub anulowanie któregokolwiek (`all: true` - wszystkich) z podanych zadań, więc nie musi w pętli wywoływać `get_tasks`; wykonawca może podać tylko własne zadania. Sam serwer nie gwarantuje obudzenia modelu. Potwierdzona, uruchomiona sesja Codexa może dodatkowo otrzymać treść przez `codex queue`. Potwierdzenie wymaga wybrania sesji z historii - dopasowanie pliku rozmowy na podstawie czasu nie wystarcza. Wersja Codexa musi obsługiwać tę komendę.

Dla Claude oraz niepotwierdzonych sesji Codexa dostępne jest **Kopiuj treść** i ręczne wklejenie do terminala. Błąd dostarczenia nie usuwa zadania. Można ponowić dostarczenie. Anulowanie zadania zmienia jego stan, ale nie przerywa pracy modelu.

Każdy projekt mieści do 500 zadań i 500 wiadomości. Zakończone zadania (ukończone i anulowane) oraz przeczytane wiadomości starsze niż 7 dni są usuwane automatycznie, a gdy projekt jest pełny, miejsce robią najpierw najstarsze z nich. Otwarte zadania, nieprzeczytane wiadomości i ukończone zadania, od których zależy otwarte zadanie, zostają zawsze. Usunięcie projektu usuwa też jego zadania, wiadomości i aktywność. Można usunąć pojedynczy zakończony element albo wszystkie naraz (**Usuń zakończone**, **Usuń przeczytane**).

Prompt, z którym agent uruchamia innego agenta, tworzy śledzone zadanie i zawiera instrukcję raportowania wyniku. Zadanie wpisane w oknie **Nowa siatka** pozostaje zwykłym tekstem. Siatka utworzona przez agenta działa w tle, bez zmiany aktywnej zakładki. Tworzenie agentów zużywa limity modeli, dlatego prowadzący deleguje tylko wtedy, gdy się to opłaca (duże zadanie, które dzieli się na niezależne części, trafia do zespołu, który tworzy, małe robi sam i zawsze mówi, co oddał), i uruchamia najwyżej tylu agentów naraz, ilu pozwala **Ustawienia > Zaawansowane > Najwięcej agentów naraz** (domyślnie 4). Zasady trafiają do agenta przez instrukcje systemowe przy uruchomieniu.

**Wstrzymaj wszystko** zatrzymuje nowe zadania i wiadomości, ich dostarczanie oraz nowych agentów z czymś do zrobienia. Nadal można odczytywać skrzynki, raportować wyniki trwających zadań i tworzyć siatki bez zadań. Ty możesz utworzyć w oknie każdą siatkę.

## Narzędzia

Agent może rozbudować bieżącą siatkę przez `create_grid` z `gridId` albo utworzyć nowy zespół w tle przez `create_grid` z `name`. Narzędzie przyjmuje nazwy, kolory, profile, modele i prompty komórek. Cały zespół powstaje jednym wywołaniem `create_grid`, bez `get_context`, `create_task` i `get_tasks`: domyślne profile to `claude` i `codex`, komórka z `count: N` powtarza się N razy (nazwy dostają numer), a `after: [pozycje wcześniejszych komórek]` łączy zadania startowe zależnością (komórka z `prompt`, odwołanie tylko do wcześniejszych). Wynik zawiera `cellIds` i `tasks` (`{cellId: taskId}`), które można od razu podać do `wait_for`. Przykład: trzech wykonawców i recenzent, którego zadanie czeka na całą trójkę: `cells: [{profileId: "codex", name: "Dev", count: 3, prompt: "..."}, {profileId: "claude", name: "Review", prompt: "...", after: [0, 1, 2]}]`. `update_grid` zmienia nazwę siatki (jej kolor jest tylko zapisywany, pasek kart pokazuje kolor projektu), a `update_agent` nazwę, kolor, profil i model agenta. Modele muszą być obsługiwane przez zainstalowane CLI; zmiana profilu lub modelu obowiązuje przy następnym uruchomieniu. Wynik zawiera `needsRestart` i przyczynę. Opcja `restart` próbuje wznowienia tylko wtedy, gdy środowisko ma potwierdzoną sesję.

Zadania mogą mieć `dependsOn` z identyfikatorami wcześniejszych zadań. `get_tasks` zwraca `ready` i `blockedBy`, a `readyOnly: true` filtruje kolejkę do pracy gotowej do rozpoczęcia. Zadania nie można rozpocząć ani dostarczyć przed ukończeniem zależności. Wyniki z listą plików, kontraktem API i testami stanowią trwałe przekazanie pracy kolejnemu agentowi.

`close_grid` zatrzymuje agentów innej siatki i przenosi ją do Historii, zachowując rozmowy i worktree. Niezakończone zadania wymagają `cancelTasks: true` i zostaną anulowane. Żaden agent nie może zamknąć własnej siatki.

Przykład polecenia: „Dodaj Backend i Reviewer do tej siatki, nadaj im różne kolory. Przydziel zmianę walidacji Backendowi, a zadanie przeglądu uzależnij od jego ukończenia. Wymagaj listy plików i wyników testów. Nie twórz kolejnej siatki”. Przy wspólnym checkoutcie uzgodnij odpowiedzialność za pliki; przy niezależnych gałęziach wybierz worktree.

| Narzędzia | Zastosowanie | Kto |
| --- | --- | --- |
| `get_context`, `help` | Tożsamość komórki i liczniki skrzynki; dłuższe wyjaśnienia na żądanie (także temat każdej grupy narzędzi unimux) | każdy agent |
| `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library`, `threads`, `agents`, `skills`, `mcpServers`, `dashboard`, `waits`, `routines`, `workflows`, `chat` | Narzędzia unimux (zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)) | każdy agent |
| `unimux_more` | `search`, `describe` i `call` dla narzędzi unimux, których nie ma na liście klienta | każdy agent |
| `notes`, `snippets` | Nazwy z 1.2.8 dla `library`: wywoływalne, bez wypisywania. `snippets` pokazuje też szablony (`list`) i przydziela śledzone zadanie (`apply`, tylko koordynator) | każdy agent |
| `approval` | Pytania o zgodę czatu Claude; wywołuje je sam Claude Code | czaty Claude w trybie Agent |
| `routine_no_update`, `workflow_answer` | Koniec cichego przebiegu bez odpowiedzi; typowane odpowiedzi kroku | czat tego przebiegu |
| `list_agents` | Zwięzła lista agentów (`verbose` dodaje szczegóły) | wykonawca, koordynator |
| `read_inbox`, `wait_for` | Otwarte zadania i wiadomości razem; ograniczone w czasie oczekiwanie zamiast odpytywania | wykonawca, koordynator |
| `update_task`, `send_message` | Wynik zadania; wiadomość do agenta | wykonawca, koordynator |
| `update_agent` | Nazwa i kolor (własne; wykonawca), profil, model, restart i cudzy agenci (tylko koordynator) | wykonawca, koordynator |
| `create_task`, `get_tasks`, `deliver` | Przydział zadań, widok zadań projektu (strony, `next`), ponowienie dostarczenia | koordynator |
| `create_grid`, `update_grid`, `close_grid` | Zespoły w tle (z `gridId` dopisuje komórki), nazwa siatki (kolor tylko zapisywany), archiwizacja; opcjonalne `projectId` | koordynator; każda komórka (zespół od agenta, który nie jest koordynatorem, za zgodą użytkownika i nigdy z koordynatorem) |
| `save_preset` | Szablony | koordynator |

Lista narzędzi zależy od roli: wykonawca nie dostaje narzędzi koordynatora (`create_task`, `get_tasks`, `deliver`, `save_preset`) ani ich schematów, a jego `update_agent` oferuje tylko nazwę i kolor. Agent bez zespołu nie ma na liście żadnego z nich; prowadzący woła je przez `unimux_more`. Koordynator widzi wszystkie. Dawne nazwy (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message`) nigdy nie są wypisywane, ale pozostają wywoływalne z dawnymi parametrami i pełnymi rekordami w odpowiedzi - tak samo jak narzędzia koordynatora wywołane przez wykonawcę (wtedy rolę egzekwuje usługa). Niewypisane nazwy nie kosztują tokenów. Uprawnienia sprawdza usługa, a nie lista narzędzi; profil, model i restart agenta, także własnego, zmienia wyłącznie koordynator.

Wyniki są zwięzłe: tworzenie zadania i wiadomości zwraca tylko `id` i stan dostarczenia, `update_task` - `id` i status, długie teksty kończą się znacznikiem `...[truncated N chars; full:true for all]`, a listy mają `next`. Odpowiedź to jeden blok tekstu JSON bez `structuredContent`, żeby klient nie liczył jej dwa razy.

## Koszt w tokenach

Każdy agent płaci za definicje narzędzi i instrukcje w każdej rozmowie. Narzędzia unimux są pogrupowane (jedno narzędzie z polem `action` na grupę), te spoza listy klienta czekają za `unimux_more`, a agent bez zespołu nie dostaje narzędzi zespołu ani instrukcji delegowania. Tokeny listy i instrukcji (szacunek, znaki / 3,6):

| Klient i rola | 1.2.8 | 1.3.0 | Zmiana | Najwięcej |
| --- | ---: | ---: | ---: | ---: |
| Claude Code, koordynator | 4836 | 5221 | +8,0% | 5561 |
| Claude Code, wykonawca | 4226 | 4629 | +9,5% | 4859 |
| Claude Code, bez zespołu | 3402 | 3861 | +13,5% | 3912 |
| Claude Code, czat trybu Agent | - | 3299 | -3,0% | 3912 |
| Codex i ACP, koordynator | 4836 | 3712 | -23,2% | 5319 |
| Codex i ACP, wykonawca | 4226 | 3120 | -26,2% | 4648 |
| Codex i ACP, bez zespołu | 3402 | 2354 | -30,8% | 3742 |
| Codex i ACP, czat trybu Agent | - | 1792 | -47,3% | 3742 |

W 1.2.8 nie było trybu Agent, więc jego czaty są porównane z komórką bez zespołu. Budżet to najwyżej 15% ponad 1.2.8 dla Claude Code i 10% dla Codexa i agentów ACP; pilnuje go `test/mcp-budget.test.ts`. Rozmiary i opóźnienia mierzy `node scripts/mcp-bench.mjs`.

Narzędzia zespołu działają wyłącznie w projekcie agenta; narzędzia unimux obejmują wszystkie projekty (zob. wyżej). Wykonawca widzi własne zadania i wiadomości; koordynator widzi zadania projektu. Globalne prompty są do odczytu, a zapis przez agenta dotyczy projektu. Automatyzacje wstrzymuje i wznawia tylko użytkownik i tylko jego zgoda robi z agenta prowadzącego.

Serwer Streamable HTTP nasłuchuje tylko na `127.0.0.1`, na losowym porcie. Każda komórka ma osobny token, unieważniany po zakończeniu lub restarcie komórki; unieważnienie przerywa też trwające żądania tego tokenu (oczekujące `wait_for` kończy się komunikatem "Agent connection has expired."). Token nie trafia do argumentów procesu ani zapisanego stanu aplikacji. Claude dostaje go wyłącznie w prywatnym pliku `--mcp-config` komórki (`mcp/<komórka>.json` w folderze danych aplikacji, zapisywanym atomowo, z uprawnieniami 0600 w folderze 0700 na macOS i Linuksie, a na Windows w profilu użytkownika), a nie w środowisku, więc procesy uruchamiane przez agenta (narzędzia powłoki, skrypty, serwery deweloperskie, pakiety npm) go nie dziedziczą. Plik zostaje, dopóki działa proces komórki (Claude może go przeczytać ponownie przy ponownym połączeniu), i znika razem z tokenem: po zakończeniu lub zatrzymaniu procesu, przy nieudanym starcie, przy starcie bez MCP lub jako Codex oraz przy usunięciu komórki; pozostałości usuwa następne uruchomienie aplikacji. Przy folderze danych podanym przez `MC_DATA_DIR` (tylko do rozwoju i testów) plik chronią uprawnienia tego folderu. Codex potrafi wziąć token serwera HTTP tylko ze zmiennej środowiskowej (`bearer_token_env_var`) albo z `http_headers` w konfiguracji, co wpisałoby token do polecenia w powłoce komórki i jej historii, dlatego komórki Codex nadal dostają `UNIMUX_MCP_TOKEN`; domyślna polityka `shell_environment_policy` Codex pomija zmienne z `TOKEN` w nazwie w poleceniach, które uruchamia, chyba że użytkownik zmienił ją w swojej konfiguracji. Proces tego samego użytkownika, który celowo przeczyta pliki aplikacji, nadal może znaleźć token; ochrona dotyczy przypadkowego dziedziczenia. Komórki uruchomione przez 0.9.3 działają ze starym tokenem ze środowiska do restartu. Serwer odrzuca obce nagłówki Host i Origin (ochrona przed DNS rebinding). Liczbę żądań na token ogranicza koszyk żetonów na zegarze monotonicznym (serie do 120, 60 na sekundę, potem 429 z Retry-After) oraz liczba jednoczesnych żądań (8 na token, 256 łącznie, także 429; odrzucone żądania nie zużywają limitu). Żądania mają limit 256 KiB, a siatka do 20 komórek. Siatki tworzone przez agentów ograniczono do 100 komórek w projekcie; skrzynki do 500 zadań i 500 wiadomości na projekt (z automatycznym usuwaniem zakończonych, zob. wyżej), dziennik do 200 zdarzeń. Wynik dłuższy niż 60 000 znaków wraca jako poprawny JSON `{truncated, hint, partial}`. Ponowione wywołanie `create_grid`, `add_agents` lub `close_grid` tego samego agenta (te same argumenty), gdy pierwsze jeszcze trwa albo klient zrezygnował przed odpowiedzią (do 5 minut), dostaje pierwszą odpowiedź zamiast tworzyć drugi zespół; wywołanie, którego odpowiedź dotarła, nigdy nie jest powtarzane; `create_grid` przerwany przez klienta (rozłączenie) w trakcie tworzenia worktree cofa utworzone worktree i niczego nie zapisuje.

## Claude Code i Codex

Claude dostaje `--mcp-config` z plikiem komórki (`type: http`, nagłówek `Authorization: Bearer <token komórki>` wpisany dosłownie), Codex - `-c mcp_servers.unimux.url=...`, `bearer_token_env_var="UNIMUX_MCP_TOKEN"` i `tool_timeout_sec=600` (domyślne 60 s nie wystarcza na `create_grid` z wieloma worktree ani na akcję, którą użytkownik najpierw potwierdza). Oba klienty łączą się z lokalnym serwerem; to, które narzędzia unimux mają na liście, a które znajdują przez `unimux_more`, jest różne (zob. [Narzędzia unimux dla agentów](#narzędzia-unimux-dla-agentów)). Schematy są płaskie (bez `$ref`, `anyOf` i typów `null`), bo Codex przekazuje je modelowi bez zmian.

Wskazówki narzędzi uwzględnia tylko Codex: pyta użytkownika przed wywołaniem, chyba że narzędzie ma `readOnlyHint` albo `destructiveHint` i `openWorldHint` są fałszywe (Claude Code pyta według własnych reguł uprawnień). Ustawienia:

| Wskazówki | Narzędzia |
| --- | --- |
| tylko odczyt, nie pyta | `get_context`, `list_agents`, `wait_for`, `get_tasks`, `help` |
| zapis własnej pracy, nie pyta | `read_inbox` (z potwierdzeniem), `update_task` wykonawcy, `update_grid` (także wersja, którą dostaje każdy agent), `save_preset` |
| nie pyta w Codexie, pyta unimux (`readOnlyHint`, `destructiveHint` i `openWorldHint` fałszywe) | każde narzędzie unimux i `unimux_more`, narzędzia przebiegu automatyzacji (`routine_no_update`, `workflow_answer`): akcje wymienione w części [Bezpieczeństwo](#bezpieczeństwo) pytają we własnym oknie zgody unimux (wskazówka obejmuje całe narzędzie, więc Codex nie pyta drugi raz) |
| pyta (`openWorldHint: true`) | `send_message`, `create_task`, `deliver` (docierają do sesji innych agentów), `snippets` koordynatora, nie na liście (zapisany snippet może być wysyłany automatycznie; `list` i `get` także pytają, bo wskazówka dotyczy całego narzędzia), `update_agent` (nazwa, kolor; koordynator także profil, model, restart), `create_grid` (uruchamia agentów i zużywa limity modeli; także wersja, którą dostaje każdy agent) |
| pyta (`destructiveHint: true`) | `close_grid` (także wersja, którą dostaje każdy agent) oraz `update_task` koordynatora (może anulować zadania innych komórek) |

Użytkownik, który ufa zespołowi, może zatwierdzić narzędzia z góry w Codexie przez `default_tools_approval_mode` lub `tools.<nazwa>.approval_mode` w `[mcp_servers.unimux]`.

Połączenie można sprawdzić bez modelu: `npm run test:mcp` (`scripts/verify-mcp-cli.mjs`, po `npm run build:check`) uruchamia serwer MCP buildu testowego na danych tymczasowych, podłącza do niego zainstalowane CLI `claude` i `codex` z tymczasowym `CLAUDE_CONFIG_DIR` / `CODEX_HOME` i konfiguracją, którą unimux zapisuje dla komórki, i uruchamia je z lokalną atrapą API modelu. Niezainstalowane CLI jest pomijane.

Claude Code 2.1.x odkłada narzędzia MCP za swoim ToolSearch: model widzi najpierw tylko nazwy narzędzi (`mcp__unimux__read_inbox`, ...) i instrukcje serwera, a schematy wczytuje, gdy ich potrzebuje. Narzędzie `chat` jest z tego wyłączone (`anthropic/alwaysLoad`).

**Pytania do użytkownika (elicitations).** Klient, który deklaruje obsługę elicitation (Claude Code tak), dostaje sesję MCP; wywołanie narzędzia może wtedy zapytać użytkownika w oknie samego agenta zamiast zakończyć się błędem:

- `close_grid` na siatce z niedokończonymi zadaniami pyta, czy je anulować i zamknąć siatkę (bez pytania potrzebne jest `cancelTasks: true`).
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

`npm run test:automation` buduje build testowy i uruchamia `scripts/smoke-automation.mjs` w osobnym katalogu tymczasowym z atrapami Claude/Codexa, bez wywoływania modeli. Sprawdza prawdziwe połączenie MCP, formularze, zadania, wyniki, wiadomości, pauzę, tworzenie zwykłej siatki i zapis danych. Zrzuty ekranu pozostawia w katalogu wskazanym w wyniku testu. Wymaga Node.js 22 lub nowszego oraz sesji graficznej (okno pozostaje poza ekranem).
