<div align="center">

<img src="resources/branding/banner.png" width="100%" alt="unimux - terminalowy workspace dla agentów programistycznych" />

<br />

**Claude Code, Codex i inni agenci kodujący obok siebie: w gridzie terminali albo jako czat, na Windowsie i macOS.**

[![Release](https://img.shields.io/github/v/release/daven-team/unimux?style=flat-square&color=f4f4f5&labelColor=18181b)](https://github.com/daven-team/unimux/releases/latest)
[![Downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdaven-team%2Funimux%2Fbadges%2Fdownloads.json&style=flat-square)](https://github.com/daven-team/unimux/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/daven-team/unimux/ci.yml?branch=main&style=flat-square&label=tests&labelColor=18181b)](https://github.com/daven-team/unimux/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-f4f4f5?style=flat-square&labelColor=18181b)](#instalacja)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-f4f4f5?style=flat-square&labelColor=18181b)](LICENSE)

[**Pobierz**](https://github.com/daven-team/unimux/releases/latest) · [Funkcje](#co-potrafi) · [Instalacja](#instalacja) · [Skróty](#skróty-klawiszowe) · [Dokumentacja](#dokumentacja) · [English](README.md)

<br />

<img src="docs/screenshots/main.png" alt="Grid Agents: pracujący Claude Code z licznikiem kontekstu i czasem tury, Codex, Claude proszący o zgodę na polecenie Bash, powłoka z wynikiem testów i sesja SSH z paskiem statusu serwera, a na dole lewego paska pierścienie limitów" width="100%" />

</div>

## Czym jest

unimux to aplikacja dla osób, które pracują z kilkoma agentami AI naraz. Ma dwa tryby, a przełącznik jest na pasku tytułu:

- **CLI**: każdy projekt ma własne gridy terminali. W komórce działa Claude Code, Codex, inny agent, powłoka albo sesja SSH.
- **Agent**: czat z tymi samymi agentami. Odpowiedzi, polecenia i zmiany w plikach pojawiają się jako karty, a Ty zatwierdzasz to, o co agent prosi.

Agenci pracują w tle. Aplikacja pokazuje, który pracuje, który czeka na Ciebie i dlaczego, a każda rozmowa wraca po
restarcie. Pod ręką są też narzędzia, po które sięgasz w trakcie: pliki i edytor, Git, SSH i SFTP, bazy danych,
biblioteka notatek i promptów oraz limity i użycie Twoich kont.

unimux uruchamia agentów zainstalowanych na Twoim komputerze, na kontach, na których są już zalogowani. Nie ma własnego
modelu ani własnej subskrypcji.

To natywna aplikacja na Tauri 2 i Rust (mały instalator, bez wbudowanej przeglądarki) z prawdziwymi terminalami:
ConPTY na Windowsie i powłoki logowania na macOS. Interfejs jest po polsku, angielsku, niemiecku, hiszpańsku,
francusku i portugalsku.

## Co potrafi

- **Agenci w gridzie**: komórki agentów, powłoki i SSH jako karty, od jednej do 5×4, ze statusami na żywo, powodem oczekiwania, zużyciem kontekstu i czasem tury
- **Nic nie ginie**: rozmowy wznawiają się po restarcie, zamknięte gridy trafiają do Historii, karty mogą mieć własne okna
- **Tryb Agent**: czat z agentami, jedna tablica wszystkiego, co na Ciebie czeka, własni agenci, umiejętności, przepływy pracy i harmonogram
- **Wielu agentów do wyboru**: instalacja, aktualizacja i logowanie w Ustawieniach, tam też wybierasz domyślnego
- **Limity, użycie i koszty**: pierścień dla każdego limitu, Switcher, który przy limicie zmienia konto Claude, oraz wartość tokenów obok tego, co naprawdę płacisz
- **Pulpit**: karty i strony, które agenci tworzą na Twoją prośbę
- **Zespół AI (opcjonalny MCP)**: koordynator dzieli pracę między wykonawców, z zadaniami, wiadomościami i panelem, który pokazuje zablokowany zespół
- **Prompty hurtem**: kolejka promptów każdej komórki, jeden prompt do wielu agentów, zapisane prompty ze zmiennymi, szukanie we wszystkich dawnych rozmowach
- **Pliki obok agentów**: drzewo plików, karty edytora, podgląd Markdown, tabele CSV i Parquet; upuść plik obok gridu, by czytać go obok agentów
- **Panel Git**: zmiany, commit, graf historii, publikacja na GitHubie i klonowanie
- **SSH i SFTP**: zapisane hosty i klucze, komórki SSH z paskiem statusu serwera, dwupanelowy menedżer plików i edycja plików na serwerze
- **Bazy danych**: Postgres, MySQL / MariaDB, SQLite i Redis, także przez tunel SSH

### Agenci w gridzie

- **Gridy** od jednej komórki do 5×4, układy rzędami (`3+2`), scalanie komórek i kilka gridów w projekcie. Projekty można układać w foldery; pasek kart pokazuje gridy i pliki wszystkich projektów (albo tylko aktywnego), a `Ctrl+Tab` wraca do ostatnio używanej karty.
- **Komórki jako karty**: każda ma nagłówek z ikoną agenta, statusem, nazwą, szczegółami (profil, model, gałąź worktree, user@host) i własnym kolorem. `Ctrl+1` do `Ctrl+9` przenoszą fokus na komórkę, a paleta poleceń znajduje każdego agenta każdego projektu po nazwie albo tytule rozmowy.
- **Każda komórka** ma nazwę, kolor, prompt startowy, profil agenta albo powłoki, model, rolę MCP, folder startowy i opcjonalny osobny `git worktree`. Przed zamknięciem komórki z worktree aplikacja sprawdza niezacommitowane pliki i niescalone commity. Gridy można zapisać jako szablony i otwierać w dowolnym projekcie.
- **Statusy z powodem**: pracuje („praca: Edit 3:12”, z czasem tury), czeka na Ciebie, „czeka na zgodę: Bash” od razu, gdy agent pyta o pozwolenie, i czerwony znak z kodem wyjścia, gdy polecenie albo CLI zawiedzie. Powiadomienie i dźwięk mówią, który agent skończył albo Cię potrzebuje; `Ctrl+Alt+PageDown` przechodzi do następnego czekającego, a opcjonalny panel **Czeka na Ciebie** zbiera je ze wszystkich gridów i okien.
- **Zużycie kontekstu** w nagłówku kart Claude i Codex („32%”) z małym paskiem, bursztynowym powyżej 70% i czerwonym powyżej 90%. Odczyt z plików rozmowy, gdy agent zgłasza zmianę, nigdy przez odpytywanie.
- **Prompty**: kolejka promptów dla zajętego agenta (`Ctrl+Shift+D`), jeden prompt do wielu agentów we wszystkich gridach i oknach (`Ctrl+Shift+U`) oraz przerwanie, restart albo wyciszenie wszystkich agentów gridu naraz.
- **Rozmowy**: szukanie we wszystkich rozmowach Claude Code i Codex ze wszystkich projektów (`Ctrl+Alt+F`), zamknięte gridy i dawne rozmowy w Historii oraz eksport rozmowy do Markdown.
- **Karty we własnym oknie**: przeciągnij grid, plik albo kartę bazy poza okno, np. na drugi monitor. Terminale pracują dalej, a zamknięcie okna oddaje kartę z powrotem.
- **Plik obok gridu**: przeciągnij plik z panelu Pliki, Eksploratora albo Findera nad grid i upuść go w strefie przy jego krawędzi, a otworzy się obok agentów, z przesuwanym podziałem. Upuszczony na pasek kart otwiera się jako karta, a upuszczony na komórkę wpisuje swoją ścieżkę do agenta.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/split.png" alt="Podgląd Markdown pliku README.md obok gridu czterech powłok z wynikami testów" /></td>
    <td width="50%"><img src="docs/screenshots/file-drop.png" alt="README.md przeciągany z panelu Pliki nad grid: strefa przy prawej krawędzi gridu z napisem Drop here to open beside the grid" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Plik obok gridu</sub></td>
    <td align="center"><sub>Upuść plik w strefie przy krawędzi gridu</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/palette.png" alt="Paleta poleceń z wynikami dla new: akcje projektów, folderów, gridów, szablonów, SSH, notatek, promptów i baz oraz nowe terminale" /></td>
    <td width="50%"><img src="docs/screenshots/detached.png" alt="Grid Development z czterema powłokami we własnym oknie z przyciskami Add i Attach back" /></td>
  </tr>
  <tr>
    <td align="center"><sub><code>Ctrl+K</code>: akcje, karty, agenci, notatki, prompty i dawne rozmowy</sub></td>
    <td align="center"><sub>Grid we własnym oknie</sub></td>
  </tr>
</table>

### Tryb Agent

Naciśnij `Ctrl+Shift+A` albo użyj przełącznika na pasku tytułu. Agenci z drugiego trybu w tym czasie pracują dalej.

- **Czat**: odpowiedzi, polecenia i zmiany w plikach to karty, a zmiany mają od razu podgląd różnic. Gdy agent prosi o zgodę, zezwalasz albo odmawiasz w czacie. Pisz do agenta, gdy pracuje: wiadomość od razu trafia do rozmowy, a z `Ctrl+Enter` (`Cmd+Enter` na macOS) wyśle się, gdy agent skończy. Wątek można rozgałęzić od wcześniejszej odpowiedzi.
- **Z gridu do czatu i z powrotem**: rozmowę Claude Code albo Codex przeniesiesz między trybami przez **Otwórz jako czat** i **Otwórz w terminalu**.
- **Zaufane foldery**: przy pierwszej wiadomości w nowym folderze aplikacja pyta, czy mu ufasz, bo pliki projektu mogą sprawić, że agent uruchomi programy. Liczą się też foldery, którym już ufasz w Claude Code albo Codex.
- **Wątki**: czaty i agenci z terminali na jednej tablicy. Widać, kto Cię potrzebuje, kto pracuje, kto czeka, co jest nieprzeczytane, a co gotowe.
- **Własni agenci**: nazwa, instrukcje, model, poziom uprawnień, umiejętności i serwery MCP. Agent zapisuje się w formacie plików Claude Code: tylko w unimux, w projekcie albo dla wszystkich Twoich projektów. Uruchomisz go też w komórce terminala.
- **Umiejętności i serwery MCP**: przeglądaj, twórz, zmieniaj i wyłączaj umiejętności. Własny serwer MCP dodajesz i sprawdzasz raz albo importujesz te, które już masz, a potem wybierasz, które projekty i którzy agenci go dostaną. Sekrety są zapisane w postaci zaszyfrowanej.
- **Agenci uruchamiają agentów**: agent może przekazać pracę innym w granicach, które ustawiasz dla projektu. unimux pyta Cię, gdy nowy agent miałby działać u innego dostawcy, w innym projekcie albo z większymi uprawnieniami, a **Zatrzymaj wszystkich agentów** kończy wszystko, co agenci uruchomili.
- **Dyrygent**: kilku agentów na jednym kanale i jedna wiadomość do wszystkich. Prowadzący decyduje, kto zajmie się prośbą, a `@nazwa` wysyła wiadomość prosto do wybranego agenta.
- **Przepływy pracy**: kolejne kroki z promptów, warunków, Twoich zgód, powiadomień i skryptów. Po restarcie uruchomienie rusza od miejsca, w którym stanęło.
- **Harmonogram**: prompt do agenta co godzinę, codziennie, co tydzień, co miesiąc, we własnym odstępie albo raz. Jest wyłączony, dopóki go nie włączysz, działa tylko przy uruchomionym unimux i zużywa Twoją subskrypcję także wtedy, gdy nie patrzysz.

Skrypt karty pulpitu, zadania z harmonogramu albo przepływu pracy uruchomi się dopiero wtedy, gdy zobaczysz jego dokładną treść i na niego zezwolisz. Po każdej zmianie unimux pyta od nowa.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-chat.png" alt="Czat z Claude Code: różnice w zmienionym pliku, udane testy i prośba o zgodę na polecenie z przyciskami Allow once i Deny" /></td>
    <td width="50%"><img src="docs/screenshots/threads.png" alt="Tablica wątków: czaty i agenci z terminali w kolumnach Needs you, Working, Waiting i Unread, a pod nimi zakończone wątki" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Czat: zmiana w pliku i polecenie, które czeka na zgodę</sub></td>
    <td align="center"><sub>Wątki: czaty i agenci z terminali na jednej tablicy</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-editor.png" alt="Edytor agenta o nazwie reviewer: opis, dostawca i model, uprawnienia, umiejętność, serwer MCP i instrukcje" /></td>
    <td width="50%"><img src="docs/screenshots/workflows.png" alt="Edytor przepływu pracy Prepare a release: recenzja zmian, warunek ze zgodą, opis wydania i powiadomienie oraz prompt pierwszego kroku" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Własny agent</sub></td>
    <td align="center"><sub>Przepływ pracy z warunkiem i zgodą</sub></td>
  </tr>
</table>

### Dostawcy

- **Wbudowani**: Claude Code, Codex, OpenCode, Gemini, GitHub Copilot, Grok, Cline, Kimi, Mistral Vibe, Devin, Pi, Qwen Code, Goose i inni. Możesz też dodać własne polecenia i zgodne punkty końcowe.
- **Ustawienia > Dostawcy** pokazują, kto jest zainstalowany i zalogowany. Tam instalujesz, aktualizujesz, logujesz się i wylogowujesz oraz wybierasz domyślnego dostawcę i model dla nowych komórek i agentów.
- Licznik kontekstu, wyszukiwarka rozmów i dokładne statusy w komórkach terminala działają z Claude Code i Codex. U pozostałych agentów status pracy i czekania w komórce jest przybliżony.

### Limity, użycie i koszty

- **Pierścienie limitów** na lewym pasku pokazują, ile zostało z każdego limitu, a znacznik podpowiada równe tempo. Wskaż pierścień, aby zobaczyć wszystkie konta, ich plany, godziny resetów, tygodniowe limity Claude dla poszczególnych modeli i dodatkowe użycie. Zobaczysz tam też, że logowanie wygasło albo subskrypcja się skończyła lub nie jest opłacona.
- **Kilka kont**: na Windowsie możesz zapisać kilka kont Claude i wybrać to, z którego korzysta Claude Code; kilka kont Codex działa na Windowsie i macOS.
- **Switcher**: przy progu limitu 5-godzinnego albo tygodniowego (domyślnie 95% i 98%) przełącza Claude Code na zapisane konto z największym zapasem albo na to, którego limit tygodniowy resetuje się najwcześniej, od razu albo po Twoim potwierdzeniu. Po resecie wraca na konto główne, a sesje zatrzymane przez zmianę konta same idą dalej.
- **Ostrzeżenia o limitach**: powiadomienie przy wybranej części limitu i opcjonalnie, gdy limit znów jest dostępny.
- **Użycie**: tokeny, ich wartość według cen API i odsetek trafień w cache z 7, 30 albo 90 dni, w podziale na modele, projekty, agentów i nie tylko, obok tego, co naprawdę płacisz za plany. Liczą się też rozmowy Claude Code i Codex, które już masz na dysku. To szacunki, a nie rachunek.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/limits.png" alt="Widok pierścienia limitów: trzy konta Claude z planami, limitami 5-godzinnymi i tygodniowymi, godzinami resetów i włączonym automatycznym przełączaniem kont" /></td>
    <td width="50%"><img src="docs/screenshots/usage.png" alt="Strona użycia z 30 dni: wartość według cen API, tokeny, trafienia w cache i zapłacona kwota, wykres dzienny Claude Code i Codex oraz tabela modeli" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Pierścienie limitów i wszystkie konta</sub></td>
    <td align="center"><sub>Użycie: tokeny, ich wartość i to, co płacisz</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/providers.png" alt="Ustawienia, sekcja dostawców: domyślny dostawca i trzynastu połączonych agentów z wersjami, u jednego czeka aktualizacja" /></td>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="Pulpit sklepu: dzisiejsze zamówienia, testy, dane sklepu, wykres tygodnia, zwroty do sprawdzenia, lista na dziś i sprzedaż według kategorii" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Dostawcy w Ustawieniach</sub></td>
    <td align="center"><sub>Pulpit zbudowany przez agenta</sub></td>
  </tr>
</table>

### Pulpit

- **Karty**: poproś agenta o liczbę, wykres, tabelę albo tekst, a pojawi się na Pulpicie. Kartę możesz przesunąć, powiększyć, usunąć albo poprosić agenta o zmianę. Karta może też odświeżać się sama skryptem, bez udziału modelu.
- **Strony**: agenci dodają również całe strony w Markdown albo HTML. Strona HTML nie ma dostępu do unimux ani do sieci, a jej skrypty są wyłączone, dopóki nie klikniesz **Uruchom stronę**. Tę izolację sprawdziliśmy w aplikacji na Windowsie, ale jeszcze nie ręcznie na Macu.

### Zespół AI i narzędzia unimux dla agentów

- **Zespół AI**: nadaj komórkom Claude Code albo Codex rolę **Koordynator** albo **Wykonawca**, a dostaną lokalne narzędzia MCP do zadań, wiadomości i gridów w tle. Koordynator może podzielić duże zadanie między wykonawców, których sam uruchamia, i poczekać na wyniki; panel zespołu AI pokazuje zadania, wiadomości i agentów, którzy nie wystartowali albo się zatrzymali, z restartem jednym kliknięciem. Zobacz [Agenci i lokalny MCP](docs/MCP.md).
- **Agenci obsługują unimux**: każda komórka Claude Code i Codex, z rolą albo bez, oraz każdy agent w trybie Agent może zarządzać unimux przez jego narzędzia MCP tak, jak Ty myszką: otworzyć projekt albo grid, dodać host SSH i się z nim połączyć, wykonać zapytanie do bazy, zrobić commit i push w gicie, korzystać z biblioteki, odczytać użycie, zbudować kartę pulpitu albo przepływ pracy. Usuwanie, push i zapis na serwerach czekają na Twoje **Zezwól** w unimux, hasła wpisujesz tylko we własnym oknie unimux i nigdy nie trafiają do agenta, a każda akcja jest na liście Aktywność. Przełącznik w **Ustawienia > Agenci** wyłącza tę funkcję. Zobacz [Narzędzia unimux dla agentów](docs/MCP.md#narzędzia-unimux-dla-agentów).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/grid-dialog.png" alt="Okno nowego gridu z szablonem zespołu recenzji: układ 2x2, profile Claude Code i Codex, role koordynatora i wykonawców oraz prompty startowe" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Ustawienia, sekcja SSH: sejf, przywracanie sesji, siedem motywów terminala i elementy paska statusu" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Zespół recenzji: role, profile i prompty startowe</sub></td>
    <td align="center"><sub>Ustawienia z wyszukiwarką, która znajduje pojedynczą opcję</sub></td>
  </tr>
</table>

### SSH i SFTP

- **Widok SSH** na lewym pasku: zapisane hosty jako kolorowe karty w grupach z tagami, klucze (generowanie Ed25519, ECDSA, RSA albo post-kwantowych lub import), tożsamości i znane hosty. Klucze i hasła są szyfrowane przez Windows DPAPI albo pęk kluczy macOS i nigdy nie trafiają do agentów.
- **Post-kwantowa wymiana kluczy** w komórkach, SFTP i tunelach baz danych, gdy zna ją serwer (OpenSSH 9.0 i nowsze): chroni przed ruchem nagranym dziś i odszyfrowanym później. Wskaż nazwę serwera na pasku statusu, aby zobaczyć, której używa połączenie.
- **Komórki SSH w dowolnym gridzie** albo cała grupa otwarta jako grid. Komórka łączy się za **kartą połączenia** z krokami, pytaniami o klucz hosta i hasło oraz logiem, a gdy się nie uda, ma **Połącz ponownie**.
- **Pasek statusu** pod każdym połączonym terminalem SSH: system i nazwa serwera, procesor z małym wykresem, pamięć, sieć, czas działania, zalogowani użytkownicy i dysk główny (bursztynowy powyżej 80%, czerwony powyżej 90%), ze szczegółami po najechaniu.
- **W terminalu**: podpowiedzi poleceń z historii hosta i Twoich zapisanych promptów, dopełnianie **Tab** ścieżek, które naprawdę istnieją na serwerze, siedem motywów kolorów (także osobno dla hosta) i **Wyślij do wielu** jednego polecenia do zaznaczonych sesji.
- **SFTP**: Twój komputer po lewej, serwer po prawej. Przeciągaj pliki i foldery między nimi, przenoś, zmieniaj nazwy, usuwaj, ustawiaj uprawnienia i uruchamiaj SFTP przez sudo, z kolejką transferów, która pyta: zastąp, pomiń albo zachowaj oba.
- **Pliki z serwera w kartach**: otwórz plik serwera w karcie edytora, a `Ctrl+S` zapisze go z powrotem z jego uprawnieniami; gdy w międzyczasie zmienił się na serwerze, wybierasz: wczytaj ponownie, pokaż różnice albo nadpisz.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ssh-session.png" alt="Dwie komórki SSH: połączona z wynikiem ls, paskiem statusu i kartą dysków oraz karta połączenia z pytaniem o zaufanie nowemu kluczowi hosta" /></td>
    <td width="50%"><img src="docs/screenshots/sftp.png" alt="Widok SFTP: pliki lokalne po lewej z zaznaczeniem prostokątem, serwer po prawej z wpisaną ścieżką i podpowiedziami folderów, zakończone wysyłki na dole" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Komórki SSH: pasek statusu i karta połączenia</sub></td>
    <td align="center"><sub>SFTP: dwa panele, wpisywane ścieżki, zaznaczanie prostokątem, transfery</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/ssh.png" alt="Widok SSH: kolorowe karty hostów w grupach production, staging i bez grupy oraz szczegóły hosta web-1" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Widok SSH: hosty, klucze, tożsamości i znane hosty</sub></td>
  </tr>
</table>

### Git

- **Zmiany i commit**: grupy zatwierdzonych, niezatwierdzonych i nieśledzonych plików, diffy w kartach, pole commita z **Commit & Push** oraz fetch, pull i push z licznikami.
- **Historia** jako graf z gałęziami i scaleniami, z wyszukiwaniem, szybka także przy długiej historii.
- **Publikacja na GitHubie** dla repozytorium bez zdalnego (tworzy repozytorium, dodaje `origin` i wypycha) oraz **Klonowanie** do folderu projektu albo nowego folderu, który staje się projektem.
- **Bezpiecznie z pobranymi repozytoriami**: repozytorium, którego własna konfiguracja mogłaby uruchamiać programy, otwiera się tylko do odczytu, dopóki mu nie zaufasz. Zobacz [panel Git i zaufanie do repozytorium](docs/GIT.md) (po angielsku).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/git.png" alt="Panel Git z plikami zatwierdzonymi, niezatwierdzonymi i nieśledzonymi, grafem historii i diffem pliku roboczego" /></td>
    <td width="50%"><img src="docs/screenshots/git-clone.png" alt="Okno klonowania repozytorium z adresem i nazwą folderu" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Panel Git: zmiany, diff i graf historii</sub></td>
    <td align="center"><sub>Klonowanie repozytorium</sub></td>
  </tr>
</table>

### Bazy danych

- **Postgres, MySQL / MariaDB, SQLite i Redis** w panelu baz z folderami i kolorami. Połączenie może iść przez jeden z Twoich hostów SSH (bez otwierania portów), używać TLS i być oznaczone jako tylko do odczytu. Hasła są szyfrowane jak sekrety SSH, a sterowniki są wbudowane.
- **Drzewo i tabele**: bazy, schematy, tabele, widoki, procedury, kolumny, klucze, indeksy i DDL. Dane tabel ze stronicowaniem, sortowaniem, filtrem WHERE i edycją, która czeka podświetlona, aż zapiszesz ją w jednej transakcji (najpierw „Pokaż SQL”, jeśli chcesz).
- **Edytor SQL**: uruchom polecenie pod kursorem (`Ctrl+Enter`), zaznaczenie albo cały skrypt, kilka wyników, anulowanie, jawne transakcje, eksport i **historia zapytań** każdego połączenia z wyszukiwaniem i ulubionymi.
- **Redis**: drzewo kluczy grupowanych po `:`, każdy typ wartości z edycją i TTL, konsola, Pub/Sub i informacje o serwerze.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/database.png" alt="Tabela products w Postgresie z dwiema podświetlonymi zmianami do zapisu i drzewo połączeń z folderami Local, Files i Production" /></td>
    <td width="50%"><img src="docs/screenshots/sql.png" alt="Edytor SQL z zapytaniem z JOIN, jego wynikiem i historią zapytań z ulubionym" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Dane tabeli ze zmianami do zapisu</sub></td>
    <td align="center"><sub>Edytor SQL i historia zapytań</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/redis.png" alt="Przeglądarka kluczy Redis z drzewem kluczy catalog i otwartym haszem" /></td>
    <td width="50%"><img src="docs/screenshots/db-connection.png" alt="Formularz połączenia Postgres tylko do odczytu: strona SSH i TLS z tunelem przez db-1 i wymaganym TLS" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Przeglądarka kluczy Redis</sub></td>
    <td align="center"><sub>Połączenia przez host SSH, z TLS</sub></td>
  </tr>
</table>

### Pliki i biblioteka

- **Pliki i edytor**: szybkie drzewo plików ze znacznikami gita, karty podglądu, edytor kodu z kolorowaniem składni, podgląd Markdown, tabele CSV (do 200 000 wierszy) i pliki Parquet. Pliki zmienione przez agenta wczytują się same. `Ctrl+N` otwiera nowy plik bez nazwy, a „Otwórz w unimux” w Eksploratorze (albo „Otwórz za pomocą” w Finderze) otwiera dowolny plik tekstowy w edytorze.
- **Szukanie wszędzie**: `Ctrl+F` w edytorze (`Ctrl+H` dodaje zamianę), podglądzie Markdown, diffach, tabelach CSV i Parquet oraz dużych plikach, a `Ctrl+Shift+F` w terminalu.
- **Biblioteka** (`Ctrl+Shift+B`): notatki i prompty na jednej liście, ze wspólnym szukaniem, tagami i przypinaniem, dla wszystkich projektów albo jednego. Notatkę zmienisz w prompt i odwrotnie, a jedno i drugie wyślesz do komórki albo do czatu.
- **Notatki** (`Ctrl+Shift+O`): Markdown z kolorowanym kodem, listy zadań odhaczane w podglądzie, szablony, notatka jako pełna karta i szybkie zapisanie zaznaczenia z terminala (`Ctrl+Shift+L`).
- **Prompty**: gotowe teksty dla jednej komórki albo całego gridu, ze zmiennymi jak `{{focus}}` albo `{{focus:domyślna}}`, o które aplikacja pyta przed wklejeniem, oraz `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` i `{{clipboard}}`.
- **Monitor**: procesor i pamięć procesów każdej komórki i samej aplikacji oraz kończenie procesu w komórce.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="Panel biblioteki obok gridu: przypięte i pozostałe notatki oraz prompty z tagami, wyszukiwanie i filtry" /></td>
    <td width="50%"><img src="docs/screenshots/find.png" alt="Edytor kodu z polem szukania: wielkość liter, całe słowa, wyrażenia regularne i 12 trafień" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Biblioteka: notatki i prompty obok gridu</sub></td>
    <td align="center"><sub>Edytor z polem szukania</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/monitor.png" alt="Panel Monitor z procesami każdej komórki, ich procesorem i pamięcią" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Monitor: procesy każdej komórki</sub></td>
  </tr>
</table>

## Instalacja

Najnowszą wersję pobierzesz z [Releases](https://github.com/daven-team/unimux/releases/latest):

| System | Plik |
|---|---|
| Windows 10 / 11 (x64) | `unimux-Setup-x.y.z.exe` |
| macOS 12 lub nowszy, Apple Silicon | `unimux-x.y.z-mac-arm64.dmg` |
| macOS 12 lub nowszy, Intel | `unimux-x.y.z-mac-x64.dmg` |

Instalator Windows instaluje unimux dla bieżącego użytkownika i doinstalowuje środowisko WebView2, jeśli go brakuje. Na macOS otwórz DMG i przeciągnij unimux do Programów; dostępne są też archiwa ZIP. Który plik wybrać, wyjaśnia [przewodnik po plikach](docs/releases/DOWNLOADS.md) (po angielsku).

Buildy nie są podpisane płatnym certyfikatem. Na Windowsie SmartScreen może wymagać *Więcej informacji > Uruchom mimo to*, na macOS **Ustawienia systemowe > Prywatność i ochrona > Otwórz mimo to**.

### Wymagania

- **Agenci, z których chcesz korzystać**, w `PATH` powłoki: na przykład [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) albo [Codex CLI](https://github.com/openai/codex) (`codex`), zalogowani na Twoje konto. Gdy któregoś brakuje, unimux proponuje instalację.
- **Windows**: [PowerShell 7](https://aka.ms/powershell) jest domyślną powłoką nowych komórek (działają też Windows PowerShell i cmd).
- **git** 2.26 lub nowszy, tylko do panelu Git i komórek z worktree.

### Aktualizacje

Aktualizacje nigdy nie instalują się bez Twojego kliknięcia. Pasek tytułu proponuje nową wersję, a **Ustawienia > Ogólne > Aktualizacje** pozwalają wybrać tryb **Ręcznie** (domyślny) albo **Automatycznie**, który pyta przy starcie. Gdy agenci jeszcze pracują, aktualizacja może poczekać, aż skończą. Szczegóły w [aktualizacjach](docs/UPDATES.md) (po angielsku).

## Szybki start

1. Dodaj projekt (dowolny folder) albo przeciągnij folder z Eksploratora lub Findera na panel Projekty. Agenci pracują w tym folderze.
2. Naciśnij `Ctrl+Shift+G` (`Cmd+Shift+G` na Macu), utwórz grid i wybierz profil dla każdej komórki albo zacznij od szablonu.
3. Pracuj. Znaki statusu pokazują, który agent na Ciebie czeka i dlaczego; `Ctrl+K` znajdzie wszystko.
4. Naciśnij `Ctrl+Shift+A`, aby wypróbować tryb Agent: wybierz agenta, napisz wiadomość i potwierdź, że ufasz folderowi.

## Skróty klawiszowe

Na macOS zamiast `Ctrl` używasz `Cmd`, a zamiast `Alt` - `Option`. Każdy skrót można zmienić w **Ustawienia > Skróty klawiszowe**.

| Skrót | Działanie |
|---|---|
| `Ctrl+K` | Paleta poleceń |
| `Ctrl+Shift+A` | Przełącz tryb Agent / CLI |
| `Ctrl+Shift+G` | Nowy grid albo szablon gridu |
| `Ctrl+Shift+T` | Nowa karta z jednym terminalem |
| `Ctrl+Shift+N` | Dodaj agenta do bieżącego gridu |
| `Ctrl+Shift+H` | Historia rozmów i gridów |
| `Ctrl+1` ... `Ctrl+9` | Fokus na komórkę bieżącego gridu |
| `Ctrl+Alt+Strzałki` | Przejście między komórkami |
| `Ctrl+Shift+M` | Maksymalizuj albo przywróć komórkę |
| `Ctrl+Tab` | Ostatnio używana karta (przytrzymaj `Ctrl`, aby cofnąć się dalej) |
| `Ctrl+Alt+PageDown` / `PageUp` | Następna / poprzednia komórka, która czeka na Ciebie |
| `Ctrl+Shift+D` | Kolejka promptów komórki w fokusie |
| `Ctrl+Shift+U` | Jeden prompt do wielu agentów |
| `Ctrl+Alt+F` | Szukaj we wszystkich rozmowach Claude i Codex |
| `Ctrl+Shift+B` | Biblioteka |
| `Ctrl+Shift+O` | Biblioteka, tylko notatki |
| `Ctrl+Shift+F` | Szukaj w terminalu |

Pełna lista: [skróty klawiszowe](docs/SHORTCUTS.md) (po angielsku).

## Dokumentacja

- [Agenci i lokalny MCP](docs/MCP.md) (po polsku)
- Po angielsku: [skróty klawiszowe](docs/SHORTCUTS.md), [statusy, alerty i konta AI](docs/ALERTS.md), [panel Git i zaufanie do repozytorium](docs/GIT.md), [połączenia SSH i SFTP](docs/SSH.md), [aktualizacje](docs/UPDATES.md), [który plik pobrać](docs/releases/DOWNLOADS.md), [development i architektura](docs/DEVELOPMENT.md)

Notki każdej wersji są w [docs/releases](docs/releases) i na stronie [Releases](https://github.com/daven-team/unimux/releases); aplikacja pokazuje je pod **Co nowego** w **Ustawienia > Ogólne**.

## Budowanie ze źródeł

unimux powstaje na Tauri 2 i Rust (backend), React, TypeScript i xterm.js (interfejs) oraz Vite. Z Node.js, narzędziami Rust i, na Windowsie, narzędziami Visual Studio C++:

```powershell
git clone https://github.com/daven-team/unimux
cd unimux
npm install
npm run dev
```

Testy, build wydania i sprawdzenia w prawdziwej aplikacji opisuje [Development](docs/DEVELOPMENT.md) (po angielsku). Zrzuty ekranu pochodzą z prawdziwej aplikacji z danymi demo: zobacz, [jak powstają](docs/screenshots/README.md).

Pomysły i zgłoszenia błędów są mile widziane w [Issues](https://github.com/daven-team/unimux/issues).

## Licencja

[PolyForm Noncommercial 1.0.0](LICENSE), zobacz [NOTICE](NOTICE): bezpłatnie do każdego użytku niekomercyjnego. Wersje do 1.2.8 włącznie zostały wydane na licencji MIT i nadal są na niej dostępne. Projekt niezwiązany z Anthropic ani OpenAI. Claude Code, Codex i pozostali agenci są produktami ich właścicieli.
