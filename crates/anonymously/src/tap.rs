//! Listens to what an agent reports about itself. Claude Code runs a status
//! line command and hooks; both are pointed at `anonymously tap`, which drops
//! what it is told into a private folder that the core reads.

use crate::agents::Agent;
use crate::loom::{home, now_ms, Loom, Queued, Res, Status, Thread};
use heddle::Core;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;

/// Notifications that mean someone has to answer.
const QUESTIONS: [&str; 4] = ["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"];

pub fn uuid() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("the system has no random numbers");
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

impl Loom {
    /// Folder an account's settings and sign-in live in.
    pub fn account_dir(&self, agent: &str, account: Option<&str>) -> Option<PathBuf> {
        match account {
            Some(name) => Some(self.dir.join("accounts").join(agent).join(name)),
            None => match agent {
                "claude" => Some(std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home().join(".claude"))),
                "codex" => Some(std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".codex"))),
                _ => None,
            },
        }
    }

    pub fn home_env(&self, agent: &Agent, account: Option<&str>) -> Res<Vec<(String, String)>> {
        let Some(name) = account else { return Ok(vec![]) };
        let var = agent.home.clone().ok_or_else(|| format!("{} can only use one account", agent.name))?;
        // `launch` already holds the state, so look for the folder instead.
        let plain = name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !plain || !self.dir.join("accounts").join(&agent.id).join(name).is_dir() {
            return Err(format!("There is no {} account called {name}", agent.name));
        }
        let dir = self.account_dir(&agent.id, account).ok_or("Unknown account")?;
        Ok(vec![(var, dir.to_string_lossy().into_owned())])
    }

    /// Extra arguments that make the agent report to us.
    pub fn tap(&self, agent: &Agent, t: &Thread, fresh: bool, env: &mut Vec<(String, String)>) -> Res<Vec<String>> {
        if agent.id != "claude" {
            return Ok(vec![]);
        }
        let dir = self.dir.join("taps");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        env.push(("ANONYMOUSLY_TAP".into(), dir.to_string_lossy().into_owned()));
        let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
        let hook = |args: &[&str]| json!([{ "hooks": [{ "type": "command", "command": exe, "args": args, "timeout": 10 }] }]);
        let mut settings = json!({ "hooks": {
            "PermissionRequest": hook(&["tap", "event"]),
            "Notification": hook(&["tap", "event"]),
            "StopFailure": hook(&["tap", "event"]),
            "PostToolUse": hook(&["tap", "event"]),
            "PostToolUseFailure": hook(&["tap", "event"]),
            "Stop": hook(&["tap", "event"]),
            "UserPromptSubmit": hook(&["tap", "event"]),
        }});
        if let Some(line) = shell_word(&exe) {
            settings["statusLine"] = json!({ "type": "command", "command": format!("{line} tap status") });
        }
        // Files you attach are kept outside its folder.
        settings["permissions"] = json!({ "additionalDirectories": [self.dir.join("attachments")] });
        if t.side.is_some() {
            // No rule of the user's own can allow these again.
            settings["permissions"]["deny"] = json!(["Edit", "Write", "NotebookEdit"]);
        }
        if t.conductor {
            settings["permissions"]["allow"] = json!(["Bash(anonymously ctl *)"]);
            if let Some(dir) = Path::new(&exe).parent() {
                let paths = std::env::split_paths(&self.path).chain([dir.to_path_buf()]);
                let joined = std::env::join_paths(paths).map_err(|e| e.to_string())?;
                env.push(("PATH".into(), joined.to_string_lossy().into_owned()));
            }
        }
        let file = dir.join(format!("{}.settings.json", t.id));
        heddle::write_private(&file, settings.to_string().as_bytes()).map_err(|e| e.to_string())?;
        let mut args = vec!["--settings".into(), file.to_string_lossy().into_owned()];
        if let (true, Some(session)) = (fresh, &t.session) {
            args.extend(["--session-id".into(), session.clone()]);
        }
        if !t.role.is_empty() {
            args.extend(agent.role.iter().map(|a| a.replace("{}", &t.role)));
        }
        Ok(args)
    }

    pub fn read_all_taps(self: &Arc<Self>, core: &Core) {
        let ids: Vec<u32> =
            self.lock().threads.values().filter(|t| t.status == Status::Live && t.agent == "claude").map(|t| t.id).collect();
        for id in ids {
            self.read_taps(core, id);
        }
    }

    pub fn read_taps(self: &Arc<Self>, core: &Core, id: u32) {
        let dir = self.dir.join("taps");
        let take = |name: String| -> Option<String> {
            let (from, to) = (dir.join(&name), dir.join(format!("{name}.read")));
            std::fs::rename(&from, &to).ok()?;
            let text = std::fs::read_to_string(&to).ok();
            let _ = std::fs::remove_file(&to);
            text
        };
        if let Some(status) = take(format!("{id}.status")).and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
            self.reported(core, id, &status);
        }
        for line in take(format!("{id}.events")).unwrap_or_default().lines() {
            if let Ok(event) = serde_json::from_str::<Value>(line) {
                self.happened(core, id, &event);
            }
        }
    }

    fn reported(&self, core: &Core, id: u32, s: &Value) {
        let Ok(t) = self.thread(id) else { return };
        let window = &s["context_window"];
        let info = json!({
            "model": s["model"]["display_name"], "model_id": s["model"]["id"], "effort": s["effort"]["level"],
            "tokens": window["total_input_tokens"], "window": window["context_window_size"], "cost": s["cost"]["total_cost_usd"],
        });
        let session = s["session_id"].as_str().map(str::to_owned);
        let transcript = s["transcript_path"].as_str().map(PathBuf::from);
        if t.info != info || t.session != session {
            self.edit(core, id, |t| {
                t.info = info;
                t.session = session.or(t.session.take());
                t.transcript = transcript.or(t.transcript.take());
            });
        }
        let mut windows = serde_json::Map::new();
        for (key, w) in s["rate_limits"].as_object().into_iter().flatten() {
            windows.insert(key.clone(), json!({ "used": w["used_percentage"], "resets": w["resets_at"] }));
        }
        if !windows.is_empty() {
            self.limits(core, &t, Value::Object(windows));
        }
    }

    pub fn limits(&self, core: &Core, t: &Thread, windows: Value) {
        let key = format!("{}/{}", t.agent, t.account.as_deref().unwrap_or(""));
        let mut saved = self.lock();
        if saved.limits.get(&key).is_some_and(|l| l["windows"] == windows) {
            return;
        }
        saved.limits.insert(key, json!({ "at": now_ms(), "windows": windows }));
        self.dirty.store(true, Ordering::SeqCst);
        let all = saved.limits.clone();
        drop(saved);
        core.emit("limits", all);
    }

    fn happened(self: &Arc<Self>, core: &Core, id: u32, e: &Value) {
        let Ok(t) = self.thread(id) else { return };
        let at = e["at"].as_u64().unwrap_or_else(now_ms);
        match e["hook_event_name"].as_str().unwrap_or("") {
            "PermissionRequest" => {
                let wants = json!({ "tool": e["tool_name"], "detail": crate::chat::detail(&e["tool_input"]) });
                if t.pty.is_some_and(|p| self.waits(p, true, at)) {
                    self.edit(core, id, |t| t.wants = Some(wants));
                }
            }
            "Notification" if QUESTIONS.iter().any(|q| e["notification_type"] == *q) => {
                t.pty.map(|p| self.waits(p, true, at));
            }
            // The event names the kind of failure in `error`.
            "StopFailure" if e["error"] == "rate_limit" => {
                let resets = self.full_until(&t.agent, t.account.as_deref());
                t.pty.inspect(|p| self.finished(*p));
                let go_on = self.lock().settings.get("autoContinue") == Some(&json!(true));
                self.edit(core, id, |t| {
                    t.limited = Some(resets.unwrap_or(0));
                    if let Some(at) = resets.filter(|at| go_on && *at > now_ms() && !t.queue.iter().any(|q| q.after > 0)) {
                        // A minute later, because clocks differ.
                        t.queue.insert(0, Queued::new("Continue where you left off.", at + 60_000));
                    }
                });
            }
            // Typed in the terminal, as far as we know. For a message from here
            // the files were noted before it was sent.
            "UserPromptSubmit" if !t.pty.is_some_and(|p| self.given(p)) => self.mark_turn(core, id),
            "PostToolUse" | "PostToolUseFailure" | "Stop" => {
                t.pty.map(|p| self.waits(p, false, at));
                if e["hook_event_name"] == "Stop" {
                    t.pty.inspect(|p| self.finished(*p));
                }
            }
            _ => {}
        }
    }

    /// When the fullest limit of this account resets, if one is used up.
    fn full_until(&self, agent: &str, account: Option<&str>) -> Option<u64> {
        let saved = self.lock();
        let windows = saved.limits.get(&format!("{agent}/{}", account.unwrap_or("")))?["windows"].as_object()?.clone();
        windows.values().filter(|w| w["used"].as_f64() >= Some(99.0)).filter_map(|w| Some(w["resets"].as_u64()? * 1000)).max()
    }

    /// Refuse new work on an account that is nearly used up, if asked to.
    pub fn guard(&self, agent: &str, account: Option<&str>) -> Res<()> {
        let saved = self.lock();
        let stop = saved.settings.get("guardStop").and_then(Value::as_f64).unwrap_or(0.0);
        if stop <= 0.0 {
            return Ok(());
        }
        let Some(known) = saved.limits.get(&format!("{agent}/{}", account.unwrap_or(""))) else { return Ok(()) };
        for w in known["windows"].as_object().into_iter().flat_map(|w| w.values()) {
            let (used, resets) = (w["used"].as_f64().unwrap_or(0.0), w["resets"].as_u64().unwrap_or(0) * 1000);
            if used >= stop && resets > now_ms() {
                return Err(format!(
                    "This account has used {used:.0}% of a limit, and you asked to stop at {stop:.0}%. Pick another account or agent, or change this under Settings, Limits."
                ));
            }
        }
        Ok(())
    }
}

fn shell_word(path: &str) -> Option<String> {
    if cfg!(windows) {
        // This has to read the same in Git Bash and in PowerShell.
        return (!path.contains([' ', '\'', '$', '&', '('])).then(|| path.replace('\\', "/"));
    }
    Some(format!("'{}'", path.replace('\'', "'\\''")))
}

/// `anonymously tap status|event`, run by the agent. Never fails loudly: it
/// must not get in the agent's way.
pub fn run(kind: &str) {
    let mut raw = String::new();
    let _ = std::io::stdin().take(4 << 20).read_to_string(&mut raw);
    let (dir, id) = (std::env::var_os("ANONYMOUSLY_TAP"), std::env::var("ANONYMOUSLY_THREAD").ok().and_then(|i| i.parse::<u32>().ok()));
    if let (Some(dir), Some(id)) = (dir.map(PathBuf::from), id) {
        if kind == "status" {
            let _ = heddle::write_private(&dir.join(format!("{id}.status")), raw.as_bytes());
        } else if let Ok(mut event) = serde_json::from_str::<Value>(&raw) {
            event["at"] = json!(now_ms());
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("{id}.events"))) {
                let _ = f.write_all(format!("{event}\n").as_bytes());
            }
        }
    }
    if kind == "status" {
        own_status_line(&raw);
    }
}

/// Ours takes the place of the user's own status line, so run theirs too.
fn own_status_line(input: &str) {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home().join(".claude"));
    let Ok(raw) = std::fs::read(dir.join("settings.json")) else { return };
    let settings: Value = serde_json::from_slice(&raw).unwrap_or_default();
    let Some(command) = settings["statusLine"]["command"].as_str() else { return };
    let (shell, flag) = if cfg!(windows) { ("powershell", "-Command") } else { ("sh", "-c") };
    let Ok(mut child) = heddle::helper(shell).args([flag, command]).stdin(Stdio::piped()).spawn() else { return };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input.as_bytes());
    }
    let _ = child.wait();
}
