//! unimux 1.3.0: chat sessions with provider CLIs (adapters, the normalized event model, the thread store).
pub const CRATE_PURPOSE: &str = "chat sessions";

#[cfg(test)]
mod tests {
    #[test]
    fn crate_is_in_the_workspace() {
        assert_eq!(super::CRATE_PURPOSE, "chat sessions");
    }
}
