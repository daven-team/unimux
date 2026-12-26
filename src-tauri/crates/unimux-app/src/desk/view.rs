//! What the dock and the island show, whole (`DeskDock` and `IslandView` of src/shared/desk.ts), and the words their pages
//! may say. `test/fixtures/desk-views.json` is read here and by vitest, so both sides know the same shapes.

use serde::{Deserialize, Serialize};

use super::store::Edge;

/// An agent as the desktop draws it (`agentFaces.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Face {
    pub face: String,
    /// `#rrggbb`.
    pub color: String,
    pub mood: Mood,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mood {
    Idle,
    Working,
    Waiting,
    Done,
    Worried,
    Asleep,
}

/// `AppState` of stateMarks.ts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Working,
    Question,
    Permission,
    Missed,
    Done,
    Failed,
    Limit,
    CutOff,
    Rest,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seat {
    pub key: String,
    #[serde(flatten)]
    pub face: Face,
    pub name: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    pub state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Terminals {
    pub waiting: u32,
    pub working: u32,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DockView {
    pub edge: Edge,
    pub tucked: bool,
    pub seats: Vec<Seat>,
    pub more: u32,
    pub terminals: Option<Terminals>,
    pub labels: Labels,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Labels {
    pub plus: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub more: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IslandKind {
    Ask,
    Failed,
    Limit,
    Ready,
    Working,
    #[default]
    Rest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CardState {
    Open,
    Sending,
    Failed,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ButtonKind {
    Allow,
    Deny,
    Choice,
    Show,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Button {
    pub n: u32,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub kind: ButtonKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    pub ticket: String,
    /// What is asked for, above the text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lead: Option<String>,
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mono: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// What the agent says about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub state: CardState,
    /// The state in words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub says: Option<String>,
    pub buttons: Vec<Button>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Row {
    pub row: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub face: Option<Face>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct IslandView {
    /// Set by the service: it grows with every view.
    pub v: u64,
    /// The language of its texts.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub lang: String,
    pub kind: IslandKind,
    /// The card, not the pill.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub open: bool,
    pub faces: Vec<Face>,
    pub more: u32,
    /// Empty for faces and a mark alone.
    pub title: String,
    /// What the pill says to a screen reader, when it shows something that is no word.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The state in words, after the title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word: Option<String>,
    /// The mark at the end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<State>,
    /// Unread answers of a `done` one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// "1 z 3".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<Card>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<Row>,
    /// How many rows are missing, in words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest: Option<String>,
    /// The label of the button for the menu: of a card, and of a pill under the pointer that has no card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub menu: Option<String>,
}

/// The longest message of a page, in characters: a click has far less.
const MAX_WORD: usize = 2_000;

fn from_page<T: for<'a> Deserialize<'a>>(json: &str) -> Option<T> {
    if json.len() > MAX_WORD { None } else { serde_json::from_str(json).ok() }
}

/// What the page of the dock says.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "what", rename_all = "camelCase")]
pub enum DockWord {
    Ready,
    Open {
        key: String,
    },
    New,
    Terminals,
    Menu {
        #[serde(default)]
        key: Option<String>,
    },
    /// A seat was dragged to this place.
    Move {
        key: String,
        to: u32,
    },
    Hover {
        on: bool,
    },
}

/// What the page of the island says.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "what", rename_all = "camelCase")]
pub enum IslandWord {
    Ready,
    /// The view is on the screen.
    Drawn {
        v: u64,
    },
    Click {
        ticket: String,
        n: u32,
    },
    Open {
        #[serde(default)]
        row: Option<u32>,
    },
    /// The size its content needs, in DIP.
    Size {
        v: u64,
        width: f64,
        height: f64,
    },
    Menu,
    Hover {
        on: bool,
        /// It moved there since the last view came: only then the pill opens under it.
        #[serde(default)]
        moved: bool,
    },
}

/// `None` for anything the dock may not say.
pub fn dock_word(json: &str) -> Option<DockWord> {
    from_page(json)
}

/// `None` for anything the island may not say.
pub fn island_word(json: &str) -> Option<IslandWord> {
    from_page(json)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../../test/fixtures/desk-views.json")).unwrap()
    }

    /// Every view of the fixture is the same after a trip through these types, so no field is lost or renamed.
    #[test]
    fn the_views_are_those_of_the_pages() {
        let all = fixture();
        for (name, view) in all["dock"].as_object().unwrap() {
            let read: DockView = serde_json::from_value(view.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(serde_json::to_value(read).unwrap(), *view, "{name}");
        }
        for (name, view) in all["island"].as_object().unwrap() {
            let read: IslandView = serde_json::from_value(view.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(serde_json::to_value(read).unwrap(), *view, "{name}");
        }
    }

    #[test]
    fn a_page_says_only_the_words_of_its_list() {
        let all = fixture();
        for word in all["dockWords"].as_array().unwrap() {
            assert!(dock_word(&word.to_string()).is_some(), "{word}");
        }
        for word in all["islandWords"].as_array().unwrap() {
            assert!(island_word(&word.to_string()).is_some(), "{word}");
        }
        for foreign in
            [json!("ready"), json!({ "what": "click", "ticket": "t", "n": 1 }), json!({ "what": "mc_invoke" }), json!(null)]
        {
            assert!(dock_word(&foreign.to_string()).is_none(), "{foreign}");
        }
        assert!(island_word(&json!({ "what": "click", "ticket": "t", "n": -1 }).to_string()).is_none());
        assert!(island_word(&json!({ "what": "click", "ticket": "t".repeat(MAX_WORD), "n": 1 }).to_string()).is_none());
    }
}
