//! The ready agents of the gallery in the language of the app: an agent made from one shows its name, its job and its first tasks in
//! that language, as long as its file has them as they came.
//!
//! The mark `from` of the file says which one it was. A field that is one of the six translations of the original is shown in the
//! language of the app, any other one as it is written: that is what the user made of it. No file is changed for a language.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use unimux_core::i18n::{LANGUAGES, translate};

use crate::agents::{AgentDefinition, UnimuxAgentFields};

/// What stands for the texts of a file (`AgentEntry.shown` of src/shared/catalog.ts): only those that differ.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shown {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starters: Option<Vec<String>>,
}

/// The mark of an agent that nothing but its face came ready for: it is called like that face.
const FACE: &str = "face";

/// The message keys of a ready agent.
#[derive(Deserialize)]
struct Ready {
    title: String,
    job: String,
    starters: Vec<String>,
}

/// `src-tauri/gen/ready-agents.json` (scripts/gen-messages.mjs).
#[derive(Deserialize)]
struct Texts {
    agents: HashMap<String, Ready>,
    /// The word for each face, by its id.
    faces: HashMap<String, String>,
}

static TEXTS: LazyLock<Texts> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../gen/ready-agents.json")).expect("generated"));

fn is_text_of(key: &str, text: &str) -> bool {
    LANGUAGES.iter().any(|language| translate(language, key, &[]) == text)
}

/// The number that tells a second agent of one name apart: `Owl 2`, `Reviewer (2)`.
fn split_number(name: &str) -> (&str, &str) {
    let at = name.rfind(' ').unwrap_or(name.len());
    let number = name[at..].trim_start();
    let digits = number.strip_prefix('(').and_then(|n| n.strip_suffix(')')).unwrap_or(number);
    let is_number = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    if is_number { name.split_at(at) } else { (name, "") }
}

/// Which texts of an agent came ready.
struct Origin<'a> {
    /// `None`: only the face.
    agent: Option<&'static Ready>,
    icon: Option<&'a str>,
}

impl<'a> Origin<'a> {
    /// `None` for an agent without the mark, and for one of a gallery nobody here knows.
    fn of(fields: &'a UnimuxAgentFields) -> Option<Origin<'a>> {
        let agent = match fields.from.as_deref()? {
            FACE => None,
            id => Some(TEXTS.agents.get(id)?),
        };
        Some(Origin { agent, icon: fields.icon.as_deref() })
    }

    /// The key of a name, and the number behind it.
    fn name<'n>(&self, name: &'n str) -> Option<(&'static str, &'n str)> {
        let own_face = self.icon.and_then(|icon| TEXTS.faces.get(icon));
        // The face may have been changed since the agent got its name.
        let any_face = TEXTS.faces.values().filter(|_| self.agent.is_none());
        let keys = || self.agent.map(|agent| &agent.title).into_iter().chain(own_face).chain(any_face.clone());
        [(name, ""), split_number(name)]
            .into_iter()
            .find_map(|(word, number)| Some((keys().find(|key| is_text_of(key, word))?.as_str(), number)))
    }

    fn title(&self, title: &str) -> Option<&'static str> {
        Some(self.agent?.job.as_str()).filter(|key| is_text_of(key, title))
    }

    fn starter(&self, starter: &str) -> Option<&'static str> {
        self.agent?.starters.iter().map(String::as_str).find(|key| is_text_of(key, starter))
    }
}

/// The texts of `def` in `language`; `None`: as in the file.
pub fn shown(def: &AgentDefinition, language: &str) -> Option<Shown> {
    let fields = def.unimux.as_ref()?;
    let origin = Origin::of(fields)?;
    let text = |key: &str| translate(language, key, &[]);
    let name = |name: &String| origin.name(name).map(|(key, number)| text(key) + number).filter(|shown| shown != name);
    let title = |title: &String| origin.title(title).map(text).filter(|shown| shown != title);
    let starters: Vec<String> =
        fields.starters.iter().map(|starter| origin.starter(starter).map_or_else(|| starter.clone(), text)).collect();
    let shown = Shown {
        name: fields.display_name.as_ref().and_then(name),
        title: fields.title.as_ref().and_then(title),
        starters: Some(starters).filter(|starters| *starters != fields.starters),
    };
    Some(shown).filter(|shown| *shown != Shown::default())
}

/// What `new` says in another language than `old`, the file, it says as `old` does: whoever edits an agent has its shown texts in
/// front of them, and one they did not touch is no change.
pub fn keep_written(new: &mut AgentDefinition, old: &AgentDefinition) {
    let (Some(new), Some(old)) = (new.unimux.as_mut(), old.unimux.as_ref()) else { return };
    let Some(origin) = Origin::of(old).filter(|_| new.from == old.from) else { return };
    fn keep<'t, K: PartialEq>(new: &mut Option<String>, old: &'t Option<String>, key: impl Fn(&str) -> Option<K>) {
        let is_same = |(new, old): (&String, &String)| key(new).is_some_and(|new| key(old) == Some(new));
        if new.as_ref().zip(old.as_ref()).is_some_and(is_same) {
            new.clone_from(old);
        }
    }
    let name = |name: &str| origin.name(name).map(|(key, number)| (key, number.to_owned()));
    keep(&mut new.display_name, &old.display_name, name);
    keep(&mut new.title, &old.title, |title| origin.title(title));
    for starter in &mut new.starters {
        let key = origin.starter(starter);
        if let Some(written) = old.starters.iter().find(|written| key.is_some() && origin.starter(written) == key) {
            starter.clone_from(written);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(from: Option<&str>, name: &str, title: &str, starters: &[&str]) -> AgentDefinition {
        let unimux = UnimuxAgentFields {
            from: from.map(str::to_owned),
            icon: Some("owl".into()),
            display_name: Some(name.into()),
            title: Some(title.into()),
            starters: starters.iter().map(|text| text.to_string()).collect(),
            ..Default::default()
        };
        AgentDefinition { name: "a".into(), unimux: Some(unimux), ..Default::default() }
    }

    /// The ready agent `id` as it was made in `language`.
    fn made(id: &str, language: &str) -> AgentDefinition {
        let ready = &TEXTS.agents[id];
        let text = |key: &String| translate(language, key, &[]);
        let starters: Vec<String> = ready.starters.iter().map(text).collect();
        agent(Some(id), &text(&ready.title), &text(&ready.job), &starters.iter().map(String::as_str).collect::<Vec<_>>())
    }

    /// The texts the window shows.
    fn texts(def: &AgentDefinition, language: &str) -> (String, String, Vec<String>) {
        let (own, shown) = (def.unimux.clone().unwrap(), shown(def, language).unwrap_or_default());
        (shown.name.or(own.display_name).unwrap(), shown.title.or(own.title).unwrap(), shown.starters.unwrap_or(own.starters))
    }

    #[test]
    fn every_ready_agent_speaks_the_language_of_the_app_whatever_one_it_was_made_in() {
        assert!(TEXTS.agents.len() >= 8 && TEXTS.faces.len() == 8);
        for id in TEXTS.agents.keys() {
            for from in LANGUAGES {
                for to in LANGUAGES {
                    assert_eq!(texts(&made(id, from), to), texts(&made(id, to), to), "{id}: {from} to {to}");
                }
                assert_eq!(shown(&made(id, from), from), None, "{id}: nothing differs in {from}");
            }
        }
    }

    #[test]
    fn a_field_the_user_changed_stays_and_the_others_follow() {
        let mut def = made("organizer", "en");
        let own = def.unimux.as_mut().unwrap();
        own.title = Some("Plans my week".into());
        own.starters[1] = "Plan Monday.".into();
        let polish = made("organizer", "pl").unimux.unwrap();
        let shown = shown(&def, "pl").unwrap();
        assert_eq!((shown.name.as_deref(), shown.title), (Some("Organizator"), None));
        let starters = shown.starters.unwrap();
        assert_eq!(
            [&starters[0], &starters[1], &starters[2]],
            [&polish.starters[0], &"Plan Monday.".to_string(), &polish.starters[2]]
        );
    }

    #[test]
    fn a_number_behind_a_name_stays() {
        let name = |from: &str, name: &str| shown(&agent(Some(from), name, "", &[]), "pl").and_then(|shown| shown.name);
        assert_eq!(name("organizer", "Organizer (2)").as_deref(), Some("Organizator (2)"));
        assert_eq!(name("organizer", "Organizer 3").as_deref(), Some("Organizator 3"));
        for own in ["Organizer (two)", "Organizer ()", "Organizer x2", "2", " (2)", "", "Organizer\u{a0}2"] {
            assert_eq!(name("organizer", own), None, "{own:?}");
        }
    }

    #[test]
    fn a_name_may_be_the_word_for_the_face() {
        let word = |face: &str, language: &str| translate(language, &TEXTS.faces[face], &[]);
        let name = |from: &str, name: &str| shown(&agent(Some(from), name, "", &[]), "pl").and_then(|shown| shown.name);
        assert_eq!(name(FACE, &format!("{} 2", word("owl", "en"))), Some(format!("{} 2", word("owl", "pl"))));
        assert_eq!(name("organizer", &word("owl", "de")), Some(word("owl", "pl")), "the user left the name empty");
        assert_eq!(name(FACE, &word("cat", "en")), Some(word("cat", "pl")), "the face was changed later");
        assert_eq!(name("organizer", &word("cat", "en")), None, "a name the user gave");
        let titled = agent(Some(FACE), "x", &made("organizer", "en").unimux.unwrap().title.unwrap(), &[]);
        assert_eq!(shown(&titled, "pl"), None, "only the name came from the face");
    }

    #[test]
    fn without_a_mark_or_with_one_nobody_knows_everything_is_as_written() {
        let mut def = made("organizer", "en");
        for from in [None, Some("from-a-newer-unimux".to_string())] {
            def.unimux.as_mut().unwrap().from = from;
            assert_eq!(shown(&def, "pl"), None);
        }
        assert_eq!(shown(&AgentDefinition::default(), "pl"), None);
    }

    #[test]
    fn what_is_written_stays_when_only_its_language_differs() {
        let old = made("organizer", "en");
        let mut new = made("organizer", "pl");
        keep_written(&mut new, &old);
        assert_eq!(new, old);

        // The user changed one task, took one away and gave another name.
        let own = new.unimux.as_mut().unwrap();
        own.display_name = Some("Planer".into());
        own.starters = vec![made("organizer", "pl").unimux.unwrap().starters[2].clone(), "Moje".into()];
        keep_written(&mut new, &old);
        let (own, old_own) = (new.unimux.unwrap(), old.unimux.clone().unwrap());
        assert_eq!((own.display_name.as_deref(), &own.title), (Some("Planer"), &old_own.title));
        assert_eq!(own.starters, [old_own.starters[2].clone(), "Moje".into()]);

        // A number is a change of the name.
        let mut second = old.clone();
        second.unimux.as_mut().unwrap().display_name = Some("Organizator (2)".into());
        keep_written(&mut second, &old);
        assert_eq!(second.unimux.unwrap().display_name.as_deref(), Some("Organizator (2)"));
    }
}
