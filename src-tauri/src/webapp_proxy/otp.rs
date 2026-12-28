//! Keep the OTP challenge out of the shared loopback WebView cookie jar.
use cookie::Cookie;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub(super) const INIT: &str = "https://b2bapi.max.ru/v1/otp/app/trusted/init";
pub(super) const VERIFY: &str = "https://b2bapi.max.ru/v1/otp/app/trusted/verify";
const APP: &str = "https://b2bapi.max.ru/otp-web-app/index.html";

struct Challenge {
    session: [u8; 32],
    value: String,
    expires: Instant,
}

#[derive(Default)]
pub(super) struct Challenges(VecDeque<Challenge>);

#[derive(serde::Deserialize)]
struct Request<'a> {
    init_data: &'a str,
    fingerprint: &'a str,
    state: Option<&'a str>,
}

impl Request<'_> {
    // Keep only a session identifier in memory, never the signed launch data.
    fn session(&self) -> [u8; 32] {
        Sha256::new()
            .chain_update(self.init_data.as_bytes())
            .chain_update([0])
            .chain_update(self.fingerprint.as_bytes())
            .finalize()
            .into()
    }
}

pub(super) fn is_state(pair: &str) -> bool {
    pair.split_once('=').is_some_and(|(name, _)| name.trim() == "tenant_state")
}

impl Challenges {
    pub(super) fn remember(&mut self, page: &str, target: &str, body: &[u8], header: &str, now: Instant) {
        if page != APP || target != INIT {
            return;
        }
        let Ok(request) = serde_json::from_slice::<Request>(body) else { return };
        let Ok(cookie) = Cookie::parse(header) else { return };
        if cookie.name() != "tenant_state"
            || cookie.path() != Some("/v1/otp/app/trusted")
            || cookie.domain().is_some()
            || cookie.secure() != Some(true)
            || cookie.http_only() != Some(true)
            || cookie.value().is_empty()
        {
            return;
        }
        let session = request.session();
        self.0.retain(|c| c.expires > now && !(c.session == session && c.value == cookie.value()));
        let Some(age) = cookie.max_age().filter(|age| age.is_positive()) else { return };
        if self.0.len() >= 16 {
            self.0.pop_front();
        }
        self.0.push_back(Challenge {
            session,
            value: cookie.value().to_owned(),
            expires: now + Duration::from_secs(age.whole_seconds().min(300) as u64),
        });
    }

    pub(super) fn take(&mut self, page: &str, target: &str, body: &[u8], now: Instant) -> Option<String> {
        if page != APP || target != VERIFY {
            return None;
        }
        let request = serde_json::from_slice::<Request>(body).ok()?;
        let session = request.session();
        let state = request.state?;
        self.0.retain(|c| c.expires > now);
        let index = self.0.iter().position(|c| c.session == session && c.value == state)?;
        Some(format!("tenant_state={}", self.0.remove(index)?.value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: &[u8] = br#"{"init_data":"session","fingerprint":"device","validation_type":"MOBILEID_DI"}"#;
    const FINISH: &[u8] = br#"{"state":"first","init_data":"session","fingerprint":"device","code":"example"}"#;
    const HEADER: &str = "tenant_state=first; Path=/v1/otp/app/trusted; Max-Age=300; HttpOnly; Secure; SameSite=Lax";

    #[test]
    fn verify_without_browser_cookies_uses_only_the_matching_challenge_once() {
        let now = Instant::now();
        let mut jar = Challenges::default();
        jar.remember(APP, INIT, START, HEADER, now);
        jar.remember(APP, INIT, START, &HEADER.replace("first", "second"), now);
        for field in ["state", "init_data", "fingerprint"] {
            let mut other: serde_json::Value = serde_json::from_slice(FINISH).unwrap();
            other[field] = "different".into();
            assert!(jar.take(APP, VERIFY, &serde_json::to_vec(&other).unwrap(), now).is_none());
        }
        assert!(jar.take("https://other.invalid/", VERIFY, FINISH, now).is_none());
        assert!(jar.take(APP, "https://other.invalid/verify", FINISH, now).is_none());
        assert!(jar.take(APP, INIT, FINISH, now).is_none());
        assert_eq!(jar.take(APP, VERIFY, FINISH, now).as_deref(), Some("tenant_state=first"));
        assert!(jar.take(APP, VERIFY, FINISH, now).is_none());
        let second = std::str::from_utf8(FINISH).unwrap().replace("first", "second");
        assert_eq!(
            jar.take(APP, VERIFY, second.as_bytes(), now).as_deref(),
            Some("tenant_state=second")
        );
    }

    #[test]
    fn shorter_lifetime_and_server_revocation_are_respected() {
        let now = Instant::now();
        let mut jar = Challenges::default();
        jar.remember(APP, INIT, START, &HEADER.replace("300", "10"), now);
        assert!(jar.take(APP, VERIFY, FINISH, now + Duration::from_secs(10)).is_none());
        jar.remember(APP, INIT, START, HEADER, now);
        jar.remember(APP, INIT, START, &HEADER.replace("300", "0"), now);
        assert!(jar.take(APP, VERIFY, FINISH, now).is_none());
    }

    #[test]
    fn expired_or_unrelated_cookies_are_never_sent() {
        let now = Instant::now();
        let mut jar = Challenges::default();
        jar.remember(APP, INIT, START, HEADER, now);
        assert!(jar.take(APP, VERIFY, FINISH, now + Duration::from_secs(300)).is_none());
        for header in [
            HEADER.replace("300", "0"),
            HEADER.replace("tenant_state", "unrelated"),
            HEADER.replace("/v1/otp/app/trusted", "/other"),
            format!("{HEADER}; Domain=other.invalid"),
        ] {
            jar.remember(APP, INIT, START, &header, now);
            assert!(jar.take(APP, VERIFY, FINISH, now).is_none());
        }
        jar.remember(APP, "https://other.invalid/init", START, HEADER, now);
        jar.remember("https://other.invalid/", INIT, START, HEADER, now);
        assert!(jar.take(APP, VERIFY, FINISH, now).is_none());
    }
}
