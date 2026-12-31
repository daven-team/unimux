//! The sites where the user typed something themselves, so where they may be signed in: `sites.json` of
//! [`crate::storage::Folders::sites`]. They stay until the data of the browser is cleared.

use serde::{Deserialize, Serialize};

pub const VERSION: u32 = 1;

/// The file. One that cannot be read says nothing about any site, and then every site counts as one of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SitesFile {
    pub version: u32,
    /// [`crate::Site::key`] of each.
    pub signed_in: Vec<String>,
}
