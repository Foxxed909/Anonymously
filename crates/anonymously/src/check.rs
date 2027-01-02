//! Runs a project's own check, such as its tests, in a thread's worktree, so
//! that several answers to one task can be told apart by more than their looks.

use crate::agents;
use crate::loom::{Loom, Res};
use crate::watch::Text;
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::{Child, Stdio};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(600);
/// How much of the end of the output is read, and how much of that is shown.
const READ: u64 = 64 * 1024;
const SHOWN: usize = 6000;

#[derive(Debug, PartialEq)]
enum End {
    Code(Option<i32>),
    TooLong,
}

impl Loom {
    /// Run `command` where a thread works. Its files are left as the command leaves them.
    pub fn check(&self, id: u32, command: &str) -> Res<Value> {
        let t = self.thread(id)?;
        let command = command.replace(['\r', '\n'], " ");
        if command.trim().is_empty() {
            return Err("Say which command to check with first".into());
        }
        if t.branch.is_none() || !t.dir.is_dir() {
            return Err("Only a thread with its own worktree can be checked".into());
        }
        if t.preparing.is_some() {
            return Err("The set-up is still running. Check it after that.".into());
        }
        let log = self.dir.join("output").join(format!("check-{}.log", crate::tap::uuid()));
        std::fs::create_dir_all(self.dir.join("output")).map_err(|e| e.to_string())?;
        heddle::write_private(&log, b"").map_err(|e| e.to_string())?;
        let since = Instant::now();
        let end = run(command.trim(), &t.dir, &t.project, &self.path, &log, LIMIT);
        let tail = tail(&log);
        let _ = std::fs::remove_file(&log);
        let end = end?;
        Ok(json!({
            "passed": end == End::Code(Some(0)),
            "code": if let End::Code(code) = end { code } else { None },
            "late": end == End::TooLong,
            "ms": since.elapsed().as_millis() as u64,
            "tail": tail,
        }))
    }
}

fn run(command: &str, dir: &Path, project: &Path, path: &str, log: &Path, limit: Duration) -> Res<End> {
    // As for the set-up: cmd puts the command in place itself, quotes and all.
    let (shell, args) = if cfg!(windows) { ("cmd", ["/d", "/c", "%ANONYMOUSLY_CHECK%"]) } else { ("sh", ["-e", "-c", command]) };
    let program = agents::find(shell, path).ok_or_else(|| format!("There is no {shell} here to run the check with"))?;
    let out = std::fs::OpenOptions::new().append(true).open(log).map_err(|e| e.to_string())?;
    let both = out.try_clone().map_err(|e| e.to_string())?;
    let mut c = heddle::helper(program);
    c.args(args).current_dir(dir).stdin(Stdio::null()).stdout(out).stderr(both);
    c.env("PATH", path).env("ANONYMOUSLY_CHECK", command).env("ANONYMOUSLY_PROJECT", project);
    // Test runners stay and watch for changes unless they are told nobody is there.
    c.env("CI", "true");
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    let mut child = c.spawn().map_err(|e| format!("Could not run the check: {e}"))?;
    let until = Instant::now() + limit;
    let end = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(End::Code(status.code())),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(40)),
            Ok(None) => break Ok(End::TooLong),
            Err(e) => break Err(e.to_string()),
        }
    };
    // A server it left behind would be in the way of the next answer's check.
    sweep(&mut child, end == Ok(End::TooLong));
    end
}

/// End everything the check started.
fn sweep(child: &mut Child, running: bool) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    if running {
        #[cfg(windows)]
        let _ = heddle::helper("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// The end of what it printed, as plain text and in whole lines.
fn tail(log: &Path) -> String {
    let mut raw = vec![];
    let Ok(mut file) = std::fs::File::open(log) else { return String::new() };
    let cut = file.metadata().is_ok_and(|m| m.len() > READ);
    if cut {
        let _ = file.seek(SeekFrom::End(-(READ as i64)));
    }
    let _ = file.read_to_end(&mut raw);
    let text = Text::default().feed(&raw).0;
    let text = text.trim_end();
    if !cut && text.len() <= SHOWN {
        return text.trim_start_matches(['\r', '\n']).to_owned();
    }
    let mut from = text.len().saturating_sub(SHOWN);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    text[from..].split_once('\n').map_or(&text[from..], |(_, rest)| rest).to_owned()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn try_out(name: &str, command: &str, limit: u64) -> (End, String, Duration) {
        let log = std::env::temp_dir().join(format!("anonymously-check-{}-{name}.log", std::process::id()));
        std::fs::write(&log, "").unwrap();
        let (dir, path, since) = (std::env::temp_dir(), std::env::var("PATH").unwrap(), Instant::now());
        let end = run(command, &dir, &dir, &path, &log, Duration::from_millis(limit)).unwrap();
        let out = (end, tail(&log), since.elapsed());
        std::fs::remove_file(&log).unwrap();
        out
    }

    #[test]
    fn tells_passing_from_failing() {
        let (end, text, _) = try_out("pass", "echo \"CI is $CI\"; printf '\\033[32mok\\033[0m\\n' >&2", 5000);
        assert_eq!((end, text.as_str()), (End::Code(Some(0)), "CI is true\nok"));
        // The first step that fails ends it, whatever comes after.
        let (end, text, _) = try_out("fail", "echo one; false; echo two", 5000);
        assert_eq!((end, text.as_str()), (End::Code(Some(1)), "one"));
    }

    #[test]
    fn gives_up_on_what_never_ends() {
        let (end, _, took) = try_out("late", "sleep 30 & sleep 30", 200);
        assert_eq!(end, End::TooLong);
        assert!(took < Duration::from_secs(5));
    }

    #[test]
    fn leaves_nothing_running() {
        let (end, text, _) = try_out("left", "sleep 300 & echo $!", 5000);
        assert_eq!(end, End::Code(Some(0)));
        let pid: i32 = text.trim().parse().unwrap();
        // Gone, or dead and waiting for init to notice.
        let gone = (0..40).any(|_| {
            std::thread::sleep(Duration::from_millis(50));
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
            unsafe { libc::kill(pid, 0) != 0 || stat.contains(") Z ") }
        });
        assert!(gone);
    }

    #[test]
    fn shows_the_end_of_a_long_output() {
        let (_, text, _) = try_out("long", "i=0; while [ $i -lt 20000 ]; do echo \"line $i\"; i=$((i+1)); done", 20_000);
        assert!(text.len() <= SHOWN && text.ends_with("line 19999") && text.starts_with("line "));
    }
}
