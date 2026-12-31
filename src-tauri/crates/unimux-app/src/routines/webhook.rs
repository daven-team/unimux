//! The address that starts a routine from outside: a listener on this computer only, open while an enabled routine has one.
use super::RoutineService;

/// What starts a routine with `Schedule::Webhook`. The only answer that carries its token.
pub struct HookAddress {
    pub url: String,
    /// The same as a command of unimux.
    pub command: String,
    pub token: String,
}

impl RoutineService {
    /// The address of a routine, with a new token when it has none or `renew` asks for one. `Err` is a message key.
    pub fn hook(&self, _id: &str, _renew: bool) -> Result<HookAddress, String> {
        Err("refused".into())
    }
}
