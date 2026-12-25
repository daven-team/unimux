//! Notice keys and approval option labels: the Polish keys of `src/shared/agentModeChatMessages.ts` (the renderer
//! translates them with `tr()` and the notice's params). `DENY` and `CANCEL` reuse keys of other tables.

/// `{count}`: the live session limit.
pub const CAP_REACHED: &str =
    "Osiągnięto limit aktywnych sesji ({count}). Zatrzymaj nieużywany wątek albo podnieś limit w ustawieniach.";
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
pub const OWNED_IN_CHAT: &str = "Tę rozmowę prowadzi już inny wątek. Pisz w nim albo go zarchiwizuj, aby kontynuować tutaj.";
/// The 50 is `thread_rules::MAX_OPEN_PER_AGENT`.
pub const OPEN_THREADS: &str = "Ten agent ma już 50 otwartych wątków. Zarchiwizuj nieużywany, aby otworzyć następny.";
pub const AGENT_UNREADABLE: &str =
    "Nie można odczytać definicji agenta tego wątku. Popraw albo przywróć jej plik i wyślij wiadomość ponownie.";
pub const PROJECT_REMOVED: &str =
    "Projekt tego wątku został usunięty z unimux, więc agent nie może tu dalej pracować. Zacznij nowy wątek w innym projekcie.";
pub const SESSION_EXPIRED: &str = "Poprzednia sesja dostawcy wygasła. Zaczęto nową sesję w tym wątku.";
/// `{provider}`.
pub const FOLDER_NOT_TRUSTED: &str =
    "{provider} nie ufa temu folderowi. Otwórz go raz w {provider} i zaufaj mu, potem spróbuj ponownie.";
/// The folder of the thread waits for the user's yes (`trust.rs`).
pub const FOLDER_UNTRUSTED: &str = "Nic się nie uruchomiło: ten folder nie jest jeszcze zaufany. Otwórz czat w tym projekcie, wyślij wiadomość i potwierdź, że ufasz folderowi.";
pub const FOLDER_UNREADABLE: &str = "Nic się nie uruchomiło: nie można otworzyć folderu tej rozmowy. Sprawdź, czy istnieje.";
/// `{provider}`.
pub const NO_APPROVALS: &str = "{provider} nie pyta o zgodę: ten wątek działa z pełnym dostępem.";
/// A project's file never gives full access; the copy is the user's own choice.
pub const PROJECT_AGENT_ASKS_NOBODY: &str = "Ten agent pochodzi z plików projektu, a jego dostawca nie pyta o zgodę, więc miałby pełny dostęp. Jeśli mu ufasz, zduplikuj go do swoich agentów i uruchom kopię.";
/// `{provider}`: its permission prompts go through the unimux MCP server.
pub const CANNOT_ASK: &str = "Serwer MCP unimux nie działa, więc {provider} nie może zapytać Cię o zgodę: działania, które jej wymagają, zostaną odrzucone. Uruchom serwer w panelu Zespół AI i zacznij nowy wątek.";

/// `{path}`: a worktree of an archived thread, in `src/shared/orchestrationMessages.ts`.
pub const WORKTREE_KEPT: &str = "Worktree {path} ma niezapisane lub niescalone zmiany, więc zostaje.";
/// `{path}`. This and the next three in `src/shared/safetyMessages.ts`.
pub const WORKTREE_CONTENTS: &str =
    "Worktree {path} zostaje: są w nim pliki pomijane przez gita, inne worktree albo repozytoria.";
/// `{path}`.
pub const WORKTREE_FOLDER: &str = "Usunięto worktree, ale jego folder został na dysku: {path}";
/// One that git was still making when it was stopped. `{path}`.
pub const WORKTREE_UNFINISHED: &str = "Nie udało się usunąć niedokończonego worktree, więc zostaje na dysku: {path}";
pub const WORKTREE_IN_USE: &str = "Worktree zostaje: używa go inna komórka lub zamknięta siatka.";
/// `{path}`: an archived thread, while threads may be missing from a damaged index. In `src/shared/savedDataMessages.ts`.
pub const WORKTREE_LATER: &str = "Worktree {path} zostaje: lista wątków była uszkodzona i może w nim pracować wątek, którego teraz brakuje. unimux spróbuje usunąć worktree, gdy w folderze danych nie będzie już kopii uszkodzonej listy.";
/// `{error}`. In `src/shared/messages.ts`.
pub const WORKTREE_FAILED: &str = "Nie udało się usunąć worktree: {error}";

/// The title of a branch in the parent's words. `{title}`.
pub const BRANCH_TITLE: &str = "{title} (gałąź)";
pub const BRANCH_KEEPS_FILES: &str = "Gałąź nie cofa zmian w plikach.";
/// The turn ended before the agent read what the user said into it.
pub const NOT_READ: &str = "Agent nie zdążył przeczytać Twojej ostatniej wiadomości. Czeka nad polem pisania.";
/// A step of a workflow that still waited when unimux was closed.
pub const STEP_NOT_SENT: &str = "Usunięto z kolejki krok przepływu pracy: unimux zamknięto, zanim agent go dostał. Przepływ sam zdecyduje, czy wysłać go ponownie.";

/// Approval option labels the adapters create.
pub const ALLOW_ONCE: &str = "Zezwól raz";
/// What an answer for the session allows, one text for each scope. `{tool}`.
pub const ALLOW_COMMANDS: &str = "Zezwalaj na wszystkie polecenia {tool} w tej sesji";
/// `{tool}`.
pub const ALLOW_EDITS: &str = "Zezwalaj na wszystkie zmiany plików przez {tool} w tej sesji";
/// `{tool}`.
pub const ALLOW_TOOL: &str = "Zezwalaj na każde użycie {tool} w tej sesji";
pub const ALLOW_THIS_COMMAND: &str = "Zezwalaj na to polecenie w tej sesji";
/// `{host}`.
pub const ALLOW_HOST: &str = "Zezwalaj na połączenia z {host} w tej sesji";
pub const ALLOW_THESE_FILES: &str = "Zezwalaj na zmiany tych plików w tej sesji";
pub const ALLOW_THIS_ACCESS: &str = "Zezwalaj na ten dostęp w tej sesji";
pub const ALLOW_ALWAYS: &str = "Zawsze zezwalaj";
pub const APPROVE_PLAN: &str = "Zatwierdź plan";
pub const ANSWER: &str = "Odpowiedz";
/// In `src/shared/mcpAppMessages.ts`.
pub const DENY: &str = "Odmów";
/// In `src/shared/mcpServersMessages.ts`. `{name}` of the server and the `{variable}` of its secret.
pub const MCP_SERVER_TAKEN: &str =
    "Pominięto serwer MCP {name}: zmienną {variable} ustawia już dostawca agenta. Nazwij sekret serwera inaczej.";
/// In `src/shared/mcpServersMessages.ts`. `{name}` of the server, `{provider}`.
pub const MCP_SERVER_HTTP: &str = "Pominięto serwer MCP {name}: {provider} nie przyjmuje serwerów HTTP.";
/// In `src/shared/agentDefMessages.ts`, and the next one. Also for the cells.
pub const SKILLS_BESIDE_CODEX: &str =
    "Agent nie dostał listy swoich umiejętności, bo zastąpiłaby ona developer_instructions z konfiguracji Codexa.";
/// `{names}` of the subagents.
pub const SUBAGENT_SKILLS_TOO_LONG: &str =
    "Subagenci nie dostali listy swoich umiejętności, bo z instrukcjami jest za długa dla wiersza polecenia: {names}.";
/// In `src/shared/messages.ts`.
pub const CANCEL: &str = "Anuluj";

/// In `src/shared/nextStepMessages.ts`.
pub const STOP_NOT_CONFIRMED: &str =
    "Codex nie potwierdził zatrzymania i może dalej pracować w tle, dopóki działają inne czaty Codex.";

/// Every key of `agentModeChatMessages.ts` this module names.
pub const CHAT_KEYS: &[&str] = &[
    CAP_REACHED,
    CAP_STOPPED,
    IDLE_STOPPED,
    CRASHED,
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
    SESSION_EXPIRED,
    FOLDER_NOT_TRUSTED,
    FOLDER_UNTRUSTED,
    FOLDER_UNREADABLE,
    NO_APPROVALS,
    PROJECT_AGENT_ASKS_NOBODY,
    CANNOT_ASK,
    BRANCH_TITLE,
    BRANCH_KEEPS_FILES,
    STEP_NOT_SENT,
    ALLOW_ONCE,
    ALLOW_COMMANDS,
    ALLOW_EDITS,
    ALLOW_TOOL,
    ALLOW_THIS_COMMAND,
    ALLOW_HOST,
    ALLOW_THESE_FILES,
    ALLOW_THIS_ACCESS,
    ALLOW_ALWAYS,
    APPROVE_PLAN,
    ANSWER,
];

#[cfg(test)]
mod tests {
    use super::*;

    fn table(name: &str) -> String {
        let path = format!("{}/../../../src/shared/{name}", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn the_open_limit_names_its_number() {
        assert!(OPEN_THREADS.contains(&format!(" {} ", crate::thread_rules::MAX_OPEN_PER_AGENT)));
    }

    #[test]
    fn every_key_is_in_a_message_table() {
        let chat = table("agentModeChatMessages.ts");
        for key in CHAT_KEYS {
            assert!(chat.contains(&format!("'{key}': [")), "{key} is missing in agentModeChatMessages.ts");
        }
        assert!(table("mcpAppMessages.ts").contains(&format!("'{DENY}': [")));
        for (name, key) in [
            ("messages.ts", CANCEL),
            ("messages.ts", WORKTREE_FAILED),
            ("safetyMessages.ts", WORKTREE_IN_USE),
            ("safetyMessages.ts", WORKTREE_CONTENTS),
            ("safetyMessages.ts", WORKTREE_FOLDER),
            ("safetyMessages.ts", WORKTREE_UNFINISHED),
            ("orchestrationMessages.ts", WORKTREE_KEPT),
            ("savedDataMessages.ts", WORKTREE_LATER),
            ("orchestrationMessages.ts", STOPPED),
            ("mcpServersMessages.ts", MCP_SERVER_HTTP),
            ("questionMessages.ts", QUESTION_NOT_OPEN),
            ("nextStepMessages.ts", STOP_NOT_CONFIRMED),
        ] {
            assert!(table(name).contains(&format!("'{key}': [")), "{key} is missing in {name}");
        }
    }
}
