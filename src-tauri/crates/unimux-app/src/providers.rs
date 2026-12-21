//! 1.3.0 providers on the app side: the online copy of the version blocklist and the JSON fetch it goes through.
//! `ProviderService` (Task PR-3c) is the first user; until then nothing outside the tests calls into this module.
#![allow(dead_code)]

pub mod blocklist_store;
pub mod fetch;
