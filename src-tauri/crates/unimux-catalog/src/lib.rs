//! unimux 1.3.0: the catalog of agent definitions and skills (scan, parse, store, mirror).
pub const CRATE_PURPOSE: &str = "agent and skill catalog";

pub mod agents;
pub mod frontmatter;
pub mod problems;
pub mod store;

pub use agents::{
    AgentDefinition, KnownNames, UNIMUX_FIELDS_IN_FRONTMATTER, UnimuxAgentFields, parse_agent, render_agent, validate_agent,
};
pub use frontmatter::{Frontmatter, MAX_AGENT_FILE, is_kebab_name};
pub use problems::{CatalogProblem, ProblemCode};
pub use store::{
    AgentEntry, AgentScope, BuiltinAgent, CatalogContext, CatalogError, CatalogErrorCode, CatalogRoots, CatalogStore,
    LaunchDefaults, LaunchParts, agent_ref, parse_agent_ref,
};

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "agent and skill catalog");
    }
}
