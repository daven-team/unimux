//! unimux 1.3.0: the dashboard (cards, scripts with consent, Markdown and HTML pages).
pub const CRATE_PURPOSE: &str = "dashboard";

pub mod apply;
pub mod chart;
pub mod consent;
pub mod model;
pub mod pages_scheme;
pub mod scripts;
pub mod store;

pub use apply::{Actor, Change, ReadOnlyCause, Refusal, apply_change};
pub use model::{Dashboard, decode_dashboard};
pub use store::DashboardStore;

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "dashboard");
    }
}
