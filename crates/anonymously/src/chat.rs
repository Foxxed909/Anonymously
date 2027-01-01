//! Turns the transcripts agents keep into a conversation the UI can draw.

use crate::loom::{now_ms, Loom, Res, Status, Thread};
use heddle::Core;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The most of a long transcript that is read on first look.
const TAIL: u64 = 3 << 20;
const LONG: usize = 6000;

fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// The one thing worth showing about a tool call.
pub fn detail(input: &Value) -> String {
    for key in ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "cmd"] {
        match &input[key] {
            Value::String(s) if !s.is_empty() => return clip(s, 1200),
            Value::Array(a) => return clip(&a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "), 1200),
            _ => {}
        }
    }
    match input {
        Value::Null => String::new(),
        Value::Object(o) if o.is_empty() => String::new(),
        Value::String(s) => clip(s, 1200),
        other => clip(&other.to_string(), 400),
    }
}

/// Text without the parts the agent's own program added.
fn spoken(text: &str) -> String {
    let mut out = text.to_owned();
    for tag in ["system-reminder", "command-message", "local-command-caveat"] {
        while let Some(a) = out.find(&format!("<{tag}>")) {
            let close = format!("</{tag}>");
            let b = out[a..].find(&close).map_or(out.len(), |b| a + b + close.len());
            out.replace_range(a..b, "");
        }
    }
    for tag in ["command-name", "command-args", "local-command-stdout"] {
        out = out.replace(&format!("<{tag}>"), "").replace(&format!("</{tag}>"), " ");
    }
    out.trim().to_owned()
}

fn plain(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// Items from one line of a Claude Code transcript.
fn claude(line: &Value, out: &mut Vec<Value>) {
    if line["isSidechain"] == true || line["isMeta"] == true || line["isCompactSummary"] == true {
        return;
    }
    let at = &line["timestamp"];
    let content = &line["message"]["content"];
    match line["type"].as_str().unwrap_or("") {
        "user" => {
            for part in content.as_array().into_iter().flatten().filter(|p| p["type"] == "tool_result") {
                let text = plain(&part["content"]);
                out.push(json!({ "kind": "result", "id": part["tool_use_id"], "ok": part["is_error"] != true, "text": clip(&text, LONG) }));
            }
            let text = match content {
                Value::String(s) => spoken(s),
                parts => spoken(&parts.as_array().into_iter().flatten().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n")),
            };
            if !text.is_empty() {
                out.push(json!({ "kind": "you", "text": text, "at": at }));
            }
        }
        "assistant" => {
            for part in content.as_array().into_iter().flatten() {
                match part["type"].as_str().unwrap_or("") {
                    "text" if part["text"].as_str().is_some_and(|t| !t.trim().is_empty()) => {
                        out.push(json!({ "kind": "said", "text": part["text"], "at": at }))
                    }
                    "thinking" if part["thinking"].as_str().is_some_and(|t| !t.trim().is_empty()) => {
                        out.push(json!({ "kind": "thought", "text": clip(part["thinking"].as_str().unwrap_or(""), LONG), "at": at }))
                    }
                    "tool_use" => {
                        let input = &part["input"];
                        let mut item = json!({ "kind": "tool", "id": part["id"], "name": part["name"], "detail": detail(input), "at": at });
                        if let (Some(old), Some(new)) = (input["old_string"].as_str(), input["new_string"].as_str()) {
                            item["edit"] = json!([clip(old, LONG), clip(new, LONG)]);
                        } else if let Some(new) = input["content"].as_str() {
                            item["edit"] = json!(["", clip(new, LONG)]);
                        }
                        out.push(item);
                    }
                    _ => {}
                }
            }
        }
        "system" if line["subtype"] == "compact_boundary" => out.push(json!({ "kind": "note", "text": "Earlier messages were summarised to save room", "at": at })),
        _ => {}
    }
}

/// Items from one line of a Codex rollout.
fn codex(line: &Value, out: &mut Vec<Value>) {
    let (p, at) = (&line["payload"], &line["timestamp"]);
    if line["type"] != "response_item" {
        return;
    }
    match p["type"].as_str().unwrap_or("") {
        "message" => {
            let text = plain(&p["content"]);
            let text = text.trim();
            // Codex sends its own set-up as if the user had written it.
            if text.is_empty() || text.starts_with('<') || text.starts_with("# AGENTS.md") {
                return;
            }
            match p["role"].as_str() {
                Some("user") => out.push(json!({ "kind": "you", "text": text, "at": at })),
                Some("assistant") => out.push(json!({ "kind": "said", "text": text, "at": at })),
                _ => {}
            }
        }
        "function_call" | "custom_tool_call" => {
            let raw = p["arguments"].as_str().or(p["input"].as_str()).unwrap_or("");
            let input = serde_json::from_str(raw).unwrap_or_else(|_| json!(raw));
            out.push(json!({ "kind": "tool", "id": p["call_id"], "name": p["name"], "detail": detail(&input), "at": at }));
        }
        "function_call_output" | "custom_tool_call_output" => {
            let text = p["output"].as_str().map(str::to_owned).unwrap_or_else(|| plain(&p["output"]));
            out.push(json!({ "kind": "result", "id": p["call_id"], "ok": true, "text": clip(&text, LONG) }));
        }
        _ => {}
    }
}

fn first_line(file: &Path) -> Option<Value> {
    let mut line = String::new();
    BufReader::new(std::fs::File::open(file).ok()?.take(1 << 20)).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

fn began(first: &Value) -> Option<u64> {
    [&first["payload"]["timestamp"], &first["timestamp"]].iter().find_map(|t| crate::usage::millis(t.as_str()?))
}

fn changed(file: &Path) -> Option<u64> {
    let at = file.metadata().ok()?.modified().ok()?;
    at.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

pub fn walk(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        match e.file_type() {
            Ok(t) if t.is_dir() && depth > 0 => walk(&path, depth - 1, out),
            // A name that is not text could not be written down.
            Ok(t) if t.is_file() && path.extension().is_some_and(|x| x == "jsonl") && path.to_str().is_some() => out.push(path),
            _ => {}
        }
    }
}

impl Loom {
    pub fn transcript(&self, t: &Thread) -> Option<PathBuf> {
        if let Some(path) = t.transcript.clone().filter(|p| p.is_file()) {
            return Some(path);
        }
        let dir = self.account_dir(&t.agent, t.account.as_deref())?;
        if t.agent == "claude" {
            let name = format!("{}.jsonl", t.session.as_ref()?);
            return std::fs::read_dir(dir.join("projects")).ok()?.flatten().map(|e| e.path().join(&name)).find(|p| p.is_file());
        }
        // Another thread may have run in the same folder, and so may you. This
        // one's conversation is the first that began after it did. Those times
        // are read in whole seconds.
        let since = t.since.max(t.created);
        let taken: Vec<PathBuf> = self.lock().threads.values().filter(|o| o.id != t.id).filter_map(|o| o.transcript.clone()).collect();
        // Codex names files by date, so newest first is by name.
        let mut files = vec![];
        walk(&dir.join("sessions"), 4, &mut files);
        files.sort();
        let here = t.dir.to_string_lossy();
        files
            .into_iter()
            .rev()
            .take(200)
            .take_while(|f| changed(f).is_none_or(|at| at + 1000 >= since))
            .filter(|f| !taken.contains(f))
            .filter(|f| first_line(f).is_some_and(|l| l["payload"]["cwd"] == *here && began(&l).or(changed(f)).is_some_and(|at| at + 1000 > since)))
            .last()
    }

    /// Codex's own id for this thread's conversation.
    pub fn codex_session(&self, t: &Thread) -> Option<String> {
        first_line(&self.transcript(t)?)?["payload"]["id"].as_str().map(str::to_owned)
    }

    /// Conversation items from byte `from` of the transcript onwards.
    pub fn chat(&self, core: &Core, id: u32, from: u64) -> Res<Value> {
        let t = self.thread(id)?;
        let Some(path) = self.transcript(&t) else { return Ok(json!({ "has": false, "items": [], "next": 0 })) };
        if t.transcript.as_ref() != Some(&path) {
            let path = path.clone();
            self.edit(core, id, |t| t.transcript = Some(path));
        }
        let (items, next, cut) = read(&path, from, t.agent == "codex").map_err(|e| format!("Could not read the conversation: {e}"))?;
        if t.agent == "codex" && next > from {
            self.codex_limits(core, &t, &path, from);
        }
        Ok(json!({ "has": true, "items": items, "next": next, "cut": cut, "file": path }))
    }

    /// Codex writes how much of its limits is used into the rollout.
    fn codex_limits(&self, core: &Core, t: &Thread, path: &Path, from: u64) {
        let Ok((lines, _, _)) = lines(path, from) else { return };
        let Some(l) = lines.iter().rev().find(|l| l["payload"]["rate_limits"].is_object()) else { return };
        // Another thread of this account may have reported later.
        let known = self.lock().limits.get(&format!("{}/{}", t.agent, t.account.as_deref().unwrap_or(""))).and_then(|l| l["at"].as_u64());
        if l["timestamp"].as_str().and_then(crate::usage::millis).is_some_and(|at| at + 1000 < known.unwrap_or(0)) {
            return;
        }
        let mut windows = serde_json::Map::new();
        for w in ["primary", "secondary"].iter().map(|k| &l["payload"]["rate_limits"][*k]).filter(|w| w.is_object()) {
            let key = if w["window_minutes"].as_u64() > Some(1440) { "seven_day" } else { "five_hour" };
            windows.insert(key.into(), json!({ "used": w["used_percent"], "resets": w["resets_at"] }));
        }
        if !windows.is_empty() {
            self.limits(core, t, Value::Object(windows));
        }
    }

    /// The same after a turn, for a thread nobody is looking at.
    pub fn codex_usage(&self, core: &Core, id: u32) {
        let Ok(t) = self.thread(id) else { return };
        let Some(path) = self.transcript(&t) else { return };
        let end = path.metadata().map_or(0, |m| m.len());
        self.codex_limits(core, &t, &path, end.saturating_sub(256 << 10));
    }

    /// What the next agent needs to know to carry on.
    pub fn brief(&self, t: &Thread, takes_over: bool) -> String {
        let mut text = if takes_over { format!(
            "You are taking over work that another agent ({}) started in this folder. Its file changes are still here; check them with git before you start.\n\n",
            t.agent
        ) } else { "This is what the work in this folder is about.\n\n".into() };
        if !t.task.trim().is_empty() {
            text += &format!("The task:\n{}\n\n", t.task.trim());
        }
        let items = self.transcript(t).and_then(|p| read(&p, 0, t.agent == "codex").ok()).map(|r| r.0).unwrap_or_default();
        let said = |kind: &str, n: usize| -> Vec<String> {
            let all: Vec<&str> = items.iter().filter(|i| i["kind"] == kind).filter_map(|i| i["text"].as_str()).collect();
            all[all.len().saturating_sub(n)..].iter().map(|t| clip(t, 1500)).collect()
        };
        let asked = said("you", 4);
        if asked.len() > 1 {
            text += &format!("What the user said most recently:\n- {}\n\n", asked.join("\n- "));
        }
        if let Some(last) = said("said", 1).pop() {
            text += &format!("The last thing the previous agent said:\n{last}\n\n");
        }
        let tree = crate::git::snapshot(&t.dir).and_then(|tree| crate::git::changes(&t.dir, &t.base, &tree)).unwrap_or_default();
        if !tree.is_empty() {
            let names: Vec<String> = tree.iter().take(40).map(|c| c.path.clone()).collect();
            text += &format!("Files changed so far: {}\n\n", names.join(", "));
        }
        if takes_over { text + "Carry on from there." } else { text.trim_end().into() }
    }

    /// Give the thread to another agent or account, in the same folder.
    pub fn hand_off(self: &Arc<Self>, core: &Core, id: u32, to: crate::Handoff) -> Res<()> {
        let agent = self.agents()?.into_iter().find(|a| a.id == to.agent).ok_or("Unknown agent")?;
        if !agent.takes_task() {
            return Err(format!("{} cannot be given a task", agent.name));
        }
        // Checked before the current agent is stopped.
        crate::agents::installed(&agent, &self.path)?;
        self.guard(&agent.id, to.account.as_deref())?;
        let picked = agent.choice_args(&to.options)?;
        let t = self.thread(id)?;
        if t.status == Status::Merged {
            return Err("This thread is already merged".into());
        }
        let brief = self.brief(&t, true);
        let old = self.transcript(&t);
        self.halt(core, id)?;
        // The same agent under another account can keep the whole conversation.
        let same = t.agent == "claude" && agent.id == "claude";
        let carried = match (same, old, self.account_dir("claude", to.account.as_deref())) {
            (true, Some(from), Some(home)) => {
                let folder = from.parent().and_then(Path::file_name).ok_or("Unexpected transcript folder")?;
                let dir = home.join("projects").join(folder);
                let copy = dir.join(from.file_name().unwrap_or_default());
                if copy != from {
                    std::fs::create_dir_all(&dir).and_then(|_| std::fs::copy(&from, &copy)).map_err(|e| e.to_string())?;
                }
                Some(copy)
            }
            _ => None,
        };
        let session = if agent.id == "claude" { if carried.is_some() { t.session.clone() } else { Some(crate::tap::uuid()) } } else { None };
        let kept = carried.is_some();
        let before = self.thread(id)?;
        self.edit(core, id, |t| {
            t.past.push(t.agent.clone());
            // It was to go on when the other account's limit resets.
            t.queue.retain(|q| q.after == 0);
            t.since = now_ms();
            t.fresh = false;
            (t.agent, t.account, t.options) = (agent.id.clone(), to.account.clone(), to.options.clone());
            (t.session, t.transcript, t.info) = (session.clone(), carried, Value::Null);
        });
        let args = match (&session, kept) {
            (Some(s), true) => vec!["--resume".to_string(), s.clone()],
            _ => agent.start_args(&brief),
        };
        let started = self.launch(core, id, &agent, [picked, args].concat(), 100, 30);
        match started {
            Ok(()) => self.mark_turn(core, id),
            Err(_) => self.edit(core, id, |t| *t = before),
        }
        started
    }

    /// A thread as Markdown.
    pub fn export(&self, core: &Core, id: u32) -> Res<Value> {
        let t = self.thread(id)?;
        let items = self.transcript(&t).and_then(|p| read(&p, 0, t.agent == "codex").ok()).map(|r| r.0).unwrap_or_default();
        let mut md = format!("# {}\n\n{} in {}\n\n", t.title, t.agent, t.project.display());
        if items.is_empty() {
            md += &format!("```\n{}\n```\n", self.text(core, &t).trim());
        }
        for i in &items {
            let text = i["text"].as_str().unwrap_or("");
            match i["kind"].as_str().unwrap_or("") {
                "you" => md += &format!("## You\n\n{text}\n\n"),
                "said" => md += &format!("{text}\n\n"),
                "tool" => md += &format!("- **{}** {}\n\n", i["name"].as_str().unwrap_or(""), clip(i["detail"].as_str().unwrap_or(""), 200).replace('\n', " ")),
                _ => {}
            }
        }
        self.save_export(&format!("thread-{id}.md"), md)
    }

    /// What every thread of a project is up to, as Markdown.
    pub fn digest(&self, project: &Path) -> Res<Value> {
        let threads: Vec<Thread> = self.lock().threads.values().filter(|t| t.project == project).cloned().collect();
        let mut md = format!("# {}\n\n", project.file_name().map(|n| n.to_string_lossy()).unwrap_or_default());
        for t in &threads {
            let state = match (t.status, t.view()["mood"].as_str().unwrap_or("")) {
                (Status::Merged, _) => "merged",
                (Status::Ended, _) => "ended",
                (_, "asking") => "needs you",
                (_, "working") => "working",
                _ => "waiting for you",
            };
            md += &format!("## {} ({state})\n\n", t.title);
            let items = self.transcript(t).and_then(|p| read(&p, 0, t.agent == "codex").ok()).map(|r| r.0).unwrap_or_default();
            if let Some(last) = items.iter().rev().find(|i| i["kind"] == "said").and_then(|i| i["text"].as_str()) {
                md += &format!("{}\n\n", clip(last, 900));
            }
            if let Ok(files) = crate::git::snapshot(&t.dir).and_then(|tree| crate::git::changes(&t.dir, &t.base, &tree)) {
                for f in files.iter().take(20) {
                    md += &format!("- `{}` +{} −{}\n", f.path, f.added.unwrap_or(0), f.removed.unwrap_or(0));
                }
                md += "\n";
            }
        }
        if threads.is_empty() {
            md += "No threads yet.\n";
        }
        self.save_export("digest.md", md)
    }

    fn save_export(&self, name: &str, text: String) -> Res<Value> {
        let dir = self.dir.join("exports");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(name);
        // A conversation can quote secrets, so like everything else here it is only yours to read.
        heddle::write_private(&path, text.as_bytes()).map_err(|e| e.to_string())?;
        Ok(json!({ "path": path, "text": text }))
    }

    /// Keep a picture the window drew, next to the saved conversations.
    pub fn save_picture(&self, name: &str, data: &str) -> Res<Value> {
        let raw = crate::tools::unbase64(data).filter(|r| r.starts_with(b"\x89PNG")).ok_or("This is not a picture")?;
        let dir = self.dir.join("exports");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!("{}.png", crate::loom::slug(name)));
        heddle::write_private(&path, &raw).map_err(|e| e.to_string())?;
        Ok(json!({ "path": path }))
    }
}

/// Whole lines from `from` on, where the next read starts, and whether the
/// beginning was left out.
fn lines(path: &Path, from: u64) -> std::io::Result<(Vec<Value>, u64, bool)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    // A shorter file is a different one.
    let mut start = if from > len { 0 } else { from };
    let cut = start == 0 && len > TAIL;
    if cut {
        start = len - TAIL;
    }
    file.seek(SeekFrom::Start(start))?;
    let mut raw = vec![];
    file.take(len - start).read_to_end(&mut raw)?;
    let end = raw.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    let begin = if cut { raw.iter().position(|b| *b == b'\n').map_or(0, |i| i + 1) } else { 0 };
    let all = raw[begin.min(end)..end].split(|b| *b == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect();
    Ok((all, start + end as u64, cut))
}

fn read(path: &Path, from: u64, is_codex: bool) -> std::io::Result<(Vec<Value>, u64, bool)> {
    let (lines, next, cut) = lines(path, from)?;
    let mut items = vec![];
    for l in &lines {
        if is_codex {
            codex(l, &mut items)
        } else {
            claude(l, &mut items)
        }
    }
    Ok((items, next, cut))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn items(lines: &[Value], parse: fn(&Value, &mut Vec<Value>)) -> Vec<Value> {
        let mut out = vec![];
        lines.iter().for_each(|l| parse(l, &mut out));
        out
    }

    #[test]
    fn reads_claude_code() {
        let got = items(
            &[
                json!({"type":"user","message":{"content":"Fix it<system-reminder>secret</system-reminder>"}}),
                json!({"type":"user","isMeta":true,"message":{"content":"noise"}}),
                json!({"type":"assistant","message":{"content":[{"type":"text","text":"On it"},{"type":"tool_use","id":"a","name":"Edit","input":{"file_path":"x.rs","old_string":"1","new_string":"2"}}]}}),
                json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","is_error":true,"content":[{"type":"text","text":"no"}]}]}}),
            ],
            claude,
        );
        assert_eq!(got[0]["text"], "Fix it");
        assert_eq!(got[1]["text"], "On it");
        assert_eq!((&got[2]["detail"], &got[2]["edit"]), (&json!("x.rs"), &json!(["1", "2"])));
        assert_eq!((&got[3]["ok"], &got[3]["text"]), (&json!(false), &json!("no")));
        assert_eq!(got.len(), 4);
    }

    #[test]
    fn reads_codex() {
        let got = items(
            &[
                json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>x"}]}}),
                json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Hi"}]}}),
                json!({"type":"response_item","payload":{"type":"function_call","name":"shell","call_id":"c","arguments":"{\"command\":[\"ls\",\"-a\"]}"}}),
            ],
            codex,
        );
        assert_eq!(got.len(), 2);
        assert_eq!(got[1]["detail"], "ls -a");
    }

    #[test]
    fn a_half_written_line_waits() {
        let file = std::env::temp_dir().join(format!("anonymously-chat-{}.jsonl", std::process::id()));
        let line = "{\"type\":\"user\",\"message\":{\"content\":\"é\"}}\n";
        std::fs::write(&file, format!("{line}{{\"type\":")).unwrap();
        let (got, next, _) = read(&file, 0, false).unwrap();
        assert_eq!((got.len(), next), (1, line.len() as u64));
        assert_eq!(read(&file, next, false).unwrap().0.len(), 0);
        let _ = std::fs::remove_file(&file);
    }
}
