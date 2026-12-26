//! unimux 1.3.0: the usage ledger (token and cost observations, prices, plans and reports).
pub const CRATE_PURPOSE: &str = "usage ledger";

mod day_sums;
pub mod days;
pub mod ledger;
pub mod plans;
pub mod pricing;
pub mod priority;
pub mod report;
pub mod scan;
pub mod service;

pub use ledger::*;
pub use report::*;
pub use service::*;
pub use unimux_agents::context::usage::{claude_dedupe_key, codex_dedupe_key};

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "usage ledger");
    }
}
