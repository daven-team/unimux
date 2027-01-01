//! The sites where the user typed something themselves, so where they may be signed in: `sites.json` of
//! [`crate::storage::Folders::sites`]. They stay until the data of the browser is cleared.

use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::path::PathBuf;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use crate::site::Site;
use crate::storage::Folders;

pub const VERSION: u32 = 1;

/// The file. One that cannot be read says nothing about any site, and then every site counts as one of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SitesFile {
    pub version: u32,
    /// [`crate::Site::key`] of each.
    pub signed_in: Vec<String>,
}

pub struct Sites {
    path: PathBuf,
    /// `None`: nobody can tell.
    known: Mutex<Option<BTreeSet<String>>>,
}

/// A cookie does not know the scheme nor the port, so neither does a sign-in.
fn host_of(key: &str) -> &str {
    let host = key.split_once("://").map_or(key, |(_, rest)| rest);
    match host.rfind(':') {
        Some(at) if host[at + 1..].bytes().all(|b| b.is_ascii_digit()) => &host[..at],
        _ => host,
    }
}

impl Sites {
    pub fn read(folders: &Folders) -> Self {
        let path = folders.sites();
        let known = match std::fs::read(&path) {
            Ok(bytes) => {
                let file = serde_json::from_slice::<SitesFile>(&bytes).ok().filter(|file| file.version == VERSION);
                file.map(|file| file.signed_in.into_iter().collect())
            }
            // Pages were here, and what the user typed in them is lost.
            Err(why) if why.kind() == ErrorKind::NotFound && !folders.profile().exists() => Some(BTreeSet::new()),
            Err(_) => None,
        };
        Self { path, known: Mutex::new(known) }
    }

    /// The file is there before the first page, or the next start of unimux would not know that nobody typed anything.
    pub fn keep(&self) {
        let known = self.known.lock();
        if let Some(known) = known.as_ref().filter(|_| !self.path.exists()) {
            self.write(known);
        }
    }

    pub fn is_signed_in(&self, site: &Site) -> bool {
        let key = site.key();
        self.known.lock().as_ref().is_none_or(|known| known.iter().any(|one| host_of(one) == host_of(&key)))
    }

    /// The user typed something there.
    pub fn add(&self, site: &Site) {
        let mut known = self.known.lock();
        if let Some(known) = known.as_mut()
            && known.insert(site.key())
        {
            self.write(known);
        }
    }

    /// Every cookie is gone, and every sign-in with it.
    pub fn clear(&self) {
        let mut known = self.known.lock();
        *known = Some(BTreeSet::new());
        self.write(&BTreeSet::new());
    }

    /// Under the lock, so an older list never comes after a newer one. A file that cannot be written must not stay as it was: it
    /// would say that a site has no sign-in.
    fn write(&self, known: &BTreeSet<String>) {
        let file = SitesFile { version: VERSION, signed_in: known.iter().cloned().collect() };
        let is_there = self.path.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok());
        let bytes = serde_json::to_vec(&file).unwrap_or_default();
        if !is_there || atomic_write(&self.path, &bytes, &AtomicWriteOptions::default()).is_err() {
            _ = std::fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use url::Url;

    use super::*;

    fn site(url: &str) -> Site {
        Site::of(&Url::parse(url).unwrap()).unwrap()
    }

    #[test]
    fn a_site_where_the_user_typed_is_one_until_the_data_goes() {
        let dir = tempfile::tempdir().unwrap();
        let folders = Folders::of(dir.path());
        let sites = Sites::read(&folders);
        sites.keep();
        assert!(!sites.is_signed_in(&site("https://bank.test")));
        sites.add(&site("https://www.bank.test/a"));
        std::fs::create_dir_all(folders.profile()).unwrap();
        for sites in [sites, Sites::read(&folders)] {
            for same in ["https://bank.test", "http://bank.test", "https://pay.bank.test:8443"] {
                assert!(sites.is_signed_in(&site(same)), "{same}");
            }
            for other in ["https://shop.test", "https://ank.test", "https://bank.test.evil.test"] {
                assert!(!sites.is_signed_in(&site(other)), "{other}");
            }
        }
        let sites = Sites::read(&folders);
        sites.clear();
        assert!(!sites.is_signed_in(&site("https://bank.test")));
        assert!(!Sites::read(&folders).is_signed_in(&site("https://bank.test")));
    }

    #[test]
    fn a_file_that_says_nothing_makes_every_site_one_of_them() {
        let dir = tempfile::tempdir().unwrap();
        let folders = Folders::of(dir.path());
        std::fs::create_dir_all(folders.profile()).unwrap();
        // There were pages, and nobody wrote down where the user typed.
        assert!(Sites::read(&folders).is_signed_in(&site("https://a.test")));
        for text in ["", "{", r#"{"version":2,"signedIn":[]}"#, r#"{"version":1}"#] {
            std::fs::write(folders.sites(), text).unwrap();
            let sites = Sites::read(&folders);
            assert!(sites.is_signed_in(&site("https://a.test")), "{text}");
            // One more site does not make the rest known.
            sites.add(&site("https://b.test"));
            assert!(sites.is_signed_in(&site("https://a.test")), "{text}");
            assert_eq!(std::fs::read_to_string(folders.sites()).unwrap(), text);
        }
        std::fs::write(folders.sites(), r#"{"version":1,"signedIn":["https://b.test"]}"#).unwrap();
        assert!(!Sites::read(&folders).is_signed_in(&site("https://a.test")));
    }

    #[test]
    fn a_port_is_no_part_of_a_host_and_an_address_in_numbers_is() {
        assert_eq!(host_of("http://localhost:3000"), "localhost");
        assert_eq!(host_of("https://a.b"), "a.b");
        assert_eq!(host_of("http://[::1]:3000"), "[::1]");
        assert_eq!(host_of("http://[2001:db8::1]"), "[2001:db8::1]");
    }
}
