//! The agents and skills of the gallery (`starterGallery/content` of the renderer), saved and read back by the catalog.
use std::fs;
use std::path::{Path, PathBuf};

use unimux_catalog::{AgentScope, CatalogContext, CatalogRoots, CatalogStore, SkillScope, agent_ref, parse_agent, skill_ref};

/// Name without `.md`, and text.
fn files(folder: &str) -> Vec<(String, String)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/renderer/src/starterGallery/content").join(folder);
    let mut paths: Vec<PathBuf> = fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().path()).collect();
    paths.sort();
    paths.iter().map(|path| (path.file_stem().unwrap().to_str().unwrap().to_owned(), fs::read_to_string(path).unwrap())).collect()
}

fn store(tmp: &Path) -> CatalogStore {
    let store = CatalogStore::new(CatalogRoots {
        unimux_dir: tmp.join("data/agents"),
        user_claude_dir: Some(tmp.join("claude")),
        projects: vec![],
    });
    store.set_context(CatalogContext { known_providers: vec!["claude".into()], ..Default::default() });
    store
}

#[test]
fn the_catalog_reads_the_gallery_without_a_problem() {
    let tmp = tempfile::tempdir().unwrap();
    let store = store(tmp.path());
    let skills = files("skills");
    assert!(skills.len() >= 24);
    for (name, text) in &skills {
        let entry = store.save_skill(&skill_ref(SkillScope::User, None, name), text, None).unwrap();
        assert_eq!((entry.name.as_str(), &entry.problems[..]), (name.as_str(), &[][..]));
        assert_eq!(&store.read_skill(&entry.skill_ref).unwrap().1, text);
    }

    let agents = files("agents");
    assert!(agents.len() >= 19);
    for (name, text) in &agents {
        let def = parse_agent(text, name).unwrap_or_else(|e| panic!("{name}: {:?}", e.problems));
        // The level is the one of the user, so an agent without skills has no fields of unimux.
        let own = def.unimux.clone().unwrap_or_default();
        assert_eq!((&own.permission, &own.model, &own.provider), (&None, &None, &None), "{name}");
        assert_eq!((&def.model, &def.tools), (&None, &None), "{name}");
        // A skill that is not there would be a problem of the saved agent.
        let entry = store.save_agent(&agent_ref(AgentScope::Unimux, None, name), &def, None).unwrap();
        assert_eq!(entry.problems, [], "{name}");
        assert_eq!(entry.def.instructions.trim(), def.instructions.trim(), "{name}");
    }
}
