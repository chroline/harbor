//! Pull request snapshots for each chat.
//!
//! GitHub is read through the `gh` CLI already on the machine. Harbor stores no
//! GitHub token. A Linear personal API key is a local `credentials` record,
//! never a field of the settings object bootstrap sends to the window.
//! Snapshots stay in memory and are not written onto `SessionRecord`.

use crate::{db::Database, types::SessionRecord, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify};
use ts_rs::TS;

pub const REFRESH_EVERY: Duration = Duration::from_secs(45);
const GH: &str = "gh";
const CREDENTIALS: &str = "credentials";
const LINEAR_ID: &str = "linear";
const LINEAR_ENDPOINT: &str = "https://api.linear.app/graphql";
const PR_FIELDS: &str = "number,title,url,state,isDraft,statusCheckRollup,reviews,comments";
const LINEAR_ISSUES_QUERY: &str = r#"
query IssuesForPullRequest($url: String!) {
  issues(filter: { attachments: { url: { eq: $url } } }) {
    nodes { identifier title url state { name } }
  }
}
"#;
const INSTALL_GH: &str = "Install the GitHub CLI (gh), then run gh auth login.";
const AUTH_GH: &str = "Run gh auth login.";

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct GithubAccount {
    pub connected: bool,
    pub login: Option<String>,
    // Install or `gh auth login` step when GitHub is not signed in.
    pub hint: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct LinearAccount {
    pub connected: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub enum PullRequestMark {
    Open,
    Draft,
    Merged,
    Closed,
    Failing,
    ChecksRunning,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub enum CheckRollup {
    None,
    Pending,
    Passing,
    Failing,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub enum CheckState {
    Pending,
    Passing,
    Failing,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub enum CommentKind {
    Review,
    Issue,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct PullRequestCheck {
    pub name: String,
    pub state: CheckState,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct PullRequestComment {
    pub author: String,
    pub body: String,
    pub kind: CommentKind,
    // Review decision such as APPROVED, when this comment is a review.
    pub state: Option<String>,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct LinearIssueLink {
    pub identifier: String,
    pub title: String,
    pub state: String,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct PullRequestDetails {
    #[ts(type = "number")]
    pub number: u64,
    pub title: String,
    pub url: String,
    pub mark: PullRequestMark,
    pub merged: bool,
    pub checks_failing: bool,
    // Off while checks are failing, or the pull request is merged or closed.
    pub can_merge: bool,
    pub rollup: CheckRollup,
    pub checks: Vec<PullRequestCheck>,
    pub comments: Vec<PullRequestComment>,
}

// Memory-only view of one chat's pull request. Emitted as `pull-request-changed`.
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct PullRequestSnapshot {
    pub session_id: String,
    pub repository: Option<String>,
    pub branch: Option<String>,
    pub pull_request: Option<PullRequestDetails>,
    pub linear_issues: Vec<LinearIssueLink>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinearCredential {
    api_key: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CheckoutKey {
    repository: String,
    branch: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LookupGroup {
    repository: String,
    branch: String,
    cwd: String,
    session_ids: Vec<String>,
}

impl LookupGroup {
    fn cache_key(&self) -> String {
        format!("{}\n{}", self.repository, self.branch)
    }
}

struct Scan {
    groups: Vec<LookupGroup>,
    skipped: Vec<String>,
}

#[derive(Clone, Debug)]
struct LookupBody {
    pull_request: Option<PullRequestDetails>,
    linear_issues: Vec<LinearIssueLink>,
    error: Option<String>,
}

impl LookupBody {
    fn none() -> Self {
        Self { pull_request: None, linear_issues: Vec::new(), error: None }
    }
    fn failed(error: impl Into<String>) -> Self {
        Self { pull_request: None, linear_issues: Vec::new(), error: Some(error.into()) }
    }
}

struct SharedLookup {
    body: LookupBody,
    generation: u64,
}

#[derive(Default)]
struct FlightState {
    body: Option<LookupBody>,
    generation: u64,
    running: Option<Arc<Notify>>,
}

struct Flight {
    state: Mutex<FlightState>,
}

impl Default for Flight {
    fn default() -> Self {
        Self { state: Mutex::new(FlightState::default()) }
    }
}

/// One in-flight `gh` lookup per repository and branch.
#[derive(Default)]
pub struct Cache {
    flights: Mutex<HashMap<String, Arc<Flight>>>,
}

struct ClearRunning {
    flight: Arc<Flight>,
    notify: Arc<Notify>,
    armed: AtomicBool,
}

impl Drop for ClearRunning {
    fn drop(&mut self) {
        if !self.armed.load(Ordering::SeqCst) {
            return;
        }
        let mut guard = self.flight.state.blocking_lock();
        if guard.running.as_ref().is_some_and(|running| Arc::ptr_eq(running, &self.notify)) {
            guard.running = None;
            if guard.body.is_none() {
                guard.body = Some(LookupBody::failed("Pull request lookup stopped"));
                guard.generation = guard.generation.saturating_add(1);
            }
        }
        drop(guard);
        self.notify.notify_waiters();
    }
}

impl Cache {
    async fn flight(&self, key: &str) -> Arc<Flight> {
        let mut flights = self.flights.lock().await;
        flights.entry(key.to_owned()).or_insert_with(|| Arc::new(Flight::default())).clone()
    }

    async fn share<F>(&self, key: String, fetch: F) -> SharedLookup
    where
        F: FnOnce() -> LookupBody + Send + 'static,
    {
        let flight = self.flight(&key).await;
        let mut fetch = Some(fetch);
        loop {
            let mut guard = flight.state.lock().await;
            if let Some(running) = guard.running.clone() {
                let notified = running.notified();
                drop(guard);
                notified.await;
                let guard = flight.state.lock().await;
                if let Some(body) = guard.body.clone() {
                    return SharedLookup { body, generation: guard.generation };
                }
                continue;
            }
            let notify = Arc::new(Notify::new());
            guard.running = Some(notify.clone());
            drop(guard);
            let clear = ClearRunning { flight: flight.clone(), notify: notify.clone(), armed: AtomicBool::new(true) };
            let fetch = fetch.take().expect("lookup runs once");
            let body = tokio::task::spawn_blocking(fetch)
                .await
                .unwrap_or_else(|error| LookupBody::failed(error.to_string()));
            let mut guard = flight.state.lock().await;
            guard.generation = guard.generation.saturating_add(1);
            let generation = guard.generation;
            guard.body = Some(body.clone());
            guard.running = None;
            drop(guard);
            clear.armed.store(false, Ordering::SeqCst);
            notify.notify_waiters();
            return SharedLookup { body, generation };
        }
    }

    async fn is_current(&self, key: &str, generation: u64) -> bool {
        let Some(flight) = self.flights.lock().await.get(key).cloned() else { return false };
        let guard = flight.state.lock().await;
        guard.generation == generation
    }

    async fn latest(&self, key: &str) -> Option<SharedLookup> {
        let flight = self.flights.lock().await.get(key).cloned()?;
        let guard = flight.state.lock().await;
        let body = guard.body.clone()?;
        Some(SharedLookup { body, generation: guard.generation })
    }
}

pub fn start_refresh(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        loop {
            if state.quitting.load(Ordering::SeqCst) {
                break;
            }
            refresh_all(&state).await;
            tokio::time::sleep(REFRESH_EVERY).await;
        }
    });
}

pub async fn refresh_all(state: &Arc<AppState>) {
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    let Ok(scan) = scan(state).await else { return };
    for id in &scan.skipped {
        state.emit_pull_request(&empty_snapshot(id));
    }
    let linear = linear_key(&state.db);
    for group in scan.groups {
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let key = group.cache_key();
        let cwd = group.cwd.clone();
        let linear = linear.clone();
        let shared = state.pull_requests.share(key.clone(), move || fetch_lookup(Path::new(&cwd), linear.as_deref())).await;
        emit_group(state, &group, &shared).await;
    }
}

#[tauri::command]
pub async fn github_account() -> GithubAccount {
    tokio::task::spawn_blocking(read_github_account)
        .await
        .unwrap_or(GithubAccount { connected: false, login: None, hint: Some(INSTALL_GH.into()) })
}

#[tauri::command]
pub fn linear_account(state: tauri::State<'_, Arc<AppState>>) -> LinearAccount {
    LinearAccount { connected: linear_connected(&state.db) }
}

#[tauri::command]
pub fn save_linear_key(state: tauri::State<'_, Arc<AppState>>, key: String) -> Result<(), String> {
    save_linear_credential(&state.db, &key)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move { refresh_all(&state).await });
    Ok(())
}

#[tauri::command]
pub fn disconnect_linear(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    delete_linear_credential(&state.db)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move { refresh_all(&state).await });
    Ok(())
}

#[tauri::command]
pub async fn pull_request_for_session(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<PullRequestSnapshot, String> {
    let state = state.inner().clone();
    let _: SessionRecord = state.db.get("session", &session_id)?;
    let scan = scan(&state).await?;
    if let Some(group) = scan.groups.iter().find(|group| group.session_ids.iter().any(|id| id == &session_id)) {
        let key = group.cache_key();
        let cwd = group.cwd.clone();
        let linear = linear_key(&state.db);
        let shared = state.pull_requests.share(key.clone(), move || fetch_lookup(Path::new(&cwd), linear.as_deref())).await;
        let snapshots = emit_group(&state, group, &shared).await;
        return snapshots.into_iter().find(|snapshot| snapshot.session_id == session_id)
            .ok_or_else(|| "This chat has no GitHub pull request".into());
    }
    let snapshot = empty_snapshot(&session_id);
    state.emit_pull_request(&snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn merge_pull_request(
    state: tauri::State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<PullRequestSnapshot, String> {
    let state = state.inner().clone();
    let session: SessionRecord = state.db.get("session", &session_id)?;
    if session.archived {
        return Err("This conversation is archived".into());
    }
    let scan = scan(&state).await?;
    let group = scan.groups.iter().find(|group| group.session_ids.iter().any(|id| id == &session_id))
        .cloned()
        .ok_or("This chat has no GitHub pull request")?;
    let key = group.cache_key();
    let linear = linear_key(&state.db);
    let cwd = group.cwd.clone();
    let shared = state.pull_requests.share(key.clone(), {
        let cwd = cwd.clone();
        let linear = linear.clone();
        move || fetch_lookup(Path::new(&cwd), linear.as_deref())
    }).await;
    let details = shared.body.pull_request.clone().ok_or_else(|| {
        shared.body.error.clone().unwrap_or_else(|| "This branch has no pull request".into())
    })?;
    if let Some(reason) = merge_refusal(&details) {
        return Err(reason.into());
    }
    let number = details.number;
    tokio::task::spawn_blocking(move || merge_now(Path::new(&cwd), number))
        .await
        .map_err(|error| error.to_string())??;
    let cwd = group.cwd.clone();
    let shared = state.pull_requests.share(key, move || fetch_lookup(Path::new(&cwd), linear.as_deref())).await;
    let snapshots = emit_group(&state, &group, &shared).await;
    snapshots.into_iter().find(|snapshot| snapshot.session_id == session_id)
        .ok_or_else(|| "This chat has no GitHub pull request".into())
}

pub fn linear_connected(db: &Database) -> bool {
    db.get::<LinearCredential>(CREDENTIALS, LINEAR_ID)
        .ok()
        .is_some_and(|credential| valid_linear_key(&credential.api_key))
}

pub fn save_linear_credential(db: &Database, key: &str) -> Result<(), String> {
    let key = key.trim();
    if !valid_linear_key(key) {
        return Err("Enter a Linear API key".into());
    }
    db.put(CREDENTIALS, LINEAR_ID, &LinearCredential { api_key: key.to_owned() })
}

pub fn delete_linear_credential(db: &Database) -> Result<(), String> {
    db.delete(CREDENTIALS, LINEAR_ID)
}

fn linear_key(db: &Database) -> Option<String> {
    let credential = db.get::<LinearCredential>(CREDENTIALS, LINEAR_ID).ok()?;
    valid_linear_key(&credential.api_key).then_some(credential.api_key)
}

fn valid_linear_key(key: &str) -> bool {
    !key.is_empty() && key.chars().all(|c| c.is_ascii_graphic() && c != '"' && c != '\\')
}

/// `gh pr merge <number> --squash`, as separate arguments. Never a shell command.
pub fn merge_invocation(number: u64) -> (&'static str, Vec<String>) {
    (GH, vec!["pr".into(), "merge".into(), number.to_string(), "--squash".into()])
}

fn merge_now(cwd: &Path, number: u64) -> Result<(), String> {
    let (program, args) = merge_invocation(number);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let captured = capture(Some(cwd), program, &refs, Duration::from_secs(60))?;
    if captured.success {
        Ok(())
    } else {
        Err(explain_gh(&captured.stderr))
    }
}

fn merge_refusal(details: &PullRequestDetails) -> Option<&'static str> {
    if details.merged || details.mark == PullRequestMark::Merged {
        return Some("This pull request is already merged");
    }
    if details.checks_failing || details.mark == PullRequestMark::Failing {
        return Some("Checks are failing");
    }
    if details.mark == PullRequestMark::Closed {
        return Some("This pull request is closed");
    }
    None
}

async fn scan(state: &AppState) -> Result<Scan, String> {
    let sessions = state.db.list::<SessionRecord>("session")?;
    tokio::task::spawn_blocking(move || classify(&sessions))
        .await
        .map_err(|error| error.to_string())
}

fn classify(sessions: &[SessionRecord]) -> Scan {
    let mut resolved = Vec::new();
    let mut skipped = Vec::new();
    for session in sessions {
        if session.archived {
            continue;
        }
        match resolve_checkout(&session.cwd) {
            Some(key) => resolved.push((session.id.clone(), session.cwd.clone(), key)),
            None => skipped.push(session.id.clone()),
        }
    }
    Scan { groups: group_checkouts(resolved), skipped }
}

fn group_checkouts(rows: Vec<(String, String, CheckoutKey)>) -> Vec<LookupGroup> {
    let mut groups: Vec<LookupGroup> = Vec::new();
    for (session_id, cwd, key) in rows {
        if let Some(group) = groups.iter_mut().find(|group| group.repository == key.repository && group.branch == key.branch) {
            group.session_ids.push(session_id);
            continue;
        }
        groups.push(LookupGroup {
            repository: key.repository,
            branch: key.branch,
            cwd,
            session_ids: vec![session_id],
        });
    }
    groups
}

fn resolve_checkout(cwd: &str) -> Option<CheckoutKey> {
    let path = Path::new(cwd);
    if !path.is_dir() || !path.ancestors().any(|ancestor| ancestor.join(".git").exists()) {
        return None;
    }
    let head = capture(Some(path), "git", &["rev-parse", "--abbrev-ref", "HEAD"], Duration::from_secs(5)).ok()?;
    if !head.success {
        return None;
    }
    let remotes = capture(Some(path), "git", &["remote", "-v"], Duration::from_secs(5)).ok()?;
    if !remotes.success {
        return None;
    }
    checkout_key(false, &remotes.stdout, &head.stdout)
}

fn checkout_key(archived: bool, remote_verbose: &str, head: &str) -> Option<CheckoutKey> {
    if archived {
        return None;
    }
    let branch = usable_branch(head)?.to_owned();
    let repository = github_repository(remote_verbose)?;
    Some(CheckoutKey { repository, branch })
}

fn usable_branch(name: &str) -> Option<&str> {
    let name = name.trim();
    if name.is_empty() || name == "HEAD" { None } else { Some(name) }
}

fn github_repository(remote_verbose: &str) -> Option<String> {
    let mut origin = None;
    let mut first = None;
    for line in remote_verbose.lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(url) = parts.next() else { continue };
        let Some(repo) = github_repo_from_url(url) else { continue };
        if first.is_none() {
            first = Some(repo.clone());
        }
        if name == "origin" && origin.is_none() {
            origin = Some(repo);
        }
    }
    origin.or(first)
}

fn github_repo_from_url(url: &str) -> Option<String> {
    let url = url.trim();
    let path = if let Some(rest) = url.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = url.strip_prefix("ssh://git@github.com/") {
        rest
    } else if let Some(rest) = url.strip_prefix("git://github.com/") {
        rest
    } else {
        http_github_path(url)?
    };
    let path = path.split(['?', '#']).next().unwrap_or(path).trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    let owner = parts.next()?;
    let repo = parts.next()?;
    if parts.next().is_some() || !is_github_name(owner) || !is_github_name(repo) {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

fn http_github_path(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let host = host.split('@').next_back().unwrap_or(host);
    let host = host.split(':').next().unwrap_or(host);
    if host.eq_ignore_ascii_case("github.com") || host.eq_ignore_ascii_case("www.github.com") {
        Some(path)
    } else {
        None
    }
}

fn is_github_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn fetch_lookup(cwd: &Path, linear_key: Option<&str>) -> LookupBody {
    let pull_request = match gh_pr_view(cwd) {
        Ok(pull_request) => pull_request,
        Err(error) => return LookupBody::failed(error),
    };
    let Some(pull_request) = pull_request else {
        return LookupBody::none();
    };
    let Some(key) = linear_key else {
        return LookupBody { pull_request: Some(pull_request), linear_issues: Vec::new(), error: None };
    };
    match query_linear(key, &pull_request.url) {
        Ok(linear_issues) => LookupBody { pull_request: Some(pull_request), linear_issues, error: None },
        Err(error) => LookupBody { pull_request: Some(pull_request), linear_issues: Vec::new(), error: Some(error) },
    }
}

fn gh_pr_view(cwd: &Path) -> Result<Option<PullRequestDetails>, String> {
    let captured = capture(Some(cwd), GH, &["pr", "view", "--json", PR_FIELDS], Duration::from_secs(20))?;
    if !captured.success {
        let message = format!("{} {}", captured.stderr, captured.stdout);
        if no_pull_request(&message) {
            return Ok(None);
        }
        return Err(explain_gh(&captured.stderr));
    }
    let value: Value = serde_json::from_str(&captured.stdout).map_err(|_| "Could not read the pull request from gh".to_string())?;
    parse_gh_pull_request(&value).map(Some)
}

fn no_pull_request(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("no pull requests found") || lower.contains("no pull request found")
}

fn read_github_account() -> GithubAccount {
    match capture(None, GH, &["api", "user"], Duration::from_secs(15)) {
        Err(error) => GithubAccount { connected: false, login: None, hint: Some(explain_gh(&error)) },
        Ok(captured) if !captured.success => GithubAccount {
            connected: false,
            login: None,
            hint: Some(explain_gh(&captured.stderr)),
        },
        Ok(captured) => {
            let login = serde_json::from_str::<Value>(&captured.stdout)
                .ok()
                .and_then(|value| value["login"].as_str().filter(|login| !login.is_empty()).map(str::to_owned));
            match login {
                Some(login) => GithubAccount { connected: true, login: Some(login), hint: None },
                None => GithubAccount { connected: false, login: None, hint: Some(AUTH_GH.into()) },
            }
        }
    }
}

fn explain_gh(error: &str) -> String {
    let lower = error.to_lowercase();
    if lower.contains("not installed") || lower.contains("not found") || lower.contains("no such file") {
        INSTALL_GH.into()
    } else if lower.contains("auth") || lower.contains("log in") || lower.contains("login") || lower.contains("token") {
        AUTH_GH.into()
    } else {
        first_line(error)
    }
}

fn query_linear(api_key: &str, pull_request_url: &str) -> Result<Vec<LinearIssueLink>, String> {
    if !valid_linear_key(api_key) {
        return Err("Enter a Linear API key".into());
    }
    let body = serde_json::to_string(&json!({
        "query": LINEAR_ISSUES_QUERY,
        "variables": { "url": pull_request_url }
    })).map_err(|error| error.to_string())?;
    let mut config = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
    let mut payload = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
    restrict_secret(config.path());
    restrict_secret(payload.path());
    writeln!(config, "header = \"Authorization: {api_key}\"").map_err(|error| error.to_string())?;
    writeln!(config, "header = \"Content-Type: application/json\"").map_err(|error| error.to_string())?;
    config.flush().map_err(|error| error.to_string())?;
    payload.write_all(body.as_bytes()).map_err(|error| error.to_string())?;
    payload.flush().map_err(|error| error.to_string())?;
    let config_path = config.path().to_str().ok_or("Linear config path is not valid UTF-8")?.to_owned();
    let payload_arg = format!("@{}", payload.path().to_str().ok_or("Linear request path is not valid UTF-8")?);
    let captured = capture(None, "/usr/bin/curl", &[
        "--silent",
        "--show-error",
        "--max-time", "20",
        "--config", &config_path,
        "--data-binary", &payload_arg,
        LINEAR_ENDPOINT,
    ], Duration::from_secs(25)).map_err(|_| "Linear lookup failed".to_string())?;
    if !captured.success {
        return Err("Linear lookup failed".into());
    }
    let value: Value = serde_json::from_str(&captured.stdout).map_err(|_| "Linear returned an unreadable response".to_string())?;
    if let Some(message) = value["errors"].as_array().and_then(|errors| errors.first()).and_then(|error| error["message"].as_str()) {
        return Err(format!("Linear: {message}"));
    }
    Ok(parse_linear_issues(&value))
}

fn restrict_secret(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
}

fn parse_linear_issues(value: &Value) -> Vec<LinearIssueLink> {
    let Some(nodes) = value["data"]["issues"]["nodes"].as_array().or_else(|| value["issues"]["nodes"].as_array()) else {
        return Vec::new();
    };
    nodes.iter().filter_map(|node| {
        let identifier = node["identifier"].as_str().filter(|text| !text.is_empty())?;
        let title = node["title"].as_str().unwrap_or("").to_owned();
        let state = node["state"]["name"].as_str().or_else(|| node["state"].as_str()).unwrap_or("").to_owned();
        let url = node["url"].as_str().filter(|text| !text.is_empty()).map(str::to_owned);
        Some(LinearIssueLink { identifier: identifier.to_owned(), title, state, url })
    }).collect()
}

pub fn parse_gh_pull_request(value: &Value) -> Result<PullRequestDetails, String> {
    let number = value["number"].as_u64().ok_or("GitHub returned a pull request without a number")?;
    let title = value["title"].as_str().unwrap_or("").to_owned();
    let url = value["url"].as_str().filter(|url| !url.is_empty()).ok_or("GitHub returned a pull request without a link")?.to_owned();
    let state = value["state"].as_str().unwrap_or("OPEN").to_owned();
    let is_draft = value["isDraft"].as_bool().unwrap_or(false);
    let checks = value["statusCheckRollup"].as_array()
        .map(|checks| checks.iter().map(parse_check).collect::<Vec<_>>())
        .unwrap_or_default();
    let rollup = rollup(&checks);
    let merged = state.eq_ignore_ascii_case("MERGED");
    let checks_failing = rollup == CheckRollup::Failing;
    let mark = if merged {
        PullRequestMark::Merged
    } else if is_draft {
        PullRequestMark::Draft
    } else if checks_failing {
        PullRequestMark::Failing
    } else if rollup == CheckRollup::Pending {
        PullRequestMark::ChecksRunning
    } else if state.eq_ignore_ascii_case("CLOSED") {
        PullRequestMark::Closed
    } else {
        PullRequestMark::Open
    };
    let can_merge = !merged && !checks_failing && mark != PullRequestMark::Closed;
    let mut comments = Vec::new();
    if let Some(reviews) = value["reviews"].as_array() {
        for review in reviews {
            let body = review["body"].as_str().unwrap_or("").trim().to_owned();
            let state = review["state"].as_str().filter(|state| !state.is_empty() && *state != "PENDING" && *state != "COMMENTED");
            if body.is_empty() && state.is_none() {
                continue;
            }
            comments.push(PullRequestComment {
                author: author(review),
                body,
                kind: CommentKind::Review,
                state: state.map(str::to_owned),
                url: http_url(review),
            });
        }
    }
    if let Some(issue_comments) = value["comments"].as_array() {
        for comment in issue_comments {
            let body = comment["body"].as_str().unwrap_or("").trim().to_owned();
            if body.is_empty() {
                continue;
            }
            comments.push(PullRequestComment {
                author: author(comment),
                body,
                kind: CommentKind::Issue,
                state: None,
                url: http_url(comment),
            });
        }
    }
    Ok(PullRequestDetails { number, title, url, mark, merged, checks_failing, can_merge, rollup, checks, comments })
}

fn parse_check(value: &Value) -> PullRequestCheck {
    PullRequestCheck {
        name: value["name"].as_str().filter(|name| !name.is_empty())
            .or_else(|| value["context"].as_str().filter(|name| !name.is_empty()))
            .unwrap_or("check")
            .to_owned(),
        state: check_state(value),
        url: value["detailsUrl"].as_str().filter(|url| !url.is_empty())
            .or_else(|| value["targetUrl"].as_str().filter(|url| !url.is_empty()))
            .map(str::to_owned),
    }
}

fn check_state(value: &Value) -> CheckState {
    let conclusion = value["conclusion"].as_str().unwrap_or("").trim();
    if !conclusion.is_empty() {
        return match conclusion {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => CheckState::Passing,
            "FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "CANCELLED" | "STARTUP_FAILURE" | "STALE" => CheckState::Failing,
            _ => CheckState::Pending,
        };
    }
    match value["state"].as_str().unwrap_or("").trim() {
        "SUCCESS" | "NEUTRAL" => CheckState::Passing,
        "FAILURE" | "ERROR" => CheckState::Failing,
        _ => CheckState::Pending,
    }
}

fn rollup(checks: &[PullRequestCheck]) -> CheckRollup {
    if checks.is_empty() {
        CheckRollup::None
    } else if checks.iter().any(|check| check.state == CheckState::Failing) {
        CheckRollup::Failing
    } else if checks.iter().any(|check| check.state == CheckState::Pending) {
        CheckRollup::Pending
    } else {
        CheckRollup::Passing
    }
}

fn author(value: &Value) -> String {
    value["author"]["login"].as_str()
        .or_else(|| value["author"]["name"].as_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("unknown")
        .to_owned()
}

fn http_url(value: &Value) -> Option<String> {
    value["url"].as_str().filter(|url| !url.is_empty()).map(str::to_owned)
}

fn empty_snapshot(session_id: &str) -> PullRequestSnapshot {
    PullRequestSnapshot {
        session_id: session_id.into(),
        repository: None,
        branch: None,
        pull_request: None,
        linear_issues: Vec::new(),
        error: None,
    }
}

fn snapshot_for(session_id: &str, repository: &str, branch: &str, body: &LookupBody) -> PullRequestSnapshot {
    PullRequestSnapshot {
        session_id: session_id.into(),
        repository: Some(repository.into()),
        branch: Some(branch.into()),
        pull_request: body.pull_request.clone(),
        linear_issues: body.linear_issues.clone(),
        error: body.error.clone(),
    }
}

async fn emit_group(state: &AppState, group: &LookupGroup, shared: &SharedLookup) -> Vec<PullRequestSnapshot> {
    let body = if state.pull_requests.is_current(&group.cache_key(), shared.generation).await {
        shared.body.clone()
    } else {
        state.pull_requests.latest(&group.cache_key()).await.map(|latest| latest.body).unwrap_or_else(|| shared.body.clone())
    };
    let snapshots: Vec<_> = group.session_ids.iter()
        .map(|id| snapshot_for(id, &group.repository, &group.branch, &body))
        .collect();
    for snapshot in &snapshots {
        state.emit_pull_request(snapshot);
    }
    snapshots
}

struct Captured {
    success: bool,
    stdout: String,
    stderr: String,
}

fn capture(cwd: Option<&Path>, program: &str, args: &[&str], timeout: Duration) -> Result<Captured, String> {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            format!("{program} is not installed")
        } else {
            error.to_string()
        }
    })?;
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait().map_err(|error| error.to_string())?.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{program} timed out"));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let output = child.wait_with_output().map_err(|error| error.to_string())?;
    Ok(Captured {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).trim().to_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

fn first_line(text: &str) -> String {
    text.lines().find(|line| !line.trim().is_empty()).unwrap_or("GitHub CLI failed").trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db::Database, types::SessionRecord};
    use serde_json::json;
    use std::process::Command;
    use std::sync::{atomic::AtomicUsize, atomic::Ordering, Arc};
    use std::time::Duration;

    fn parsed(value: Value) -> PullRequestDetails {
        parse_gh_pull_request(&value).unwrap()
    }

    fn check(name: &str, status: &str, conclusion: Option<&str>) -> Value {
        json!({
            "__typename": "CheckRun",
            "name": name,
            "status": status,
            "conclusion": conclusion,
            "detailsUrl": format!("https://github.com/acme/harbor/actions/{name}")
        })
    }

    #[test]
    fn parser_covers_sidebar_states_from_fixture_gh_json() {
        let open = parsed(json!({
            "number": 17,
            "title": "Right sidebar",
            "url": "https://github.com/acme/harbor/pull/17",
            "state": "OPEN",
            "isDraft": false,
            "statusCheckRollup": [check("build", "COMPLETED", Some("SUCCESS"))],
            "reviews": [{
                "author": {"login": "ada"},
                "body": "Ship it.",
                "state": "APPROVED",
                "url": "https://github.com/acme/harbor/pull/17#pullrequestreview-1"
            }],
            "comments": [{
                "author": {"login": "grace"},
                "body": "Looks good.",
                "url": "https://github.com/acme/harbor/pull/17#issuecomment-1"
            }]
        }));
        assert_eq!(open.mark, PullRequestMark::Open);
        assert!(open.can_merge);
        assert!(!open.checks_failing);
        assert_eq!(open.rollup, CheckRollup::Passing);
        assert_eq!(open.comments.len(), 2);
        assert_eq!(open.comments[0].kind, CommentKind::Review);
        assert_eq!(open.comments[1].kind, CommentKind::Issue);

        let draft = parsed(json!({
            "number": 18, "title": "Draft", "url": "https://github.com/acme/harbor/pull/18",
            "state": "OPEN", "isDraft": true, "statusCheckRollup": []
        }));
        assert_eq!(draft.mark, PullRequestMark::Draft);
        assert!(draft.can_merge);

        let merged = parsed(json!({
            "number": 19, "title": "Merged", "url": "https://github.com/acme/harbor/pull/19",
            "state": "MERGED", "isDraft": false,
            "statusCheckRollup": [check("build", "COMPLETED", Some("FAILURE"))]
        }));
        assert_eq!(merged.mark, PullRequestMark::Merged);
        assert!(merged.merged);
        assert!(!merged.can_merge);

        let pending = parsed(json!({
            "number": 20, "title": "Waiting", "url": "https://github.com/acme/harbor/pull/20",
            "state": "OPEN", "isDraft": false,
            "statusCheckRollup": [
                check("lint", "IN_PROGRESS", None),
                {"__typename": "StatusContext", "context": "ci/circleci", "state": "PENDING", "targetUrl": "https://example.test/circle"}
            ]
        }));
        assert_eq!(pending.mark, PullRequestMark::ChecksRunning);
        assert_eq!(pending.rollup, CheckRollup::Pending);
        assert!(pending.can_merge);
        assert!(pending.checks.iter().all(|check| check.state == CheckState::Pending));
        assert_eq!(pending.checks[1].name, "ci/circleci");

        let failed = parsed(json!({
            "number": 21, "title": "Red", "url": "https://github.com/acme/harbor/pull/21",
            "state": "OPEN", "isDraft": false,
            "statusCheckRollup": [
                check("build", "COMPLETED", Some("SUCCESS")),
                check("test", "COMPLETED", Some("FAILURE")),
                {"__typename": "StatusContext", "context": "ci/legacy", "state": "ERROR", "targetUrl": "https://example.test/legacy"}
            ]
        }));
        assert_eq!(failed.mark, PullRequestMark::Failing);
        assert!(failed.checks_failing);
        assert!(!failed.can_merge);
        assert_eq!(failed.rollup, CheckRollup::Failing);
        assert_eq!(failed.checks[1].state, CheckState::Failing);
        assert_eq!(failed.checks[2].state, CheckState::Failing);

        let draft_failing = parsed(json!({
            "number": 22, "title": "Draft red", "url": "https://github.com/acme/harbor/pull/22",
            "state": "OPEN", "isDraft": true,
            "statusCheckRollup": [check("test", "COMPLETED", Some("FAILURE"))]
        }));
        assert_eq!(draft_failing.mark, PullRequestMark::Draft);
        assert!(draft_failing.checks_failing);
        assert!(!draft_failing.can_merge);
    }

    #[test]
    fn linear_issues_parse_from_fixture_json() {
        let issues = parse_linear_issues(&json!({
            "data": {"issues": {"nodes": [{
                "identifier": "HBR-4",
                "title": "Right sidebar",
                "url": "https://linear.app/harbor/issue/HBR-4",
                "state": {"name": "In Progress"}
            }]}}
        }));
        assert_eq!(issues, vec![LinearIssueLink {
            identifier: "HBR-4".into(),
            title: "Right sidebar".into(),
            state: "In Progress".into(),
            url: Some("https://linear.app/harbor/issue/HBR-4".into()),
        }]);
    }

    #[test]
    fn github_remote_and_live_branch_decide_the_lookup() {
        assert_eq!(
            github_repository("origin\tgit@github.com:acme/harbor.git (fetch)\norigin\tgit@github.com:acme/harbor.git (push)\n"),
            Some("acme/harbor".into())
        );
        assert_eq!(
            github_repository("origin\thttps://github.com/acme/harbor.git (fetch)\n"),
            Some("acme/harbor".into())
        );
        assert_eq!(
            github_repository("origin\tgit@gitlab.com:acme/harbor.git (fetch)\nupstream\tssh://git@github.com/other/harbor.git (fetch)\n"),
            Some("other/harbor".into())
        );
        assert!(github_repository("origin\thttps://gitlab.com/acme/harbor.git (fetch)\n").is_none());
        assert!(checkout_key(true, "origin\tgit@github.com:acme/harbor.git (fetch)\n", "sidebar").is_none());
        assert!(checkout_key(false, "origin\tgit@gitlab.com:acme/harbor.git (fetch)\n", "sidebar").is_none());
        assert!(checkout_key(false, "origin\tgit@github.com:acme/harbor.git (fetch)\n", "HEAD\n").is_none());
        let key = checkout_key(false, "upstream\thttps://github.com/other/harbor (fetch)\norigin\tgit@github.com:Acme/Harbor.git (push)\n", "sidebar\n").unwrap();
        assert_eq!(key.repository, "Acme/Harbor");
        assert_eq!(key.branch, "sidebar");
    }

    #[test]
    fn lookups_are_grouped_by_repository_and_branch() {
        let key = |repository: &str, branch: &str| CheckoutKey { repository: repository.into(), branch: branch.into() };
        let groups = group_checkouts(vec![
            ("chat-a".into(), "/work/a".into(), key("acme/harbor", "sidebar")),
            ("chat-b".into(), "/work/b".into(), key("acme/harbor", "sidebar")),
            ("chat-c".into(), "/work/c".into(), key("acme/harbor", "main")),
        ]);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].session_ids, vec!["chat-a", "chat-b"]);
        assert_eq!(groups[0].cwd, "/work/a");
        assert_eq!(groups[0].cache_key(), "acme/harbor\nsidebar");
        assert_eq!(groups[1].session_ids, vec!["chat-c"]);
    }

    #[tokio::test]
    async fn concurrent_lookups_for_one_branch_run_once() {
        let cache = Cache::default();
        let calls = Arc::new(AtomicUsize::new(0));
        let first_calls = calls.clone();
        let second_calls = calls.clone();
        let first = cache.share("acme/harbor\nsidebar".into(), move || {
            first_calls.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(80));
            LookupBody::none()
        });
        let second = cache.share("acme/harbor\nsidebar".into(), move || {
            second_calls.fetch_add(1, Ordering::SeqCst);
            LookupBody::failed("should not run")
        });
        let (first, second) = tokio::join!(first, second);
        assert!(first.body.error.is_none());
        assert!(second.body.error.is_none());
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        cache.share("acme/harbor\nsidebar".into(), {
            let calls = calls.clone();
            move || {
                calls.fetch_add(1, Ordering::SeqCst);
                LookupBody::none()
            }
        }).await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn merge_pull_request_uses_a_direct_argument_list() {
        let (program, args) = merge_invocation(128);
        assert_eq!(program, "gh");
        assert_ne!(program, "sh");
        assert_ne!(program, "bash");
        assert_eq!(args, ["pr", "merge", "128", "--squash"]);
        let mut command = Command::new(program);
        command.args(&args);
        let actual: Vec<String> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(actual, args);
        assert_eq!(command.get_program(), "gh");
        assert!(actual.iter().all(|arg| arg != "-c" && !arg.contains(' ') && !arg.contains(';') && !arg.contains('|')));
    }

    #[test]
    fn linear_key_is_a_credentials_record_and_not_settings() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("harbor.sqlite")).unwrap();
        db.put("settings", "app", &json!({"theme":"dark","notifications":false})).unwrap();
        save_linear_credential(&db, "  lin_api_secret  ").unwrap();
        assert_eq!(db.get::<Value>("settings", "app").unwrap(), json!({"theme":"dark","notifications":false}));
        assert_eq!(db.get::<Value>(CREDENTIALS, LINEAR_ID).unwrap()["apiKey"], "lin_api_secret");
        assert!(linear_connected(&db));
        let account = serde_json::to_value(LinearAccount { connected: linear_connected(&db) }).unwrap();
        assert_eq!(account, json!({"connected": true}));
        assert!(account.get("apiKey").is_none());
        assert!(save_linear_credential(&db, "   ").is_err());
        assert_eq!(db.get::<Value>(CREDENTIALS, LINEAR_ID).unwrap()["apiKey"], "lin_api_secret");
        delete_linear_credential(&db).unwrap();
        assert!(!linear_connected(&db));
        assert!(db.get::<Value>(CREDENTIALS, LINEAR_ID).is_err());
        assert!(db.list::<SessionRecord>("session").unwrap().is_empty());
    }

    #[test]
    fn refresh_runs_about_every_45_seconds() {
        assert_eq!(REFRESH_EVERY, Duration::from_secs(45));
    }
}
