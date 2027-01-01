//! Which agent CLIs exist and how each is started.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Something you can pick when starting an agent, such as its model.
#[derive(Clone, Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
    /// Suggested values as [value, label]. Anything else can be typed if `free`.
    #[serde(default)]
    pub values: Vec<[String; 2]>,
    #[serde(default)]
    pub free: bool,
    /// Arguments to add, with `{}` standing for the value.
    pub args: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Agent {
    pub id: String,
    pub name: String,
    /// Program to look for on PATH.
    pub program: String,
    /// Arguments for a fresh start. `{task}` is replaced by the task; an
    /// argument list without it starts the agent with an empty prompt.
    #[serde(default)]
    pub start: Vec<String>,
    /// Arguments that continue the last conversation in the same folder.
    #[serde(default)]
    pub resume: Vec<String>,
    #[serde(default)]
    pub choices: Vec<Choice>,
    /// Arguments that give it standing instructions, with `{}` for the text.
    /// Without this they go in front of the task.
    #[serde(default)]
    pub role: Vec<String>,
    /// Environment variable that moves its settings and sign-in to another
    /// folder. Agents that have one can use several accounts.
    #[serde(default)]
    pub home: Option<String>,
}

fn agent(id: &str, name: &str, program: &str, start: &[&str], resume: &[&str]) -> Agent {
    let own = |list: &[&str]| list.iter().map(|s| s.to_string()).collect();
    Agent { id: id.into(), name: name.into(), program: program.into(), start: own(start), resume: own(resume), ..Agent::default() }
}

fn choice(id: &str, name: &str, free: bool, args: &[&str], values: &[(&str, &str)]) -> Choice {
    Choice {
        id: id.into(),
        name: name.into(),
        free,
        args: args.iter().map(|s| s.to_string()).collect(),
        values: values.iter().map(|(v, l)| [v.to_string(), l.to_string()]).collect(),
    }
}

pub fn built_in() -> Vec<Agent> {
    let shell = if cfg!(windows) { "powershell".into() } else { std::env::var("SHELL").unwrap_or_else(|_| "sh".into()) };
    let levels = [("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high"), ("max", "Max")];
    let mut claude = agent("claude", "Claude Code", "claude", &["{task}"], &["--continue"]);
    claude.choices = vec![
        choice("model", "Model", true, &["--model", "{}"], &[("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku")]),
        choice("effort", "Effort", false, &["--effort", "{}"], &levels),
        choice(
            "mode",
            "Permissions",
            false,
            &["--permission-mode", "{}"],
            &[
                ("manual", "Ask before edits"),
                ("acceptEdits", "Accept edits"),
                ("plan", "Plan only"),
                ("auto", "Auto"),
                ("bypassPermissions", "Never ask"),
            ],
        ),
    ];
    claude.role = vec!["--append-system-prompt".into(), "{}".into()];
    claude.home = Some("CLAUDE_CONFIG_DIR".into());
    let mut codex = agent("codex", "Codex", "codex", &["{task}"], &["resume", "--last"]);
    codex.choices = vec![
        choice("model", "Model", true, &["--model", "{}"], &[]),
        choice("effort", "Effort", false, &["-c", "model_reasoning_effort={}"], &levels[..4]),
        choice(
            "mode",
            "Sandbox",
            false,
            &["--sandbox", "{}"],
            &[("read-only", "Read only"), ("workspace-write", "Write in this folder"), ("danger-full-access", "Full access")],
        ),
    ];
    codex.home = Some("CODEX_HOME".into());
    let mut gemini = agent("gemini", "Gemini", "gemini", &["-i", "{task}"], &["--resume", "latest"]);
    gemini.choices = vec![
        choice("model", "Model", true, &["--model", "{}"], &[]),
        choice(
            "mode",
            "Permissions",
            false,
            &["--approval-mode", "{}"],
            &[("default", "Ask before edits"), ("auto_edit", "Accept edits"), ("yolo", "Never ask")],
        ),
    ];
    let mut opencode = agent("opencode", "OpenCode", "opencode", &["--prompt", "{task}"], &["--continue"]);
    opencode.choices = vec![choice("model", "Model", true, &["--model", "{}"], &[])];
    vec![claude, codex, gemini, opencode, agent("shell", "Shell", &shell, &[], &[])]
}

/// Built-in agents plus the user's own from `agents.json`. An entry with a
/// built-in id replaces it.
pub fn load(file: &Path) -> Result<Vec<Agent>, String> {
    let mut all = built_in();
    let Ok(raw) = std::fs::read(file) else { return Ok(all) };
    let own: Vec<Agent> = serde_json::from_slice(&raw).map_err(|e| format!("{}: {e}", file.display()))?;
    for a in own {
        match all.iter_mut().find(|b| b.id == a.id) {
            Some(slot) => *slot = a,
            None => all.push(a),
        }
    }
    Ok(all)
}

pub fn installed(agent: &Agent, path: &str) -> Result<PathBuf, String> {
    find(&agent.program, path).ok_or_else(|| format!("{} is not installed: no {} on your PATH", agent.name, agent.program))
}

impl Agent {
    /// The task is always a single argument, never part of a shell line.
    pub fn start_args(&self, task: &str) -> Vec<String> {
        let task = task.trim();
        if task.is_empty() {
            // Drop the placeholder together with the flag that introduces it.
            let Some(at) = self.start.iter().position(|a| a.contains("{task}")) else { return self.start.clone() };
            let from = if at > 0 && self.start[at - 1].starts_with('-') { at - 1 } else { at };
            return [&self.start[..from], &self.start[at + 1..]].concat();
        }
        // A leading dash would be read as an option.
        let task = if task.starts_with('-') { format!(" {task}") } else { task.to_owned() };
        self.start.iter().map(|a| a.replace("{task}", &task)).collect()
    }

    /// Arguments for what was picked. A value may not pose as another option.
    pub fn choice_args(&self, picked: &BTreeMap<String, String>) -> Result<Vec<String>, String> {
        let mut out = vec![];
        for c in &self.choices {
            let Some(value) = picked.get(&c.id).map(|v| v.trim()).filter(|v| !v.is_empty()) else { continue };
            if value.starts_with('-') || (!c.free && !c.values.iter().any(|v| v[0] == value)) {
                return Err(format!("{} does not know the {} “{value}”", self.name, c.name.to_lowercase()));
            }
            out.extend(c.args.iter().map(|a| a.replace("{}", value)));
        }
        Ok(out)
    }

    pub fn takes_task(&self) -> bool {
        self.start.iter().any(|a| a.contains("{task}"))
    }
}

pub fn find(program: &str, path: &str) -> Option<PathBuf> {
    let direct = Path::new(program);
    if direct.is_absolute() {
        return runnable(direct).then(|| direct.into());
    }
    let extensions: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| extensions.iter().map(move |ext| dir.join(format!("{program}{ext}"))))
        .find(|p| runnable(p))
}

/// What to start so that the program gets these arguments unchanged.
///
/// Windows runs a batch file through cmd.exe, which cuts an argument at a line
/// break and may run part of it as a command. The batch files that npm makes
/// only start another program, so that one is started instead.
pub fn past_batch(program: PathBuf, args: Vec<String>, path: &str) -> Result<(PathBuf, Vec<String>), String> {
    let batch = program.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    if !batch {
        return Ok((program, args));
    }
    if let Some((real, before)) = std::fs::read_to_string(&program).ok().and_then(|text| npm_target(&program, &text, path)) {
        return Ok((real, [before, args].concat()));
    }
    if args.iter().any(|a| a.contains(['\r', '\n', '"', '&', '|', '<', '>', '^', '%', '!'])) {
        return Err(format!(
            "{} is a batch file, and Windows cannot pass it line breaks or any of \" & | < > ^ % !. Leave them out, or set the agent up with the program that this file starts.",
            program.display()
        ));
    }
    Ok((program, args))
}

/// The program, and its first arguments, that a batch file made by npm, pnpm or Yarn starts.
fn npm_target(batch: &Path, text: &str, path: &str) -> Option<(PathBuf, Vec<String>)> {
    let dir = batch.parent()?;
    let line = text.lines().map(str::trim).rfind(|l| l.ends_with("%*"))?;
    let (before, target) = line.strip_suffix("%*")?.trim_end().strip_suffix('"')?.rsplit_once('"')?;
    let inside = target.strip_prefix("%dp0%\\").or_else(|| target.strip_prefix("%~dp0\\"))?;
    if inside.contains('%') {
        return None;
    }
    let file = inside.split('\\').fold(dir.to_path_buf(), |at, part| at.join(part));
    if !file.is_file() {
        return None;
    }
    match file.extension()?.to_str()? {
        "exe" => Some((file, vec![])),
        "js" | "cjs" | "mjs" if text.contains("_prog=node\"") || line.starts_with("node ") => {
            let own = dir.join("node.exe");
            let node = if own.is_file() { own } else { find("node", path)? };
            // Options for Node itself, from the first line of the script.
            let options = before.rsplit(['"', '&']).next()?.split_whitespace().filter(|w| *w != "node");
            let mut args: Vec<String> = options.map(str::to_owned).collect();
            args.push(file.to_str()?.to_owned());
            Some((node, args))
        }
        _ => None,
    }
}

fn runnable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    meta.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_task_stays_one_argument() {
        let gemini = built_in().remove(2);
        assert_eq!(gemini.start_args("fix \"it\"; rm -rf /"), ["-i", "fix \"it\"; rm -rf /"]);
        assert_eq!(gemini.start_args("  "), Vec::<String>::new());
    }

    #[test]
    fn a_task_cannot_become_an_option() {
        let claude = built_in().remove(0);
        assert_eq!(claude.start_args("--dangerous"), [" --dangerous"]);
    }

    #[test]
    fn choices_become_arguments() {
        let claude = built_in().remove(0);
        let pick = |k: &str, v: &str| BTreeMap::from([(k.to_string(), v.to_string())]);
        assert_eq!(claude.choice_args(&pick("model", "opus")).unwrap(), ["--model", "opus"]);
        assert!(claude.choice_args(&pick("model", "--evil")).is_err());
        assert!(claude.choice_args(&pick("effort", "huge")).is_err());
    }

    #[test]
    fn batch_files_from_npm_are_looked_through() {
        let dir = std::env::temp_dir().join(format!("anonymously-batch-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        for name in ["node.exe", "node_modules/cli.js", "node_modules/cli.exe"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        let start = |line: &str, args: &[&str]| {
            let file = dir.join("agent.cmd");
            std::fs::write(&file, format!("@ECHO off\r\n{line}\r\n")).unwrap();
            past_batch(file, args.iter().map(|a| a.to_string()).collect(), "")
        };
        let task = "one & two\n\"three\"";
        let script = dir.join("node_modules").join("cli.js").to_str().unwrap().to_owned();
        let npm = "SET \"_prog=node\"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\" ";
        assert_eq!(start(&format!("{npm} \"%dp0%\\node_modules\\cli.js\" %*"), &[task]).unwrap(), (dir.join("node.exe"), vec![script.clone(), task.into()]));
        assert_eq!(
            start(&format!("{npm}--no-warnings=DEP0040 \"%dp0%\\node_modules\\cli.js\" %*"), &[task]).unwrap().1,
            ["--no-warnings=DEP0040", &script, task]
        );
        let pnpm = "  \"%~dp0\\node.exe\"  \"%~dp0\\node_modules\\cli.js\" %*\r\n) ELSE (\r\n  node  \"%~dp0\\node_modules\\cli.js\" %*\r\n)";
        assert_eq!(start(pnpm, &[task]).unwrap().1, [script.as_str(), task]);
        assert_eq!(start("\"%dp0%\\node_modules\\cli.exe\"   %*", &[task]).unwrap(), (dir.join("node_modules").join("cli.exe"), vec![task.to_string()]));

        // Anything else is left alone, but never given text that cmd.exe would change or run.
        for other in ["python agent.py %*", "SET \"_prog=bun\"\r\n\"%_prog%\" \"%dp0%\\node_modules\\cli.js\" %*"] {
            assert_eq!(start(other, &["fix it"]).unwrap(), (dir.join("agent.cmd"), vec!["fix it".to_string()]));
            assert!(start(other, &[task]).is_err());
            assert!(start(other, &["100%"]).is_err());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
