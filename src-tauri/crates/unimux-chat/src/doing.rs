//! What an agent does in its running turn, for its face on the desktop (`Doing` of src/shared/desk.ts).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Doing {
    Think,
    Read,
    Write,
    Run,
    Web,
}

#[cfg(test)]
mod tests {
    use super::Doing::*;

    #[test]
    fn the_words_are_those_of_the_pages() {
        assert_eq!(serde_json::to_string(&[Think, Read, Write, Run, Web]).unwrap(), r#"["think","read","write","run","web"]"#);
    }
}
