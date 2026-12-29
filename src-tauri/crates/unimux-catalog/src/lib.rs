//! unimux 1.3.0: the catalog of agent definitions and skills (scan, parse, store, mirror).
pub const CRATE_PURPOSE: &str = "agent and skill catalog";

pub mod agents;
pub mod codex_skills;
pub mod frontmatter;
pub mod mirror;
pub mod problems;
pub mod ready;
pub mod skills;
pub mod store;

pub use agents::{
    AgentDefinition, AgentParseError, KnownNames, UNIMUX_FIELDS_IN_FRONTMATTER, UnimuxAgentFields, parse_agent, render_agent,
    shown_text, validate_agent,
};
pub use codex_skills::{CODEX_SKILL_LAYOUTS, CodexSkillLayout, CodexSkillsCtx, codex_skill_dirs};
pub use frontmatter::{Frontmatter, MAX_AGENT_FILE, is_kebab_name};
pub use mirror::{PROJECT_SKILL_WINS, SkillTarget};
pub use problems::{CatalogProblem, ProblemCode};
pub use ready::Shown;
pub use skills::{DISABLED_DIR, MAX_SKILL_FILE, MirrorState, MirrorStatus, SkillEntry, SkillScope, parse_skill_ref, skill_ref};
pub use store::{
    AgentEntry, AgentScope, Bin, BuiltinAgent, CatalogContext, CatalogError, CatalogErrorCode, CatalogRoots, CatalogStore,
    LaunchDefaults, LaunchParts, agent_ref, parse_agent_ref,
};

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "agent and skill catalog");
    }
}
