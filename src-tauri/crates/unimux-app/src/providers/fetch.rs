//! GET of a small JSON document with ETag revalidation (the online blocklist, later the version sources), behind a trait so
//! the stores are tested without the network.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures::future::BoxFuture;
use unimux_net::{HttpClient, Redirect, Request, Route};

/// The answer of a conditional GET.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchOutcome {
    /// 304: the copy with the sent ETag is still current.
    NotModified,
    Body {
        text: String,
        etag: Option<String>,
    },
}

pub trait JsonFetch: Send + Sync {
    /// GET `url`, sending `If-None-Match` when an ETag is given. Err for a network failure or a non-2xx, non-304 answer.
    fn get(&self, url: &str, etag: Option<&str>) -> BoxFuture<'static, Result<FetchOutcome, String>>;
}

/// [`JsonFetch`] over the app's HTTP client (system proxy route, 10 s timeout, up to 5 redirects), built on the first request.
#[derive(Default)]
pub struct NetFetch {
    client: OnceLock<Option<Arc<HttpClient>>>,
}

/// The request [`NetFetch`] sends.
fn request(url: &str, etag: Option<&str>) -> Result<Request, String> {
    let mut req = Request::get(url)
        .map_err(|e| e.to_string())?
        .header("User-Agent", "unimux")
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .redirect(Redirect::Follow { max: 5 })
        .route(Route::System);
    if url.starts_with("https://api.github.com/") {
        req = req.header("Accept", "application/vnd.github+json");
    }
    if let Some(etag) = etag {
        req = req.header("If-None-Match", etag);
    }
    Ok(req)
}

impl JsonFetch for NetFetch {
    fn get(&self, url: &str, etag: Option<&str>) -> BoxFuture<'static, Result<FetchOutcome, String>> {
        let client = self.client.get_or_init(|| HttpClient::new().ok().map(Arc::new)).clone();
        let req = request(url, etag);
        Box::pin(async move {
            let client = client.ok_or("no HTTP client")?;
            let res = client.fetch(req?).await.map_err(|e| e.to_string())?;
            if res.status == 304 {
                return Ok(FetchOutcome::NotModified);
            }
            if !res.ok() {
                return Err(format!("HTTP {}", res.status));
            }
            Ok(FetchOutcome::Body { text: res.text(), etag: res.header("ETag") })
        })
    }
}

/// A [`JsonFetch`] with scripted answers, for the tests of the stores.
#[cfg(test)]
pub(super) mod fake {
    use std::collections::VecDeque;

    use parking_lot::Mutex;

    use super::*;

    pub struct FakeFetch {
        answers: Mutex<VecDeque<Result<FetchOutcome, String>>>,
        calls: Mutex<usize>,
        last_etag: Mutex<Option<String>>,
    }

    impl FakeFetch {
        pub fn new(answers: Vec<Result<FetchOutcome, String>>) -> Self {
            Self { answers: Mutex::new(answers.into()), calls: Mutex::new(0), last_etag: Mutex::new(None) }
        }

        pub fn calls(&self) -> usize {
            *self.calls.lock()
        }

        pub fn last_etag(&self) -> Option<String> {
            self.last_etag.lock().clone()
        }
    }

    impl JsonFetch for FakeFetch {
        fn get(&self, _url: &str, etag: Option<&str>) -> BoxFuture<'static, Result<FetchOutcome, String>> {
            *self.calls.lock() += 1;
            *self.last_etag.lock() = etag.map(str::to_string);
            let answer = self.answers.lock().pop_front().unwrap_or_else(|| Err("no answer".into()));
            Box::pin(async move { answer })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_carry_the_etag_and_the_github_accept_header() {
        let req = request("https://api.github.com/repos/a/b/releases/latest", Some("\"e1\"")).unwrap();
        let has = |n: &str, v: &str| req.headers.iter().any(|(name, value)| name == n && value == v);
        assert!(has("User-Agent", "unimux"));
        assert!(has("Accept", "application/json"));
        assert!(has("Accept", "application/vnd.github+json"));
        assert!(has("If-None-Match", "\"e1\""));
        assert_eq!(req.redirect, Redirect::Follow { max: 5 });
        assert_eq!(req.route, Route::System);
        let plain = request("https://raw.githubusercontent.com/x/y/main/z.json", None).unwrap();
        assert!(!plain.headers.iter().any(|(n, v)| n == "If-None-Match" || v == "application/vnd.github+json"));
    }
}
