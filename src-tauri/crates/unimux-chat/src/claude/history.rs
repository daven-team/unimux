//! The history Claude Code keeps of the sessions of a chat. unimux deletes nothing there: it lies outside its data folder, and
//! Claude Code itself has no command for it. The question says where it is.
use std::path::Path;

/// The folder with the histories, as the user reads it. `home`: `CLAUDE_CONFIG_DIR` of the account.
pub(crate) fn place(home: Option<&Path>) -> String {
    home.map_or("~/.claude/projects".into(), |home| home.join("projects").to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_is_the_one_of_the_account() {
        assert_eq!(place(None), "~/.claude/projects");
        assert_eq!(place(Some(Path::new("work"))), Path::new("work").join("projects").to_string_lossy());
    }
}
