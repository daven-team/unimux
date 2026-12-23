//! The algorithms the client offers: the post-quantum key exchanges, then exactly 1.1.4's lists (ssh2 1.17 defaults under
//! Electron 45, SP7 `ssh2_preferred()`), and the post-quantum host key type behind its own; never russh's
//! `Preferred::DEFAULT` (no ecdh-sha2-* and no SHA-1 MACs: OpenSSH 5.x / 6.x fail). No SHA-1 kex and no CBC, which 1.1.4 does
//! not offer either.
//!
//! A server that knows none of the post-quantum names negotiates as before: the names add under 100 bytes to the first
//! packet, and the big public key (about 1.2 KB) goes out only after the server chose one of them. A connection that drops
//! during the exchange is not tried again with the old list: whoever records the traffic could cut the first try and get a
//! key exchange that a quantum computer can break later, with nobody told.

use std::borrow::Cow;
use std::sync::Arc;
use std::time::Duration;

use russh::keys::{Algorithm, EcdsaCurve, HashAlg};
use russh::{Preferred, cipher, client, compression, kex, mac};

/// 1.1.4's offer, in ssh2's order, plus the ext-info-c / kex-strict-c markers ssh2 also sends (BoringSSL: no
/// chacha20-poly1305).
pub fn ssh2_preferred() -> Preferred {
    Preferred {
        kex: Cow::Owned(vec![
            kex::CURVE25519_PRE_RFC_8731,
            kex::CURVE25519,
            kex::ECDH_SHA2_NISTP256,
            kex::ECDH_SHA2_NISTP384,
            kex::ECDH_SHA2_NISTP521,
            kex::DH_GEX_SHA256,
            kex::DH_G14_SHA256,
            kex::DH_G15_SHA512,
            kex::DH_G16_SHA512,
            kex::DH_G17_SHA512,
            kex::DH_G18_SHA512,
            kex::EXTENSION_SUPPORT_AS_CLIENT,
            kex::EXTENSION_OPENSSH_STRICT_KEX_AS_CLIENT,
        ]),
        key: Cow::Owned(vec![
            Algorithm::Ed25519,
            Algorithm::Ecdsa { curve: EcdsaCurve::NistP256 },
            Algorithm::Ecdsa { curve: EcdsaCurve::NistP384 },
            Algorithm::Ecdsa { curve: EcdsaCurve::NistP521 },
            Algorithm::Rsa { hash: Some(HashAlg::Sha512) },
            Algorithm::Rsa { hash: Some(HashAlg::Sha256) },
            Algorithm::Rsa { hash: None },
        ]),
        host_key_certificates: Cow::Borrowed(&[]),
        cipher: Cow::Owned(vec![
            cipher::AES_128_GCM,
            cipher::AES_256_GCM,
            cipher::AES_128_CTR,
            cipher::AES_192_CTR,
            cipher::AES_256_CTR,
        ]),
        mac: Cow::Owned(vec![
            mac::HMAC_SHA256_ETM,
            mac::HMAC_SHA512_ETM,
            mac::HMAC_SHA1_ETM,
            mac::HMAC_SHA256,
            mac::HMAC_SHA512,
            mac::HMAC_SHA1,
        ]),
        compression: Cow::Owned(vec![compression::NONE, compression::ZLIB_LEGACY, compression::ZLIB]),
    }
}

/// The hybrid key exchanges (a post-quantum one plus X25519) offered first, in OpenSSH's order. An OpenSSH server takes
/// ML-KEM and sntrup761 without a suffix since 9.9, sntrup761 as `@openssh.com` since 9.0.
pub const POST_QUANTUM_KEX: [kex::Name; 3] =
    [kex::MLKEM768X25519_SHA256, kex::SNTRUP761X25519_SHA512, kex::SNTRUP761X25519_SHA512_OPENSSH];

/// What every login offers: [`POST_QUANTUM_KEX`], then 1.1.4's offer, complete and in its order. The post-quantum host key
/// type comes last: a server that has another one as well keeps showing the key its users know.
pub fn client_preferred() -> Preferred {
    let mut p = ssh2_preferred();
    p.kex = POST_QUANTUM_KEX.iter().chain(p.kex.iter()).copied().collect();
    p.key.to_mut().push(Algorithm::MlDsa44Ed25519);
    p
}

/// [`client_preferred`] with the host key types of `known` first, as OpenSSH's client orders them: the host then shows the key
/// the user already trusts when it still has it. The order inside each part stays, and nothing is left out.
fn preferred_for(known: &[String]) -> Preferred {
    let mut p = client_preferred();
    // A stored RSA key is `ssh-rsa`, whatever hash signs with it.
    let is_known = |a: &Algorithm| {
        let name = if a.as_str().starts_with("rsa-sha2-") { "ssh-rsa" } else { a.as_str() };
        known.iter().any(|k| k == name)
    };
    p.key.to_mut().sort_by_key(|a| !is_known(a));
    p
}

/// The client configuration of every login (cells, SFTP and database tunnels): [`client_preferred`] with the types of the
/// host's trusted keys (`known_key_types`) first, keepalive every `keepalive` with `keepalive_max` unanswered probes allowed
/// (ssh2 keepaliveInterval / keepaliveCountMax), no inactivity timeout (ssh2 has none), Nagle off (an interactive session
/// sends every keystroke at once, like OpenSSH's client).
pub fn client_config(keepalive: Duration, keepalive_max: usize, known_key_types: &[String]) -> Arc<client::Config> {
    let mut config = client::Config::default();
    config.preferred = preferred_for(known_key_types);
    config.keepalive_interval = Some(keepalive);
    config.keepalive_max = keepalive_max;
    config.inactivity_timeout = None;
    config.nodelay = true;
    Arc::new(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_the_ssh2_lists_and_no_legacy_algorithms() {
        let p = ssh2_preferred();
        let kex: Vec<&str> = p.kex.iter().map(|k| k.as_ref()).collect();
        assert!(kex.contains(&"ecdh-sha2-nistp256"));
        assert!(!kex.iter().any(|k| k.ends_with("sha1")));
        let ciphers: Vec<&str> = p.cipher.iter().map(|c| c.as_ref()).collect();
        assert!(!ciphers.iter().any(|c| c.ends_with("-cbc")));
        assert!(!ciphers.contains(&"chacha20-poly1305@openssh.com"));
        let macs: Vec<&str> = p.mac.iter().map(|m| m.as_ref()).collect();
        assert!(macs.contains(&"hmac-sha1"));
        // The post-quantum names come first and change nothing of the list behind them.
        let client = client_preferred();
        let offer: Vec<&str> = client.kex.iter().map(|k| k.as_ref()).collect();
        assert_eq!(offer[..3], ["mlkem768x25519-sha256", "sntrup761x25519-sha512", "sntrup761x25519-sha512@openssh.com"]);
        assert_eq!(offer[3..], kex);
        // The post-quantum host key type comes after all of them.
        assert_eq!(client.key[..p.key.len()], p.key[..]);
        assert_eq!(client.key[p.key.len()..], [Algorithm::MlDsa44Ed25519]);
        let c = client_config(Duration::from_secs(15), 3, &[]);
        assert_eq!(c.keepalive_interval, Some(Duration::from_secs(15)));
        assert_eq!(c.keepalive_max, 3);
        assert!(c.inactivity_timeout.is_none());
    }

    #[test]
    fn the_types_of_the_known_host_keys_come_first() {
        let order = |known: &[&str]| -> Vec<String> {
            let known: Vec<String> = known.iter().map(|k| k.to_string()).collect();
            let config = client_config(Duration::from_secs(15), 3, &known);
            config.preferred.key.iter().map(|k| k.as_str().to_string()).collect()
        };
        let all = order(&[]);
        assert_eq!(order(&["ssh-dss"]), all);
        assert_eq!(order(&["ssh-mldsa44-ed25519"])[..2], ["ssh-mldsa44-ed25519", "ssh-ed25519"]);
        assert_eq!(order(&["ssh-rsa"])[..4], ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa", "ssh-ed25519"]);
        let mut two = order(&["ssh-mldsa44-ed25519", "ecdsa-sha2-nistp384"]);
        assert_eq!(two[..2], ["ecdsa-sha2-nistp384", "ssh-mldsa44-ed25519"]);
        two.sort();
        let mut sorted = all;
        sorted.sort();
        assert_eq!(two, sorted, "nothing is left out");
    }
}
