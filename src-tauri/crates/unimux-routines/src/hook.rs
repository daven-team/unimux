//! The requests that start the routines of [`crate::Schedule::Webhook`]: what they may say and what they are answered. Pure; the
//! listener is in the app (`routines/webhook.rs`).
//!
//! Only `POST /run/<routine id>` with `Authorization: Bearer <token>` starts one. Everything a page in a browser can send is
//! refused: a browser always adds `Origin` to a POST, never sends `Authorization` to another site without asking first (and no
//! answer here allows it), and a name that was bent to this computer stands in `Host`.

use serde_json::{Value, json};

/// The port when `settings.webhookPort` names none (`WEBHOOK_PORT` of `src/shared/routines.ts`).
pub const DEFAULT_PORT: u16 = 47_615;
/// The largest body, in bytes.
pub const MAX_BODY: usize = 64 * 1024;
/// The bytes of a token.
pub const TOKEN_BYTES: usize = 32;

/// What of a request decides. The headers come as often as they were sent.
#[derive(Debug, Clone, Copy)]
pub struct Head<'a> {
    pub method: &'a str,
    /// The request target as it was sent.
    pub target: &'a str,
    /// The names in lower case.
    pub headers: &'a [(&'a str, &'a [u8])],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// 202: the routine starts.
    Started { run_id: String },
    /// 403: from a web page, or not meant for this computer.
    Forbidden,
    /// 404: no such address, or its routine is off.
    NotFound,
    /// 405: only POST starts something.
    OnlyPost,
    /// 401: no token or a wrong one.
    WrongToken,
    /// 409: the last run still goes on, or the user paused the automations.
    Busy { paused: bool },
    /// 413
    TooLarge,
    /// 429: the runs of this day are used up.
    TooMany,
    /// 408
    TooSlow,
    /// 500: it could not start.
    Failed,
}

impl Answer {
    pub fn status(&self) -> u16 {
        match self {
            Answer::Started { .. } => 202,
            Answer::WrongToken => 401,
            Answer::Forbidden => 403,
            Answer::NotFound => 404,
            Answer::OnlyPost => 405,
            Answer::TooSlow => 408,
            Answer::Busy { .. } => 409,
            Answer::TooLarge => 413,
            Answer::TooMany => 429,
            Answer::Failed => 500,
        }
    }

    /// For the script that called. English, like every program.
    pub fn body(&self) -> Value {
        let error = match self {
            Answer::Started { run_id } => return json!({ "ok": true, "runId": run_id }),
            Answer::WrongToken => "wrong token",
            Answer::Forbidden => "not allowed from here",
            Answer::NotFound => "no automation listens here",
            Answer::OnlyPost => "use POST",
            Answer::TooSlow => "the request took too long",
            Answer::Busy { paused: false } => "the last run still goes on",
            Answer::Busy { paused: true } => "automations are paused",
            Answer::TooLarge => "the body is larger than 64 KiB",
            Answer::TooMany => "no runs left for today",
            Answer::Failed => "could not start",
        };
        json!({ "ok": false, "error": error })
    }
}

/// A request that may go on to the token of its routine.
#[derive(Debug, PartialEq, Eq)]
pub struct Call<'a> {
    pub routine_id: &'a str,
    /// Empty without one.
    pub token: &'a [u8],
}

/// Whether a request that came in on `port` may name a routine at all.
pub fn read<'a>(head: &Head<'a>, port: u16) -> Result<Call<'a>, Answer> {
    let all = |wanted: &'static str| head.headers.iter().filter(move |(name, _)| *name == wanted).map(|(_, value)| *value);
    let has_one = |wanted| all(wanted).count() == 1;
    let is_ours = |host: &[u8]| {
        [format!("127.0.0.1:{port}"), format!("localhost:{port}")].iter().any(|own| host.eq_ignore_ascii_case(own.as_bytes()))
    };
    // Whatever a browser says about where a request comes from: no web page has anything to do here, not even one of this computer.
    let is_of_a_page = head.headers.iter().any(|(name, _)| *name == "origin" || name.starts_with("sec-fetch-"));
    if is_of_a_page || !has_one("host") || !all("host").all(is_ours) {
        return Err(Answer::Forbidden);
    }
    let routine_id = head.target.strip_prefix("/run/").filter(|id| is_routine_id(id)).ok_or(Answer::NotFound)?;
    if head.method != "POST" {
        return Err(Answer::OnlyPost);
    }
    let token = all("authorization").next().filter(|_| has_one("authorization")).and_then(bearer).unwrap_or_default();
    Ok(Call { routine_id, token })
}

/// The ids that the engine makes, and nothing that means something in a path.
pub fn is_routine_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn bearer(value: &[u8]) -> Option<&[u8]> {
    let (scheme, token) = value.split_at_checked(7)?;
    scheme.eq_ignore_ascii_case(b"bearer ").then(|| token.trim_ascii())
}

/// Compares every byte whatever the first ones say, so the time of the answer tells nothing about a token. An empty one is
/// never right.
pub fn is_token(expected: Option<&str>, given: &[u8]) -> bool {
    let expected = expected.unwrap_or_default().as_bytes();
    let differs = expected.iter().zip(given).fold(0u8, |all, (a, b)| std::hint::black_box(all | (a ^ b)));
    !expected.is_empty() && expected.len() == given.len() && differs == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0f8e7a5c-8a8b-4c4d-9e9f-0a1b2c3d4e5f";

    fn ask<'a>(method: &'a str, target: &'a str, headers: &'a [(&'a str, &'a [u8])]) -> Result<Call<'a>, Answer> {
        read(&Head { method, target, headers }, 47_615)
    }

    #[test]
    fn a_script_of_this_computer_gets_through() {
        let target = format!("/run/{ID}");
        for host in ["127.0.0.1:47615", "localhost:47615", "LocalHost:47615"] {
            let headers =
                [("host", host.as_bytes()), ("authorization", b"Bearer abc".as_slice()), ("content-type", b"application/json")];
            assert_eq!(ask("POST", &target, &headers), Ok(Call { routine_id: ID, token: b"abc" }), "{host}");
        }
        let headers = [("host", b"127.0.0.1:47615".as_slice())];
        assert_eq!(ask("POST", &target, &headers).unwrap().token, b"", "the token is asked for later");
        for wrong in [b"abc".as_slice(), b"Basic abc", b"Bearer", b""] {
            let headers = [headers[0], ("authorization", wrong)];
            assert_eq!(ask("POST", &target, &headers).unwrap().token, b"");
        }
        let two = [headers[0], ("authorization", b"Bearer abc".as_slice()), ("authorization", b"Bearer def")];
        assert_eq!(ask("POST", &target, &two).unwrap().token, b"");
    }

    #[test]
    fn no_web_page_gets_through_whatever_else_is_right() {
        let target = format!("/run/{ID}");
        let good = [("host", b"127.0.0.1:47615".as_slice()), ("authorization", b"Bearer abc".as_slice())];
        let pages: [(&str, &[u8]); 8] = [
            ("origin", b"https://example.com"),
            ("origin", b"null"),
            ("origin", b""),
            // Also a page that this computer serves, on this very port.
            ("origin", b"http://127.0.0.1:47615"),
            ("origin", b"http://localhost:47615"),
            ("sec-fetch-site", b"cross-site"),
            ("sec-fetch-mode", b"no-cors"),
            ("sec-fetch-dest", b"image"),
        ];
        for page in pages {
            assert_eq!(ask("POST", &target, &[good[0], good[1], page]), Err(Answer::Forbidden), "{page:?}");
            // The question a browser asks before it sends a token.
            assert_eq!(ask("OPTIONS", &target, &[good[0], page]), Err(Answer::Forbidden), "{page:?}");
        }
    }

    #[test]
    fn a_name_that_was_bent_to_this_computer_does_not_get_through() {
        let target = format!("/run/{ID}");
        let strange = [
            "example.com:47615",
            "example.com",
            "127.0.0.1.example.com:47615",
            "127.0.0.1",
            "localhost",
            "127.0.0.1:80",
            "localhost.:47615",
            "127.0.0.1:47615@example.com",
            "0.0.0.0:47615",
            "[::1]:47615",
            "192.168.0.10:47615",
            "",
        ];
        for host in strange {
            let headers = [("host", host.as_bytes()), ("authorization", b"Bearer abc".as_slice())];
            assert_eq!(ask("POST", &target, &headers), Err(Answer::Forbidden), "{host}");
        }
        assert_eq!(ask("POST", &target, &[("authorization", b"Bearer abc")]), Err(Answer::Forbidden), "without a host");
        let two = [("host", b"127.0.0.1:47615".as_slice()), ("host", b"example.com")];
        assert_eq!(ask("POST", &target, &two), Err(Answer::Forbidden));
    }

    #[test]
    fn only_a_post_to_the_address_of_a_routine() {
        let host = [("host", b"127.0.0.1:47615".as_slice())];
        let target = format!("/run/{ID}");
        for method in ["GET", "HEAD", "PUT", "DELETE", "OPTIONS", "post"] {
            assert_eq!(ask(method, &target, &host), Err(Answer::OnlyPost), "{method}");
        }
        let long = format!("/run/{}", "a".repeat(65));
        for target in [
            "/",
            "/run",
            "/run/",
            "/run/a/b",
            "/run/../x",
            "/run/a?token=b",
            "/run/a%20b",
            "/notify/a",
            "http://127.0.0.1:47615/run/a",
            &long,
        ] {
            assert_eq!(ask("POST", target, &host), Err(Answer::NotFound), "{target}");
        }
    }

    #[test]
    fn only_the_whole_token_is_right() {
        let token = "ab".repeat(TOKEN_BYTES);
        assert!(is_token(Some(&token), token.as_bytes()));
        for wrong in [&token[1..], &token[..63], &format!("{token}a"), &token.to_uppercase(), &format!("b{}", &token[1..]), ""] {
            assert!(!is_token(Some(&token), wrong.as_bytes()), "{wrong}");
        }
        assert!(!is_token(None, b"") && !is_token(Some(""), b"") && !is_token(None, b"x"));
    }

    #[test]
    fn each_answer_has_its_number_and_names_no_token() {
        let numbers = [
            (Answer::Started { run_id: "r".into() }, 202),
            (Answer::WrongToken, 401),
            (Answer::Forbidden, 403),
            (Answer::NotFound, 404),
            (Answer::OnlyPost, 405),
            (Answer::TooSlow, 408),
            (Answer::Busy { paused: false }, 409),
            (Answer::Busy { paused: true }, 409),
            (Answer::TooLarge, 413),
            (Answer::TooMany, 429),
            (Answer::Failed, 500),
        ];
        for (answer, status) in numbers {
            assert_eq!(answer.status(), status);
            assert_eq!(answer.body()["ok"], status == 202);
        }
    }
}
