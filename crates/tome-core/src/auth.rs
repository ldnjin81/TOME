//! 인증 메타데이터와 로그인. 토큰은 Lore 내부에만 두고 UI에는 허용된 이벤트만 보낸다.
use crate::{CallResult, call, call_watching, interface};
use lore::interface::{LoreGlobalArgs, LoreString};
use serde::{Deserialize, Serialize};
use serde_json::Value;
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

#[derive(Default)]
struct Cache {
    endpoints: BTreeMap<String, String>,
    selected: BTreeMap<String, String>,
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

/// `authUserToken` 이벤트(Lore 0.13)에서 갱신 정보를 읽는다. 토큰 값은 요청하지 않으므로 비어 있다.
fn session_info(list: &CallResult, id: &str) -> Option<(bool, u64, bool)> {
    let flag = |v: &Value| v.as_u64().map(|n| n != 0).or_else(|| v.as_bool()).unwrap_or(false);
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

pub fn remote(path: &str, url: &str) -> Result<String, String> {
    if !url.trim().is_empty() {
        return Ok(url.trim().to_string());
    }
    let globals = LoreGlobalArgs {
        repository_path: LoreString::from_bytes(path.as_bytes()),
        working_directory: LoreString::from_bytes(path.as_bytes()),
        offline: 1,
        ..Default::default()
    };
    let args = lore::repository::LoreRepositoryConfigGetArgs { key: LoreString::from_bytes(b"remote_url") };
    let result = crate::call(interface::lore_repository_config_get_async, &globals, &args);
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

fn endpoint(url: &str, fresh: bool) -> Result<String, String> {
    if !fresh && let Some(value) = cache().lock().unwrap().endpoints.get(url).cloned() {
        return Ok(value);
    }
    let execution = std::sync::Arc::new(lore_revision::interface::ExecutionContext::new_client(
        LoreGlobalArgs::default(),
        lore_revision::relay::EventDispatcher::new(None),
    ));
    let result = lore::runtime().block_on(lore_revision::lore_base::runtime::LORE_CONTEXT.scope(
        execution,
        async {
            // 환경 조회는 인증 전에도 가능하다. connect는 토큰부터 요구한다.
            let (remote, protocol) = lore_transport::parse(url).map_err(|e| e.to_string())?;
            let environment = protocol
                .environment(Default::default(), remote.as_str())
                .await
                .map_err(|e| e.to_string())?;
            let environment = environment.get().await.map_err(|e| e.to_string())?;
            lore_transport::auth::authentication::select(
                lore_transport::auth::AuthMode::Auto,
                &environment,
            )
            // 토큰 저장소는 끝 '/'를 뗀 주소로 기록한다(Rauthy issuer는 '/'로 끝남). 비교·로그아웃도 같은 형태로 맞춘다.
            .map(|selected| {
                selected
                    .map(|s| normalize_endpoint(&s.endpoint.url))
                    .unwrap_or_default()
            })
            .map_err(|e| e.to_string())
        },
    ));
    if let Ok(value) = &result {
        cache()
            .lock()
            .unwrap()
            .endpoints
            .insert(url.to_string(), value.clone());
    }
    result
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

// endpoint가 같은 인증용 항목만 고른다. 리소스 토큰이나 다른 서버의 로그인은 섞지 않는다.
fn select(list: &CallResult, endpoint: &str, selected: &str, time: u64) -> Option<(String, u64)> {
    let mut entries: Vec<_> = list
        .data("authIdentity")
        .filter(|e| {
            e["authUrl"].as_str().map(normalize_endpoint) == Some(normalize_endpoint(endpoint))
                && e["resource"] == ""
        })
        .filter_map(|e| {
            Some((
                e["userId"].as_str()?.to_string(),
                e["expires"].as_u64().unwrap_or(0),
            ))
        })
        .filter(|(id, _)| !id.is_empty())
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
        .iter()
        .find(|(id, _)| id == selected)
        .cloned()
        .or_else(|| {
            entries
                .iter()
                .find(|(_, expiry)| *expiry == 0 || *expiry > time)
                .cloned()
        })
        .or_else(|| entries.into_iter().next())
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
        let url = remote(path, url)?;
        let endpoint = endpoint(&url, true)?;
        state.server_requires_login = Some(!endpoint.is_empty());
        if endpoint.is_empty() {
            state.status = "disabled".into();
            return Ok(());
        }
        let list = identities();
        if !list.ok() {
            return Err(list.error);
        }
        let selected = cache()
            .lock()
            .unwrap()
            .selected
            .get(&endpoint)
            .cloned()
            .unwrap_or_default();
        if let Some((id, expires)) = select(&list, &endpoint, &selected, now()) {
            let globals = LoreGlobalArgs {
                identity: LoreString::from_bytes(id.as_bytes()),
                ..Default::default()
            };
            let info = call(
                interface::lore_auth_local_user_info_async,
                &globals,
                &lore::auth::LoreAuthLocalUserInfoArgs {
                    auth_endpoint: LoreString::from_bytes(endpoint.as_bytes()),
                    user_ids: Default::default(),
                    with_identity_token: 0,
                    with_access_token: 0,
                },
            );
            if !info.ok() {
                return Err(info.error);
            }
            let name = info
                .data("authUserInfo")
                .find(|u| u["id"] == id)
                .and_then(|u| u["name"].as_str())
                .unwrap_or(&id)
                .to_string();
            if let Some((refreshable, refresh_expires, valid)) = session_info(&info, &id) {
                state.refreshable = refreshable;
                state.refresh_expires = refresh_expires;
                state.session_valid = Some(valid);
            }
            state.user = Some(User { id, name });
            state.expires = expires;
            state.status = session_status(expires, state.session_valid, now()).into();
        } else {
            state.status = "required".into();
        }
        Ok::<_, String>(())
    })();
    if let Err(error) = result {
        state.detail = error;
    }
    state
}

/// 인증 서버에서는 설정 이름이나 기존 작업본 신원 대신 로그인 ID를 명시한다.
pub fn identity_for_remote(url: &str, fallback: &str, online: bool) -> String {
    let known = cache().lock().unwrap().endpoints.get(url).cloned();
    let endpoint = known.or_else(|| online.then(|| endpoint(url, false).ok()).flatten());
    let Some(endpoint) = endpoint.filter(|e| !e.is_empty()) else {
        return fallback.to_string();
    };
    let selected = cache()
        .lock()
        .unwrap()
        .selected
        .get(&endpoint)
        .cloned()
        .unwrap_or_default();
    select(&identities(), &endpoint, &selected, now())
        .map(|(id, _)| id)
        .unwrap_or_default()
}
pub fn identity_for_path(path: &str, fallback: &str, online: bool) -> String {
    remote(path, "")
        .map(|url| identity_for_remote(&url, fallback, online))
        .unwrap_or_else(|_| fallback.into())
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
        && let Ok(endpoint) = endpoint(&url, true)
    {
        cache()
            .lock()
            .unwrap()
            .selected
            .insert(endpoint, id.to_string());
    }
    result
}

pub fn logout(path: &str, url: &str) -> Result<(), String> {
    let endpoint = endpoint(&remote(path, url)?, true)?;
    if endpoint.is_empty() {
        return Ok(());
    }
    let state = state(path, url);
    // 빈 ID는 모든 사용자를 삭제하므로 대상 사용자가 없으면 호출하지 않는다.
    let Some(user) = state.user else {
        return if state.status == "error" {
            Err(state.detail)
        } else {
            Ok(())
        };
    };
    let result = call(
        interface::lore_auth_logout_async,
        &LoreGlobalArgs::default(),
        &lore::auth::LoreAuthLogoutArgs {
            auth_url: LoreString::from_bytes(endpoint.as_bytes()),
            resource: LoreString::default(),
            user_id: LoreString::from_bytes(user.id.as_bytes()),
        },
    );
    // Lore 0.12부터 로그아웃은 로컬 토큰을 지운 뒤 제공자에서 refresh token을 폐기한다.
    // 폐기에 실패해도 토큰은 이미 지워졌으므로 선택·연결은 항상 정리하고, 실패는 접두어로 따로 알린다.
    cache().lock().unwrap().selected.remove(&endpoint);
    // 재사용 연결에 남은 인증 정보도 제거해야 로그아웃이 즉시 적용된다.
    lore_revision::interface::drop_connections();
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
    fn selection_filters_endpoint_resource_and_expiry() {
        let list = CallResult {
            status: 0,
            error: String::new(),
            events: vec![
                json!({"tagName":"authIdentity","data":{"authUrl":"other","resource":"","userId":"other","expires":0}}),
                json!({"tagName":"authIdentity","data":{"authUrl":"issuer","resource":"repo","userId":"resource","expires":0}}),
                json!({"tagName":"authIdentity","data":{"authUrl":"issuer","resource":"","userId":"expired","expires":1}}),
                json!({"tagName":"authIdentity","data":{"authUrl":"issuer","resource":"","userId":"current","expires":0}}),
            ],
        };
        assert_eq!(select(&list, "issuer", "", 10), Some(("current".into(), 0)));
        assert_eq!(
            select(&list, "issuer", "expired", 10),
            Some(("expired".into(), 1))
        );
        assert_eq!(select(&list, "missing", "", 10), None);
        // 서버 환경은 issuer 끝 '/'를 그대로 주고, 토큰 저장소는 떼어 기록한다.
        assert_eq!(
            select(&list, "issuer/", "", 10),
            Some(("current".into(), 0))
        );
        assert_eq!(
            normalize_endpoint("oidc+http://h/auth/v1/"),
            "oidc+http://h/auth/v1"
        );
        assert_eq!(
            select(&list, "issuer", "current", 0),
            Some(("current".into(), 0))
        );
    }
}
