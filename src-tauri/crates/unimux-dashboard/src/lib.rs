//! unimux 1.3.0: the dashboard (cards, scripts with consent, Markdown and HTML pages).
pub const CRATE_PURPOSE: &str = "dashboard";

pub mod apply;
pub mod chart;
pub mod model;

pub use apply::{Actor, Change, Refusal, apply_change};
pub use model::{Dashboard, decode_dashboard};

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "dashboard");
    }
}
