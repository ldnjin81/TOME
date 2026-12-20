//! 인증 메타데이터와 로그인. 토큰은 Lore 내부에만 두고 UI에는 허용된 이벤트만 보낸다.
use crate::{CallResult, call, call_watching, interface};
use lore::interface::{LoreGlobalArgs, LoreString};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const NOT_AUTHENTICATED: i32 = lore::interface::LORE_ERROR_CODE_NOT_AUTHENTICATED as i32;
use std::{
    collections::BTreeMap,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct User {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthState {
    // 연결 실패는 인증 없는 서버와 구분한다.
    pub server_requires_login: Option<bool>,
    pub status: String,
    pub user: Option<User>,
    pub expires: u64,
    /// Lore 0.13: 저장된 refresh token으로 출입증을 갱신할 수 있는지.
    pub refreshable: bool,
    /// Lore 0.13: refresh token이 더 이상 쓸 수 없게 되는 시각(ms). 0은 알 수 없음.
    pub refresh_expires: u64,
    /// Lore 0.13: 출입증이 유효하거나 refresh token으로 갱신할 수 있는 동안 true. None은 Lore가 알려 주지 않음.
    pub session_valid: Option<bool>,
    pub detail: String,
}

/// What TOME learned at login, per server URL: the login ID and the auth endpoint it is stored
/// under. Only Lore's public calls are used, so a server's endpoint is not asked for; it is the
/// endpoint whose stored login the login call added or renewed.
#[derive(Default)]
struct Cache {
    /// server URL -> (login ID, auth endpoint)
    logins: BTreeMap<String, (String, String)>,
}
fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
fn token_status(expires: u64, time: u64) -> &'static str {
    if expires != 0 && expires <= time {
        "expired"
    } else {
        "authenticated"
    }
}

/// 출입증이 만료됐어도 Lore가 세션이 유효하다고 하면(refresh token으로 갱신 가능) 로그인 상태로 본다.
fn session_status(expires: u64, session_valid: Option<bool>, time: u64) -> &'static str {
    match session_valid {
        Some(true) => "authenticated",
        Some(false) => "expired",
        None => token_status(expires, time),
    }
}

fn flag(v: &Value) -> bool {
    v.as_u64().map(|n| n != 0).or_else(|| v.as_bool()).unwrap_or(false)
}

/// `authUserToken` 이벤트(Lore 0.13)에서 갱신 정보를 읽는다. 토큰 값은 요청하지 않으므로 비어 있다.
fn session_info(list: &CallResult, id: &str) -> Option<(bool, u64, bool)> {
    list.data("authUserToken").find(|t| t["id"] == id).map(|t| {
        (
            flag(&t["refreshable"]),
            t["refreshExpires"].as_u64().unwrap_or(0),
            flag(&t["sessionValid"]),
        )
    })
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn repository_globals(path: &str) -> LoreGlobalArgs {
    LoreGlobalArgs {
        repository_path: LoreString::from_bytes(path.as_bytes()),
        working_directory: LoreString::from_bytes(path.as_bytes()),
        offline: 1,
        ..Default::default()
    }
}

pub fn remote(path: &str, url: &str) -> Result<String, String> {
    if !url.trim().is_empty() {
        return Ok(url.trim().to_string());
    }
    let args = lore::repository::LoreRepositoryConfigGetArgs { key: LoreString::from_bytes(b"remote_url") };
    let result = call(interface::lore_repository_config_get_async, &repository_globals(path), &args);
    if !result.ok() {
        return Err("Repository not found".to_string());
    }
    result
        .data("repositoryConfigGet")
        .filter_map(|d| d["value"].as_str())
        .find(|u| !u.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "No remote configured".to_string())
}

fn normalize_endpoint(url: &str) -> String {
    url.trim_end_matches('/').to_string()
}

fn identities() -> CallResult {
    call(
        interface::lore_auth_list_async,
        &LoreGlobalArgs::default(),
        &lore::auth::LoreAuthListArgs { with_token: 0 },
    )
}

/// Stored logins (not resource tokens) as (endpoint, user ID, expires).
fn logins(list: &CallResult) -> Vec<(String, String, u64)> {
    let mut entries: Vec<_> = list
        .data("authIdentity")
        .filter(|e| e["resource"] == "")
        .filter_map(|e| {
            Some((normalize_endpoint(e["authUrl"].as_str()?), e["userId"].as_str()?.to_string(), e["expires"].as_u64().unwrap_or(0)))
        })
        .filter(|(_, id, _)| !id.is_empty())
        .collect();
    entries.sort();
    entries.dedup();
    entries
}

/// The endpoint and user a login call added or renewed: an entry that is new, or whose expiry
/// changed, in the stored logins after the call.
fn changed_login(before: &[(String, String, u64)], after: &[(String, String, u64)], id: &str) -> Option<(String, String)> {
    after
        .iter()
        .filter(|(_, user, _)| user == id)
        .find(|entry| !before.contains(entry))
        .or_else(|| after.iter().find(|(_, user, _)| user == id))
        .map(|(endpoint, user, _)| (endpoint.clone(), user.clone()))
}

/// The login for a server URL without a working copy: what this process logged in with, else
/// the only stored login when there is exactly one (Lore keeps logins per auth endpoint, and
/// a server URL is not its endpoint).
fn login_for_url(url: &str) -> Option<(String, String)> {
    if let Some(found) = cache().lock().unwrap().logins.get(url).cloned() {
        return Some(found);
    }
    let all = logins(&identities());
    let mut endpoints: Vec<_> = all.iter().map(|(e, id, _)| (e.clone(), id.clone())).collect();
    endpoints.dedup_by(|a, b| a.0 == b.0);
    (endpoints.len() == 1).then(|| (endpoints[0].1.clone(), endpoints[0].0.clone()))
}

/// What Lore says about the login for the working copy at `path`, resolving the auth endpoint
/// from the repository itself: `None` when the server has no authentication.
fn local_user(path: &str) -> Result<Option<CallResult>, String> {
    let info = local_user_info(repository_globals(path));
    if info.ok() {
        Ok(Some(info))
    } else if no_authentication(&info) {
        Ok(None)
    } else if info.status == NOT_AUTHENTICATED || info.error.contains("Not authenticated") {
        // Lore 0.15 answers a logged-out working copy with NotAuthenticated instead of an empty
        // listing: the server wants a login and there is none. Lore 0.16 answers the same offline
        // when the server has no authentication at all, so ask the server once to tell them apart.
        if !server_requires_login(path) {
            return Ok(None);
        }
        Ok(Some(CallResult { events: Vec::new(), status: 0, error: String::new() }))
    } else {
        Err(info.error)
    }
}

fn local_user_info(globals: LoreGlobalArgs) -> CallResult {
    call(
        interface::lore_auth_local_user_info_async,
        &globals,
        &lore::auth::LoreAuthLocalUserInfoArgs {
            auth_endpoint: LoreString::default(),
            user_ids: Default::default(),
            with_identity_token: 0,
            with_access_token: 0,
            with_claims: 0,
        },
    )
}

fn no_authentication(info: &CallResult) -> bool {
    info.error.contains("No authentication configured")
}

/// Whether the server of the working copy at `path` wants a login, asked online once per working
/// copy and remembered (a server does not drop or add authentication while TOME runs). When the
/// server cannot be reached the answer is "yes" and is asked again next time.
fn server_requires_login(path: &str) -> bool {
    static KNOWN: OnceLock<Mutex<BTreeMap<String, bool>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    if let Some(&requires) = known.lock().unwrap().get(path) {
        return requires;
    }
    let online = local_user_info(LoreGlobalArgs { offline: 0, ..repository_globals(path) });
    let requires = if no_authentication(&online) {
        false
    } else if online.ok() || online.status == NOT_AUTHENTICATED || online.error.contains("Not authenticated") {
        true
    } else {
        return true;
    };
    known.lock().unwrap().insert(path.to_string(), requires);
    requires
}

pub fn state(path: &str, url: &str) -> AuthState {
    let mut state = AuthState {
        server_requires_login: None,
        status: "error".into(),
        user: None,
        expires: 0,
        refreshable: false,
        refresh_expires: 0,
        session_valid: None,
        detail: String::new(),
    };
    let result = (|| {
        if !path.trim().is_empty() && url.trim().is_empty() {
            let Some(info) = local_user(path)? else {
                state.server_requires_login = Some(false);
                state.status = "disabled".into();
                return Ok(());
            };
            state.server_requires_login = Some(true);
            let Some(token) = info.data("authUserToken").next() else {
                state.status = "required".into();
                return Ok(());
            };
            let id = token["id"].as_str().unwrap_or("").to_string();
            let name = info.data("authUserInfo").find(|u| u["id"] == id.as_str()).and_then(|u| u["name"].as_str()).filter(|n| !n.is_empty()).unwrap_or(&id).to_string();
            if let Some((refreshable, refresh_expires, valid)) = session_info(&info, &id) {
                state.refreshable = refreshable;
                state.refresh_expires = refresh_expires;
                state.session_valid = Some(valid);
            }
            state.expires = token["expires"].as_u64().unwrap_or(0);
            state.status = session_status(state.expires, state.session_valid, now()).into();
            state.user = Some(User { id, name });
            return Ok(());
        }
        // A server URL alone: ask the server for its repositories with the login TOME knows.
        let url = remote(path, url)?;
        let login = login_for_url(&url);
        let identity = login.as_ref().map(|(id, _)| id.clone()).unwrap_or_default();
        let globals = LoreGlobalArgs { identity: LoreString::from_bytes(identity.as_bytes()), ..Default::default() };
        let list = call(interface::lore_repository_list_async, &globals, &lore::repository::LoreRepositoryListArgs { url: LoreString::from_bytes(url.as_bytes()) });
        if list.ok() {
            match login {
                Some((id, endpoint)) => {
                    state.server_requires_login = Some(true);
                    let expires = logins(&identities()).into_iter().find(|(e, user, _)| *e == endpoint && *user == id).map(|(_, _, x)| x).unwrap_or(0);
                    state.expires = expires;
                    state.status = token_status(expires, now()).into();
                    state.user = Some(User { name: id.clone(), id });
                }
                None => {
                    state.server_requires_login = Some(false);
                    state.status = "disabled".into();
                }
            }
        } else if list.error.contains("Not authenticated") || list.error.contains("expired") {
            state.server_requires_login = Some(true);
            state.status = "required".into();
        } else {
            return Err(list.error);
        }
        Ok::<_, String>(())
    })();
    if let Err(error) = result {
        state.detail = error;
    }
    state
}

/// 인증 서버에서는 설정 이름이나 기존 작업본 신원 대신 로그인 ID를 명시한다.
pub fn identity_for_remote(url: &str, fallback: &str, _online: bool) -> String {
    login_for_url(url).map(|(id, _)| id).unwrap_or_else(|| fallback.to_string())
}
pub fn identity_for_path(path: &str, fallback: &str, _online: bool) -> String {
    match local_user(path) {
        Ok(Some(info)) => info.data("authUserToken").next().and_then(|t| t["id"].as_str()).map(str::to_string).unwrap_or_default(),
        Ok(None) => fallback.to_string(),
        // Not a working copy yet (clone, create): the server URL decides.
        Err(_) => remote(path, "").map(|url| identity_for_remote(&url, fallback, true)).unwrap_or_else(|_| fallback.into()),
    }
}

pub fn login(path: &str, url: &str, watch: &mut dyn FnMut(&Value)) -> CallResult {
    let url = match remote(path, url) {
        Ok(url) => url,
        Err(error) => {
            return CallResult {
                events: vec![],
                status: -1,
                error,
            };
        }
    };
    let before = logins(&identities());
    let result = call_watching(
        interface::lore_auth_login_interactive_async,
        &LoreGlobalArgs::default(),
        &lore::auth::LoreAuthLoginInteractiveArgs {
            remote_url: LoreString::from_bytes(url.as_bytes()),
            no_browser: 1,
            // Lore 0.13: 세션이 아직 유효하면 브라우저 승인 없이 저장된 로그인을 돌려준다.
            reuse_session: 1,
        },
        &mut |event| {
            if matches!(
                event["tagName"].as_str(),
                Some("authUrl" | "authPending" | "authUserInfo")
            ) {
                watch(event);
            }
        },
    );
    if result.ok()
        && let Some(id) = result
            .data("authUserInfo")
            .next()
            .and_then(|u| u["id"].as_str())
        && let Some((endpoint, id)) = changed_login(&before, &logins(&identities()), id)
    {
        cache().lock().unwrap().logins.insert(url, (id, endpoint));
    }
    result
}

pub fn logout(path: &str, url: &str) -> Result<(), String> {
    let url = remote(path, url)?;
    // 빈 ID는 모든 사용자를 삭제하므로 대상 사용자가 없으면 호출하지 않는다.
    let (id, endpoint) = match login_for_url(&url) {
        Some(found) => found,
        None if !path.trim().is_empty() => match local_user(path)? {
            Some(info) => match info.data("authUserToken").next().and_then(|t| t["id"].as_str()) {
                // The endpoint resolves from the repository when it is left empty.
                Some(id) => (id.to_string(), String::new()),
                None => return Ok(()),
            },
            None => return Ok(()),
        },
        None => return Ok(()),
    };
    let globals = if endpoint.is_empty() { repository_globals(path) } else { LoreGlobalArgs::default() };
    let result = call(
        interface::lore_auth_logout_async,
        &globals,
        &lore::auth::LoreAuthLogoutArgs {
            auth_url: LoreString::from_bytes(endpoint.as_bytes()),
            resource: LoreString::default(),
            user_id: LoreString::from_bytes(id.as_bytes()),
        },
    );
    // Lore 0.12부터 로그아웃은 로컬 토큰을 지운 뒤 제공자에서 refresh token을 폐기한다.
    // 폐기에 실패해도 토큰은 이미 지워졌으므로 선택은 항상 정리하고, 실패는 접두어로 따로 알린다.
    cache().lock().unwrap().logins.remove(&url);
    // Lore keeps reused connections authenticated, and its C interface cannot drop them (0.14),
    // so a logout applies fully only to a new process: the app restarts after it.
    if result.ok() {
        Ok(())
    } else {
        Err(format!("{REVOKE_FAILED}{}", result.error))
    }
}

/// 로그아웃 오류 중 "로컬 로그인은 지웠지만 제공자 폐기는 실패" 를 UI가 구분하는 접두어.
pub const REVOKE_FAILED: &str = "revoke-failed: ";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn zero_expiry_is_unknown_and_deadline_is_expired() {
        assert_eq!(token_status(0, 100), "authenticated");
        assert_eq!(token_status(101, 100), "authenticated");
        assert_eq!(token_status(100, 100), "expired");
        assert_eq!(token_status(99, 100), "expired");
    }
    #[test]
    fn session_validity_overrides_token_expiry() {
        assert_eq!(session_status(99, Some(true), 100), "authenticated");
        assert_eq!(session_status(0, Some(false), 100), "expired");
        assert_eq!(session_status(99, None, 100), "expired");
        assert_eq!(session_status(0, None, 100), "authenticated");
    }
    #[test]
    fn session_info_reads_the_matching_token_event() {
        let list = CallResult {
            status: 0,
            error: String::new(),
            events: vec![
                json!({"tagName":"authUserToken","data":{"id":"other","refreshable":1,"refreshExpires":5,"sessionValid":1}}),
                json!({"tagName":"authUserToken","data":{"id":"me","refreshable":1,"refreshExpires":7,"sessionValid":0}}),
            ],
        };
        assert_eq!(session_info(&list, "me"), Some((true, 7, false)));
        assert_eq!(session_info(&list, "missing"), None);
    }
    #[test]
    fn logins_skip_resource_tokens_and_normalize_endpoints() {
        let list = CallResult {
            status: 0,
            error: String::new(),
            events: vec![
                json!({"tagName":"authIdentity","data":{"authUrl":"issuer/","resource":"","userId":"me","expires":5}}),
                json!({"tagName":"authIdentity","data":{"authUrl":"issuer","resource":"urc-1","userId":"me","expires":0}}),
                json!({"tagName":"authIdentity","data":{"authUrl":"other","resource":"","userId":"","expires":0}}),
            ],
        };
        assert_eq!(logins(&list), vec![("issuer".to_string(), "me".to_string(), 5)]);
    }
    #[test]
    fn the_changed_login_is_the_new_or_renewed_entry() {
        let e = |endpoint: &str, id: &str, x: u64| (endpoint.to_string(), id.to_string(), x);
        let before = vec![e("a", "me", 1), e("b", "me", 1)];
        let after = vec![e("a", "me", 1), e("b", "me", 9)];
        assert_eq!(changed_login(&before, &after, "me"), Some(("b".into(), "me".into())));
        assert_eq!(changed_login(&before, &before, "me"), Some(("a".into(), "me".into())));
        assert_eq!(changed_login(&before, &after, "other"), None);
    }
}
