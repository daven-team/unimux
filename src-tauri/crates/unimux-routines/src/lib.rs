//! unimux 1.3.0: routines (schedules, timers, workflows, conditions and waits).
pub const CRATE_PURPOSE: &str = "routines and workflows";

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "routines and workflows");
    }
}
