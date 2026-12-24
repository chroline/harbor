//! ACP v1 JSON-RPC transport. Unknown extension payloads are retained verbatim.
use crate::types::ProviderDefinition;
use crate::adapters::{self, Capability};
use crate::adapters::contract::{PlanProtocol, PermissionResponse, ProjectSetup, RuntimeContract};
use crate::adapters::SupportedProviderId;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex},
};
type Reply = Result<Value, String>;
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;
#[derive(Clone, Copy, PartialEq, Eq)]
enum ClientPolicy {
    Interactive,
    Background,
    TextOnly,
}
struct ToolTerminal {
    command: String,
    cwd: String,
    started_at: u64,
    session_id: String,
    stopped: AtomicBool,
    child: Mutex<Child>,
    output: Arc<Mutex<Vec<u8>>>,
    truncated: Arc<AtomicBool>,
    status: Arc<Mutex<Option<i32>>>,
}
impl ToolTerminal {
    async fn snapshot(&self, id: &str) -> Value {
        let output = self.output.lock().await;
        let tail = &output[output.len().saturating_sub(32768)..];
        json!({"id":id,"command":self.command,"cwd":self.cwd,"startedAt":self.started_at,
            "wireSessionId":self.session_id,"output":String::from_utf8_lossy(tail),
            "truncated":self.truncated.load(Ordering::SeqCst) || tail.len() < output.len(),
            "exitCode":*self.status.lock().await,"stopped":self.stopped.load(Ordering::SeqCst)})
    }

    async fn publish_output(&self, sink: &Sink, id: &str) -> Value {
        // Serialize snapshots with readers so a late event cannot replace newer output.
        let output = self.output.lock().await;
        let status = *self.status.lock().await;
        let mut result = json!({"output":String::from_utf8_lossy(&output),"truncated":self.truncated.load(Ordering::SeqCst)});
        if let Some(code) = status {
            result["exitStatus"] = json!({"exitCode":code});
        }
        let mut event = result.clone();
        event["terminalId"] = json!(id);
        sink("tool_terminal", event);
        result
    }
}
pub(crate) fn configure_project_command(
    command: &mut Command,
    args: &[String],
    setup: ProjectSetup,
    server: &Value,
    lead: bool,
) -> Result<Option<tempfile::TempDir>, String> {
    match setup {
        ProjectSetup::Environment(environment) => {
            let (key, value) = environment(Some(server.clone()))?;
            command.args(args).env(key, value);
            Ok(None)
        }
        ProjectSetup::Command(configure) => {
            let rules = configure(command, lead)?;
            command.args(args);
            Ok(rules)
        }
        ProjectSetup::Session { lead_command, .. } => {
            command.args(args);
            if lead {
                return lead_command.map(|configure| configure(command)).transpose();
            }
            Ok(None)
        }
    }
}

pub struct Rpc {
    input: Mutex<ChildStdin>,
    child: Mutex<Child>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    pub inbound: Mutex<HashMap<String, Value>>,
    project_questions: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    tools: Mutex<HashMap<String, Arc<ToolTerminal>>>,
    completed_tools: Mutex<Vec<(String, Arc<ToolTerminal>)>>,
    attachment_reads: Mutex<HashSet<PathBuf>>,
    next: AtomicU64,
    pub alive: AtomicBool,
    pub busy: AtomicBool,
    pub configuration_lock: Mutex<()>,
    pub turn_generation: AtomicU64,
    cwd: PathBuf,
    sink: Sink,
    discovery: bool,
    provider_id: SupportedProviderId,
    pub(crate) runtime: RuntimeContract,
    async_question_bridge: AtomicBool,
    project: bool,
    _project_rules: Option<tempfile::TempDir>,
    answered_async_questions: Mutex<HashSet<String>>,
    pub plan_protocol: Capability<&'static dyn PlanProtocol>,
    session_ids: Mutex<HashSet<String>>,
    current_modes: Mutex<HashMap<String,String>>,
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn resolve_executable(command: &str) -> Option<PathBuf> {
    if command.contains('/') {
        let p = PathBuf::from(command);
        return executable(&p).then_some(p);
    }
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|p| p.join(command))
        .find(|p| executable(p))
}
fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}
pub fn workspace_path(root: &Path, path: &str, write: bool) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("ACP file paths must be absolute".into());
    }
    let root = root.canonicalize().map_err(err)?;
    let canonical = if p.exists() {
        p.canonicalize().map_err(err)?
    } else if write {
        p.parent()
            .ok_or("Missing parent")?
            .canonicalize()
            .map_err(err)?
            .join(p.file_name().ok_or("Missing filename")?)
    } else {
        return Err("File does not exist".into());
    };
    if !canonical.starts_with(&root) {
        return Err("Path is outside this session's workspace".into());
    }
    Ok(canonical)
}
impl Rpc {
    pub async fn grant_attachment_reads(&self, paths: &[PathBuf]) {
        let mut allowed = self.attachment_reads.lock().await;
        for path in paths {
            if let Ok(path) = path.canonicalize() { allowed.insert(path); }
        }
    }
    pub async fn start(
        provider: &ProviderDefinition,
        cwd: &str,
        sink: Sink,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_policy(provider, cwd, sink, ClientPolicy::Interactive, None).await
    }
    pub async fn start_project_server(provider:&ProviderDefinition,cwd:&str,sink:Sink,server:&Value,lead:bool)->Result<Arc<Self>,String> {
        Self::start_with_policy(provider,cwd,sink,ClientPolicy::Interactive,Some((server, lead))).await
    }
    pub async fn start_discovery(
        provider: &ProviderDefinition,
        cwd: &str,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_policy(provider, cwd, Arc::new(|_, _| {}), ClientPolicy::Background, None).await
    }
    pub async fn start_catalog_discovery(
        provider: &ProviderDefinition,
        cwd: &str,
        sink: Sink,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_policy(provider, cwd, sink, ClientPolicy::Background, None).await
    }
    pub async fn start_title_generation(
        provider: &ProviderDefinition,
        cwd: &str,
        sink: Sink,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_policy(provider, cwd, sink, ClientPolicy::Background, None).await
    }
    pub async fn start_text_generation(
        provider: &ProviderDefinition,
        cwd: &str,
        sink: Sink,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_policy(provider, cwd, sink, ClientPolicy::TextOnly, None).await
    }
    async fn start_with_policy(
        provider: &ProviderDefinition,
        cwd: &str,
        sink: Sink,
        policy: ClientPolicy,
        project: Option<(&Value, bool)>,
    ) -> Result<Arc<Self>, String> {
        let adapter = adapters::resolve(&provider.id)?;
        let exe = resolve_executable(&provider.command).ok_or_else(|| {
            format!(
                "{} is not installed or executable. {}",
                provider.command, provider.install_hint
            )
        })?;
        let mut cmd = Command::new(&exe);
        let provider_id = adapter.descriptor().id;
        let project_rules = if let Some((server, lead)) = project {
            configure_project_command(&mut cmd, &provider.args, adapter.project_orchestration().setup, server, lead)?
        } else {
            if policy == ClientPolicy::TextOnly {
                adapter.configure_text_generation(&mut cmd, &provider.args)?;
            } else {
                cmd.args(&provider.args);
            }
            None
        };
        cmd.current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        let runtime = adapter.runtime();
        let mut child = cmd.spawn().map_err(err)?;
        let input = child.stdin.take().ok_or("Missing stdin")?;
        let stdout = child.stdout.take().ok_or("Missing stdout")?;
        let stderr = child.stderr.take().ok_or("Missing stderr")?;
        let plan_protocol = match adapter.plan_protocol() {
            Capability::Supported(protocol) => {
                let version=adapters::version(&provider.command,adapter.version_args()).await;
                if protocol.enabled(version.as_deref(),&provider.args) {Capability::Supported(protocol)}
                else {Capability::Unsupported{reason:"The configured version/arguments do not enable this native plan extension".into()}}
            },
            unsupported=>unsupported,
        };
        let rpc = Arc::new(Self {
            discovery: policy != ClientPolicy::Interactive,
            provider_id,
            runtime,
            async_question_bridge: AtomicBool::new(false),
            project: project.is_some(),
            _project_rules: project_rules,
            answered_async_questions: Mutex::new(HashSet::new()),
            plan_protocol,
            session_ids: Mutex::new(HashSet::new()),
            current_modes: Mutex::new(HashMap::new()),
            input: Mutex::new(input),
            child: Mutex::new(child),
            pending: Mutex::new(HashMap::new()),
            inbound: Mutex::new(HashMap::new()),
            project_questions: Mutex::new(HashMap::new()),
            tools: Mutex::new(HashMap::new()),
            completed_tools: Mutex::new(Vec::new()),
            attachment_reads: Mutex::new(HashSet::new()),
            next: AtomicU64::new(1),
            alive: AtomicBool::new(true),
            busy: AtomicBool::new(false),
            configuration_lock: Mutex::new(()),
            turn_generation: AtomicU64::new(0),
            cwd: PathBuf::from(cwd),
            sink,
        });
        let reader_rpc = rpc.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut buf = Vec::new();
                let n = (&mut reader)
                    .take(16 * 1024 * 1024)
                    .read_until(b'\n', &mut buf)
                    .await;
                match n {
                    Ok(0) => break,
                    Ok(_) => {
                        if buf.last() != Some(&b'\n') {
                            (reader_rpc.sink)(
                                "diagnostic",
                                json!({"message":"ACP frame exceeded 16 MiB or was truncated"}),
                            );
                            break;
                        }
                        match serde_json::from_slice::<Value>(&buf) {
                            Ok(msg) => reader_rpc.receive(msg).await,
                            Err(e) => (reader_rpc.sink)(
                                "diagnostic",
                                json!({"message":format!("Invalid ACP JSON: {e}")}),
                            ),
                        }
                    }
                    Err(e) => {
                        (reader_rpc.sink)("diagnostic", json!({"message":e.to_string()}));
                        break;
                    }
                }
            }
            reader_rpc.disconnected("Agent connection closed").await;
            reader_rpc.stop().await;
        });
        let log_rpc = rpc.clone();
        tokio::spawn(async move {
            let mut r = stderr;
            let mut b = [0; 4096];
            while let Ok(n) = r.read(&mut b).await {
                if n == 0 {
                    break;
                }
                (log_rpc.sink)(
                    "diagnostic",
                    json!({"message":String::from_utf8_lossy(&b[..n])}),
                );
            }
        });
        Ok(rpc)
    }
    async fn send(&self, v: Value) -> Result<(), String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("Agent is disconnected".into());
        }
        let mut data = serde_json::to_vec(&v).map_err(err)?;
        data.push(b'\n');
        let mut input = self.input.lock().await;
        input.write_all(&data).await.map_err(err)?;
        input.flush().await.map_err(err)
    }
    pub async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0","method":method,"params":params.clone()}))
            .await
    }
    pub async fn request(&self, method: &str, params: Value, timeout: Option<Duration>) -> Reply {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let key = id.to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(key.clone(), tx);
        if let Err(e) = self
            .send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params.clone()}))
            .await
        {
            self.pending.lock().await.remove(&key);
            return Err(e);
        }
        let wait = async {
            tokio::pin!(rx);
            loop {
                tokio::select! {
                    reply = &mut rx => return reply.map_err(err)?,
                    _ = tokio::time::sleep(Duration::from_secs(1)), if method == "session/prompt" && self.async_question_bridge.load(Ordering::SeqCst) => {
                        if let Some(thread) = params["sessionId"].as_str() { self.restore_async_questions(thread, &[]).await?; }
                    }
                }
            }
        };
        let mut result = if let Some(duration) = timeout {
            match tokio::time::timeout(duration, wait).await {
                Ok(reply) => reply?,
                Err(_) => {
                    self.pending.lock().await.remove(&key);
                    return Err(request_timeout_error(method));
                }
            }
        } else { wait.await? };
        if method == "initialize" {
            if let Some(normalize) = self.runtime.normalize_initialize {
                normalize(&mut result);
            }
            self.async_question_bridge.store(
                !self.project && self.runtime.async_questions.is_some_and(|questions| (questions.supports)(&result)),
                Ordering::SeqCst,
            );
        }
        if method == "session/prompt" && result["stopReason"] != "cancelled" {
            if let Some(thread) = params["sessionId"].as_str() { self.restore_async_questions(thread, &[]).await?; }
        }
        if matches!(method, "session/new" | "session/load" | "session/resume") {
            let saved = params["sessionId"].as_str();
            let sid = crate::sessions::identity(&result, saved, method != "session/new")?;
            self.session_ids.lock().await.insert(sid.clone());
            if let Some(protocol) = self.plan_protocol.supported().filter(|_| !result["modes"]["availableModes"].is_array()) {
                let observed = self.current_modes.lock().await.get(&sid).cloned();
                result["modes"] = serde_json::to_value(protocol.modes(observed.as_deref().or(if method == "session/new" {Some("default")} else {None}))).map_err(err)?;
            }
        }
        Ok(result)
    }
    pub async fn restore_async_questions(&self, thread: &str, answered: &[String]) -> Result<(), String> {
        if self.discovery || !self.async_question_bridge.load(Ordering::SeqCst) { return Ok(()); }
        let mut seen = self.answered_async_questions.lock().await;
        seen.extend(answered.iter().cloned());
        let ignored = seen.clone();
        drop(seen);
        let cwd = self.cwd.clone();
        let thread = thread.to_owned();
        let Some(protocol) = self.runtime.async_questions else { return Ok(()); };
        let requests = tokio::task::spawn_blocking(move || (protocol.load)(&thread, &cwd, &ignored)).await.map_err(err)??;
        let mut inbound = self.inbound.lock().await;
        // An answer can arrive while the native receipt is being read.
        let answered = self.answered_async_questions.lock().await;
        for request in requests {
            if request["id"].as_str().is_some_and(|id| answered.contains(id)) { continue; }
            if let std::collections::hash_map::Entry::Vacant(entry) = inbound.entry(request["id"].to_string()) {
                entry.insert(request.clone());
                (self.sink)("request", request);
            }
        }
        Ok(())
    }
    pub async fn async_question_answer(&self, id: &Value, result: &Value) -> Result<Option<String>, String> {
        if self.project {
            if self.inbound.lock().await.get(&id.to_string()).is_some_and(adapters::is_recorded_async_question) { return Err("Project questions require a native tool response; synthetic answer prompts are disabled".into()); }
            return Ok(None);
        }
        let inbound = self.inbound.lock().await;
        let Some(request) = inbound.get(&id.to_string()).filter(|r| adapters::is_recorded_async_question(r)) else { return Ok(None); };
        if result["action"] != "accept" { return Ok(None); }
        let protocol = self.runtime.async_questions.ok_or("This agent cannot continue an asynchronous question")?;
        (protocol.answer_text)(request, result).map(Some)
    }
    pub async fn record_async_answer(&self, id: Value, result: Value) -> Result<(), String> {
        let mut inbound = self.inbound.lock().await;
        let request = inbound.get(&id.to_string()).filter(|r| adapters::is_recorded_async_question(r))
            .ok_or("This question has already been answered or cancelled")?;
        if result["action"] == "accept" {
            let protocol = self.runtime.async_questions.ok_or("This agent cannot continue an asynchronous question")?;
            (protocol.answer_text)(request, &result)?;
        }
        else if !matches!(result["action"].as_str(), Some("decline" | "cancel")) { return Err("Invalid question response".into()); }
        inbound.remove(&id.to_string());
        if let Some(id) = id.as_str() { self.answered_async_questions.lock().await.insert(id.to_owned()); }
        (self.sink)("answered", json!({"id":id,"result":result}));
        Ok(())
    }
    /// A follow-up to a pending plan means revise, never permission to execute.
    /// Snapshot only current requests so a newly generated plan still awaits review.
    pub async fn revise_pending_plan(&self, thread: &str) -> Result<(), String> {
        use crate::adapters::contract::PlanApprovalContract;
        let PlanApprovalContract::Implemented { implement_option_id, revise_option_id } =
            adapters::get(self.provider_id).descriptor().plan_approval
        else { return Ok(()); };
        let pending: Vec<_> = self.inbound.lock().await.values().cloned().collect();
        for request in pending {
            if request["params"]["sessionId"].as_str() != Some(thread) { continue; }
            let permission = if let Some(protocol) = self.plan_protocol.supported()
                .filter(|protocol| request["method"].as_str() == Some(protocol.method())) {
                serde_json::to_value(protocol.permission(&request, None)?).map_err(err)?
            } else { request.clone() };
            let params = &permission["params"];
            let options = params["options"].as_array();
            let has_option = |id: &str, kind: &str| options.is_some_and(|options|
                options.iter().any(|o| o["optionId"] == id && o["kind"] == kind));
            if permission["method"] == "session/request_permission"
                && params["toolCall"]["kind"] == "switch_mode"
                && has_option(&implement_option_id, "allow_once")
                && has_option(&revise_option_id, "reject_once") {
                self.answer(request["id"].clone(), json!({
                    "outcome":{"outcome":"selected","optionId":revise_option_id}
                })).await?;
            }
        }
        Ok(())
    }

    // MCP clients without elicitation still use the same chat-owned form.
    // The answer goes back to the blocked tool, never into a synthetic prompt.
    pub async fn project_question(&self, wire: &str, mut form: Value) -> Reply {
        let id = json!(format!("harbor:project:{}", uuid::Uuid::new_v4()));
        form["sessionId"] = json!(wire);
        let request = json!({"id":id,"method":"elicitation/create","params":form});
        let (sender, answer) = oneshot::channel();
        {
            let mut inbound = self.inbound.lock().await;
            if !self.project || !self.alive.load(Ordering::SeqCst) || !self.busy.load(Ordering::SeqCst) {
                return Err("No active project turn".into());
            }
            self.project_questions.lock().await.insert(id.to_string(), sender);
            inbound.insert(id.to_string(), request.clone());
            (self.sink)("request", request);
        }
        answer.await.map_err(|_| "Project question disconnected".into())
    }

    pub async fn answer(&self, id: Value, result: Value) -> Result<(), String> {
        let is_async = self.inbound.lock().await.get(&id.to_string()).is_some_and(adapters::is_recorded_async_question);
        if is_async {
            if result["action"] == "accept" { return Err("Async question answers must be submitted as user input".into()); }
            return self.record_async_answer(id, result).await;
        }
        let request = self
            .inbound
            .lock()
            .await
            .remove(&id.to_string())
            .ok_or("This request has already been answered or cancelled")?;
        if (request["method"] == "elicitation/create" || self.native_question(&request).is_some()) && (!matches!(result["action"].as_str(), Some("accept" | "decline" | "cancel")) || (result["action"] == "accept" && !result["content"].is_object())) {
            self.inbound.lock().await.insert(id.to_string(), request);
            return Err("Invalid elicitation response".into());
        }
        if request["method"] == "session/request_permission"
            && result["outcome"]["outcome"] == "selected"
        {
            let option = &result["outcome"]["optionId"];
            if !request["params"]["options"]
                .as_array()
                .is_some_and(|a| a.iter().any(|o| &o["optionId"] == option))
            {
                self.inbound.lock().await.insert(id.to_string(), request);
                return Err("Invalid permission option".into());
            }
        }
        let recorded_result = result.clone();
        let result = match self.encode_response(&request,&result) {
            Ok(value)=>value,
            Err(error)=>{self.inbound.lock().await.insert(id.to_string(),request);return Err(error);}
        };
        if let Some(sender) = self.project_questions.lock().await.remove(&id.to_string()) {
            let _ = sender.send(result);
        } else {
            self.send(json!({"jsonrpc":"2.0","id":id,"result":result})).await?;
        }
        (self.sink)("answered", json!({"id":id,"result":recorded_result}));
        Ok(())
    }
    async fn receive(self: &Arc<Self>, msg: Value) {
        if msg.get("method").is_none() {
            if let Some(id) = msg.get("id") {
                if let Some(tx) = self.pending.lock().await.remove(&id.to_string()) {
                    let _ = tx.send(if let Some(e) = msg.get("error") {
                        Err(format!(
                            "{} ({})",
                            e["message"].as_str().unwrap_or("ACP error"),
                            e["code"]
                        ))
                    } else {
                        Ok(msg["result"].clone())
                    });
                }
            }
            return;
        }
        let method = msg["method"].as_str().unwrap_or("");
        let params = msg["params"].clone();
        if let Some(notifications) = self.runtime.worker_notifications.as_ref()
            .filter(|notifications| notifications.method == method && msg.get("id").is_none())
        {
            if let Some(update) = (notifications.update)(&params) {
                (self.sink)("session/update", update);
            }
            return;
        }
        if let Some(notifications) = self.runtime.turn_notifications.as_ref()
            .filter(|notifications| notifications.method == method && msg.get("id").is_none())
        {
            // Only retain lifecycle signals, since notifications may contain transcript text.
            if let Some(update) = (notifications.update)(&params) {
                (self.sink)("session/update", update);
            }
            return;
        }
        if method == "session/update" && params["update"]["sessionUpdate"] == "current_mode_update" {
            if let (Some(sid),Some(mode))=(params["sessionId"].as_str(),params["update"]["currentModeId"].as_str()) {
                self.current_modes.lock().await.insert(sid.into(),mode.into());
            }
        }
        if let Some(id) = msg.get("id") {
            if self.discovery {
                let _ = self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Client requests are unavailable in this background session"}})).await;
                (self.sink)("background-request", json!({"method":method}));
                return;
            }
            if let Some(protocol)=self.plan_protocol.supported().filter(|protocol|protocol.method()==method) {
                let fallback = self.session_plan_path(&params, false).await.and_then(|p| std::fs::read_to_string(p).ok());
                match protocol.permission(&msg,fallback).and_then(|value|serde_json::to_value(value).map_err(err)) {
                    Ok(permission)=>{
                        self.inbound.lock().await.insert(id.to_string(),msg.clone());
                        (self.sink)("request",permission);
                    },
                    Err(error)=>{let _=self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":error}})).await;}
                }
                return;
            }
            if let Some(protocol) = self.native_question(&msg) {
                match (protocol.request)(&msg) {
                    Ok(ui) => {
                        self.inbound.lock().await.insert(id.to_string(), msg.clone());
                        (self.sink)("request", ui);
                    },
                    Err(message) => { let _ = self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":message}})).await; }
                }
                return;
            }
            if method == "session/request_permission" || (method == "elicitation/create" && params["mode"] != "url")
            {
                let mut request = msg.clone();
                request["method"] = json!(method);
                self.inbound
                    .lock()
                    .await
                    .insert(id.to_string(), request.clone());
                (self.sink)("request", request);
                return;
            }
            let rpc = self.clone();
            let method = method.to_string();
            let id = id.clone();
            tokio::spawn(async move {
                let res = rpc.client_request(&method, params).await;
                let reply = match res {
                    Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
                    Err(message) => {
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":if method.starts_with("fs/")||method.starts_with("terminal/"){-32602}else{-32601},"message":message}})
                    }
                };
                let _ = rpc.send(reply).await;
            });
        } else {
            (self.sink)(method, params)
        }
    }
    fn encode_response(&self,request:&Value,result:&Value)->Reply {
        if let Some(protocol) = self.native_question(request) { return (protocol.response)(request, result); }
        if let Some(protocol)=self.plan_protocol.supported().filter(|protocol|Some(protocol.method())==request["method"].as_str()) {
            let decision:PermissionResponse=serde_json::from_value(result.clone()).map_err(err)?;
            serde_json::to_value(protocol.response(&decision)?).map_err(err)
        } else {Ok(result.clone())}
    }
    fn native_question(&self, request: &Value) -> Option<&crate::adapters::contract::NativeQuestions> {
        self.runtime.native_questions.as_ref().filter(|protocol| request["method"] == protocol.method)
    }
    async fn session_plan_path(&self, p: &Value, write: bool) -> Option<PathBuf> {
        let protocol=self.plan_protocol.supported()?;
        let sid = p["sessionId"].as_str()?;
        if !self.session_ids.lock().await.contains(sid) { return None; }
        let home=std::env::var_os("HOME")?;
        protocol.plan_path(Path::new(&home),&self.cwd,sid,p["path"].as_str().map(Path::new),write)
    }
    async fn client_request(&self, method: &str, p: Value) -> Reply {
        match method {
            "fs/read_text_file" => {
                let requested = p["path"].as_str().ok_or("Missing path")?;
                let canonical = Path::new(requested).canonicalize().map_err(err)?;
                let path = if self.attachment_reads.lock().await.contains(&canonical) {
                    canonical
                } else if let Some(plan)=self.session_plan_path(&p,false).await { plan }
                else { workspace_path(&self.cwd, requested, false)? };
                if tokio::fs::metadata(&path).await.map_err(err)?.len() > 10 * 1024 * 1024 {
                    return Err("File exceeds 10 MiB".into());
                }
                let text = tokio::fs::read_to_string(path).await.map_err(err)?;
                let content = if p.get("line").is_some() || p.get("limit").is_some() {
                    let start = p["line"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
                    text.lines()
                        .skip(start)
                        .take(p["limit"].as_u64().unwrap_or(u64::MAX) as usize)
                        .collect::<Vec<_>>()
                        .join("\n")
                } else {
                    text
                };
                Ok(json!({"content":content}))
            }
            "fs/write_text_file" => {
                let path = if let Some(plan)=self.session_plan_path(&p,true).await { plan }
                    else { workspace_path(&self.cwd, p["path"].as_str().ok_or("Missing path")?, true)? };
                tokio::fs::write(path, p["content"].as_str().ok_or("Missing content")?)
                    .await
                    .map_err(err)?;
                Ok(json!({}))
            }
            "terminal/create" => {
                let command = p["command"].as_str().ok_or("Missing command")?;
                let cwd = if let Some(cwd) = p["cwd"].as_str() {
                    workspace_path(&self.cwd, cwd, false)?
                } else {
                    self.cwd.clone()
                };
                let has_args = p["args"].as_array().is_some_and(|args| !args.is_empty());
                let mut cmd = self.runtime.terminal_without_args
                    .filter(|_| !has_args)
                    .map_or_else(|| Command::new(command), |shell| shell(command));
                if let Some(args) = p["args"].as_array() {
                    for a in args {
                        cmd.arg(a.as_str().ok_or("Invalid argument")?);
                    }
                }
                if let Some(env) = p["env"].as_array() {
                    for e in env {
                        cmd.env(
                            e["name"].as_str().ok_or("Invalid environment name")?,
                            e["value"].as_str().ok_or("Invalid environment value")?,
                        );
                    }
                }
                cmd.current_dir(&cwd)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);
                #[cfg(unix)]
                cmd.process_group(0);
                let mut child = cmd.spawn().map_err(err)?;
                let stdout = child.stdout.take().ok_or("Missing stdout")?;
                let stderr = child.stderr.take().ok_or("Missing stderr")?;
                let output = Arc::new(Mutex::new(Vec::new()));
                let truncated = Arc::new(AtomicBool::new(false));
                let limit = p["outputByteLimit"]
                    .as_u64()
                    .unwrap_or(1_048_576)
                    .min(4_194_304) as usize;
                let id = crate::types::id();
                let terminal = Arc::new(ToolTerminal {
                    command: std::iter::once(command).chain(p["args"].as_array().into_iter().flatten().filter_map(Value::as_str)).collect::<Vec<_>>().join(" "),
                    cwd: cwd.to_string_lossy().into_owned(),
                    started_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
                    session_id: p["sessionId"].as_str().unwrap_or_default().into(),
                    stopped: AtomicBool::new(false),
                    child: Mutex::new(child),
                    output,
                    truncated,
                    status: Arc::new(Mutex::new(None)),
                });
                for mut stream in [
                    Box::new(stdout) as Box<dyn tokio::io::AsyncRead + Send + Unpin>,
                    Box::new(stderr),
                ] {
                    let terminal = terminal.clone();
                    let terminal_id = id.clone();
                    let sink = self.sink.clone();
                    tokio::spawn(async move {
                        let mut buf = [0; 4096];
                        while let Ok(n) = stream.read(&mut buf).await {
                            if n == 0 {
                                break;
                            }
                            let mut o = terminal.output.lock().await;
                            o.extend_from_slice(&buf[..n]);
                            if o.len() > limit {
                                let excess = o.len() - limit;
                                o.drain(..excess);
                                terminal.truncated.store(true, Ordering::SeqCst);
                            }
                        }
                        // Preserve the final bytes even when the agent immediately
                        // releases the terminal or never requests terminal/output.
                        terminal.publish_output(&sink, &terminal_id).await;
                    });
                }
                self.tools.lock().await.insert(id.clone(), terminal.clone());
                let terminal_id = id.clone();
                let sink = self.sink.clone();
                tokio::spawn(async move {
                    loop {
                        let exited = {
                            let mut child = terminal.child.lock().await;
                            child.try_wait().ok().flatten().map(|status| status.code().unwrap_or(1))
                        };
                        if let Some(code) = exited {
                            let mut status = terminal.status.lock().await;
                            if status.is_none() { *status = Some(code); }
                        }
                        if exited.is_some() {
                            terminal.publish_output(&sink, &terminal_id).await;
                        }
                        if terminal.status.lock().await.is_some() { break; }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                });
                Ok(json!({"terminalId":id}))
            }
            "terminal/output" | "terminal/wait_for_exit" | "terminal/kill" | "terminal/release" => {
                let id = p["terminalId"].as_str().ok_or("Missing terminal ID")?;
                let t = self
                    .tools
                    .lock()
                    .await
                    .get(id)
                    .cloned()
                    .ok_or("Unknown terminal")?;
                if method == "terminal/kill" || method == "terminal/release" {
                    self.stop_tool_terminal(id).await?;
                    if method == "terminal/release" {
                        let mut completed = self.completed_tools.lock().await;
                        completed.push((id.to_owned(), t));
                        if completed.len() > 20 { completed.remove(0); }
                        self.tools.lock().await.remove(id);
                    }
                    return Ok(json!({}));
                }
                loop {
                    if t.status.lock().await.is_some() {
                        break;
                    }
                    if let Some(status) = t.child.lock().await.try_wait().map_err(err)? {
                        *t.status.lock().await = Some(status.code().unwrap_or(1));
                        break;
                    }
                    if method == "terminal/output" {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                let status = *t.status.lock().await;
                let output = t.publish_output(&self.sink, id).await;
                if method == "terminal/wait_for_exit" {
                    Ok(json!({"exitCode":status}))
                } else {
                    Ok(output)
                }
            }
            _ => Err(format!("Unsupported client method: {method}")),
        }
    }
    pub async fn tool_processes(&self) -> Vec<Value> {
        let mut tools = self.tools.lock().await.iter().map(|(id, t)| (id.clone(), t.clone())).collect::<Vec<_>>();
        tools.extend(self.completed_tools.lock().await.iter().cloned());
        let mut result = Vec::new();
        for (id, terminal) in tools { result.push(terminal.snapshot(&id).await); }
        result.sort_by_key(|p| std::cmp::Reverse(p["startedAt"].as_u64().unwrap_or_default()));
        let mut seen = HashSet::new();
        let mut completed = 0;
        result.retain(|p| {
            if !seen.insert(p["id"].as_str().unwrap_or_default().to_owned()) { return false; }
            if p["exitCode"].is_null() { true } else { completed += 1; completed <= 20 }
        });
        result
    }
    pub async fn stop_tool_terminal(&self, id: &str) -> Result<(), String> {
        let terminal = self.tools.lock().await.get(id).cloned().ok_or("Unknown process")?;
        let mut child = terminal.child.lock().await;
        let exited = child.try_wait().map_err(err)?.map(|s| s.code().unwrap_or(1));
        if exited.is_none() {
            terminal.stopped.store(true, Ordering::SeqCst);
            stop_child(&mut child).await;
        }
        let mut status = terminal.status.lock().await;
        *status = (*status).or(exited).or(Some(137));
        drop(status);
        drop(child);
        terminal.publish_output(&self.sink, id).await;
        Ok(())
    }
    pub async fn cancel_requests(&self) { self.cancel_pending_requests(true,None).await; }
    pub async fn cancel_blocking_requests(&self) { self.cancel_pending_requests(false,None).await; }
    pub async fn cancel_finished_turn_requests(&self, thread: &str) { self.cancel_pending_requests(false,Some(thread)).await; }
    async fn cancel_pending_requests(&self, include_async: bool, thread: Option<&str>) {
        let mut inbound = self.inbound.lock().await;
        let keys = inbound.iter().filter(|(_, request)| (include_async || !adapters::is_recorded_async_question(request)) && thread.is_none_or(|thread| request["params"]["sessionId"].as_str().is_none_or(|owner|owner==thread))).map(|(id, _)| id.clone()).collect::<Vec<_>>();
        let pending = keys.into_iter().filter_map(|id| inbound.remove(&id)).collect::<Vec<_>>();
        drop(inbound);
        for req in pending {
            if adapters::is_recorded_async_question(&req) {
                if let Some(id) = req["id"].as_str() { self.answered_async_questions.lock().await.insert(id.to_owned()); }
                (self.sink)("answered", json!({"id":req["id"],"result":{"action":"cancel"}}));
                continue;
            }
            let recorded_result = if req["method"] == "elicitation/create" || self.native_question(&req).is_some() { json!({"action":"cancel"}) } else { json!({"outcome":{"outcome":"cancelled"}}) };
            if let Some(sender) = self.project_questions.lock().await.remove(&req["id"].to_string()) {
                let _ = sender.send(recorded_result.clone());
                (self.sink)("answered", json!({"id":req["id"],"result":recorded_result}));
                continue;
            }
            let reply=match self.encode_response(&req,&recorded_result) {
                Ok(result)=>json!({"jsonrpc":"2.0","id":req["id"],"result":result}),
                Err(message)=>json!({"jsonrpc":"2.0","id":req["id"],"error":{"code":-32603,"message":message}}),
            };
            let _=self.send(reply).await;
            (self.sink)("answered", json!({"id":req["id"],"result":recorded_result}));
        }
    }
    async fn disconnected(&self, reason: &str) {
        if self.alive.swap(false, Ordering::SeqCst) {
            for (_, tx) in self.pending.lock().await.drain() {
                let _ = tx.send(Err(reason.into()));
            }
            self.inbound.lock().await.clear();
            self.project_questions.lock().await.clear();
            (self.sink)("disconnected", json!({"message":reason}));
        }
    }
    pub async fn stop(&self) {
        self.cancel_blocking_requests().await;
        let ids = self.tools.lock().await.keys().cloned().collect::<Vec<_>>();
        for id in ids { let _ = self.stop_tool_terminal(&id).await; }
        self.tools.lock().await.clear();
        stop_child(&mut *self.child.lock().await).await;
        self.disconnected("Agent stopped").await;
    }
}
pub fn request_timeout_error(method: &str) -> String {
    format!("{method} timed out")
}

pub fn is_request_timeout(error: &str, method: &str) -> bool {
    error == request_timeout_error(method)
}

pub async fn stop_child(child: &mut Child) {
    #[cfg(unix)]
    let pgid = child.id().map(|pid| -(pid as i32));
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        unsafe {
            libc::kill(pgid, libc::SIGTERM);
        }
    }
    if tokio::time::timeout(Duration::from_secs(2), child.wait())
        .await
        .is_ok()
    {
        return;
    }
    #[cfg(unix)]
    if let Some(pgid) = pgid {
        unsafe {
            libc::kill(pgid, libc::SIGKILL);
        }
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    async fn fixture() -> (
        Arc<Rpc>,
        tempfile::TempDir,
        Arc<StdMutex<Vec<(String, Value)>>>,
        String,
    ) {
        fixture_for("codex").await
    }
    async fn fixture_for(provider_id: &str) -> (
        Arc<Rpc>,
        tempfile::TempDir,
        Arc<StdMutex<Vec<(String, Value)>>>,
        String,
    ) {
        fixture_policy(provider_id, false).await
    }
    async fn fixture_policy(provider_id: &str, project: bool) -> (Arc<Rpc>, tempfile::TempDir, Arc<StdMutex<Vec<(String, Value)>>>, String) {
        let temp = tempfile::tempdir().unwrap();
        let events = Arc::new(StdMutex::new(Vec::new()));
        let copy = events.clone();
        let provider = ProviderDefinition {
            id: provider_id.into(),
            name: "Fixture".into(),
            command: "node".into(),
            args: vec![format!(
                "{}/../tests/fixture-agent.mjs",
                env!("CARGO_MANIFEST_DIR")
            )],
            native_command: "node".into(),
            install_hint: "Install Node".into(),
            color: "mint".into(),
        };
        let rpc = Rpc::start_with_policy(
            &provider,
            temp.path().to_str().unwrap(),
            Arc::new(move |kind, v| copy.lock().unwrap().push((kind.into(), v))),
            ClientPolicy::Interactive, project.then_some((&json!({"env":[]}), true)),
        )
        .await
        .unwrap();
        let init = rpc
            .request(
                "initialize",
                json!({"protocolVersion":1}),
                Some(Duration::from_secs(5)),
            )
            .await
            .unwrap();
        assert_eq!(init["protocolVersion"], 1);
        let session = rpc
            .request(
                "session/new",
                json!({"cwd":temp.path()}),
                Some(Duration::from_secs(5)),
            )
            .await
            .unwrap();
        let id = session["sessionId"].as_str().unwrap().to_string();
        (rpc, temp, events, id)
    }
    #[tokio::test]
    async fn claude_autonomous_turn_finishes_after_a_real_result() {
        use crate::sessions::{external_turn, external_turn_status};

        let (rpc, _temp, events, sid) = fixture_for("claude").await;
        let sdk_message = |message: Value| {
            json!({"method":"_claude/sdkMessage","params":{"sessionId":sid,"message":message}})
        };
        rpc.receive(json!({"method":"session/update","params":{"sessionId":sid,"update":{
            "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Follow-up"}
        }}})).await;
        rpc.receive(sdk_message(json!({
            "type":"result","subtype":"success","num_turns":0,"is_error":false,
            "origin":{"kind":"task-notification"}
        }))).await;
        assert_eq!(
            events.lock().unwrap().last().unwrap().1["update"]["sessionUpdate"],
            "agent_message_chunk",
        );
        rpc.receive(json!({"method":"session/update","params":{"sessionId":sid,"update":{
            "sessionUpdate":"usage_update","used":10,"size":100,"_meta":{"_claude/origin":{"kind":"task-notification"}}
        }}})).await;
        rpc.receive(sdk_message(json!({
            "type":"result","subtype":"success","num_turns":1,"is_error":false,
            "origin":{"kind":"task-notification"}
        }))).await;
        assert_eq!(
            events.lock().unwrap().last().unwrap().1["update"]["_meta"]["claude/turn"],
            "idle",
        );
        rpc.receive(sdk_message(json!({
            "type":"system","subtype":"session_state_changed","state":"idle"
        }))).await;
        let mut status = "completed";
        let transitions = events.lock().unwrap().iter().filter_map(|(kind, payload)| {
            assert_ne!(kind, "_claude/sdkMessage");
            assert_eq!(payload["sessionId"], sid);
            let turn = external_turn(&payload["update"], rpc.runtime.turn_status_metadata)?;
            status = external_turn_status(status, turn, false)?;
            Some(status)
        }).collect::<Vec<_>>();
        assert_eq!(transitions, ["working", "completed"]);
        rpc.stop().await;
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn tool_processes_monitor_output_exit_and_user_stop_without_agent_polling() {
        let (rpc, _temp, events, sid) = fixture().await;
        let started = rpc.client_request("terminal/create", json!({"sessionId":sid,"command":"/bin/sh",
            "args":["-c","printf watching; sleep 30"]})).await.unwrap();
        let id = started["terminalId"].as_str().unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if rpc.tool_processes().await.iter().any(|p| p["output"] == "watching") { break; }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }).await.unwrap();
        let processes = rpc.tool_processes().await;
        let process = processes.iter().find(|p| p["id"] == id).unwrap();
        assert_eq!(process["exitCode"], Value::Null);
        assert_eq!(process["wireSessionId"], sid);
        assert!(process["command"].as_str().unwrap().contains("sleep 30"));
        rpc.stop_tool_terminal(id).await.unwrap();
        let processes = rpc.tool_processes().await;
        let process = processes.iter().find(|p| p["id"] == id).unwrap();
        assert!(process["exitCode"].is_number());
        assert_eq!(process["stopped"], true);
        rpc.client_request("terminal/release", json!({"terminalId":id})).await.unwrap();
        assert!(rpc.tool_processes().await.iter().any(|p| p["id"] == id && p["stopped"] == true));

        let started = rpc.client_request("terminal/create", json!({"sessionId":sid,"command":"/bin/sh",
            "args":["-c","printf done; exit 7"]})).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if rpc.tool_processes().await.iter().any(|p| p["id"] == started["terminalId"] && p["exitCode"] == 7) { break; }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }).await.unwrap();
        assert!(events.lock().unwrap().iter().any(|(kind, value)| kind == "tool_terminal" && value["terminalId"] == started["terminalId"] && value["exitStatus"]["exitCode"] == 7));
        rpc.stop().await;
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn grok_terminal_command_runs_as_shell_text_and_preserves_explicit_args() {
        let (rpc, _temp, _events, id) = fixture_for("grok").await;
        for (command, args, expected) in [
            ("/bin/bash -lc 'printf grok-terminal'", json!([]), "grok-terminal"),
            ("/usr/bin/printf", json!(["%s", "argument with spaces"]), "argument with spaces"),
        ] {
            let terminal = rpc.client_request("terminal/create", json!({
                "sessionId":id,"command":command,"args":args
            })).await.unwrap();
            let params = json!({"sessionId":id,"terminalId":terminal["terminalId"]});
            assert_eq!(rpc.client_request("terminal/wait_for_exit", params.clone()).await.unwrap()["exitCode"], 0);
            let output = rpc.client_request("terminal/output", params.clone()).await.unwrap();
            assert_eq!(output["output"], expected);
            rpc.client_request("terminal/release", params).await.unwrap();
        }
        rpc.stop().await;
    }
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires Grok authentication and model access"]
    async fn live_grok_terminal_command() {
        let temp = tempfile::tempdir().unwrap();
        let events = Arc::new(StdMutex::new(Vec::new()));
        let copy = events.clone();
        let provider = crate::types::providers().into_iter().find(|p| p.id == "grok").unwrap();
        let rpc = Rpc::start(&provider, temp.path().to_str().unwrap(), Arc::new(move |kind, value| {
            copy.lock().unwrap().push((kind.to_string(), value));
        })).await.unwrap();
        rpc.request("initialize", json!({"protocolVersion":1,"clientCapabilities":adapters::client_capabilities(SupportedProviderId::Grok)}), Some(Duration::from_secs(30))).await.unwrap();
        let session = rpc.request("session/new", json!({"cwd":temp.path(),"mcpServers":[]}), Some(Duration::from_secs(30))).await.unwrap();
        let id = session["sessionId"].as_str().unwrap();
        rpc.request("session/prompt", json!({"sessionId":id,"prompt":[{"type":"text","text":"Run the terminal command printf harbor_grok_terminal_ok, then report its output."}]}), Some(Duration::from_secs(90))).await.unwrap();
        assert!(events.lock().unwrap().iter().any(|(kind, value)| kind == "tool_terminal" && value["output"].as_str().is_some_and(|output| output.contains("harbor_grok_terminal_ok"))));
        rpc.stop().await;
    }
    #[tokio::test]
    #[ignore = "requires Grok authentication and model access"]
    async fn live_grok_native_screenshot_read() {
        use base64::Engine;
        let temp = tempfile::tempdir().unwrap();
        let png = base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
        tokio::fs::write(temp.path().join("screen.png"), png).await.unwrap();
        tokio::fs::write(temp.path().join("notes.txt"), "harbor_native_text_read_ok").await.unwrap();
        let events = Arc::new(StdMutex::new(Vec::new()));
        let copy = events.clone();
        let provider = crate::types::providers().into_iter().find(|p| p.id == "grok").unwrap();
        let rpc = Rpc::start(&provider, temp.path().to_str().unwrap(), Arc::new(move |kind, value| {
            copy.lock().unwrap().push((kind.to_string(), value));
        })).await.unwrap();
        let result = async {
            rpc.request("initialize", json!({"protocolVersion":1,"clientCapabilities":adapters::client_capabilities(SupportedProviderId::Grok)}), Some(Duration::from_secs(30))).await?;
            let session = rpc.request("session/new", json!({"cwd":temp.path(),"mcpServers":[]}), Some(Duration::from_secs(30))).await?;
            rpc.request("session/prompt", json!({"sessionId":session["sessionId"],"prompt":[{"type":"text","text":"Use read_file to open screen.png and notes.txt in the current directory. Do not use any other tools. Report the contents of notes.txt."}]}), Some(Duration::from_secs(90))).await
        }.await;
        rpc.stop().await;
        result.unwrap();
        let events = events.lock().unwrap();
        assert!(events.iter().any(|(kind, value)| kind == "session/update" && value["update"]["status"] == "completed" && value["update"]["content"].as_array().is_some_and(|blocks| blocks.iter().any(|block| block["content"]["type"] == "image" && block["content"]["data"].as_str().is_some_and(|data| !data.is_empty())))), "native reader must return image content");
        assert!(events.iter().any(|(kind, value)| kind == "session/update" && value["update"]["status"] == "completed" && value.to_string().contains("harbor_native_text_read_ok")), "native text reads must still work");
        assert!(!events.iter().any(|(_, value)| value.to_string().contains("stream did not contain valid UTF-8")));
    }

    async fn prompt(rpc: &Arc<Rpc>, id: &str, text: &str) -> Reply {
        rpc.request(
            "session/prompt",
            json!({"sessionId":id,"prompt":[{"type":"text","text":text}]}),
            Some(Duration::from_secs(10)),
        )
        .await
    }
    #[tokio::test]
    async fn plan_feedback_allows_a_new_plan_that_still_requires_review() {
        for provider in ["codex", "claude", "grok"] {
            let (rpc, _temp, events, root) = fixture_for(provider).await;
            let original = format!("review-plan:{provider}:original");
            let (done, ()) = tokio::join!(
                prompt(&rpc, &root, &original),
                async {
                    tokio::time::timeout(Duration::from_secs(5), async {
                        while rpc.inbound.lock().await.is_empty() {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                    }).await.unwrap();
                    rpc.revise_pending_plan(&root).await.unwrap();
                }
            );
            done.unwrap();
            assert!(rpc.inbound.lock().await.is_empty());
            // The queued feedback starts a new planning turn after the old turn exits.
            let revised = format!("review-plan:{provider}:use-existing-react-components");
            let next = prompt(&rpc, &root, &revised);
            tokio::pin!(next);
            tokio::select! {
                result = &mut next => panic!("Revised plan completed before review: {result:?}"),
                _ = async {
                    while rpc.inbound.lock().await.is_empty() {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                } => {}
                _ = tokio::time::sleep(Duration::from_secs(5)) => panic!("No revised plan"),
            }
            let request = rpc.inbound.lock().await.values().next().cloned().unwrap();
            assert_eq!(request["params"]["toolCall"]["rawInput"]["plan"], "# Plan use-existing-react-components");
            assert_eq!(events.lock().unwrap().iter().filter(|(kind, _)| kind == "answered").count(), 1);
            rpc.cancel_requests().await;
            next.await.unwrap();
            rpc.stop().await;
        }
    }

    #[tokio::test]
    async fn plan_followups_revise_only_the_target_plan_and_never_approve_tools() {
        for provider in ["codex", "claude", "grok"] {
            let (rpc, _temp, events, root) = fixture_for(provider).await;
            let (implement, revise) = match provider {
                "codex" => ("implement_plan", "revise_plan"),
                "claude" => ("exit-plan-default", "reject"),
                _ => ("approved", "cancelled"),
            };
            for (id, owner, kind) in [(1, root.as_str(), "switch_mode"), (2, "other-worker", "switch_mode"), (3, root.as_str(), "execute")] {
                rpc.inbound.lock().await.insert(json!(id).to_string(), json!({
                    "id":id,"method":"session/request_permission","params":{
                        "sessionId":owner,"toolCall":{"kind":kind},"options":[
                            {"optionId":implement,"kind":"allow_once"},
                            {"optionId":revise,"kind":"reject_once"}
                        ]
                    }
                }));
            }
            rpc.revise_pending_plan(&root).await.unwrap();
            let pending = rpc.inbound.lock().await;
            assert!(!pending.contains_key("1"), "{provider}: follow-up must release plan approval");
            assert!(pending.contains_key("2"), "another conversation's plan must stay pending");
            assert!(pending.contains_key("3"), "ordinary tools must stay pending");
            drop(pending);
            assert!(events.lock().unwrap().iter().any(|(kind, value)| kind == "answered"
                && value["id"] == 1 && value["result"]["outcome"]["optionId"] == revise));
            rpc.stop().await;
        }
    }

    #[tokio::test]
    async fn parent_turn_completion_does_not_cancel_worker_questions() {
        let (rpc,_temp,_events,root)=fixture().await;
        for (id,owner) in [(1,root.as_str()),(2,"original-worker")] {
            rpc.inbound.lock().await.insert(json!(id).to_string(),json!({"id":id,"method":"elicitation/create","params":{"sessionId":owner}}));
        }
        rpc.cancel_finished_turn_requests(&root).await;
        assert!(!rpc.inbound.lock().await.contains_key("1"));
        assert!(rpc.inbound.lock().await.contains_key("2"));
        rpc.stop().await;
        assert!(rpc.inbound.lock().await.is_empty());
    }
    #[tokio::test]
    async fn project_tool_questions_return_to_the_waiting_tool_and_cancel_with_its_turn() {
        let (rpc, _temp, events, wire) = fixture_policy("codex", true).await;
        let form = crate::project_tools::form(&json!({"question":"Which file?"})).unwrap();
        assert!(rpc.project_question(&wire, form.clone()).await.is_err());
        rpc.busy.store(true, Ordering::SeqCst);
        for cancel in [false, true] {
            let question = rpc.project_question(&wire, form.clone());
            tokio::pin!(question);
            tokio::select! {
                biased;
                _ = &mut question => panic!("Question did not block"),
                _ = tokio::task::yield_now() => {}
            }
            let request = rpc.inbound.lock().await.values().next().unwrap().clone();
            assert_eq!(request["params"]["sessionId"], wire);
            let id = request["id"].clone();
            if cancel {
                rpc.cancel_finished_turn_requests(&wire).await;
                assert_eq!(question.await.unwrap()["action"], "cancel");
            } else {
                let response = json!({"action":"accept","content":{"answer":"notes.md"}});
                rpc.answer(id.clone(), response.clone()).await.unwrap();
                assert_eq!(question.await.unwrap(), response);
            }
            assert!(rpc.answer(id, json!({"action":"cancel"})).await.is_err());
            assert!(rpc.project_questions.lock().await.is_empty());
        }
        assert!(events.lock().unwrap().iter().all(|(k,_)|k!="user_message"));
        rpc.stop().await;
    }

    #[test]
    fn only_project_workers_inherit_native_subagent_settings() {
        let server = |role: &str| json!({
            "command": "harbor", "args": ["--harbor-project-tools"],
            "env": [{"name":"HARBOR_AGENT_ROLE","value":role}]
        });
        let existing = Some(r#"{"model":"kept","features":{"other":true,"multi_agent":true,"multi_agent_v2":false},"sandbox_mode":"workspace-write"}"#);
        let config = adapters::codex::project_codex_config(existing, Some(server("worker"))).unwrap();
        assert_eq!(config["features"]["default_mode_request_user_input"], false);
        assert_eq!(config["features"]["multi_agent"], true);
        assert_eq!(config["features"]["multi_agent_v2"], false);
        assert!(config["features"].get("multi_agent_v2_dynamic_tools").is_none());
        assert_eq!(config["mcp_servers"]["harbor_project"]["env"]["HARBOR_AGENT_ROLE"], "worker");
        assert_eq!(config["sandbox_mode"], "workspace-write");
        assert_eq!(config["model"], "kept");
        assert_eq!(config["features"]["other"], true);
        for lead in [Some(server("orchestrator")), None] {
            let config = adapters::codex::project_codex_config(existing, lead).unwrap();
            for feature in ["multi_agent", "multi_agent_v2", "multi_agent_v2_dynamic_tools"] {
                assert_eq!(config["features"][feature], false);
            }
        }
        assert!(adapters::codex::project_codex_config(Some("[]"), None).is_err());
    }
    #[tokio::test]
    async fn projects_reject_synthetic_answer_prompts_but_accept_native_responses() {
        let (rpc, _temp, events, id) = fixture_policy("codex", true).await;
        let legacy = json!({"id":"harbor:codex-question:thread:legacy","method":"elicitation/create","params":{"sessionId":id,"_meta":{"harborCodexAsyncQuestion":true}}});
        rpc.inbound.lock().await.insert(legacy["id"].to_string(),legacy.clone());
        assert!(rpc.async_question_answer(&legacy["id"],&json!({"action":"accept","content":{}})).await.unwrap_err().contains("synthetic"));
        assert!(events.lock().unwrap().iter().all(|(k,_)|k!="user_message" && k!="answered"));
        assert!(rpc.async_question_answer(&json!(123),&json!({"action":"accept","content":{}})).await.unwrap().is_none());
        assert!(!rpc.async_question_bridge.load(Ordering::SeqCst));
        rpc.stop().await;
    }
    #[tokio::test]
    async fn async_questions_survive_completion_validate_answers_and_remain_recoverable_on_stop() {
        let (rpc, _temp, events, id) = fixture().await;
        let question = json!({"id":"harbor:codex-question:thread:call","method":"elicitation/create","params":{
            "sessionId":id,"_meta":{"harborCodexAsyncQuestion":true},
            "requestedSchema":{"type":"object","required":["color"],"properties":{"color":{"type":"string","title":"Which color?","oneOf":[{"const":"Blue"}]}}}
        }});
        rpc.inbound.lock().await.insert(question["id"].to_string(), question.clone());
        rpc.cancel_blocking_requests().await;
        assert!(rpc.inbound.lock().await.contains_key(&question["id"].to_string()));
        assert!(rpc.async_question_answer(&question["id"], &json!({"action":"accept","content":{"color":"Fake"}})).await.is_err());
        let accepted = json!({"action":"accept","content":{"color":"Blue"}});
        assert!(rpc.async_question_answer(&question["id"], &accepted).await.unwrap().unwrap().contains("Blue"));
        rpc.record_async_answer(question["id"].clone(), accepted.clone()).await.unwrap();
        assert!(rpc.inbound.lock().await.is_empty());
        assert!(rpc.record_async_answer(question["id"].clone(), accepted).await.is_err());
        let mut next = question.clone(); next["id"] = json!("harbor:codex-question:thread:next");
        rpc.inbound.lock().await.insert(next["id"].to_string(), next.clone());
        rpc.stop().await;
        assert!(!events.lock().unwrap().iter().any(|(kind, value)| kind == "answered" && value["id"] == next["id"]));
    }
    #[tokio::test]
    async fn attached_files_are_readable_outside_workspace_but_never_writable() {
        let (rpc, _workspace, _events, id) = fixture().await;
        let external = tempfile::tempdir().unwrap();
        let attached = external.path().join("attached.txt");
        let unrelated = external.path().join("private.txt");
        tokio::fs::write(&attached, "attached context").await.unwrap();
        tokio::fs::write(&unrelated, "unrelated").await.unwrap();
        let read = json!({"sessionId":id,"path":attached});
        assert!(rpc.client_request("fs/read_text_file", read.clone()).await.is_err());
        rpc.grant_attachment_reads(&[attached.clone()]).await;
        assert_eq!(rpc.client_request("fs/read_text_file", read).await.unwrap()["content"], "attached context");
        assert!(rpc.client_request("fs/read_text_file", json!({"sessionId":id,"path":unrelated})).await.is_err());
        assert!(rpc.client_request("fs/write_text_file", json!({"sessionId":id,"path":attached,"content":"changed"})).await.is_err());
        rpc.stop().await;
    }
    #[tokio::test]
    async fn terminal_errors_are_published_and_survive_release() {
        let (rpc, _temp, events, id) = fixture().await;
        let terminal = rpc.client_request("terminal/create", json!({
            "sessionId":id,"command":"node","args":["-e","process.stdout.write('command started\\n'); process.stderr.write('fatal: bad revision\\n'); process.exitCode = 42"]
        })).await.unwrap();
        let params = json!({"sessionId":id,"terminalId":terminal["terminalId"]});
        assert_eq!(rpc.client_request("terminal/wait_for_exit", params.clone()).await.unwrap()["exitCode"], 42);
        rpc.client_request("terminal/release", params).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if events.lock().unwrap().iter().any(|(kind,p)| {
                    kind == "tool_terminal" && p["terminalId"] == terminal["terminalId"]
                        && p["output"].as_str().is_some_and(|s| s.contains("fatal: bad revision") && s.contains("command started"))
                        && p["exitStatus"]["exitCode"] == 42
                }) { break; }
                tokio::task::yield_now().await;
            }
        }).await.expect("terminal stdout, stderr and exit code were not published");
        rpc.stop().await;
    }
    #[tokio::test]
    async fn file_and_terminal_client_requests() {
        let (rpc, _temp, events, id) = fixture().await;
        prompt(&rpc, &id, "files").await.unwrap();
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|(_, v)| v["update"]["content"]["text"] == "beta"));
        prompt(&rpc, &id, "terminal").await.unwrap();
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|(_, v)| v["update"]["content"]["text"] == "terminal fixture"));
        rpc.stop().await;
    }
    #[tokio::test]
    async fn permission_is_correlated_and_single_use() {
        let (rpc, _temp, events, id) = fixture().await;
        let r = rpc.clone();
        let task = tokio::spawn(async move { prompt(&r, &id, "permission").await });
        let request = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some((_, v)) = events.lock().unwrap().iter().find(|(k, _)| k == "request") {
                    break v.clone();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(rpc
            .answer(
                request["id"].clone(),
                json!({"outcome":{"outcome":"selected","optionId":"invalid"}})
            )
            .await
            .is_err());
        rpc.answer(
            request["id"].clone(),
            json!({"outcome":{"outcome":"selected","optionId":"allow-once"}}),
        )
        .await
        .unwrap();
        assert!(rpc.answer(request["id"].clone(), json!({})).await.is_err());
        assert!(events.lock().unwrap().iter().any(|(kind,value)| kind == "answered"
            && value["id"] == request["id"]
            && value["result"]["outcome"]["optionId"] == "allow-once"));
        task.await.unwrap().unwrap();
        rpc.stop().await;
    }
    #[tokio::test]
    async fn independent_connections_and_subagent_routing() {
        let (a, _ta, ea, ia) = fixture().await;
        let (b, _tb, eb, ib) = fixture().await;
        let (ra, rb) = tokio::join!(prompt(&a, &ia, "subagent"), prompt(&b, &ib, "hello"));
        ra.unwrap();
        rb.unwrap();
        assert!(ea
            .lock()
            .unwrap()
            .iter()
            .any(|(_, v)| v["sessionId"] == "child-1"));
        assert!(!eb
            .lock()
            .unwrap()
            .iter()
            .any(|(_, v)| v["sessionId"] == "child-1"));
        a.stop().await;
        b.stop().await;
    }
    #[tokio::test]
    async fn configuration_dependencies_and_malformed_frames() {
        let (rpc, _t, e, id) = fixture().await;
        let r = rpc
            .request(
                "session/set_config_option",
                json!({"sessionId":id,"configId":"model","value":"model-deep"}),
                Some(Duration::from_secs(5)),
            )
            .await
            .unwrap();
        assert_eq!(r["configOptions"][1]["currentValue"], "high");
        prompt(&rpc, &id, "malformed").await.unwrap();
        assert!(e.lock().unwrap().iter().any(|(k, _)| k == "diagnostic"));
        rpc.stop().await;
    }
    #[tokio::test]
    async fn crash_rejects_pending_request() {
        let (rpc, _t, _e, id) = fixture().await;
        assert!(prompt(&rpc, &id, "crash").await.is_err());
        assert!(!rpc.alive.load(Ordering::SeqCst));
        rpc.stop().await;
    }
    #[tokio::test]
    async fn cancellation_unblocks_pending_interaction() {
        let (rpc, _t, _e, id) = fixture().await;
        let r = rpc.clone();
        let sid = id.clone();
        let task = tokio::spawn(async move { prompt(&r, &sid, "permission").await });
        tokio::time::timeout(Duration::from_secs(5), async {
            while rpc.inbound.lock().await.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        rpc.cancel_requests().await;
        rpc.notify("session/cancel", json!({"sessionId":id}))
            .await
            .unwrap();
        task.await.unwrap().unwrap();
        assert!(rpc.inbound.lock().await.is_empty());
        rpc.stop().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_child_kills_entire_process_group_on_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("grandchild.pid");
        let mut cmd = Command::new("sh");
        cmd.arg("-c")
            .arg("trap '' TERM; sleep 30 & echo $! > \"$1\"; wait")
            .arg("sh")
            .arg(&pid_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        let mut child = cmd.spawn().unwrap();
        let grandchild: i32 = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(text) = std::fs::read_to_string(&pid_file) {
                    if let Ok(pid) = text.trim().parse::<i32>() {
                        return pid;
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(unsafe { libc::kill(grandchild, 0) }, 0);
        stop_child(&mut child).await;
        // Wait briefly for the kernel to reap the SIGKILLed grandchild.
        tokio::time::timeout(Duration::from_secs(2), async {
            while unsafe { libc::kill(grandchild, 0) } == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("grandchild process survived stop_child");
    }
}
