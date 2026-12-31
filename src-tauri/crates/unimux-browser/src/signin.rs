//! Where the user may have signed in without typing a letter: a code for the phone, a key of the device, another site that says who
//! they are. Nobody tells us of it, so what looks like it counts. Rather one question too many than one too few.

use std::time::Duration;

use tokio::time::Instant;
use url::Url;

use crate::site::Site;

/// A page that leaves a sign-in may go through some others before it is back where it began.
const ON_ITS_WAY: Duration = Duration::from_secs(10);

/// Whole words. In the languages of the app.
const WORDS: &[&str] = &[
    "auth",
    "authorize",
    "authorise",
    "authorization",
    "sso",
    "saml",
    "idp",
    "oidc",
    "openid",
    "adfs",
    "cas",
    "logon",
    "qr",
    "qrcode",
    "verify",
    "verification",
    "mfa",
    "2fa",
    "otp",
    "totp",
    "2sv", // en
    "logowanie",
    "logowania",
    "zaloguj",
    "weryfikacja",
    "weryfikuj",
    "zweryfikuj", // pl
    "anmelden",
    "anmeldung",
    "einloggen",
    "verifizieren",
    "verifizierung",
    "bestatigen", // de
    "acceder",
    "acceso",
    "ingresar",
    "verificar",
    "verificacion",
    "identificarse",
    "identificate", // es
    "connexion",
    "connecter",
    "seconnecter",
    "verifier",
    "verification",
    "identifier",
    "identification", // fr
    "entrar",
    "verificacao", // pt
];
/// Also as a part of a word.
const PARTS: &[&str] = &["login", "signin", "oauth", "passkey", "webauthn", "authentic", "autentic", "autentyc", "uwierzyteln"];
/// Two words that stand side by side.
const PAIRS: &[(&str, &str)] = &[
    ("log", "in"),
    ("log", "on"),
    ("sign", "in"),
    ("sign", "on"),
    ("melde", "dich"),
    ("iniciar", "sesion"),
    ("inicia", "sesion"),
    ("inicio", "sesion"),
    ("se", "connecter"),
    ("connectez", "vous"),
    ("iniciar", "sessao"),
    ("inicie", "sessao"),
    ("fazer", "login"),
];
/// What a server that signs people in is called.
const HOSTS: &[&str] = &["accounts", "account", "id", "identity", "konto"];

fn plain(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'ą' => 'a',
        'ç' | 'ć' => 'c',
        'è' | 'é' | 'ê' | 'ë' | 'ę' => 'e',
        'í' | 'î' | 'ï' => 'i',
        'ł' => 'l',
        'ñ' | 'ń' => 'n',
        'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ś' => 's',
        'ú' | 'ü' | 'û' => 'u',
        'ź' | 'ż' => 'z',
        c => c,
    }
}

/// `signIn`, `sign-in` and `Sign in` are the same two words.
fn words_of(text: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let mut was_small = false;
    for c in text.chars().take(2_000) {
        if !c.is_alphanumeric() || was_small && c.is_uppercase() {
            words.push(String::new());
        }
        was_small = c.is_lowercase();
        if c.is_alphanumeric() {
            words.last_mut().expect("there is one").extend(c.to_lowercase().map(plain));
        }
    }
    words.retain(|word| !word.is_empty());
    words
}

fn says_so(text: &str) -> bool {
    let words = words_of(text);
    let is_auth = |word: &str| {
        // `auth0` and `appleauth`, but no `author`.
        word.strip_prefix("auth").is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_digit())) || word.ends_with("auth")
    };
    words.iter().any(|word| WORDS.contains(&word.as_str()) || is_auth(word) || PARTS.iter().any(|part| word.contains(part)))
        || words.windows(2).any(|two| PAIRS.contains(&(two[0].as_str(), two[1].as_str())))
}

/// `%C3%A9` as the letter it is.
fn unescaped(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut all = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%').then(|| text.get(at + 1..at + 3)).flatten();
        match hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
            Some(byte) => {
                all.push(byte);
                at += 3;
            }
            None => {
                all.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&all).into_owned()
}

/// By the name of the server and the path. What is asked for there (`?q=login`) says nothing of the page.
pub fn is_address(url: &str) -> bool {
    let Ok(url) = Url::parse(url) else { return false };
    let host = url.host_str().unwrap_or_default();
    // The name somebody registered is no word of the page: `auth.gr` is a university.
    let own = Site::of(&url).map(|site| site.host().to_string()).unwrap_or_default();
    let before = host.strip_suffix(own.as_str()).unwrap_or_default();
    // Many keep their pages behind `#/login`.
    let place = format!("{} {}", unescaped(url.path()), unescaped(url.fragment().unwrap_or_default()));
    says_so(&place) || says_so(before) || before.split('.').any(|label| HOSTS.contains(&label))
}

pub fn is_title(title: &str) -> bool {
    says_so(title)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Sign {
    #[default]
    None,
    /// It has a place to sign in, as many pages have, or the user was in it.
    Has,
    /// It is made for that.
    Is,
}

/// The way of one tab through the sites, as far as it matters for who is signed in where.
#[derive(Debug, Default)]
pub struct Trail {
    at: Option<Site>,
    /// The site before this one.
    before: Option<Site>,
    document: String,
    sign: Sign,
    /// A redirect of the visit under way went through a sign-in.
    is_through: bool,
    left: Option<Instant>,
}

impl Trail {
    /// The tab takes the place of one that was there: it comes back to a page and goes to no new one.
    pub fn from(at: Option<Site>) -> Self {
        Self { at, ..Self::default() }
    }

    /// One hop of a redirect. What is returned is a site where the user may be signed in from now on; so with all below.
    pub fn passes(&mut self, url: &str) -> Vec<Site> {
        let site = Url::parse(url).ok().and_then(|url| Site::of(&url)).filter(|_| is_address(url));
        self.is_through |= site.is_some();
        site.into_iter().collect()
    }

    /// Another document is there. `is_users`: the page was the user's then.
    pub fn comes(&mut self, url: &str, document: &str, is_users: bool) -> Vec<Site> {
        if self.document == document {
            return vec![];
        }
        self.document = document.into();
        let Some(site) = Url::parse(url).ok().and_then(|url| Site::of(&url)) else { return vec![] };
        let is_through = std::mem::take(&mut self.is_through);
        let is_new = self.at.as_ref() != Some(&site);
        let is_back = is_new
            && match self.sign {
                Sign::Is => true,
                Sign::Has => self.before.as_ref() == Some(&site),
                Sign::None => false,
            };
        let is_near = self.left.is_some_and(|left| left.elapsed() < ON_ITS_WAY);
        let is_sign_in = is_address(url);
        let is_one = is_through || is_back || is_near || is_sign_in || is_users && is_new;
        if is_through || is_new && self.sign == Sign::Is {
            self.left = Some(Instant::now());
        }
        if is_new {
            self.before = self.at.replace(site.clone());
            self.sign = if is_users { Sign::Has } else { Sign::None };
        }
        if is_sign_in {
            self.sign = Sign::Is;
        }
        is_one.then_some(site).into_iter().collect()
    }

    /// The page has this title now.
    pub fn is_called(&mut self, title: &str) -> Option<Site> {
        if self.sign == Sign::Is || !is_title(title) {
            return None;
        }
        self.sign = Sign::Is;
        self.at.clone()
    }

    /// The page shows a field for a password, a code or a key.
    pub fn has_field(&mut self) {
        self.sign = self.sign.max(Sign::Has);
    }

    /// Somebody goes elsewhere by an address of their own, and no page leads them there.
    pub fn starts_anew(&mut self) {
        (self.sign, self.left, self.is_through) = (Sign::None, None, false);
    }

    pub fn site(&self) -> Option<&Site> {
        self.at.as_ref()
    }

    /// Whether the one that opened this tab may have got a sign-in out of it.
    pub fn may_have_signed_in(&self) -> bool {
        self.sign != Sign::None || self.left.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(url: &str) -> Site {
        Site::of(&Url::parse(url).unwrap()).unwrap()
    }

    #[test]
    fn a_page_for_signing_in_is_known_by_its_address() {
        for url in [
            "https://a.test/login",
            "https://a.test/users/sign_in",
            "https://a.test/SignIn?x=1",
            "https://login.a.test/",
            "https://a.test/#/login",
            "https://accounts.a.test/v3/",
            "https://a.test/oauth2/v1",
            "https://a.test/appleauth/x",
            "https://sso.a.test/",
            "https://a.test/verify",
            "https://a.test/link/qr",
            "https://a.test/zaloguj-sie",
            "https://a.test/logowanie.html",
            "https://a.test/anmelden",
            "https://a.test/iniciar-sesion",
            "https://a.test/iniciar-sesi%C3%B3n",
            "https://a.test/se-connecter",
            "https://a.test/v%C3%A9rifier",
            "https://a.test/entrar",
            "https://a.test/iniciar-sess%C3%A3o",
            "https://auth0.a.test/",
            "https://a.test/wp-login.php",
            "https://a.test/%zz/login",
        ] {
            assert!(is_address(url), "{url}");
        }
        for url in [
            "https://a.test/",
            "https://a.test/author/ann",
            "https://a.test/authority",
            "https://a.test/search?q=login",
            "https://a.test/catalog/in",
            "https://a.test/design/inside",
            "https://auth.gr/news",
            "https://a.test/idea",
            "https://a.test/casual",
            "nothing",
            "about:blank",
        ] {
            assert!(!is_address(url), "{url}");
        }
    }

    #[test]
    fn a_page_for_signing_in_is_known_by_its_title() {
        for title in [
            "Sign in - Bank",
            "Log in to A",
            "Zaloguj się",
            "Anmelden | A",
            "Inicia sesión",
            "Se connecter",
            "Connectez-vous",
            "Iniciar sessão",
            "Scan the QR code",
            "Logowanie",
            "Verify it is you",
            "Vérification",
        ] {
            assert!(is_title(title), "{title}");
        }
        for title in ["Ferns for a dark room", "The author of the book", "Zielona Szklarnia", "Assign inputs", ""] {
            assert!(!is_title(title), "{title}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_way_back_from_a_sign_in_is_one_too() {
        let (shop, other) = (site("https://shop.test"), site("https://other.test"));
        let id = site("https://who.test");
        let mut trail = Trail::default();
        assert!(trail.comes("https://shop.test/", "1", false).is_empty());
        assert_eq!(trail.comes("https://who.test/login", "2", false), std::slice::from_ref(&id));
        // A page of the same site between them, and one on the way.
        assert!(trail.comes("https://who.test/done", "3", false).is_empty());
        assert_eq!(trail.comes("https://hub.test/", "4", false).len(), 1);
        assert_eq!(trail.comes("https://shop.test/me", "5", false), std::slice::from_ref(&shop));
        // The same document is told of once, and what comes much later is no way back.
        assert!(trail.comes("https://shop.test/me", "5", true).is_empty());
        tokio::time::advance(ON_ITS_WAY).await;
        assert!(trail.comes("https://other.test/", "6", false).is_empty());

        // All of it in the redirects of one visit, which nobody saw.
        assert_eq!(trail.passes("https://who.test/authorize?x"), [id]);
        assert!(trail.passes("https://other.test/callback").is_empty());
        assert_eq!(trail.comes("https://other.test/home", "7", false), std::slice::from_ref(&other));

        // A page that only has a field for a password: the way back counts, the way on does not.
        tokio::time::advance(ON_ITS_WAY).await;
        assert!(trail.comes("https://news.test/", "8", false).is_empty());
        trail.has_field();
        assert_eq!(trail.comes("https://other.test/", "9", false), [other]);
        assert!(trail.comes("https://news.test/", "10", false).is_empty());
        trail.has_field();
        assert!(trail.comes("https://shop.test/", "11", false).is_empty());

        // Its title says it, and then somebody goes elsewhere by an address.
        assert_eq!(trail.is_called("Sign in"), Some(shop.clone()));
        assert_eq!(trail.is_called("Sign in"), None);
        trail.starts_anew();
        assert!(trail.comes("https://news.test/", "12", false).is_empty());

        // Where the user went themselves they may have done anything.
        assert_eq!(trail.comes("https://shop.test/", "13", true), [shop]);
        assert!(trail.comes("https://shop.test/2", "14", true).is_empty());
    }
}
