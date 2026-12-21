//! unimux 1.3.0: the provider registry (data and per-provider rules, no I/O).
pub const CRATE_PURPOSE: &str = "provider registry";

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "provider registry");
    }
}
