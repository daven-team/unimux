//! unimux 1.3.0: the catalog of agent definitions and skills (scan, parse, store, mirror).
pub const CRATE_PURPOSE: &str = "agent and skill catalog";

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "agent and skill catalog");
    }
}
