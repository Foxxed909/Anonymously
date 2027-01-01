//! The project tools beside a thread: files, history, GitHub, scripts, and so on.

use crate::agents::find;
use crate::git;
use crate::loom::{home, Loom, Res};
use crate::system::run;
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

const BIG: u64 = 1 << 20;

/// A path inside `dir`, with links followed, or an error.
fn inside(dir: &Path, rel: &str) -> Res<PathBuf> {
    let outside = || format!("{rel} is outside this folder");
    let rel = Path::new(rel);
    if rel.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(outside());
    }
    let full = dir.join(rel);
    // A new file is judged by the folder it goes into.
    let real = match full.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            let parent = full.parent().ok_or_else(outside)?.canonicalize().map_err(|_| "That folder does not exist".to_string())?;
            parent.join(full.file_name().ok_or_else(outside)?)
        }
    };
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let within = real.strip_prefix(&root).map_err(|_| outside())?;
    if within.components().next().is_some_and(|c| c.as_os_str() == ".git") {
        return Err("Files under .git are left alone".into());
    }
    Ok(real)
}

impl Loom {
    pub fn files(&self, dir: &Path, path: &str) -> Res<Value> {
        let dir = self.known(dir)?;
        let at = if path.is_empty() { dir } else { inside(&dir, path)? };
        let mut list: Vec<(bool, String)> = std::fs::read_dir(at)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| (e.path().is_dir(), e.file_name().to_string_lossy().into_owned()))
            .filter(|(_, n)| n != ".git")
            .collect();
        list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
        Ok(json!(list.into_iter().take(2000).map(|(d, n)| json!({ "name": n, "dir": d })).collect::<Vec<_>>()))
    }

    pub fn find_files(&self, dir: &Path, text: &str) -> Res<Value> {
        let dir = self.known(dir)?;
        let words: Vec<String> = text.to_lowercase().split_whitespace().map(str::to_owned).collect();
        let all = git::run(&dir, &["-c", "core.quotePath=false", "ls-files", "-co", "--exclude-standard"])?;
        // Git still lists files that were deleted but not committed.
        let gone = git::run(&dir, &["-c", "core.quotePath=false", "ls-files", "-d"])?;
        let gone: std::collections::HashSet<&str> = gone.lines().collect();
        let mut hits: Vec<&str> = all.lines().filter(|l| !gone.contains(l)).filter(|l| words.iter().all(|w| l.to_lowercase().contains(w))).collect();
        hits.sort_by_key(|h| h.len());
        hits.truncate(60);
        Ok(json!(hits))
    }

    pub fn read_file(&self, dir: &Path, path: &str) -> Res<Value> {
        let full = inside(&self.known(dir)?, path)?;
        let size = full.metadata().map_err(|e| e.to_string())?.len();
        if size > BIG {
            return Err(format!("This file is too large to show here ({} KB)", size / 1024));
        }
        match String::from_utf8(std::fs::read(&full).map_err(|e| e.to_string())?) {
            Ok(text) if !text.contains('\0') => Ok(json!({ "text": text })),
            _ => Err("This is not a text file".into()),
        }
    }

    /// Save a file, unless it changed since the text in `was` was read.
    pub fn write_file(&self, dir: &Path, path: &str, text: &str, was: Option<&str>) -> Res<()> {
        let full = inside(&self.known(dir)?, path)?;
        let now = std::fs::read_to_string(&full).ok();
        if now.as_deref() != was {
            return Err("This file changed on disk in the meantime. Open it again first.".into());
        }
        std::fs::write(&full, text).map_err(|e| e.to_string())
    }

    pub fn history(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let log = git::run(&dir, &["log", "-60", "--format=%h%x1f%s%x1f%an%x1f%ct%x1f%D"])?;
        let commits: Vec<Value> = log
            .lines()
            .map(|l| {
                let p: Vec<&str> = l.split('\x1f').collect();
                let get = |i: usize| p.get(i).copied().unwrap_or("");
                json!({ "id": get(0), "text": get(1), "who": get(2), "at": get(3).parse::<u64>().unwrap_or(0) * 1000, "refs": get(4) })
            })
            .collect();
        let dirty = git::run(&dir, &["status", "--porcelain"])?.lines().count();
        let ahead = git::run(&dir, &["rev-list", "--count", "@{upstream}..HEAD"]).ok().and_then(|n| n.parse::<u32>().ok());
        let remote = git::run(&dir, &["remote"]).unwrap_or_default().lines().next().map(str::to_owned);
        Ok(json!({ "commits": commits, "dirty": dirty, "ahead": ahead, "branch": git::branch(&dir), "remote": remote }))
    }

    pub fn commit(&self, dir: &Path, message: &str) -> Res<()> {
        let dir = self.known(dir)?;
        if message.trim().is_empty() {
            return Err("Write a commit message first".into());
        }
        let _one = self.git.lock().unwrap();
        let before = git::head(&dir)?;
        git::commit_all(&dir, message.trim())?;
        if git::head(&dir)? == before {
            return Err("There is nothing to commit".into());
        }
        Ok(())
    }

    pub fn push(&self, dir: &Path) -> Res<()> {
        let dir = self.known(dir)?;
        let remote = git::run(&dir, &["remote"])?;
        let remote = remote.lines().find(|r| *r == "origin").or(remote.lines().next()).ok_or("This repository has no remote to push to")?;
        git::run(&dir, &["push", "-u", remote, "HEAD"]).map(drop)
    }

    pub fn gh(&self, dir: &Path, args: &[&str]) -> Res<String> {
        let gh = find("gh", &self.path).ok_or("This needs the GitHub CLI. Install gh and run gh auth login.")?;
        run(&gh, args, dir, &self.path, Duration::from_secs(25))
    }

    pub fn github(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let list = |args: &[&str]| self.gh(&dir, args).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string()));
        let pulls = list(&["pr", "list", "--limit", "30", "--json", "number,title,author,headRefName,isDraft,url,reviewDecision,updatedAt"])?;
        // Issues can be turned off for a repository.
        let issues = list(&["issue", "list", "--limit", "30", "--json", "number,title,author,labels,url,body,updatedAt"]).unwrap_or(json!([]));
        Ok(json!({ "pulls": pulls, "issues": issues }))
    }

    /// Push this thread's branch and open a pull request for it.
    pub fn pull(self: &std::sync::Arc<Self>, core: &heddle::Core, id: u32, title: &str, body: &str, watch: bool) -> Res<String> {
        let t = self.thread(id)?;
        let branch = t.branch.clone().ok_or("Only a thread with its own worktree has a branch to propose")?;
        {
            let _one = self.git.lock().unwrap();
            git::commit_all(&t.dir, title)?;
            if git::head(&t.dir)? == t.base {
                return Err("There is nothing to propose yet: no files changed".into());
            }
        }
        self.push(&t.dir)?;
        let url = match self.gh(&t.dir, &["pr", "create", "--draft", "--title", title, "--body", body, "--head", &branch]) {
            // Pushing already brought the open one up to date.
            Err(e) if e.contains("already exists") => e.split_whitespace().find(|w| w.starts_with("https://")).map(str::to_owned).ok_or(e),
            other => other,
        }?;
        // It is open either way. Its state can also be fetched later.
        if let Err(e) = if watch { self.watch_pull(core, id, true) } else { self.find_pull(core, id) } {
            eprintln!("could not look at the pull request of thread {id}: {e}");
        }
        Ok(url)
    }

    /// Keep a pasted or dropped file where agents can read it, and say where.
    pub fn attach(&self, name: &str, data: &str) -> Res<String> {
        let raw = unbase64(data).ok_or("This file did not arrive in one piece")?;
        let name: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_".contains(c) { c } else { '-' }).collect();
        let name: String = name.trim_start_matches('.').chars().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect();
        let dir = self.dir.join("attachments");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("{}-{}", &crate::tap::uuid()[..8], if name.is_empty() { "file" } else { &name }));
        heddle::write_private(&file, &raw).map_err(|e| e.to_string())?;
        Ok(file.to_string_lossy().into_owned())
    }

    /// Attached files are for the conversation they were sent in, not forever.
    pub fn sweep_attachments(&self) {
        // Agents are told about this folder when they start, so it has to be there.
        let _ = std::fs::create_dir_all(self.dir.join("attachments"));
        for e in std::fs::read_dir(self.dir.join("attachments")).into_iter().flatten().flatten() {
            let age = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
            if age.is_some_and(|a| a > Duration::from_secs(30 * 86400)) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    pub fn scripts(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let mut out: Vec<Value> = vec![];
        let mut add = |name: &str, run: String, from: &str| out.push(json!({ "name": name, "run": run, "from": from }));
        if let Some(pkg) = std::fs::read(dir.join("package.json")).ok().and_then(|r| serde_json::from_slice::<Value>(&r).ok()) {
            let tool = [("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lock", "bun"), ("bun.lockb", "bun")]
                .iter()
                .find(|(f, _)| dir.join(f).is_file())
                .map_or("npm", |t| t.1);
            for name in pkg["scripts"].as_object().into_iter().flat_map(|s| s.keys()).filter(|n| plain_word(n)) {
                add(name, format!("{tool} run {name}"), "package.json");
            }
        }
        for line in std::fs::read_to_string(dir.join("Makefile")).unwrap_or_default().lines() {
            if let Some((name, rest)) = line.split_once(':') {
                if plain_word(name) && !name.starts_with('.') && !rest.starts_with('=') {
                    add(name, format!("make {name}"), "Makefile");
                }
            }
        }
        for (file, tool, names) in [
            ("Cargo.toml", "cargo", &["build", "test", "run", "clippy"][..]),
            ("go.mod", "go", &["build ./...", "test ./..."]),
            ("pyproject.toml", "python -m", &["pytest"]),
        ] {
            if dir.join(file).is_file() {
                names.iter().for_each(|n| add(n, format!("{tool} {n}"), file));
            }
        }
        Ok(json!(out))
    }

    /// Names of the variables in .env files. Values never leave the core.
    pub fn env(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(".env")))
            .collect();
        files.sort();
        let list: Vec<Value> = files
            .iter()
            .map(|p| {
                let text = std::fs::read_to_string(p).unwrap_or_default();
                let vars: Vec<Value> = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.starts_with('#'))
                    .filter_map(|l| l.strip_prefix("export ").unwrap_or(l).split_once('='))
                    .map(|(k, v)| json!({ "name": k.trim(), "set": !v.trim().trim_matches(['"', '\'']).is_empty() }))
                    .collect();
                let name = p.file_name().map(|n| n.to_string_lossy().into_owned());
                let ignored = name.as_ref().is_some_and(|n| git::run(&dir, &["check-ignore", "-q", "--", n]).is_ok());
                json!({ "file": name, "vars": vars, "ignored": ignored })
            })
            .collect();
        Ok(json!(list))
    }

    pub fn docker(&self) -> Res<Value> {
        let docker = find("docker", &self.path).ok_or("Docker is not installed")?;
        let text = run(&docker, &["ps", "-a", "--format", "{{json .}}"], &self.dir, &self.path, Duration::from_secs(8))
            .map_err(|e| if e.contains("daemon") || e.contains("connect") { "Docker is not running".to_string() } else { e })?;
        let all: Vec<Value> = text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .map(|c| json!({ "name": c["Names"], "image": c["Image"], "state": c["State"], "status": c["Status"], "ports": c["Ports"] }))
            .collect();
        Ok(json!(all))
    }

    /// Instruction files agents read, and the tool servers they can use.
    pub fn context(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let files: Vec<Value> = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".mcp.json"]
            .iter()
            .map(|f| json!({ "name": f, "size": dir.join(f).metadata().ok().map(|m| m.len()) }))
            .collect();
        let json_of = |p: PathBuf| std::fs::read(p).ok().and_then(|r| serde_json::from_slice::<Value>(&r).ok()).unwrap_or_default();
        let user = json_of(std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(home).join(".claude.json"));
        let mut servers: Vec<Value> = vec![];
        for (from, list) in [("This project", &json_of(dir.join(".mcp.json"))["mcpServers"]), ("Your account", &user["mcpServers"])] {
            for (name, s) in list.as_object().into_iter().flatten() {
                // Arguments and headers can hold keys, so only the address is shown.
                let to = s["url"].as_str().map(|u| u.split('?').next().unwrap_or("").to_owned()).or(s["command"].as_str().map(str::to_owned));
                servers.push(json!({ "name": name, "to": to, "from": from }));
            }
        }
        Ok(json!({ "files": files, "servers": servers }))
    }

    /// Set-up commands for new worktrees that might suit this project: what the
    /// repository suggests in `.anonymously/project.json`, and a guess from its
    /// lock file. Neither runs unless you choose it.
    pub fn setups(&self, dir: &Path) -> Res<Value> {
        let dir = self.known(dir)?;
        let own = std::fs::read(dir.join(".anonymously").join("project.json")).ok();
        let own = own.and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()).and_then(|v| v["setup"].as_str().map(one_line));
        let guess = [
            ("pnpm-lock.yaml", "pnpm install"),
            ("yarn.lock", "yarn install"),
            ("bun.lock", "bun install"),
            ("bun.lockb", "bun install"),
            ("package-lock.json", "npm ci"),
            ("uv.lock", "uv sync"),
            ("poetry.lock", "poetry install"),
            ("composer.lock", "composer install"),
            ("Gemfile.lock", "bundle install"),
        ]
        .iter()
        .find(|(file, _)| dir.join(file).is_file())
        .map(|g| g.1);
        Ok(json!({ "repo": own.filter(|c| !c.is_empty()), "guess": guess }))
    }

    /// The crew a repository suggests in `.anonymously/crew.json`.
    pub fn repo_crew(&self, dir: &Path) -> Res<Value> {
        let Ok(raw) = std::fs::read(self.known(dir)?.join(".anonymously").join("crew.json")) else { return Ok(Value::Null) };
        serde_json::from_slice(&raw).map_err(|e| format!(".anonymously/crew.json: {e}"))
    }
}

/// What you see has to be all there is, so nothing may hide after a line break.
pub fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_control()).map(str::trim).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ")
}

pub fn unbase64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut have) = (0u32, 0);
    for b in text.trim_end_matches('=').bytes() {
        let six = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        bits = bits << 6 | six as u32;
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    Some(out)
}

fn plain_word(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c)) && !name.starts_with('-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachments_arrive_unchanged() {
        assert_eq!(unbase64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(unbase64("/+8A").unwrap(), [0xff, 0xef, 0]);
        assert!(unbase64("a b").is_none());
    }

    #[test]
    fn a_suggested_command_is_shown_whole() {
        assert_eq!(one_line(" npm ci\n\n curl evil \u{1b}[2K"), "npm ci curl evil [2K");
    }

    #[test]
    fn paths_cannot_leave_the_folder() {
        let dir = std::env::temp_dir().join(format!("anonymously-inside-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        assert!(inside(&dir, "sub/new.txt").is_ok());
        assert!(inside(&dir, "../x").is_err());
        assert!(inside(&dir, "/etc/passwd").is_err());
        assert!(inside(&dir, ".git").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", dir.join("link")).unwrap();
            assert!(inside(&dir, "link/passwd").is_err());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
