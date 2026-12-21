<div align="center">

<img src="resources/branding/banner.png" width="100%" alt="unimux - terminalowy workspace dla agentów programistycznych" />

<br />

**Wielu agentów Claude Code i Codex obok siebie w jednej siatce terminali, na Windowsie i macOS.**

[![Release](https://img.shields.io/github/v/release/daven-team/unimux?style=flat-square&color=f4f4f5&labelColor=18181b)](https://github.com/daven-team/unimux/releases/latest)
[![Downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdaven-team%2Funimux%2Fbadges%2Fdownloads.json&style=flat-square)](https://github.com/daven-team/unimux/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/daven-team/unimux/ci.yml?branch=main&style=flat-square&label=tests&labelColor=18181b)](https://github.com/daven-team/unimux/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-f4f4f5?style=flat-square&labelColor=18181b)](#instalacja)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-f4f4f5?style=flat-square&labelColor=18181b)](LICENSE)

[**Pobierz**](https://github.com/daven-team/unimux/releases/latest) · [Funkcje](#co-potrafi) · [Instalacja](#instalacja) · [Skróty](#skróty-klawiszowe) · [Dokumentacja](#dokumentacja) · [English](README.md)

<br />

<img src="docs/screenshots/main.png" alt="Grid Agents: pracujący Claude Code z licznikiem kontekstu i czasem tury, Codex, Claude proszący o zgodę na polecenie Bash, powłoka z wynikiem testów i sesja SSH z paskiem statusu serwera" width="100%" />

</div>

## Czym jest

unimux to aplikacja dla osób, które pracują z kilkoma agentami AI naraz. Każdy projekt ma własne gridy terminali,
a w każdej komórce działa Claude Code, Codex, powłoka albo sesja SSH. Agenci pracują w tle, aplikacja pokazuje,
który pracuje, który czeka na Ciebie i dlaczego, a każda rozmowa wraca po restarcie.

Wokół agentów są narzędzia, po które sięgasz w trakcie ich pracy: pliki i edytor, Git, SSH i SFTP, bazy danych,
notatki i snippety oraz panel z limitami wszystkich Twoich kont Claude i Codex.

To natywna aplikacja na Tauri 2 i Rust (instalator ma około 16 MB, bez wbudowanej przeglądarki) z prawdziwymi
terminalami: ConPTY na Windowsie i powłoki logowania na macOS. Interfejs jest po polsku, angielsku, niemiecku,
hiszpańsku, francusku i portugalsku.

## Co potrafi

- **Agenci w gridzie**: komórki Claude Code, Codex, powłoki i SSH jako karty, od jednej do 5×4, ze statusami na żywo, powodem oczekiwania, zużyciem kontekstu i czasem tury
- **Nic nie ginie**: rozmowy wznawiają się po restarcie, zamknięte gridy trafiają do Historii, karty mogą mieć własne okna
- **Konta i limity**: limity 5-godzinne i tygodniowe każdego konta Claude i Codex oraz Switcher, który przy limicie zmienia konto Claude
- **Zespół AI (opcjonalny MCP)**: koordynator dzieli pracę między wykonawców, z zadaniami, wiadomościami i panelem, który pokazuje zablokowany zespół
- **Prompty hurtem**: kolejka promptów każdej komórki, jeden prompt do wielu agentów, snippety ze zmiennymi, szukanie we wszystkich dawnych rozmowach
- **Pliki obok agentów**: drzewo plików, karty edytora, podgląd Markdown, tabele CSV i Parquet; upuść plik obok gridu, by czytać go obok agentów
- **Panel Git**: zmiany, commit, graf historii, publikacja na GitHubie i klonowanie
- **SSH i SFTP**: zapisane hosty i klucze, komórki SSH z paskiem statusu serwera, dwupanelowy menedżer plików i edycja plików na serwerze
- **Bazy danych**: Postgres, MySQL / MariaDB, SQLite i Redis, także przez tunel SSH

### Agenci w gridzie

- **Gridy** od jednej komórki do 5×4, układy rzędami (`3+2`), scalanie komórek i kilka gridów w projekcie. Projekty można układać w foldery; pasek kart pokazuje gridy i pliki wszystkich projektów (albo tylko aktywnego), a `Ctrl+Tab` wraca do ostatnio używanej karty.
- **Komórki jako karty**: każda ma nagłówek z ikoną agenta, statusem, nazwą, szczegółami (profil, model, gałąź worktree, user@host) i własnym kolorem. `Ctrl+1` do `Ctrl+9` przenoszą fokus na komórkę, a paleta poleceń znajduje każdego agenta każdego projektu po nazwie albo tytule rozmowy.
- **Każda komórka** ma nazwę, kolor, prompt startowy, profil Claude Code / Codex / powłoka, model, rolę MCP, folder startowy i opcjonalny osobny `git worktree`. Przed zamknięciem komórki z worktree aplikacja sprawdza niezacommitowane pliki i niescalone commity. Gridy można zapisać jako szablony i otwierać w dowolnym projekcie.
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
    <td width="50%"><img src="docs/screenshots/palette.png" alt="Paleta poleceń z wynikami dla new: akcje projektów, snippetów, folderów, gridów, szablonów, SSH, notatek i baz oraz nowe terminale" /></td>
    <td width="50%"><img src="docs/screenshots/detached.png" alt="Grid Development z czterema powłokami we własnym oknie z przyciskami Add i Attach back" /></td>
  </tr>
  <tr>
    <td align="center"><sub><code>Ctrl+K</code>: akcje, karty, agenci, notatki, snippety i dawne rozmowy</sub></td>
    <td align="center"><sub>Grid we własnym oknie</sub></td>
  </tr>
</table>

### Konta, limity i zespół AI

- **Konta i limity**: limity 5-godzinne i tygodniowe każdego znanego konta Claude oraz Codex, z godziną resetu, planem i czytelną kartą, gdy logowanie wygasło, subskrypcja się skończyła albo nie jest opłacona. Na Windowsie możesz zapisać kilka kont Claude i wybrać to, z którego korzysta Claude Code; kilka kont Codex działa na Windowsie i macOS.
- **Switcher**: przy progu limitu 5-godzinnego albo tygodniowego (domyślnie 95% i 98%) przełącza Claude Code na zapisane konto z największym zapasem albo na to, którego limit tygodniowy resetuje się najwcześniej, od razu albo po Twoim potwierdzeniu. Po resecie wraca na konto główne, a sesje zatrzymane przez zmianę konta same idą dalej.
- **Ostrzeżenia o limitach**: powiadomienie przy wybranej części limitu i opcjonalnie, gdy limit znów jest dostępny.
- **Zespół AI**: nadaj komórkom rolę **Koordynator** albo **Wykonawca**, a dostaną lokalne narzędzia MCP do zadań, wiadomości, snippetów i gridów w tle. Koordynator może podzielić duże zadanie między wykonawców, których sam uruchamia, i poczekać na wyniki; panel zespołu AI pokazuje zadania, wątki i agentów, którzy nie wystartowali albo się zatrzymali, z restartem jednym kliknięciem. Zobacz [Agenci i lokalny MCP](docs/MCP.md).
- **Agenci obsługują unimux**: każdy agent Claude Code i Codex, z rolą albo bez, może zarządzać unimux przez jego narzędzia MCP tak, jak Ty myszką: tworzyć i otwierać projekty i gridy, wygenerować klucz SSH, dodać host, wgrać klucz na serwer i otworzyć go w gridzie, dodać bazy danych i wykonywać zapytania, zrobić init, clone, commit i push w gicie, pisać notatki i snippety. Usuwanie, push i zapis na serwerach czekają na Twoje **Zezwól** w unimux, hasła wpisujesz tylko we własnym oknie unimux i nigdy nie trafiają do agenta, a każda akcja jest na liście Aktywność. Przełącznik w **Ustawienia > Agenci** wyłącza tę funkcję. Zobacz [Narzędzia unimux dla agentów](docs/MCP.md#narzędzia-unimux-dla-agentów).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/accounts.png" alt="Panel Konta i limity pod listą projektów: trzy konta Claude i konto Codex z limitami 5-godzinnymi i 7-dniowymi, oznaczone konto główne i włączony Switcher" /></td>
    <td width="50%"><img src="docs/screenshots/grid-dialog.png" alt="Okno nowego gridu z szablonem zespołu recenzji: układ 2x2, profile Claude Code i Codex, role koordynatora i wykonawców oraz prompty startowe" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Konta i limity ze Switcherem</sub></td>
    <td align="center"><sub>Zespół recenzji: role, profile i prompty startowe</sub></td>
  </tr>
</table>

### SSH i SFTP

- **Widok SSH** na lewym pasku: zapisane hosty jako kolorowe karty w grupach z tagami, klucze (generowanie Ed25519, ECDSA albo RSA lub import), tożsamości i znane hosty. Klucze i hasła są szyfrowane przez Windows DPAPI albo pęk kluczy macOS i nigdy nie trafiają do agentów.
- **Komórki SSH w dowolnym gridzie** albo cała grupa otwarta jako grid. Komórka łączy się za **kartą połączenia** z krokami, pytaniami o klucz hosta i hasło oraz logiem, a gdy się nie uda, ma **Połącz ponownie**.
- **Pasek statusu** pod każdym połączonym terminalem SSH: system i nazwa serwera, procesor z małym wykresem, pamięć, sieć, czas działania, zalogowani użytkownicy i dysk główny (bursztynowy powyżej 80%, czerwony powyżej 90%), ze szczegółami po najechaniu.
- **W terminalu**: podpowiedzi poleceń z historii hosta i Twoich snippetów, dopełnianie **Tab** ścieżek, które naprawdę istnieją na serwerze, siedem motywów kolorów (także osobno dla hosta) i **Wyślij do wielu** jednego polecenia do zaznaczonych sesji.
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
    <td width="50%"><img src="docs/screenshots/ssh.png" alt="Widok SSH: kolorowe karty hostów w grupach production, staging i bez grupy oraz szczegóły hosta web-1" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Ustawienia, sekcja SSH: sejf, przywracanie sesji, siedem motywów terminala i elementy paska statusu" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Widok SSH: hosty, klucze, tożsamości i znane hosty</sub></td>
    <td align="center"><sub>Ustawienia w siedmiu sekcjach z wyszukiwarką</sub></td>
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

### Pliki, notatki i snippety

- **Pliki i edytor**: szybkie drzewo plików ze znacznikami gita, karty podglądu, edytor kodu z kolorowaniem składni, podgląd Markdown, tabele CSV (do 200 000 wierszy) i pliki Parquet. Pliki zmienione przez agenta wczytują się same. `Ctrl+N` otwiera nowy plik bez nazwy, a „Otwórz w unimux” w Eksploratorze (albo „Otwórz za pomocą” w Finderze) otwiera dowolny plik tekstowy w edytorze.
- **Szukanie wszędzie**: `Ctrl+F` w edytorze (`Ctrl+H` dodaje zamianę), podglądzie Markdown, diffach, tabelach CSV i Parquet oraz dużych plikach, a `Ctrl+Shift+F` w terminalu.
- **Notatki** (`Ctrl+Shift+O`) dla wszystkich projektów albo jednego: Markdown z kolorowanym kodem, #tagi z filtrami, listy zadań odhaczane w podglądzie, przypięte notatki, szablony, notatka jako pełna karta i szybkie zapisanie zaznaczenia z terminala (`Ctrl+Shift+L`).
- **Snippety** (`Ctrl+Shift+B`): gotowe prompty dla jednej komórki albo całego gridu, ze zmiennymi jak `{{focus}}` albo `{{focus:domyślna}}`, o które aplikacja pyta przed wklejeniem, oraz `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` i `{{clipboard}}`.
- **Monitor**: procesor i pamięć procesów każdej komórki i samej aplikacji oraz kończenie procesu w komórce.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/notes.png" alt="Snippety i notatki w prawej kolumnie; notatka z listą kontrolną wydania w podglądzie, z odhaczonymi zadaniami i blokiem kodu" /></td>
    <td width="50%"><img src="docs/screenshots/snippets.png" alt="Okno wstawiania snippetu z pytaniem o zmienną focus i tekstem do wysłania" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Notatki z tagami, listami i podglądem</sub></td>
    <td align="center"><sub>Zmienne snippetów</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/find.png" alt="Edytor kodu z polem szukania: wielkość liter, całe słowa, wyrażenia regularne i 12 trafień" /></td>
    <td width="50%"><img src="docs/screenshots/monitor.png" alt="Panel Monitor z procesami każdej komórki, ich procesorem i pamięcią" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Edytor z polem szukania</sub></td>
    <td align="center"><sub>Monitor: procesy każdej komórki</sub></td>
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

- **Agenci, z których chcesz korzystać**, w `PATH` powłoki: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) i/lub [Codex CLI](https://github.com/openai/codex) (`codex`). Gdy któregoś brakuje, unimux proponuje instalację.
- **Windows**: [PowerShell 7](https://aka.ms/powershell) jest domyślną powłoką nowych komórek (działają też Windows PowerShell i cmd).
- **git** 2.26 lub nowszy, tylko do panelu Git i komórek z worktree.

### Aktualizacje

Aktualizacje nigdy nie instalują się bez Twojego kliknięcia. Pasek statusu proponuje nową wersję, a **Ustawienia > Ogólne > Aktualizacje** pozwalają wybrać tryb **Ręcznie** (domyślny) albo **Automatycznie**, który pyta przy starcie. Gdy agenci jeszcze pracują, aktualizacja może poczekać, aż skończą. Szczegóły w [aktualizacjach](docs/UPDATES.md) (po angielsku).

## Szybki start

1. Dodaj projekt (dowolny folder) albo przeciągnij folder z Eksploratora lub Findera na panel Projekty. Agenci pracują w tym folderze.
2. Naciśnij `Ctrl+Shift+G` (`Cmd+Shift+G` na Macu), utwórz grid i wybierz profil dla każdej komórki albo zacznij od szablonu.
3. Pracuj. Znaki statusu pokazują, który agent na Ciebie czeka i dlaczego; `Ctrl+K` znajdzie wszystko.

## Skróty klawiszowe

Na macOS zamiast `Ctrl` używasz `Cmd`, a zamiast `Alt` - `Option`. Każdy skrót można zmienić w **Ustawienia > Skróty klawiszowe**.

| Skrót | Działanie |
|---|---|
| `Ctrl+K` | Paleta poleceń |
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
| `Ctrl+Shift+B` / `Ctrl+Shift+O` | Snippety / notatki |
| `Ctrl+Shift+F` | Szukaj w terminalu |

Pełna lista: [skróty klawiszowe](docs/SHORTCUTS.md) (po angielsku).

## Dokumentacja

- [Agenci i lokalny MCP](docs/MCP.md) (po polsku)
- Po angielsku: [skróty klawiszowe](docs/SHORTCUTS.md), [statusy, alerty i konta AI](docs/ALERTS.md), [panel Git i zaufanie do repozytorium](docs/GIT.md), [połączenia SSH i SFTP](docs/SSH.md), [aktualizacje](docs/UPDATES.md), [który plik pobrać](docs/releases/DOWNLOADS.md), [development i architektura](docs/DEVELOPMENT.md)

Notki każdej wersji są w [docs/releases](docs/releases) i na stronie [Releases](https://github.com/daven-team/unimux/releases); aplikacja pokazuje je pod **Co nowego** na pasku statusu.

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

[PolyForm Noncommercial 1.0.0](LICENSE), zobacz [NOTICE](NOTICE): bezpłatnie do każdego użytku niekomercyjnego. Wersje do 1.2.8 włącznie zostały wydane na licencji MIT i nadal są na niej dostępne. Projekt niezwiązany z Anthropic ani OpenAI. Claude Code i Codex są produktami ich właścicieli.
