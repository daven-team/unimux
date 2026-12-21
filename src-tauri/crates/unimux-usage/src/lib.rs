//! unimux 1.3.0: the usage ledger (token and cost observations, prices, plans and reports).
pub const CRATE_PURPOSE: &str = "usage ledger";

pub mod days;
pub mod ledger;
pub mod plans;
pub mod pricing;

pub use ledger::*;

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "usage ledger");
    }
}
