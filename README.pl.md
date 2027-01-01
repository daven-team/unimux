<div align="center">

<img src="resources/branding/banner.png" width="100%" alt="unimux - terminalowy workspace dla agentów programistycznych" />

<br />

**Claude Code, Codex i inni agenci kodujący obok siebie: w siatce terminali albo jako czat, na Windowsie i macOS.**

[![Release](https://img.shields.io/github/v/release/daven-team/unimux?style=flat-square&color=f4f4f5&labelColor=18181b)](https://github.com/daven-team/unimux/releases/latest)
[![Downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdaven-team%2Funimux%2Fbadges%2Fdownloads.json&style=flat-square)](https://github.com/daven-team/unimux/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/daven-team/unimux/ci.yml?branch=main&style=flat-square&label=tests&labelColor=18181b)](https://github.com/daven-team/unimux/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-f4f4f5?style=flat-square&labelColor=18181b)](#instalacja)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-f4f4f5?style=flat-square&labelColor=18181b)](LICENSE)

[**Pobierz**](https://github.com/daven-team/unimux/releases/latest) · [Funkcje](#co-potrafi) · [Instalacja](#instalacja) · [Skróty](#skróty-klawiszowe) · [Dokumentacja](#dokumentacja) · [English](README.md)

<br />

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/main-light.png" />
  <img src="docs/screenshots/main.png" alt="Siatka Agents: pracujący Claude Code, Codex, Claude, który pyta o zgodę na polecenie, powłoka z wynikiem testów i sesja SSH z paskiem statusu serwera, a na dole lewego paska pierścienie limitów" width="100%" />
</picture>

</div>

## Czym jest

unimux to aplikacja dla osób, które pracują z kilkoma agentami AI naraz. Ma dwa tryby, a przełącznik jest na pasku tytułu:

- **CLI**: każdy projekt ma własne siatki terminali. W komórce działa Claude Code, Codex, inny agent, powłoka albo sesja SSH.
- **Agent**: czat z tymi samymi agentami. Każdy ma twarz, a na górze listy jest ten, kto Cię potrzebuje.

Agenci pracują w tle, a każda rozmowa wraca po restarcie. Pod ręką są narzędzia, po które sięgasz w trakcie: pliki i
edytor, Git, SSH i SFTP, bazy danych, biblioteka notatek i promptów oraz limity i użycie Twoich kont. Oba tryby mają ten sam
układ: po lewej projekty albo agenci, w środku Twoja praca, a narzędzia to ikony przy prawej krawędzi, które otwierają się obok.

unimux uruchamia agentów zainstalowanych na Twoim komputerze, na kontach, na których są już zalogowani. Nie ma własnego
modelu ani własnej subskrypcji.

To natywna aplikacja na Tauri 2 i Rust (mały instalator, bez wbudowanej przeglądarki) z prawdziwymi terminalami:
ConPTY na Windowsie i powłoki logowania na macOS. Interfejs jest po polsku, angielsku, niemiecku, hiszpańsku,
francusku i portugalsku.

## Co potrafi

- **Agenci w siatce**: komórki agentów, powłoki i SSH, od jednej do 5×4, z powodem, dla którego komórka na Ciebie czeka
- **Tryb Agent**: czat z agentami, gotowymi i własnymi, z grupami, obrazami i plikami
- **Nic nie ginie**: rozmowy wznawiają się po restarcie, zamknięte siatki trafiają do Historii, karty mogą mieć własne okna
- **Głos** (Windows): dyktuj wiadomości albo rozmawiaj z agentem i słuchaj odpowiedzi
- **Programy na Twoim komputerze** (Windows, domyślnie wyłączone): agent w czacie może klikać i pisać w innym programie i pyta Cię przed każdym krokiem
- **Przeglądarka obok czatu** (Windows, dla agentów domyślnie wyłączona): agent może otwierać strony i z nich korzystać, a Ty widzisz każdy krok i dostajesz pytanie przed wysłaniem formularza
- **Na pulpicie komputera** (Windows): wyspa na każdym ekranie, która mówi, kto Cię potrzebuje, dok z twarzami agentów i mały czat
- **Automatyzacje, pulpit i umiejętności**: praca, która rusza sama, karty, które robią dla Ciebie agenci, i instrukcje, które uczą ich zadań
- **Wielu agentów do wyboru**: instalacja, aktualizacja i logowanie w Ustawieniach, tam też wybierasz domyślnego
- **Limity, użycie i koszty**: ile zostało z każdego limitu, Switcher, który przy limicie zmienia konto Claude, oraz wartość tokenów obok tego, co naprawdę płacisz
- **Agenci pracują razem**: jeden agent dzieli zadanie między innych i ich prowadzi
- **Prompty hurtem**: kolejka promptów każdej komórki, jeden prompt do wielu agentów, zapisane prompty ze zmiennymi, szukanie we wszystkich dawnych rozmowach
- **Pliki, Git, SSH, SFTP i bazy danych** obok agentów

### Agenci w siatce

- **Siatki** od jednej komórki do 5×4, układy rzędami (`3+2`), scalanie komórek i kilka siatek w projekcie. Projekty można układać w foldery; pasek kart pokazuje siatki i pliki wszystkich projektów (albo tylko aktywnego), a `Ctrl+Tab` wraca do ostatnio używanej karty.
- **Spokojne komórki**: nagłówek ma znak agenta, jego nazwę i jedno słowo, gdy jest ważne. `Ctrl+1` do `Ctrl+9` przenoszą fokus na komórkę, a paleta poleceń znajduje każdego agenta każdego projektu po nazwie albo tytule rozmowy.
- **Nowa siatka** pyta, ile ma mieć komórek i kto w nich pracuje. Nazwy, zadania, własny układ i osobna kopia projektu dla każdego agenta (`git worktree`) są zwinięte niżej. Przed zamknięciem komórki z osobną kopią aplikacja sprawdza niezacommitowane pliki i niescalone commity. Siatki można zapisać jako szablony i otwierać w dowolnym projekcie.
- **Statusy z powodem**: pracuje, „Ma pytanie”, „Czeka na zgodę: polecenie” od razu, gdy agent pyta, i czerwony znak, gdy polecenie albo CLI zawiedzie. Powiadomienie i dźwięk mówią, który agent skończył albo Cię potrzebuje. Ten, kto Cię potrzebuje, jest na górze panelu Projekty, ze wszystkich siatek i okien; `Ctrl+Alt+PageDown` przechodzi do następnego.
- **Prompty**: kolejka promptów dla zajętego agenta (`Ctrl+Shift+D`), jeden prompt do wielu agentów we wszystkich siatkach i oknach (`Ctrl+Shift+U`) oraz przerwanie, restart albo wyciszenie wszystkich agentów siatki naraz.
- **Rozmowy**: szukanie we wszystkich rozmowach Claude Code i Codex ze wszystkich projektów (`Ctrl+Alt+F`), zamknięte siatki i dawne rozmowy w Historii oraz eksport rozmowy do Markdown.
- **Karty we własnym oknie**: przeciągnij siatkę, plik albo kartę bazy poza okno, np. na drugi monitor. Terminale pracują dalej, a zamknięcie okna oddaje kartę z powrotem.
- **Plik obok siatki**: przeciągnij plik z panelu Pliki, Eksploratora albo Findera nad siatkę i upuść go w strefie przy jej krawędzi, a otworzy się obok agentów, z przesuwanym podziałem. Upuszczony na pasek kart otwiera się jako karta, a upuszczony na komórkę wpisuje swoją ścieżkę do agenta.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/split.png" alt="Podgląd Markdown pliku README.md obok siatki czterech powłok z wynikami testów" /></td>
    <td width="50%"><img src="docs/screenshots/file-drop.png" alt="README.md przeciągany z panelu Pliki nad siatkę: strefa przy jej prawej krawędzi z napisem Drop here to open beside the grid" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Plik obok siatki</sub></td>
    <td align="center"><sub>Upuść plik w strefie przy krawędzi siatki</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/palette.png" alt="Paleta poleceń z wynikami dla new: prompty, agenci, czaty, projekty, terminale, siatki, szablony, SSH, notatki i bazy danych" /></td>
    <td width="50%"><img src="docs/screenshots/detached.png" alt="Siatka Development z czterema powłokami we własnym oknie z przyciskami Add i Attach back" /></td>
  </tr>
  <tr>
    <td align="center"><sub><code>Ctrl+K</code>: akcje, karty, agenci, notatki, prompty i dawne rozmowy</sub></td>
    <td align="center"><sub>Siatka we własnym oknie</sub></td>
  </tr>
</table>

### Tryb Agent

Naciśnij `Ctrl+Shift+A` albo użyj przełącznika na pasku tytułu. Agenci z drugiego trybu w tym czasie pracują dalej.

- **Lista**: Twoi agenci z twarzami i tym, co powiedzieli ostatnio, ze wszystkich projektów. Na górze ci, którzy Cię potrzebują: z czatów, terminali i automatyzacji.
- **Czat**: jedna linia mówi, co agent robi teraz, a jego kroki to jeden wiersz, który możesz otworzyć. Czat można rozgałęzić od wcześniejszej odpowiedzi.
- **Uprawnienia**: nowy czat zaczyna na poziomie **Auto**. Agent pracuje w projekcie bez pytania, a pyta przed wszystkim, co może zaszkodzić albo wychodzi poza projekt. Zezwalasz albo odmawiasz nad polem wiadomości. Skrypt, na który zezwalasz, może wywoływać inne pliki projektu, a te agent też może zmieniać.
- **Pisz, gdy agent pracuje**: Claude Code, Codex i Pi dostają wiadomość od razu, a z `Ctrl+Enter` (`Cmd+Enter` na macOS) dopiero, gdy skończą. Inni agenci dostają ją, gdy skończą.
- **Obrazy i pliki**: wklej zrzut ekranu albo upuść plik, a agenta poproś, żeby pokazał Ci obraz albo dał plik. Na Windowsie menu plusa robi też zrzut okna albo części ekranu, a przed wysłaniem możesz po nim rysować.
- **Kontekst i pytania poboczne**: pierścień w polu wiadomości pokazuje, jak pełna jest rozmowa, a po kliknięciu możesz ją skompaktować. Przez `/btw` pytasz o czat obok niego i nic z tego do czatu nie trafia (Claude Code, Codex i Pi).
- **Model i wysiłek**: jeden wybór w nagłówku czatu. unimux pamięta go dla każdego agenta.
- **Z siatki do czatu i z powrotem**: rozmowę Claude Code albo Codex przeniesiesz między trybami przez **Otwórz jako czat** i **Otwórz w terminalu**.
- **Własni agenci**: wybierz twarz i napisz, w czym agent ma pomagać. **Ustawienia agenta** po prawej zmieniają jego model, uprawnienia, instrukcje, umiejętności, powiadomienia, a na Windowsie głos. Agent zapisuje się w formacie plików Claude Code: tylko w unimux, w projekcie albo dla wszystkich Twoich projektów.
- **Agenci i umiejętności** to strona z Twoimi na górze i gotowymi niżej: 19 agentów i 24 umiejętności, podzielone według tego, do czego służą. Dodaj je od razu albo najpierw zmień. Umiejętność to plik, który uczy agenta zadania; możesz napisać własną, a każdą da się wyłączyć.
- **Grupy**: przeciągnij jednego agenta na drugiego i rozmawiaj z oboma w jednym czacie. Jeden z nich prowadzi, a `@nazwa` wysyła wiadomość prosto do wybranego agenta.
- **Zaufane foldery**: przed pierwszą wiadomością w nowym folderze unimux pyta, czy mu ufasz, bo pliki projektu mogą sprawić, że agent uruchomi programy. Liczą się też foldery, którym już ufasz w Claude Code albo Codex.
- **Automatyzacje**: napisz, co ma się dziać i kiedy, albo ułóż to z promptów, warunków, Twoich zgód, powiadomień i skryptów. Żadna nie ruszy bez Twojej zgody. Automatyzacje działają tylko przy uruchomionym unimux i zużywają Twoją subskrypcję.
- **Agenci uruchamiają agentów**: agent może przekazać pracę innym, w granicach limitów. unimux pyta Cię, gdy nowy agent miałby działać u innego dostawcy, w innym projekcie albo z większymi uprawnieniami.

Skrypt karty pulpitu albo automatyzacji uruchomi się dopiero wtedy, gdy zobaczysz jego dokładną treść i na niego zezwolisz. Po każdej zmianie unimux pyta od nowa.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-chat.png" alt="Czat z Claude Code: kroki z różnicami w zmienionym pliku i udanymi testami oraz prośba o zgodę na polecenie z przyciskami odmowy i zgody" /></td>
    <td width="50%"><img src="docs/screenshots/threads.png" alt="Tryb Agent: na górze listy agentów automatyzacja, komórka terminala i czat, które Cię potrzebują, a w środku skończony czat" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Czat: zmiana w pliku i polecenie, które czeka na zgodę</sub></td>
    <td align="center"><sub>Kto Cię potrzebuje, z czatów, terminali i automatyzacji</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-editor.png" alt="Ustawienia agenta o nazwie reviewer: twarz, model, uprawnienia, umiejętności i instrukcje" /></td>
    <td width="50%"><img src="docs/screenshots/workflows.png" alt="Edytor automatyzacji Prepare a release: recenzja zmian, warunek ze zgodą, opis wydania i powiadomienie" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Własny agent</sub></td>
    <td align="center"><sub>Automatyzacja z warunkiem i zgodą</sub></td>
  </tr>
</table>

### Głos

Na Windowsie możesz mówić zamiast pisać: po polsku, angielsku, niemiecku, hiszpańsku, francusku i portugalsku.

- **Dyktowanie**: mikrofon w polu wiadomości zapisuje to, co mówisz. Czytasz to, zanim wyślesz.
- **Rozmowa**: rozmawiaj z agentem i słuchaj jego odpowiedzi. Trzymaj przycisk albo klawisz, gdy mówisz, albo pozwól mikrofonowi słuchać cały czas.
- **Język mowy** ma własne ustawienie i nie zależy od języka aplikacji. Na początku jest to język Windowsa; zmienisz go tam, gdzie mówisz, albo w **Ustawienia > Głos**.
- **Na Twoim komputerze**: rozpoznawanie i czytanie działa bez konta, a nagrania nigdzie nie są wysyłane. Pierwsze użycie pobiera modele.

### Na pulpicie komputera

- **Wyspa** (Windows): mała pigułka u góry każdego ekranu, najwyżej trzech, mówi, kto pracuje, kto pyta, komu się nie udało i kto skończył, i przyjmuje krótkie odpowiedzi. Znika, gdy na tym ekranie z przodu jest unimux albo program na pełnym ekranie.
- **Dok** (Windows): twarze Twoich agentów przy krawędzi ekranu. Kliknięcie otwiera mały czat.
- **W tle**: na Windowsie i macOS unimux może zostać włączony po zamknięciu okna, startować razem z systemem i nie usypiać komputera, gdy agenci pracują.

Wyspa i dok nigdy nie zabierają klawiatury programowi, w którym pracujesz, i możesz wyłączyć oba.

### Dostawcy

- **Wbudowani**: Claude Code, Codex, OpenCode, Gemini, GitHub Copilot, Grok, Cline, Kimi, Mistral Vibe, Devin, Pi, Qwen Code, Goose i inni. Możesz też dodać własne polecenia i zgodne punkty końcowe.
- **Ustawienia > Dostawcy i konta** pokazują, kto jest zainstalowany i zalogowany. Tam instalujesz, aktualizujesz, logujesz się i wylogowujesz oraz wybierasz domyślnego dostawcę i model dla nowych komórek i agentów.
- Licznik kontekstu, wyszukiwarka rozmów i dokładne statusy w komórkach terminala działają z Claude Code i Codex. U pozostałych agentów status pracy i czekania w komórce jest przybliżony.

### Limity, użycie i koszty

- **Pierścienie limitów**: na lewym pasku każdy dostawca, który podaje limity, ma dwa pierścienie: zewnętrzny pokazuje, ile zostało z 7 dni, a wewnętrzny, ile z 5 godzin. Wskaż je, albo kliknij, aby karta została otwarta, a zobaczysz wszystkie konta, wszystkie limity i godziny resetów. Cienka kreska na każdym pasku to równe tempo. Zobaczysz tam też, że logowanie wygasło albo subskrypcja się skończyła lub nie jest opłacona.
- **Kilka kont**: na Windowsie możesz zapisać kilka kont Claude i wybrać to, z którego korzysta Claude Code; kilka kont Codex działa na Windowsie i macOS.
- **Switcher**: włącz go, a gdy z limitu 5-godzinnego albo tygodniowego zostaje mało (domyślnie 5% i 2%), przełącza Claude Code na zapisane konto z największym zapasem albo na to, którego limit tygodniowy resetuje się najwcześniej, od razu albo po Twoim potwierdzeniu. Po resecie wraca na konto podstawowe, a sesje zatrzymane przez zmianę konta same idą dalej. Może też przełączać konta Codex.
- **Ostrzeżenia o limitach**: powiadomienie, gdy zostanie mniej niż wybrana część limitu, i opcjonalnie, gdy limit znów jest dostępny.
- **Użycie**: tokeny, ich wartość według cen API i odsetek trafień w cache z 7, 30 albo 90 dni, w podziale na modele, projekty, agentów i nie tylko, obok tego, co naprawdę płacisz za plany. Liczą się też rozmowy Claude Code i Codex, które już masz na dysku. To szacunki, a nie rachunek.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/limits.png" alt="Karta pierścienia limitów: używane konto Claude z planem, tym, ile zostało z limitów, i godzinami resetów oraz dwa konta, na które można przełączyć" /></td>
    <td width="50%"><img src="docs/screenshots/usage.png" alt="Strona użycia: ile zostało na czterech kontach oraz 30 dni użycia z wartością według cen API, tokenami, zapłaconą kwotą i wykresem dziennym Claude Code i Codex" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Pierścienie limitów i wszystkie konta</sub></td>
    <td align="center"><sub>Użycie: limity, tokeny, ich wartość i to, co płacisz</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/providers.png" alt="Ustawienia, sekcja dostawców: domyślny dostawca i zainstalowani agenci, u jednego czeka aktualizacja" /></td>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="Pulpit sklepu: dzisiejsze zamówienia, testy, dane sklepu, wykres tygodnia, zwroty do sprawdzenia, lista na dziś i sprzedaż według kategorii" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Dostawcy w Ustawieniach</sub></td>
    <td align="center"><sub>Pulpit zbudowany przez agenta</sub></td>
  </tr>
</table>

### Pulpit

- **Karty**: napisz, co chcesz mieć na oku, a agent zrobi z tego liczbę, wykres, tabelę albo tekst. Kartę możesz przesunąć, powiększyć, usunąć albo poprosić agenta o zmianę. Karta może też odświeżać się sama skryptem, bez udziału modelu.
- **Strony**: agenci dodają również całe strony w Markdown albo HTML. Strona HTML nie ma dostępu do unimux ani do sieci, a jej skrypty są wyłączone, dopóki nie klikniesz **Uruchom stronę**. Tę izolację sprawdziliśmy w aplikacji na Windowsie, ale jeszcze nie ręcznie na Macu.

### Agenci pracują razem

- **Jeden agent prowadzi**: poproś agenta w komórce, żeby podzielił zadanie między kilku agentów. unimux pyta Cię raz, a potem ten agent prowadzi pozostałych. Karta **Zadania** po prawej pokazuje, kto co robi i kto utknął.
- **Agenci obsługują unimux**: każda komórka Claude Code i Codex oraz każdy agent w trybie Agent może w unimux to, co Ty myszką: otworzyć projekt albo siatkę, dodać host SSH i się z nim połączyć, wykonać zapytanie do bazy, zrobić commit i push, korzystać z biblioteki, odczytać użycie, zrobić kartę pulpitu albo automatyzację. Usuwanie, push i zapis na serwerach czekają na Twoje **Zezwól**, hasła wpisujesz tylko we własnym oknie unimux i nigdy nie trafiają do agenta, a każda akcja jest na liście Aktywność. Zobacz [Agenci i narzędzia unimux](docs/MCP.md).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/grid-dialog.png" alt="Okno nowej siatki z szablonem Review team: sześć liczb komórek i to, kto pracuje w każdej z czterech" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Ustawienia, sekcja Terminal i SSH: powłoka, motyw terminala SSH i przywracanie połączeń" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Nowa siatka z szablonu</sub></td>
    <td align="center"><sub>Ustawienia z wyszukiwarką, która znajduje pojedynczą opcję</sub></td>
  </tr>
</table>

### SSH i SFTP

- **SSH** przy prawej krawędzi: zapisane hosty w grupach, klucze (generowanie Ed25519, ECDSA, RSA albo post-kwantowych lub import), tożsamości i znane hosty. Klucze i hasła są szyfrowane przez Windows DPAPI albo pęk kluczy macOS i nigdy nie trafiają do agentów.
- **Post-kwantowa wymiana kluczy** w komórkach, SFTP i tunelach baz danych, gdy zna ją serwer (OpenSSH 9.0 i nowsze): chroni ruch nagrany dziś przed odszyfrowaniem w przyszłości. Wskaż nazwę serwera na pasku statusu, aby zobaczyć, której używa połączenie.
- **Komórki SSH w dowolnej siatce** albo cała grupa otwarta jako siatka. Komórka łączy się za **kartą połączenia** z krokami, pytaniami o klucz hosta i hasło oraz logiem, a gdy się nie uda, ma **Połącz ponownie**.
- **Pasek statusu** pod każdym połączonym terminalem SSH: serwer, jego procesor i pamięć oraz dysk, gdy kończy się na nim miejsce, ze szczegółami po najechaniu.
- **W terminalu**: podpowiedzi poleceń z historii hosta i Twoich zapisanych promptów, dopełnianie **Tab** ścieżek, które naprawdę istnieją na serwerze, siedem motywów kolorów (także osobno dla hosta) i **Wysyłanie masowe** jednego polecenia do zaznaczonych sesji.
- **SFTP** jako karta obok siatek: Twój komputer po lewej, serwer po prawej. Przeciągaj pliki i foldery między nimi, przenoś, zmieniaj nazwy, usuwaj, ustawiaj uprawnienia i uruchamiaj SFTP przez sudo, z kolejką transferów, która pyta: zastąp, pomiń albo zachowaj oba.
- **Pliki z serwera w kartach**: otwórz plik serwera w karcie edytora, a `Ctrl+S` zapisze go z powrotem z jego uprawnieniami; gdy w międzyczasie zmienił się na serwerze, wybierasz: wczytaj ponownie, pokaż różnice albo nadpisz.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ssh-session.png" alt="Dwie komórki SSH: połączona z wynikiem ls, paskiem statusu i kartą procesora oraz karta połączenia z pytaniem o zaufanie nowemu kluczowi hosta" /></td>
    <td width="50%"><img src="docs/screenshots/sftp.png" alt="SFTP: pliki lokalne po lewej z zaznaczeniem prostokątem, serwer po prawej z wpisaną ścieżką i podpowiedziami folderów" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Komórki SSH: pasek statusu i karta połączenia</sub></td>
    <td align="center"><sub>SFTP: dwa panele, wpisywane ścieżki, zaznaczanie prostokątem</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/ssh.png" alt="Szczegóły hosta SSH web-1 w panelu po prawej, obok siatki z agentami, powłoką i sesją SSH" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Szczegóły hosta obok siatki</sub></td>
  </tr>
</table>

### Git

- **Zmiany i commit**: grupy zatwierdzonych, niezatwierdzonych i nieśledzonych plików, diffy w kartach, jeden przycisk, który zatwierdza wszystko, i jeden, który zrównuje gałąź z serwerem. Każdy push pyta o zgodę.
- **Historia** jako graf z gałęziami i scaleniami, z wyszukiwaniem, szybka także przy długiej historii.
- **Publikacja na GitHubie** dla repozytorium bez zdalnego (tworzy repozytorium, dodaje `origin` i wypycha) oraz **Klonowanie** do folderu projektu albo nowego folderu, który staje się projektem.
- **Bezpiecznie z pobranymi repozytoriami**: repozytorium, którego własna konfiguracja mogłaby uruchamiać programy, otwiera się tylko do odczytu, dopóki mu nie zaufasz. Zobacz [panel Git i zaufanie do repozytorium](docs/GIT.md) (po angielsku).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/git.png" alt="Git po prawej ze zmienionymi plikami i historią oraz diff pliku w środku" /></td>
    <td width="50%"><img src="docs/screenshots/git-clone.png" alt="Okno klonowania repozytorium z adresem i nazwą folderu" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Panel Git: zmiany, diff i graf historii</sub></td>
    <td align="center"><sub>Klonowanie repozytorium</sub></td>
  </tr>
</table>

### Bazy danych

- **Postgres, MySQL / MariaDB, SQLite i Redis**, z folderami i kolorami. Połączenie może iść przez jeden z Twoich hostów SSH (bez otwierania portów), używać TLS i być oznaczone jako tylko do odczytu. Hasła są szyfrowane jak sekrety SSH, a sterowniki są wbudowane.
- **Drzewo i tabele**: bazy, schematy, tabele, widoki, procedury, kolumny, klucze, indeksy i DDL. Dane tabel ze stronicowaniem, sortowaniem, filtrem WHERE i edycją, która czeka podświetlona, aż zapiszesz ją w jednej transakcji (najpierw „Pokaż SQL”, jeśli chcesz).
- **Edytor SQL**: uruchom polecenie pod kursorem (`Ctrl+Enter`), zaznaczenie albo cały skrypt, kilka wyników, anulowanie, jawne transakcje, eksport i **historia zapytań** każdego połączenia z wyszukiwaniem i ulubionymi.
- **Redis**: drzewo kluczy grupowanych po `:`, każdy typ wartości z edycją i TTL, konsola, Pub/Sub i informacje o serwerze.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/database.png" alt="Tabela products w Postgresie z dwiema podświetlonymi zmianami do zapisu i drzewo połączeń z folderami Files, Local i Production" /></td>
    <td width="50%"><img src="docs/screenshots/sql.png" alt="Edytor SQL z zapytaniem z JOIN, jego wynikiem i historią zapytań z ulubionym" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Dane tabeli ze zmianami do zapisu</sub></td>
    <td align="center"><sub>Edytor SQL i historia zapytań</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/redis.png" alt="Przeglądarka kluczy Redis z drzewem kluczy catalog i otwartym haszem" /></td>
    <td width="50%"><img src="docs/screenshots/db-connection.png" alt="Ustawienia połączenia Postgres tylko do odczytu w panelu po prawej: przez host SSH db-1, z wymaganym TLS" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Przeglądarka kluczy Redis</sub></td>
    <td align="center"><sub>Połączenia przez host SSH, z TLS</sub></td>
  </tr>
</table>

### Pliki i biblioteka

- **Pliki i edytor**: szybkie drzewo plików ze znacznikami gita, karty podglądu, edytor kodu z kolorowaniem składni, podgląd Markdown, tabele CSV (do 200 000 wierszy) i pliki Parquet. Pliki zmienione przez agenta wczytują się same. `Ctrl+N` otwiera nowy plik bez nazwy, a „Otwórz w unimux” w Eksploratorze (albo „Otwórz za pomocą” w Finderze) otwiera dowolny plik tekstowy w edytorze.
- **Szukanie wszędzie**: `Ctrl+F` w edytorze (`Ctrl+H` dodaje zamianę), podglądzie Markdown, diffach, tabelach CSV i Parquet oraz dużych plikach, a `Ctrl+Shift+F` w terminalu.
- **Biblioteka** (`Ctrl+Shift+B`): notatki i prompty na jednej liście po prawej, ze wspólnym szukaniem, tagami i przypinaniem, dla wszystkich projektów albo jednego. Notatkę zmienisz w prompt i odwrotnie, a jedno i drugie wyślesz do komórki albo do czatu.
- **Notatki** (`Ctrl+Shift+O`): Markdown z kolorowanym kodem, listy zadań odhaczane w podglądzie, szablony, notatka jako pełna karta i szybkie zapisanie zaznaczenia z terminala (`Ctrl+Shift+L`).
- **Prompty**: gotowe teksty dla jednej komórki albo całej siatki, ze zmiennymi jak `{{focus}}` albo `{{focus:domyślna}}`, o które aplikacja pyta przed wklejeniem, oraz `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` i `{{clipboard}}`.
- **Monitor**: procesor i pamięć każdej komórki, każdego czatu i samej aplikacji oraz kończenie procesu w komórce.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="Biblioteka po prawej stronie siatki: przypięte i pozostałe notatki oraz prompty z tagami, wyszukiwanie i filtry" /></td>
    <td width="50%"><img src="docs/screenshots/find.png" alt="Edytor kodu z polem szukania: wielkość liter, całe słowa, wyrażenia regularne i 12 trafień" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Biblioteka: notatki i prompty obok siatki</sub></td>
    <td align="center"><sub>Edytor z polem szukania</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/monitor.png" alt="Panel Monitor po prawej stronie siatki: agenci i powłoki z dwóch siatek oraz sama aplikacja, z użyciem procesora i pamięci" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Monitor: ile zużywa każda komórka</sub></td>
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
- **git** 2.26 lub nowszy, tylko do Gita i agentów, którzy pracują w osobnej kopii.

### Aktualizacje

Aktualizacje nigdy nie instalują się bez Twojego kliknięcia. Znaczek na pasku tytułu proponuje nową wersję, a kliknięcie numeru wersji na dole okna od razu jej szuka. Gdy agenci jeszcze pracują, aktualizacja może poczekać, aż skończą. Szczegóły w [aktualizacjach](docs/UPDATES.md) (po angielsku).

## Szybki start

1. Wybierz folder, w którym mają pracować agenci. Kolejne projekty dodasz tak samo albo przeciągając folder na panel Projekty.
2. unimux pyta raz, od czego chcesz zacząć: **Porozmawiaj z agentem** albo **Pracuj w terminalu**. `Ctrl+Shift+A` (`Cmd+Shift+A` na macOS) przełącza między nimi w każdej chwili.
3. Napisz, czego potrzebujesz. Ten, kto Cię potrzebuje, jest na górze lewego panelu, z powodem; `Ctrl+K` znajdzie wszystko.
4. Naciśnij `Ctrl+Shift+G` (`Cmd+Shift+G` na macOS), gdy chcesz siatkę z kilkoma agentami.

## Skróty klawiszowe

Na macOS zamiast `Ctrl` używasz `Cmd`, a zamiast `Alt` - `Option`; tylko `Ctrl+Tab` zostaje bez zmian. Każdy skrót można zmienić w **Ustawienia > Skróty**.

| Skrót | Działanie |
|---|---|
| `Ctrl+K` | Paleta poleceń |
| `Ctrl+Shift+A` | Przełącz tryb Agent / CLI |
| `Ctrl+Shift+G` | Nowa siatka albo szablon siatki |
| `Ctrl+Shift+T` | Nowa karta z jednym terminalem |
| `Ctrl+Shift+N` | Dodaj agenta do bieżącej siatki |
| `Ctrl+Shift+H` | Historia rozmów i siatek |
| `Ctrl+1` ... `Ctrl+9` | Fokus na komórkę bieżącej siatki |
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

- [Agenci i narzędzia unimux](docs/MCP.md) (po polsku)
- Po angielsku: [skróty klawiszowe](docs/SHORTCUTS.md), [statusy, alerty i konta AI](docs/ALERTS.md), [panel Git i zaufanie do repozytorium](docs/GIT.md), [połączenia SSH i SFTP](docs/SSH.md), [aktualizacje](docs/UPDATES.md), [który plik pobrać](docs/releases/DOWNLOADS.md), [development i architektura](docs/DEVELOPMENT.md)

Notki każdej wersji są w [docs/releases](docs/releases) i na stronie [Releases](https://github.com/daven-team/unimux/releases); aplikacja pokazuje je w **Co nowego** na dole po prawej.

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
