//! The `unimux-page` scheme in the app: it serves the HTML pages of the dashboard to the sandboxed frame of the main window.
//! The rules are in `unimux_dashboard::pages_scheme`; here are the nonces that the user's clicks make.

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tauri::http::{Method, Request, Response};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};
use unimux_core::features::FeatureId;
use unimux_dashboard::model::PageKind;
use unimux_dashboard::pages_scheme::{PageMode, PageRequest, PageResponse, page_response, page_url, parse_page_path};

use super::DashboardService;
use crate::context::AppContext;

/// The pages the user let run in this run of the app: one nonce per page, for the revision they saw.
#[derive(Default)]
pub struct RunNonces(Mutex<HashMap<String, (u64, String)>>);

impl RunNonces {
    /// A new nonce of the page; the previous one ends.
    pub fn mint(&self, page_id: &str, rev: u64) -> String {
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        self.0.lock().insert(page_id.to_string(), (rev, nonce.clone()));
        nonce
    }

    pub fn valid(&self, page_id: &str, rev: u64, nonce: &str) -> bool {
        self.0.lock().get(page_id).is_some_and(|(r, n)| *r == rev && n == nonce)
    }
}

impl DashboardService {
    /// The address of an HTML page (`None` for any other page); with `run` one under which its scripts run.
    pub fn page_url(&self, page_id: &str, run: bool) -> Option<String> {
        let page = self.snapshot().pages.into_iter().find(|p| p.id == page_id && p.kind == PageKind::Html)?;
        let mode = if run { PageMode::Run(self.run_nonces.mint(&page.id, page.rev)) } else { PageMode::Static };
        Some(page_url(cfg!(windows), &PageRequest { page_id: page.id, rev: page.rev, mode }))
    }

    fn page_response(&self, req: &PageRequest) -> PageResponse {
        let run_allowed = matches!(&req.mode, PageMode::Run(nonce) if self.run_nonces.valid(&req.page_id, req.rev, nonce));
        page_response(self.snapshot().pages.iter().find(|p| p.id == req.page_id), req, run_allowed)
    }
}

/// Answers a request of the scheme. The first one may read the dashboard file, so not on the main thread.
fn respond(ctx: &Arc<AppContext>, method: &Method, path: &str) -> PageResponse {
    if method != Method::GET {
        return PageResponse::refused(405);
    }
    if !ctx.features.on(FeatureId::HtmlPages) {
        return PageResponse::refused(404);
    }
    match (parse_page_path(path), DashboardService::get_or_start(ctx)) {
        (Some(req), Some(service)) => service.page_response(&req),
        _ => PageResponse::refused(404),
    }
}

pub fn handle(scheme: UriSchemeContext<'_, Wry>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let ctx = scheme.app_handle().state::<Arc<AppContext>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let answer = respond(&ctx, request.method(), request.uri().path());
        let mut response = Response::builder().status(answer.status);
        for (name, value) in answer.headers {
            response = response.header(name, value);
        }
        responder.respond(response.body(answer.body).expect("the status and the headers are fixed"));
    });
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use unimux_dashboard::pages_scheme::{PAGE_SCHEME, page_csp};
    use unimux_dashboard::{Change, Dashboard};

    use super::super::tests::{Rig, agent, rig};
    use super::*;

    fn create(id: &str, kind: PageKind) -> Change {
        Change::PageCreate {
            id: id.into(),
            project_id: None,
            title: "T".into(),
            page_kind: kind,
            content: "<p>one</p>".into(),
            main: None,
        }
    }

    fn update(content: &str) -> Change {
        Change::PageUpdate { id: "h".into(), title: None, content: Some(content.into()), main: None }
    }

    fn apply(rig: &Rig, change: Change) -> Dashboard {
        DashboardService::get_or_start(&rig.ctx).unwrap().apply(change, &agent()).unwrap()
    }

    async fn url(rig: &Rig, id: &str, run: bool) -> Value {
        rig.invoke("dashboard:pageUrl", vec![json!(id), json!(run)]).await.unwrap()
    }

    fn path(url: &Value) -> String {
        let start = if cfg!(windows) { format!("http://{PAGE_SCHEME}.localhost") } else { format!("{PAGE_SCHEME}://localhost") };
        url.as_str().unwrap().strip_prefix(&start).unwrap().to_string()
    }

    fn get(rig: &Rig, path: &str) -> PageResponse {
        respond(&rig.ctx, &Method::GET, path)
    }

    fn csp(answer: &PageResponse) -> &str {
        &answer.headers.iter().find(|(name, _)| *name == "Content-Security-Policy").unwrap().1
    }

    #[tokio::test]
    async fn page_url_mints_a_new_nonce_and_invalidates_the_old_one() {
        let rig = rig("dashboard=on,htmlPages=on");
        apply(&rig, create("h", PageKind::Html));
        apply(&rig, create("m", PageKind::Markdown));

        let page = path(&url(&rig, "h", false).await);
        assert!(page.ends_with("/static"), "{page}");
        let answer = get(&rig, &page);
        assert_eq!((answer.status, csp(&answer), answer.body.as_slice()), (200, page_csp(false), b"<p>one</p>".as_slice()));

        let (first, second) = (path(&url(&rig, "h", true).await), path(&url(&rig, "h", true).await));
        assert_ne!(first, second);
        assert_eq!(get(&rig, &first).status, 403);
        let answer = get(&rig, &second);
        assert_eq!((answer.status, csp(&answer)), (200, page_csp(true)));
        // The static address makes no nonce and ends none.
        url(&rig, "h", false).await;
        assert_eq!(get(&rig, &second).status, 200);

        // A new text needs a new click.
        apply(&rig, update("<p>two</p>"));
        assert_eq!((get(&rig, &page).status, get(&rig, &second).status), (404, 404));
        let (rev, nonce) = (path(&url(&rig, "h", false).await), second.rsplit('/').next().unwrap());
        assert_eq!(get(&rig, &rev.replace("static", nonce)).status, 403);

        for id in ["m", "x"] {
            assert_eq!(url(&rig, id, true).await, Value::Null, "{id}");
        }
        assert_eq!(respond(&rig.ctx, &Method::POST, &rev).status, 405);
        assert_eq!(get(&rig, "/h").status, 404);
        rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn no_page_is_served_with_the_switch_off() {
        let rig = rig("dashboard=on,htmlPages=off");
        let rev = apply(&rig, create("h", PageKind::Html)).pages[0].rev;
        assert_eq!(url(&rig, "h", false).await, Value::Null);
        assert_eq!(get(&rig, &format!("/h/{rev}/static")).status, 404);
        rig.ctx.saver.stop();
    }
}
