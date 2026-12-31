//! What one site is for the rules: scheme, the domain that somebody registered, and the port when it is not the usual one. Two
//! names under one registered domain are one site, two people under `github.io` are not.

use std::fmt;

use url::{Host, Url};

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Site {
    is_encrypted: bool,
    /// The registered domain, or the whole host when there is none: an address in numbers, `localhost`, a public suffix itself.
    domain: String,
    /// Only one that is not the usual one of the scheme.
    port: Option<u16>,
}

impl Site {
    /// `None`: not an address of the web.
    pub fn of(url: &Url) -> Option<Self> {
        let is_encrypted = match url.scheme() {
            "http" => false,
            "https" => true,
            _ => return None,
        };
        let domain = match url.host()? {
            Host::Domain(name) => {
                // `a.b.` is the same place as `a.b`, and has to be the same site.
                let name = name.trim_end_matches('.');
                if name.is_empty() {
                    return None;
                }
                psl::domain_str(name).unwrap_or(name).to_string()
            }
            Host::Ipv4(address) => address.to_string(),
            Host::Ipv6(address) => format!("[{address}]"),
        };
        Some(Self { is_encrypted, domain, port: url.port() })
    }

    pub fn host(&self) -> &str {
        &self.domain
    }

    pub fn is_encrypted(&self) -> bool {
        self.is_encrypted
    }

    /// For `sites.json` and for comparing: `https://example.com`.
    pub fn key(&self) -> String {
        format!("{}://{self}", if self.is_encrypted { "https" } else { "http" })
    }
}

/// As the user reads it: `example.com`, `localhost:3000`.
impl fmt::Display for Site {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.port {
            Some(port) => write!(f, "{}:{port}", self.domain),
            None => f.write_str(&self.domain),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(url: &str) -> String {
        Site::of(&Url::parse(url).unwrap()).unwrap().key()
    }

    #[test]
    fn a_site_is_what_somebody_registered() {
        for (url, site) in [
            ("https://example.com/a?b", "https://example.com"),
            ("https://www.shop.example.com", "https://example.com"),
            ("https://EXAMPLE.com.", "https://example.com"),
            ("https://example.com:443/", "https://example.com"),
            ("https://example.com:8443/", "https://example.com:8443"),
            ("http://example.com", "http://example.com"),
            ("https://a.b.co.uk", "https://b.co.uk"),
            // Everybody has a name of their own there.
            ("https://me.github.io", "https://me.github.io"),
            ("https://github.io", "https://github.io"),
            ("http://localhost:3000", "http://localhost:3000"),
            ("http://127.0.0.1:80", "http://127.0.0.1"),
            ("http://2130706433/", "http://127.0.0.1"),
            ("http://[::1]:3000/", "http://[::1]:3000"),
            // The names of the fake web.
            ("http://pay.shop.test/", "http://shop.test"),
        ] {
            assert_eq!(key(url), site, "{url}");
        }
        for other in ["about:blank", "file:///C:/a", "data:text/html,x"] {
            assert!(Site::of(&Url::parse(other).unwrap()).is_none(), "{other}");
        }
    }
}
