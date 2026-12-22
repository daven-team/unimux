//! The `unimux-page` scheme: how the HTML pages of the dashboard are addressed and answered. An agent wrote them, so every
//! answer carries a policy that puts the document in a sandbox with an origin of its own and without a network. Its scripts
//! stay off unless the address carries the nonce that the user's click made.

use crate::model::{Page, PageKind};

pub const PAGE_SCHEME: &str = "unimux-page";

const STATIC: &str = "static";
const RUN: &str = "run-";

/// The `Content-Security-Policy` of a page, with its scripts off or on.
pub fn page_csp(run_scripts: bool) -> &'static str {
    if run_scripts {
        "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:"
    } else {
        "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PageMode {
    /// Scripts are off.
    Static,
    /// Scripts run, if this nonce is the one made for the page.
    Run(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageRequest {
    pub page_id: String,
    pub rev: u64,
    pub mode: PageMode,
}

/// Page ids and nonces: what a path carries without escapes.
fn is_name(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Reads `/<pageId>/<rev>/static` or `/<pageId>/<rev>/run-<nonce>`; anything else is `None`.
pub fn parse_page_path(path: &str) -> Option<PageRequest> {
    let mut parts = path.strip_prefix('/')?.split('/');
    let (page_id, rev_text, mode) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !is_name(page_id) {
        return None;
    }
    let rev: u64 = rev_text.parse().ok()?;
    // One address per revision: no sign, no leading zeros.
    if rev.to_string() != rev_text {
        return None;
    }
    let mode = match mode.strip_prefix(RUN) {
        Some(nonce) if is_name(nonce) => PageMode::Run(nonce.to_string()),
        None if mode == STATIC => PageMode::Static,
        _ => return None,
    };
    Some(PageRequest { page_id: page_id.to_string(), rev, mode })
}

/// The address of a page: WebView2 serves a custom scheme as `http://<scheme>.localhost`, WKWebView as it is.
pub fn page_url(windows: bool, req: &PageRequest) -> String {
    let base = if windows { format!("http://{PAGE_SCHEME}.localhost") } else { format!("{PAGE_SCHEME}://localhost") };
    let PageRequest { page_id, rev, mode } = req;
    match mode {
        PageMode::Static => format!("{base}/{page_id}/{rev}/{STATIC}"),
        PageMode::Run(nonce) => format!("{base}/{page_id}/{rev}/{RUN}{nonce}"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageResponse {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

impl PageResponse {
    fn new(status: u16, run_scripts: bool, body: Vec<u8>) -> PageResponse {
        let headers = vec![
            ("Content-Security-Policy", page_csp(run_scripts).to_string()),
            ("X-Content-Type-Options", "nosniff".to_string()),
            ("Cache-Control", "no-store".to_string()),
            ("Content-Type", "text/html; charset=utf-8".to_string()),
        ];
        PageResponse { status, headers, body }
    }

    /// An answer without a page, under the static policy.
    pub fn refused(status: u16) -> PageResponse {
        PageResponse::new(status, false, Vec::new())
    }
}

/// Answers `req` with `page` (the one with the id it asks for). `run_allowed`: its nonce is the one made for this page.
pub fn page_response(page: Option<&Page>, req: &PageRequest, run_allowed: bool) -> PageResponse {
    let run = matches!(req.mode, PageMode::Run(_));
    if run && !run_allowed {
        // With a body, or the webview shows its own error page.
        return PageResponse { body: b"403 Forbidden".to_vec(), ..PageResponse::refused(403) };
    }
    match page {
        Some(page) if page.kind == PageKind::Html && page.id == req.page_id && page.rev == req.rev => {
            PageResponse::new(200, run, page.content.clone().into_bytes())
        }
        _ => PageResponse::refused(404),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::OwnerKind;

    fn page(kind: PageKind, id: &str, rev: u64, content: &str) -> Page {
        Page {
            id: id.into(),
            owner_kind: OwnerKind::Cell,
            owner_id: "c1".into(),
            project_id: None,
            title: "T".into(),
            kind,
            content: content.into(),
            main: false,
            rev,
            updated_at: 1,
        }
    }

    fn html_page(id: &str, rev: u64, content: &str) -> Page {
        page(PageKind::Html, id, rev, content)
    }

    fn request(rev: u64, mode: PageMode) -> PageRequest {
        PageRequest { page_id: "p1".into(), rev, mode }
    }

    fn headers(csp: &str) -> Vec<(&'static str, String)> {
        vec![
            ("Content-Security-Policy", csp.to_string()),
            ("X-Content-Type-Options", "nosniff".to_string()),
            ("Cache-Control", "no-store".to_string()),
            ("Content-Type", "text/html; charset=utf-8".to_string()),
        ]
    }

    #[test]
    fn page_csp_strings_are_exact() {
        assert_eq!(page_csp(false), "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:");
        assert_eq!(
            page_csp(true),
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:"
        );
    }

    #[test]
    fn parses_only_the_two_path_forms() {
        assert_eq!(parse_page_path("/p1/7/static"), Some(request(7, PageMode::Static)));
        assert_eq!(parse_page_path("/p1/7/run-abc"), Some(request(7, PageMode::Run("abc".into()))));
        for bad in [
            "",
            "/",
            "/p1/7",
            "/p1/x/static",
            "/p1/+7/static",
            "/p1/07/static",
            "/p1/7/static/extra",
            "/p1/7/static/",
            "//7/static",
            "/../7/static",
            "/p%31/7/static",
            "/p1/7/run-",
            "/p1/7/run",
            "/p1/7/run-a.b",
            "p1/7/static",
        ] {
            assert!(parse_page_path(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn urls_lead_back_to_their_request() {
        for mode in [PageMode::Static, PageMode::Run("abc".into())] {
            let req = request(7, mode);
            for (windows, start) in [(true, "http://unimux-page.localhost"), (false, "unimux-page://localhost")] {
                let url = page_url(windows, &req);
                assert_eq!(parse_page_path(url.strip_prefix(start).unwrap()).as_ref(), Some(&req), "{url}");
            }
        }
    }

    #[test]
    fn run_mode_needs_the_minted_nonce() {
        let page = html_page("p1", 7, "<p>x</p>");
        let run = request(7, PageMode::Run("guess".into()));
        for page in [Some(&page), None] {
            let refused = page_response(page, &run, false);
            assert_eq!((refused.status, refused.headers), (403, headers(page_csp(false))));
            assert!(!String::from_utf8(refused.body).unwrap().contains("<p>"));
        }
        let ok = page_response(Some(&page), &run, true);
        assert_eq!((ok.status, ok.headers, ok.body), (200, headers(page_csp(true)), b"<p>x</p>".to_vec()));
    }

    #[test]
    fn static_pages_get_the_static_policy_and_the_safety_headers() {
        let html = html_page("p1", 7, "<p>x</p>");
        let req = request(7, PageMode::Static);
        // An allowed run does not reach a static request.
        for run_allowed in [false, true] {
            let ok = page_response(Some(&html), &req, run_allowed);
            assert_eq!((ok.status, ok.headers, ok.body), (200, headers(page_csp(false)), b"<p>x</p>".to_vec()));
        }
        let markdown = page(PageKind::Markdown, "p1", 7, "# x");
        let (stale, other) = (html_page("p1", 8, "new"), html_page("p2", 7, "other"));
        for (page, mode) in [
            (Some(&markdown), PageMode::Static),
            (Some(&markdown), PageMode::Run("n".into())),
            (Some(&stale), PageMode::Static),
            (Some(&stale), PageMode::Run("n".into())),
            (Some(&other), PageMode::Static),
            (None, PageMode::Static),
        ] {
            let missing = page_response(page, &request(7, mode), true);
            assert_eq!((missing.status, missing.headers, missing.body), (404, headers(page_csp(false)), Vec::new()));
        }
    }
}
