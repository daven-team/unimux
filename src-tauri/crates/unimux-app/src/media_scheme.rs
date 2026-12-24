//! The `unimux-media` scheme: `/<threadId>/<mediaId>` is a picture of a chat, for an `img` of the app's own pages (`mediaUrl` of
//! `src/shared/chatMedia.ts`). The address only names two ids, which the store looks up (`unimux_chat::media`): no part of it
//! becomes a path. Files, drafts and unknown ids are 404, and so is everything while Agent mode is off. A picture that is cut
//! off is 404 too: the page then says that it cannot show it, where the WebView would draw an empty box.
//!
//! What keeps the HTML pages of the Dashboard out: they are frames of the main window, so the label of the window says nothing
//! about them. Their own policy does (`page_csp`: `img-src data: blob:` and `default-src 'none'`). Below it stands one more
//! check: a request that names another page as its origin is refused.

use std::sync::Arc;

use tauri::http::{HeaderMap, Method, Request, Response, header};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};
use unimux_chat::media::{MediaOwner, header::is_cut_off};
use unimux_chat::{MediaId, ThreadId};
use unimux_core::features::FeatureId;
use unimux_ipc::guard::origin_of;

use crate::chat_wiring::chat_if_running;
use crate::context::{AppContext, app_origins};

pub const MEDIA_SCHEME: &str = "unimux-media";

/// A picture opened as a page of its own runs and loads nothing.
const POLICY: &str = "sandbox; default-src 'none'";

struct Picture {
    mime: String,
    bytes: Vec<u8>,
}

/// The two ids of an address, in the one form they are written in.
fn ids_of(path: &str) -> Option<(ThreadId, MediaId)> {
    let (thread, media) = path.strip_prefix('/')?.split_once('/')?;
    let is_id = |text: &str| uuid::Uuid::parse_str(text).is_ok_and(|id| id.hyphenated().to_string() == text);
    (is_id(thread) && is_id(media)).then(|| (ThreadId(thread.to_string()), MediaId(media.to_string())))
}

/// Whether the request comes from one of the app's own pages, as far as it says where it comes from.
fn is_from_the_app(headers: &HeaderMap) -> bool {
    let is_own = |value: &header::HeaderValue| {
        let origin = value.to_str().map(origin_of).unwrap_or_default();
        app_origins().iter().any(|own| own.eq_ignore_ascii_case(origin))
    };
    [header::ORIGIN, header::REFERER].iter().filter_map(|name| headers.get(name)).all(is_own)
}

fn is_app_window(label: &str) -> bool {
    label == crate::windows::MAIN || unimux_ipc::route::detached_id(label).is_some()
}

/// The picture a request asks for. Reads files, so not on the main thread.
fn find(ctx: &AppContext, label: &str, method: &Method, path: &str, headers: &HeaderMap) -> Option<Picture> {
    if method != Method::GET || !is_app_window(label) || !is_from_the_app(headers) || !ctx.features.on(FeatureId::AgentMode) {
        return None;
    }
    let (thread, media) = ids_of(path)?;
    // A page that shows a thread has read it, so the service is there.
    let chat = chat_if_running(ctx)?;
    chat.thread(&thread)?;
    let (media, bytes) = chat.media().read_picture(&MediaOwner::Thread(thread), &media)?;
    (!is_cut_off(&bytes)).then_some(Picture { mime: media.mime, bytes })
}

fn respond(picture: Option<Picture>) -> Response<Vec<u8>> {
    let (status, mime, body) = match picture {
        Some(picture) => (200, picture.mime, picture.bytes),
        None => (404, "text/plain".to_string(), Vec::new()),
    };
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_SECURITY_POLICY, POLICY)
        .body(body)
        .expect("the type of a picture is one of four")
}

pub fn handle(scheme: UriSchemeContext<'_, Wry>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let ctx = scheme.app_handle().state::<Arc<AppContext>>().inner().clone();
    let label = scheme.webview_label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        responder.respond(respond(find(&ctx, &label, request.method(), request.uri().path(), request.headers())));
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use unimux_chat::media::NewMedia;
    use unimux_chat::testing::FakeDeps;
    use unimux_chat::{ChatService, MediaOrigin, StartThreadRequest};
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_dashboard::pages_scheme::page_csp;
    use unimux_providers::ProviderId;

    use super::*;
    use crate::chat_wiring::tests::{TestContext, test_context_with};

    /// A PNG of 1 x 1 pixels, as far as anybody reads it here.
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\0\0\0\0\0\0\0\0\0\0\0\0IEND\0\0\0\0";

    async fn app(features: &str) -> (TestContext, Arc<ChatService>, ThreadId, ThreadId) {
        let overrides = DevOverrides { features: Some(features.into()), ..DevOverrides::default() };
        let ctx = test_context_with(overrides, json!({ "version": 1, "projects": [] }));
        let deps = FakeDeps::default().with_project_root("p1", &ctx.data_dir);
        let chat = ChatService::new(Arc::new(deps), ctx.data_dir.clone());
        let start = |id: &ThreadId| {
            chat.start(StartThreadRequest {
                thread_id: Some(id.clone()),
                project_id: "p1".into(),
                provider: ProviderId::new("claude"),
                ..StartThreadRequest::default()
            })
        };
        let (one, two) = (ThreadId::new(), ThreadId::new());
        start(&one).await.unwrap();
        start(&two).await.unwrap();
        assert!(ctx.chat.set(chat.clone()).is_ok());
        (ctx, chat, one, two)
    }

    fn headers(list: &[(header::HeaderName, &str)]) -> HeaderMap {
        list.iter().map(|(name, value)| (name.clone(), value.parse().unwrap())).collect()
    }

    #[tokio::test]
    async fn only_a_picture_of_that_thread_is_served() {
        let (ctx, chat, thread, other) = app("agentMode=on").await;
        let add = |name: &str, bytes: &[u8]| {
            chat.media().add_bytes(&MediaOwner::from(&thread), bytes, NewMedia::new(name, MediaOrigin::User)).unwrap().id
        };
        let (picture, file) = (add("a.png", PNG), add("b.svg", b"<svg/>"));
        let half = add("half.png", &PNG[..PNG.len() - 12]);
        let draft = MediaOwner::Draft(other.0.clone());
        let of_draft = chat.media().add_bytes(&draft, PNG, NewMedia::new("d.png", MediaOrigin::User)).unwrap().id;
        let get = |path: &str| find(&ctx, "main", &Method::GET, path, &HeaderMap::new());

        let path = format!("/{thread}/{picture}");
        let answer = respond(get(&path));
        assert_eq!((answer.status().as_u16(), answer.body().as_slice()), (200, PNG));
        let header = |name: header::HeaderName| answer.headers().get(name).map(|v| v.to_str().unwrap());
        assert_eq!(header(header::CONTENT_TYPE), Some("image/png"));
        assert_eq!(header(header::X_CONTENT_TYPE_OPTIONS), Some("nosniff"));
        assert_eq!(header(header::CACHE_CONTROL), Some("no-store"));
        assert_eq!(header(header::ACCESS_CONTROL_ALLOW_ORIGIN), None);

        for missing in [
            format!("/{thread}/{file}"),
            format!("/{thread}/{half}"),
            format!("/{thread}/{}", MediaId::new()),
            format!("/{other}/{picture}"),
            format!("/{}/{picture}", ThreadId::new()),
            format!("/{other}/{of_draft}"),
            format!("/drafts/{of_draft}"),
            format!("/{thread}/{picture}/"),
            format!("/{thread}/../{thread}/{picture}"),
            format!("/{thread}/{}", picture.0.to_uppercase()),
            format!("/{thread}/index.json"),
            format!("/{thread}"),
            String::new(),
        ] {
            let answer = respond(get(&missing));
            assert_eq!((answer.status().as_u16(), answer.body().len()), (404, 0), "{missing}");
        }
        for method in [Method::POST, Method::HEAD, Method::OPTIONS] {
            assert!(find(&ctx, "main", &method, &path, &HeaderMap::new()).is_none(), "{method}");
        }
        for (label, is_served) in [("detached-w1", true), ("update", false), ("", false)] {
            assert_eq!(find(&ctx, label, &Method::GET, &path, &HeaderMap::new()).is_some(), is_served, "{label}");
        }
    }

    /// The page is a frame of the main window, so its requests come under the same label.
    #[tokio::test]
    async fn a_page_of_the_dashboard_reads_no_picture() {
        for run_scripts in [false, true] {
            let policy: Vec<&str> = page_csp(run_scripts).split("; ").collect();
            // Pictures come from the page itself only, and there is no other way to load anything.
            assert!(policy.contains(&"img-src data: blob:") && policy.contains(&"default-src 'none'"), "{policy:?}");
            for rule in policy.iter().filter(|rule| rule.contains("-src ")) {
                let sources = rule.split(' ').skip(1);
                assert!(sources.into_iter().all(|s| ["'none'", "'unsafe-inline'", "data:", "blob:"].contains(&s)), "{rule}");
            }
            assert!(policy[0].starts_with("sandbox") && !policy[0].contains("allow-same-origin"));
        }

        let (ctx, chat, thread, _) = app("agentMode=on").await;
        let media = chat.media().add_bytes(&MediaOwner::from(&thread), PNG, NewMedia::new("a", MediaOrigin::User)).unwrap().id;
        let get = |list: &[(header::HeaderName, &str)]| {
            find(&ctx, "main", &Method::GET, &format!("/{thread}/{media}"), &headers(list)).is_some()
        };
        assert!(
            get(&[(header::REFERER, "http://tauri.localhost/")]) && get(&[(header::REFERER, "tauri://localhost/index.html")])
        );
        for from in ["http://unimux-page.localhost/p/1/static", "unimux-page://localhost/", "null", "https://example.com/"] {
            assert!(!get(&[(header::REFERER, from)]), "{from}");
            assert!(!get(&[(header::REFERER, "http://tauri.localhost/"), (header::ORIGIN, from)]), "{from}");
        }
    }

    #[tokio::test]
    async fn nothing_is_served_with_agent_mode_off() {
        let (ctx, chat, thread, _) = app("agentMode=off").await;
        let media = chat.media().add_bytes(&MediaOwner::from(&thread), PNG, NewMedia::new("a", MediaOrigin::User)).unwrap().id;
        assert!(find(&ctx, "main", &Method::GET, &format!("/{thread}/{media}"), &HeaderMap::new()).is_none());
    }
}
