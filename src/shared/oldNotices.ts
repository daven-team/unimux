/** Notices that earlier builds saved in the chats, by the words they have now. */
import type { MessageKey } from './i18n';

const NEW_WORDS: Readonly<Record<string, MessageKey>> = {
  'Tę rozmowę prowadzi już inny wątek. Pisz w nim albo go zarchiwizuj, aby kontynuować tutaj.':
    'Tę rozmowę prowadzi już inny czat. Pisz w nim albo go zarchiwizuj, aby kontynuować tutaj.',
  'Ten agent ma już 50 otwartych wątków. Zarchiwizuj nieużywany, aby otworzyć następny.':
    'Ten agent ma już 50 otwartych czatów. Zarchiwizuj nieużywany, aby otworzyć następny.',
  'Projekt tego wątku został usunięty z unimux, więc agent nie może tu dalej pracować. Zacznij nowy wątek w innym projekcie.':
    'Projekt tego czatu został usunięty z unimux, więc agent nie może tu dalej pracować. Zacznij nowy czat w innym projekcie.',
  'Nie można odczytać definicji agenta tego wątku. Popraw albo przywróć jej plik i wyślij wiadomość ponownie.':
    'Nie można odczytać pliku tego agenta. Popraw go albo przywróć i wyślij wiadomość ponownie.',
  'Poprzednia sesja dostawcy wygasła. Zaczęto nową sesję w tym wątku.':
    'Poprzednia sesja dostawcy wygasła. Zaczęto nową sesję w tym czacie.',
  '{provider} nie pyta o zgodę: ten wątek działa z pełnym dostępem.':
    '{provider} nie pyta o zgodę: ten czat działa z pełnym dostępem.',
  'Pominięto serwer MCP {name}: ta sama zmienna sekretna jest już używana.':
    'Pominięto własne narzędzia {name}: ta sama zmienna sekretna jest już używana. Zmień jej nazwę w Ustawienia > Zaawansowane > Własne narzędzia.',
  'Pominięto serwer MCP {name}: nie można odczytać sekretu {variable}. Wpisz go ponownie w ustawieniach serwera.':
    'Pominięto własne narzędzia {name}: nie można odczytać sekretu {variable}. Wpisz go ponownie w Ustawienia > Zaawansowane > Własne narzędzia.',
  'Pominięto serwer MCP {name}: nie można teraz odczytać zapisanych sekretów.':
    'Pominięto własne narzędzia {name}: nie można teraz odczytać zapisanych sekretów.',
  'Pominięto serwer MCP {name}: unimux nie ma dostępu do magazynu kluczy systemu. Uruchom unimux ponownie i zezwól na dostęp.':
    'Pominięto własne narzędzia {name}: unimux nie ma dostępu do magazynu kluczy systemu. Uruchom unimux ponownie i zezwól na dostęp.',
  'Pominięto serwer MCP {name}: powłoka komórki nie przekaże jego ustawień do Codexa.':
    'Pominięto własne narzędzia {name}: powłoka komórki nie przekaże ich ustawień do Codexa.',
  'Pominięto serwer MCP {name}: zmienną {variable} ustawia już dostawca agenta. Nazwij sekret serwera inaczej.':
    'Pominięto własne narzędzia {name}: zmienną {variable} ustawia już dostawca agenta. Zmień nazwę sekretu w Ustawienia > Zaawansowane > Własne narzędzia.',
  'Pominięto serwer MCP {name}: {provider} nie przyjmuje serwerów HTTP.':
    'Pominięto własne narzędzia {name}: {provider} nie przyjmuje serwerów HTTP.',
  'Pominięto serwer MCP {name}: Codex nie wstawi sekretu ani zmiennej systemu do jego polecenia, argumentów, adresu ani zmiennych.':
    'Pominięto własne narzędzia {name}: Codex nie wstawi sekretu ani zmiennej systemu do ich polecenia, argumentów, adresu ani zmiennych.',
  'Pominięto serwer MCP {name}: wymienia go agent zapisany w projekcie, ale jego zakres tego nie obejmuje.':
    'Pominięto własne narzędzia {name}: wymienia je agent zapisany w projekcie, ale ich zakres tego nie obejmuje. Zmienisz go w Ustawienia > Zaawansowane > Własne narzędzia.',
  'Nie udało się usunąć worktree: {error}':
    'Nie udało się usunąć kopii plików: {error}',
  'Worktree {path} ma niezapisane lub niescalone zmiany, więc zostaje.':
    'Kopia plików {path} ma niezapisane lub niescalone zmiany, więc zostaje.',
  'Worktree zostaje: używa go inna komórka lub zamknięta siatka.':
    'Kopia zostaje: używa jej komórka lub zamknięta siatka.',
  'Usunięto worktree, ale jego folder został na dysku: {path}':
    'Usunięto kopię plików, ale jej folder został na dysku: {path}',
  'Nie udało się usunąć niedokończonego worktree, więc zostaje na dysku: {path}':
    'Nie udało się usunąć niedokończonej kopii plików, więc zostaje na dysku: {path}',
  'Worktree {path} zostaje: są w nim pliki pomijane przez gita, inne worktree albo repozytoria.':
    'Kopia plików {path} zostaje: są w niej pliki pomijane przez gita, inne kopie albo repozytoria.',
  'Worktree {path} zostaje: lista wątków była uszkodzona i może w nim pracować wątek, którego teraz brakuje. unimux spróbuje usunąć worktree, gdy w folderze danych nie będzie już kopii uszkodzonej listy.':
    'Kopia plików {path} zostaje: lista czatów była uszkodzona i może w niej pracować czat, którego teraz brakuje. unimux spróbuje ją usunąć, gdy w folderze danych nie będzie już uszkodzonej listy.',
  'Worktree zostaje: używa go inna komórka lub zamknięty grid.':
    'Kopia zostaje: używa jej komórka lub zamknięta siatka.',
  'Nie przekazano tekstu innego agenta: ten agent działa bez pytania o zgodę, więc dostaje tylko tekst od Ciebie i od prowadzącego kanału.':
    'Nie przekazano tekstu innego agenta: ten agent działa bez pytania o zgodę, więc dostaje tylko tekst od Ciebie i od prowadzącego grupy.',
  'Serwer MCP unimux nie działa, więc {provider} nie może zapytać Cię o zgodę: działania, które jej wymagają, zostaną odrzucone. Uruchom serwer w panelu Zespół AI i zacznij nowy wątek.':
    'Nie mogę teraz zapytać Cię o zgodę, więc odrzucam wszystko, co jej wymaga. Spróbuj w nowym czacie.',
};

/** The key of a notice in the words of today. */
export const noticeKey = (key: string): string => NEW_WORDS[key] ?? key;
