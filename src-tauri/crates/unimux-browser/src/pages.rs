//! Which addresses a page may have (rule P3). The gate checks where a request goes; this is about what never becomes a request:
//! files, pages of the browser itself, addresses that carry their page along.

use url::{Host, Url};

/// Whether the page itself may be this. A new page is `about:blank`.
pub fn may_be_page(address: &str) -> bool {
    address == "about:blank" || is_of_the_web(address)
}

/// Whether a frame in a page may be this. A frame has no more rights than the page around it, so what the page wrote itself is
/// fine there.
pub fn may_be_frame(address: &str) -> bool {
    matches!(address, "about:blank" | "about:srcdoc")
        || address.starts_with("data:")
        || address.starts_with("blob:")
        || is_of_the_web(address)
}

fn is_of_the_web(address: &str) -> bool {
    let Ok(url) = Url::parse(address) else { return false };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    match url.host() {
        // Pages of apps live under such names, ours too.
        Some(Host::Domain(name)) => !name.trim_end_matches('.').ends_with(".localhost"),
        Some(_) => true,
        None => false,
    }
}

/// The address of this computer that `address` names, as the gate reads it. The user is asked before such a page opens.
pub fn local_port(address: &str) -> Option<u16> {
    let url = Url::parse(address).ok().filter(|url| url.scheme() == "http")?;
    let is_local = match url.host()? {
        Host::Domain(name) => name.trim_end_matches('.') == "localhost",
        Host::Ipv4(address) => address == std::net::Ipv4Addr::LOCALHOST,
        Host::Ipv6(_) => false,
    };
    is_local.then(|| url.port_or_known_default()).flatten()
}

/// Whether a redirect may lead from `from` to `to`. The browser tells the gate that nobody asked for a page which was opened by
/// address, also after a redirect, so another site could lead the user into a page of this computer that is open to them.
pub fn may_redirect(from: &str, to: &str) -> bool {
    local_port(to).is_none() || is_same_origin(from, to)
}

/// Whether a request for a page of this computer may leave the tab. `has_port`: the chat of the tab was allowed to. The page itself
/// may go there; whatever else asks has to be of that page: `asks` are the addresses that the one who asks may have. This knows
/// the chat, which the gate cannot; the gate knows for sure who asks, which this cannot.
pub fn may_ask_here(has_port: bool, is_visit: bool, asks: &[&str], to: &str) -> bool {
    has_port && (is_visit || asks.iter().any(|from| is_same_origin(from, to)))
}

fn is_same_origin(one: &str, other: &str) -> bool {
    matches!((Url::parse(one), Url::parse(other)), (Ok(one), Ok(other)) if one.origin() == other.origin())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_of_the_web() {
        for yes in
            ["about:blank", "http://example.com/", "https://example.com:8443/a?b#c", "http://localhost:3000/", "http://1.2.3.4/"]
        {
            assert!(may_be_page(yes) && may_be_frame(yes), "{yes}");
        }
        for no in [
            "file:///C:/Windows/win.ini",
            "file://server/share",
            "edge://settings",
            "chrome://version",
            "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
            "devtools://devtools/bundled/inspector.html",
            "view-source:http://example.com/",
            "filesystem:http://example.com/temporary/a",
            "javascript:alert(1)",
            "tauri://localhost/",
            "unimux-media:a",
            "http://desk.localhost/",
            "https://tauri.localhost./",
            "http://ipc.localhost/",
            "ftp://example.com/",
            "mailto:a@b.c",
            "ms-settings:",
            "microsoft-edge:http://example.com",
            "about:version",
            "about:blank#blocked",
            "",
            "example.com",
        ] {
            assert!(!may_be_page(no), "{no}");
            assert!(!may_be_frame(no), "{no}");
        }
        for frame in ["about:srcdoc", "data:text/html,x", "blob:http://example.com/1"] {
            assert!(may_be_frame(frame) && !may_be_page(frame), "{frame}");
        }
    }

    #[test]
    fn a_page_of_this_computer_is_there_for_one_chat_and_for_itself() {
        let to = "http://localhost:3000/a";
        assert!(may_ask_here(true, true, &["http://evil.test/"], to));
        assert!(may_ask_here(true, false, &["about:blank", "http://localhost:3000/"], to));
        for from in [
            "http://evil.test/",
            "http://localhost:3001/",
            "http://127.0.0.1:3000/",
            "https://localhost:3000/",
            "about:blank",
            "data:text/html,x",
            "",
        ] {
            assert!(!may_ask_here(true, false, &[from], to), "{from}");
        }
        assert!(!may_ask_here(false, true, &[to], to) && !may_ask_here(false, false, &[to], to), "another chat");
    }

    #[test]
    fn another_site_leads_nobody_into_this_computer() {
        for to in ["http://localhost:3000/a", "http://127.0.0.1:3000/", "http://2130706433:3000/", "http://localhost.:3000/"] {
            assert_eq!(local_port(to), Some(3000), "{to}");
            for from in ["http://evil.test/", "http://localhost:3001/", "about:blank", ""] {
                assert!(!may_redirect(from, to), "{from} {to}");
            }
        }
        assert!(may_redirect("http://localhost:3000/", "http://localhost:3000/login"));
        assert!(may_redirect("http://a.test/", "https://b.test/"));
        assert_eq!((local_port("http://localhost/"), local_port("https://localhost:3000/")), (Some(80), None));
    }
}
