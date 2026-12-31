//! Notice keys and approval option labels: the Polish keys of `src/shared/agentModeChatMessages.ts` (the renderer
//! translates them with `tr()` and the notice's params). `DENY` and `CANCEL` reuse keys of other tables.

/// `{count}`: the live session limit.
pub const CAP_REACHED: &str = "Pracuje już tyle czatów, ile może naraz ({count}). Zatrzymaj któryś albo poczekaj, aż skończy.";
/// What stands under the quoted answer of a thread that goes to the main chat.
pub const PASSED_ON: &str = "Wynik wątku „{title}”. Działaj dalej na jego podstawie.";
pub const CAP_STOPPED: &str = "Sesja zatrzymana, aby zwolnić miejsce. Następna wiadomość ją wznowi.";
/// `{minutes}`: the idle limit.
pub const IDLE_STOPPED: &str = "Sesja zatrzymana po {minutes} min bezczynności. Następna wiadomość ją wznowi.";
pub const CRASHED: &str = "Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.";
pub const CRASH_LOOP: &str =
    "Proces dostawcy padł 3 razy w ciągu minuty. Sprawdź diagnostykę i wyślij wiadomość, aby spróbować ponownie.";
/// `{version}`, `{provider}`, `{reason}`.
pub const VERSION_BLOCKED: &str = "Wersja {version} dostawcy {provider} jest zablokowana: {reason}. Zaktualizuj ją.";
/// `{provider}`, `{min}`, `{version}`.
pub const VERSION_TOO_OLD: &str = "Tryb agenta wymaga {provider} w wersji {min} lub nowszej (zainstalowana: {version}).";
/// `{provider}`.
pub const NOT_INSTALLED: &str = "{provider} nie jest zainstalowany.";
/// Nobody knows yet whether it is.
pub const PROGRAM_UNKNOWN: &str = "Nie udało się jeszcze znaleźć programu dostawcy. Spróbuj ponownie za chwilę.";
/// Looking again does not help: an alias, a function or a path relative to the folder of a cell.
pub const PROGRAM_ONLY_IN_A_CELL: &str = "Program dostawcy działa tylko w terminalu: to alias, funkcja powłoki albo ścieżka względna. Podaj jego pełną ścieżkę w ustawieniach dostawcy.";
/// An endpoint whose OpenCode was too slow to tell its version.
pub const VERSION_LATE: &str =
    "OpenCode nie podał jeszcze swojej wersji, a od niej zależy, który model dostanie wiadomość. Spróbuj ponownie za chwilę.";
/// The user stopped the thread before its session started. In `src/shared/orchestrationMessages.ts`.
pub const STOPPED: &str = "Zatrzymano";
/// The message of the error with the key [`STOPPED`]: the agents read it.
pub const STOPPED_BEFORE_START: &str = "stopped before the agent started";
/// `{provider}`.
pub const SIGN_IN: &str = "Zaloguj się do {provider}, aby kontynuować.";
/// `{provider}`.
pub const ACCOUNT_CHANGED: &str = "Konto {provider} zostało zmienione. Rozmowa trwa dalej na nowym koncie.";
/// `{provider}`: also for a changed key or environment.
pub const SIGN_IN_CHANGED: &str =
    "Logowanie lub ustawienia {provider} się zmieniły. Od następnej wiadomości rozmowa użyje nowych.";
pub const AUTO_CONTINUED: &str = "Wysłano „continue” na nowym koncie, aby dokończyć odpowiedź.";
pub const APPROVAL_EXPIRED: &str = "Prośba o zgodę wygasła bez odpowiedzi i została odrzucona.";
/// The answer to a question somebody answered or closed meanwhile.
pub const QUESTION_NOT_OPEN: &str = "To pytanie nie jest już otwarte.";
pub const OWNED_IN_TERMINAL: &str = "Ta rozmowa jest otwarta w terminalu. Zamknij ją tam, aby kontynuować tutaj.";
pub const OWNED_IN_CHAT: &str = "Tę rozmowę prowadzi już inny czat. Pisz w nim albo go zarchiwizuj, aby kontynuować tutaj.";
/// The 50 is `thread_rules::MAX_OPEN_PER_AGENT`.
pub const OPEN_THREADS: &str = "Ten agent ma już 50 otwartych czatów. Zarchiwizuj nieużywany, aby otworzyć następny.";
pub const AGENT_UNREADABLE: &str = "Nie można odczytać pliku tego agenta. Popraw go albo przywróć i wyślij wiadomość ponownie.";
pub const PROJECT_REMOVED: &str =
    "Projekt tego czatu został usunięty z unimux, więc agent nie może tu dalej pracować. Zacznij nowy czat w innym projekcie.";
pub const SESSION_EXPIRED: &str = "Poprzednia sesja dostawcy wygasła. Zaczęto nową sesję w tym czacie.";
/// `{provider}`.
pub const FOLDER_NOT_TRUSTED: &str =
    "{provider} nie ufa temu folderowi. Otwórz go raz w {provider} i zaufaj mu, potem spróbuj ponownie.";
/// The folder of the thread waits for the user's yes (`trust.rs`).
pub const FOLDER_UNTRUSTED: &str = "Nic się nie uruchomiło: ten folder nie jest jeszcze zaufany. Otwórz czat w tym projekcie, wyślij wiadomość i potwierdź, że ufasz folderowi.";
pub const FOLDER_UNREADABLE: &str = "Nic się nie uruchomiło: nie można otworzyć folderu tej rozmowy. Sprawdź, czy istnieje.";
/// Why no timer is set after a usage limit.
pub const LIMIT_IS_OVER: &str = "Limit już minął. Spróbuj ponownie.";
pub const LIMIT_WITHOUT_END: &str = "Nie wiadomo, kiedy limit się skończy.";
pub const GOES_ON_ALREADY: &str = "Ten czat działa już dalej.";
/// `{provider}`.
pub const NO_APPROVALS: &str = "{provider} nie pyta o zgodę: ten czat działa z pełnym dostępem.";
/// A project's file never gives full access; the copy is the user's own choice.
pub const PROJECT_AGENT_ASKS_NOBODY: &str = "Ten agent pochodzi z plików projektu, a jego dostawca nie pyta o zgodę, więc miałby pełny dostęp. Jeśli mu ufasz, zduplikuj go do swoich agentów i uruchom kopię.";
/// The permission prompts of this provider go through the unimux MCP server, which did not run when the session started.
pub const CANNOT_ASK: &str = "Nie mogę teraz zapytać Cię o zgodę, więc odrzucam wszystko, co jej wymaga. Spróbuj w nowym czacie.";

/// This and the next two in `src/shared/messageMenuMessages.ts`.
pub const DELETE_LATER: &str = "Agent jeszcze pracuje w tym czacie. Usuń wiadomość, gdy skończy.";
/// An agent or a chat that goes for good takes nothing new.
pub const BEING_REMOVED: &str = "Ten agent albo czat jest właśnie usuwany.";
/// Why nothing is removed for good.
pub const LIST_WAS_DAMAGED: &str = "Lista czatów była uszkodzona, więc nie wiadomo na pewno, co do kogo należy. Nic nie usunięto. Możesz zostawić czaty w archiwum.";
pub const MESSAGE_GONE: &str = "Tej wiadomości nie ma już w czacie.";
/// The 50 is `marks::MAX_PINS`.
pub const TOO_MANY_PINS: &str = "W tym czacie jest już 50 przypiętych wiadomości. Odepnij którąś, aby przypiąć następną.";

/// `{path}`: a worktree of an archived thread, in `src/shared/orchestrationMessages.ts`.
pub const WORKTREE_KEPT: &str = "Kopia plików {path} ma niezapisane lub niescalone zmiany, więc zostaje.";
/// `{path}`. This and the next three in `src/shared/safetyMessages.ts`.
pub const WORKTREE_CONTENTS: &str =
    "Kopia plików {path} zostaje: są w niej pliki pomijane przez gita, inne kopie albo repozytoria.";
/// `{path}`.
pub const WORKTREE_FOLDER: &str = "Usunięto kopię plików, ale jej folder został na dysku: {path}";
/// One that git was still making when it was stopped. `{path}`.
pub const WORKTREE_UNFINISHED: &str = "Nie udało się usunąć niedokończonej kopii plików, więc zostaje na dysku: {path}";
pub const WORKTREE_IN_USE: &str = "Kopia zostaje: używa jej komórka lub zamknięta siatka.";
/// `{path}`: an archived thread, while threads may be missing from a damaged index. In `src/shared/savedDataMessages.ts`.
pub const WORKTREE_LATER: &str = "Kopia plików {path} zostaje: lista czatów była uszkodzona i może w niej pracować czat, którego teraz brakuje. unimux spróbuje ją usunąć, gdy w folderze danych nie będzie już uszkodzonej listy.";
/// `{error}`. In `src/shared/messages.ts`.
pub const WORKTREE_FAILED: &str = "Nie udało się usunąć kopii plików: {error}";

/// The title of a branch in the parent's words. `{title}`.
pub const BRANCH_TITLE: &str = "{title} (gałąź)";
pub const BRANCH_KEEPS_FILES: &str = "Gałąź nie cofa zmian w plikach.";
/// The turn ended before the agent read what the user said into it.
pub const NOT_READ: &str = "Agent nie zdążył przeczytać Twojej ostatniej wiadomości. Czeka nad polem pisania.";
/// A step of a workflow that still waited when unimux was closed.
pub const STEP_NOT_SENT: &str = "Usunięto z kolejki krok przepływu pracy: unimux zamknięto, zanim agent go dostał. Przepływ sam zdecyduje, czy wysłać go ponownie.";

/// A message of another agent whose level nobody knows or that is higher now. In `src/shared/agentTalkMessages.ts`.
pub const MESSAGE_DROPPED: &str =
    "Usunięto wiadomość innego agenta, która tu czekała: uprawnienia tego czatu mogły się zmienić, odkąd ją wysłał.";

/// Approval option labels the adapters create.
pub const ALLOW_ONCE: &str = "Zezwól raz";
pub const ALLOW: &str = "Zezwól";
/// What a request for nothing but the network is about, as its card says it.
pub const NETWORK_ACCESS: &str = "Dostęp do sieci";
/// What an answer for the session allows, one text for each scope.
pub const ALLOW_THIS_COMMAND: &str = "Zezwalaj na to polecenie w tej sesji";
/// `{host}`.
pub const ALLOW_HOST: &str = "Zezwalaj na połączenia z {host} w tej sesji";
pub const ALLOW_THESE_FILES: &str = "Zezwalaj na zmiany tych plików w tej sesji";
pub const ALLOW_THIS_ACCESS: &str = "Zezwalaj na ten dostęp w tej sesji";
pub const ALLOW_ALWAYS: &str = "Zawsze zezwalaj";
/// The yes to a command, which holds for the same one from then on (`consents`). This and the next six in
/// `src/shared/consentMessages.ts`.
pub const ALLOW_AND_REMEMBER: &str = "Zezwól i zapamiętaj";
pub const ALWAYS_THIS_COMMAND: &str = "Zawsze zezwalaj na to polecenie";
/// `{command}`: the beginning all of them share, as `npm run`.
pub const ALWAYS_COMMANDS: &str = "Zawsze zezwalaj na {command} ...";
pub const ALLOW_PROJECT_EDITS: &str = "Zezwalaj na zmiany plików projektu";
/// `{tool}`.
pub const ALWAYS_TOOL: &str = "Zawsze zezwalaj na {tool}";
/// A tool with a program or a query among its arguments: only the same ones.
pub const ALWAYS_THIS_CALL: &str = "Zawsze zezwalaj na to samo wywołanie";
/// `{error}`.
pub const CONSENT_NOT_KEPT: &str = "Nie udało się zapamiętać zgody: {error}";
/// Only Windows can lack it. Codex then lets nothing through by itself.
pub const CODEX_NO_SANDBOX: &str = "Piaskownica Codexa w systemie Windows nie jest gotowa, więc Codex pyta przed każdą zmianą i poleceniem. Włączysz ją w programie Codex poleceniem /setup-default-sandbox.";
pub const APPROVE_PLAN: &str = "Zatwierdź plan";
/// In `src/shared/stateMessages.ts`, like the next one.
pub const ANSWER: &str = "Odpowiedz";
pub const DENY: &str = "Odmów";
/// In `src/shared/mcpServersMessages.ts`. `{name}` of the server and the `{variable}` of its secret.
pub const MCP_SERVER_TAKEN: &str = "Pominięto własne narzędzia {name}: zmienną {variable} ustawia już dostawca agenta. Zmień nazwę sekretu w Ustawienia > Zaawansowane > Własne narzędzia.";
/// In `src/shared/mcpServersMessages.ts`. `{name}` of the server, `{provider}`.
pub const MCP_SERVER_HTTP: &str = "Pominięto własne narzędzia {name}: {provider} nie przyjmuje serwerów HTTP.";
/// In `src/shared/agentDefMessages.ts`, and the next one. Also for the cells.
pub const SKILLS_BESIDE_CODEX: &str =
    "Agent nie dostał listy swoich umiejętności, bo zastąpiłaby ona developer_instructions z konfiguracji Codexa.";
/// `{names}` of the subagents.
pub const SUBAGENT_SKILLS_TOO_LONG: &str =
    "Subagenci nie dostali listy swoich umiejętności, bo z instrukcjami jest za długa dla wiersza polecenia: {names}.";
/// In `src/shared/messages.ts`.
pub const CANCEL: &str = "Anuluj";

/// In `src/shared/chatContextMessages.ts`. A summary of a chat without a conversation; the notice of one that found nothing says
/// the same.
pub const NOTHING_TO_COMPACT: &str = "Nie ma jeszcze czego kompaktować.";
/// `{said}`: all that is known of a summary, in the words of the agent. In the same table, like those up to `CODEX_CONFIG`.
pub const COMPACT_SAID: &str = "Odpowiedź agenta na prośbę o skompaktowanie rozmowy: {said}";
/// The agent said nothing.
pub const COMPACT_UNSURE: &str = "Agent nie potwierdził, że skompaktował rozmowę.";
pub const CLAUDE_NO_ASIDES: &str = "Ta wersja Claude Code nie odpowiada na pytania poboczne. Zaktualizuj ją.";
pub const CLAUDE_STILL_STARTS: &str = "Claude Code jeszcze się uruchamia. Zadaj pytanie ponownie za chwilę.";
/// The MCP servers that a side question must not start are not known.
pub const CODEX_CONFIG: &str = "Nie udało się odczytać pliku config.toml Codexa. Popraw go i zadaj pytanie ponownie.";

/// In `src/shared/nextStepMessages.ts`.
pub const STOP_NOT_CONFIRMED: &str =
    "Codex nie potwierdził zatrzymania i może dalej pracować w tle, dopóki działają inne czaty Codex.";

/// In `src/shared/teamMessages.ts`.
pub const REQUEST_LIMIT: &str =
    "Agenci wykonali już tyle zadań, ile mogą dla jednej prośby ({n}). Napisz, jeśli mają pracować dalej.";

/// Every key of the chat this module names.
pub const CHAT_KEYS: &[&str] = &[
    CAP_REACHED,
    CAP_STOPPED,
    IDLE_STOPPED,
    CRASHED,
    NOTHING_TO_COMPACT,
    COMPACT_SAID,
    COMPACT_UNSURE,
    CLAUDE_NO_ASIDES,
    CLAUDE_STILL_STARTS,
    CODEX_CONFIG,
    CRASH_LOOP,
    VERSION_BLOCKED,
    VERSION_TOO_OLD,
    NOT_INSTALLED,
    PROGRAM_UNKNOWN,
    PROGRAM_ONLY_IN_A_CELL,
    VERSION_LATE,
    SIGN_IN,
    ACCOUNT_CHANGED,
    SIGN_IN_CHANGED,
    AUTO_CONTINUED,
    APPROVAL_EXPIRED,
    OWNED_IN_TERMINAL,
    OWNED_IN_CHAT,
    OPEN_THREADS,
    AGENT_UNREADABLE,
    PROJECT_REMOVED,
    BEING_REMOVED,
    LIST_WAS_DAMAGED,
    SESSION_EXPIRED,
    FOLDER_NOT_TRUSTED,
    FOLDER_UNTRUSTED,
    FOLDER_UNREADABLE,
    LIMIT_IS_OVER,
    LIMIT_WITHOUT_END,
    GOES_ON_ALREADY,
    NO_APPROVALS,
    PROJECT_AGENT_ASKS_NOBODY,
    CANNOT_ASK,
    BRANCH_TITLE,
    BRANCH_KEEPS_FILES,
    STEP_NOT_SENT,
    MESSAGE_DROPPED,
    ALLOW,
    NETWORK_ACCESS,
    ALLOW_ONCE,
    ALLOW_THIS_COMMAND,
    ALLOW_HOST,
    ALLOW_THESE_FILES,
    ALLOW_THIS_ACCESS,
    ALLOW_ALWAYS,
    ALLOW_AND_REMEMBER,
    ALWAYS_THIS_COMMAND,
    ALWAYS_COMMANDS,
    ALLOW_PROJECT_EDITS,
    ALWAYS_TOOL,
    CONSENT_NOT_KEPT,
    APPROVE_PLAN,
    ANSWER,
];

#[cfg(test)]
mod tests {
    use unimux_core::i18n::translate;

    use super::*;

    #[test]
    fn the_open_limit_names_its_number() {
        assert!(OPEN_THREADS.contains(&format!(" {} ", crate::thread_rules::MAX_OPEN_PER_AGENT)));
    }

    #[test]
    fn every_key_is_in_a_message_table() {
        let others = [
            DENY,
            CANCEL,
            WORKTREE_FAILED,
            WORKTREE_IN_USE,
            WORKTREE_CONTENTS,
            WORKTREE_FOLDER,
            WORKTREE_UNFINISHED,
            WORKTREE_KEPT,
            WORKTREE_LATER,
            STOPPED,
            MCP_SERVER_HTTP,
            QUESTION_NOT_OPEN,
            STOP_NOT_CONFIRMED,
            REQUEST_LIMIT,
        ];
        // A key without a row comes back as it is.
        for key in CHAT_KEYS.iter().copied().chain(others) {
            assert_ne!(translate("en", key, &[]), key);
        }
    }
}
