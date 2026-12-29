//! The face of whoever the island speaks about. Which one an agent has says [`faces`].

use super::faces::{self, Written};
use super::service::Agent;
use super::view::{Face, Mood};

/// The face of an agent by its ref, also of one whose file is gone.
pub fn face(agents: &[Agent], agent_ref: &str, mood: Mood) -> Face {
    let (scope, name) = agent_ref.split_once(':').unwrap_or(("", agent_ref));
    let name = name.rsplit(':').next().unwrap_or(name);
    if scope == "builtin" {
        return of_cli(name, mood);
    }
    match agents.iter().find(|agent| agent.agent_ref == agent_ref) {
        Some(agent) => Face { face: agent.face.clone(), color: agent.shade.clone(), mood, sign: None },
        None => {
            let (face, color) = faces::of_file(&Written { name, ..Written::default() });
            Face { face: face.into(), color, mood, sign: None }
        }
    }
}

/// The face of a cell that runs the CLI of a provider without an agent of its own.
pub fn of_cli(provider: &str, mood: Mood) -> Face {
    let (face, color) = faces::built_in(provider);
    Face { face: face.into(), color: color.into(), mood, sign: None }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    /// Every line was written by the faces of the window (`test/desk-faces.test.ts`).
    #[test]
    fn an_agent_has_the_face_it_has_in_the_window() {
        let text =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/desk-faces.json")).unwrap();
        let rows: Vec<Value> = serde_json::from_str(&text).unwrap();
        assert!(rows.len() > 30);
        for row in rows {
            let text = |key: &str| row[key].as_str().map(str::to_string);
            let agent_ref = text("ref").unwrap();
            let (face_name, shade) = faces::of_file(&Written {
                name: agent_ref.rsplit(':').next().unwrap(),
                description: row["description"].as_str().unwrap_or_default(),
                icon: row["icon"].as_str(),
                color: row["color"].as_str(),
                claude_color: row["claudeColor"].as_str(),
            });
            let agent = Agent { agent_ref, face: face_name.into(), shade, ..Agent::default() };
            let known = if row["gone"] == true { vec![] } else { vec![agent.clone()] };
            let is = face(&known, &agent.agent_ref, Mood::Idle);
            assert_eq!(
                (is.face.as_str(), is.color.as_str()),
                (row["face"].as_str().unwrap(), row["tint"].as_str().unwrap()),
                "{row}"
            );
        }
    }
}
