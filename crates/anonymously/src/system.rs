//! The machine: battery, disk, ports, and keeping it awake.

use crate::agents::find;
use crate::loom::{Loom, Res};
use serde_json::{json, Value};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Run a program and return what it printed. Gives up after `limit`.
pub fn run(program: &Path, args: &[&str], dir: &Path, path: &str, limit: Duration) -> Res<String> {
    let name = program.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut child = heddle::helper(program)
        .args(args)
        .current_dir(dir)
        .env("PATH", path)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {name}: {e}"))?;
    let drain = |mut from: Box<dyn std::io::Read + Send>| {
        std::thread::spawn(move || {
            let mut out = vec![];
            let _ = from.read_to_end(&mut out);
            String::from_utf8_lossy(&out).trim().to_owned()
        })
    };
    let out = drain(Box::new(child.stdout.take().ok_or("No output")?));
    let err = drain(Box::new(child.stderr.take().ok_or("No output")?));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{name} took too long"));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if status.success() {
        Ok(out)
    } else {
        Err(if err.is_empty() { out } else { err })
    }
}

#[derive(Default)]
pub struct Awake(#[cfg_attr(windows, allow(dead_code))] Mutex<Option<Child>>);

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(flags: u32) -> u32;
}

#[cfg(windows)]
impl Awake {
    /// Hold off sleep while agents work. The screen may still turn off. This
    /// lasts as long as the calling thread, so always call it from the same one.
    pub fn hold(&self, on: bool, _path: &str) {
        const CONTINUOUS: u32 = 0x8000_0000;
        const SYSTEM_REQUIRED: u32 = 1;
        unsafe { SetThreadExecutionState(if on { CONTINUOUS | SYSTEM_REQUIRED } else { CONTINUOUS }) };
    }
}

#[cfg(not(windows))]
impl Awake {
    /// Hold off sleep while agents work.
    pub fn hold(&self, on: bool, path: &str) {
        let mut held = self.0.lock().unwrap();
        if on == held.is_some() {
            return;
        }
        if let Some(mut child) = held.take() {
            let _ = child.kill();
            let _ = child.wait();
            return;
        }
        let parent = std::process::id().to_string();
        // Both helpers end by themselves if this process dies.
        let (program, args) = if cfg!(target_os = "macos") {
            ("caffeinate", vec!["-i".to_string(), "-w".into(), parent])
        } else {
            let wait = format!("while kill -0 {parent} 2>/dev/null; do sleep 5; done");
            let args = ["--what=idle:sleep", "--who=Anonymously", "--why=Agents are working", "sh", "-c", &wait];
            ("systemd-inhibit", args.iter().map(|a| a.to_string()).collect())
        };
        if let Some(program) = find(program, path) {
            *held = heddle::helper(program).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
        }
    }
}

fn battery(path: &str) -> Value {
    if cfg!(target_os = "macos") {
        let Some(pmset) = find("pmset", path) else { return Value::Null };
        let text = run(&pmset, &["-g", "batt"], Path::new("/"), path, Duration::from_secs(3)).unwrap_or_default();
        let Some(at) = text.find('%') else { return Value::Null };
        let digits: String = text[..at].chars().rev().take_while(char::is_ascii_digit).collect::<Vec<_>>().into_iter().rev().collect();
        return json!({ "level": digits.parse::<u8>().ok(), "charging": text.contains("AC Power") });
    }
    let read = |p: &Path, f: &str| std::fs::read_to_string(p.join(f)).map(|s| s.trim().to_owned()).unwrap_or_default();
    std::fs::read_dir("/sys/class/power_supply")
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .find(|p| read(p, "type") == "Battery" && read(p, "scope") != "Device")
        .map(|p| json!({ "level": read(&p, "capacity").parse::<u8>().ok(), "charging": read(&p, "status") != "Discharging" }))
        .unwrap_or(Value::Null)
}

impl Loom {
    pub fn machine(&self) -> Value {
        // The fourth column of POSIX df is what is left, in KB.
        let free = find("df", &self.path)
            .and_then(|df| run(&df, &["-Pk", "."], &self.dir, &self.path, Duration::from_secs(3)).ok())
            .and_then(|t| t.lines().nth(1)?.split_whitespace().nth(3)?.parse::<u64>().ok());
        json!({ "battery": battery(&self.path), "free": free.map(|kb| kb * 1024) })
    }

    pub fn ports(&self) -> Res<Value> {
        let limit = Duration::from_secs(8);
        let mut found: Vec<Value> = vec![];
        if let Some(lsof) = find("lsof", &self.path) {
            // It exits with an error when some processes cannot be read.
            let text = run(&lsof, &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], &self.dir, &self.path, limit).unwrap_or_else(|e| e);
            let (mut pid, mut name) = (0u32, String::new());
            for line in text.lines().filter(|l| l.is_ascii() && !l.is_empty()) {
                match line.split_at(1) {
                    ("p", v) => pid = v.parse().unwrap_or(0),
                    ("c", v) => name = v.to_owned(),
                    ("n", v) => {
                        if let Some(port) = v.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) {
                            found.push(json!({ "port": port, "pid": pid, "name": name }));
                        }
                    }
                    _ => {}
                }
            }
        } else if let Some(ss) = find("ss", &self.path) {
            for line in run(&ss, &["-ltnpH"], &self.dir, &self.path, limit)?.lines() {
                let port = line.split_whitespace().nth(3).and_then(|a| a.rsplit(':').next()?.parse::<u16>().ok());
                let name = line.split('"').nth(1).unwrap_or("");
                let pid = line.split("pid=").nth(1).and_then(|p| p.split(',').next()?.parse::<u32>().ok()).unwrap_or(0);
                found.extend(port.map(|port| json!({ "port": port, "pid": pid, "name": name })));
            }
        } else {
            return Err("This needs lsof or ss, and neither is installed".into());
        }
        found.sort_by_key(|p| p["port"].as_u64());
        found.dedup_by_key(|p| p["port"].as_u64());
        Ok(json!(found))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn windows_is_kept_awake_and_let_go() {
        let awake = Awake::default();
        // Each call returns what was set before it.
        let now = || unsafe { SetThreadExecutionState(0x8000_0000) };
        awake.hold(true, "");
        assert_eq!(now() & 1, 1);
        awake.hold(true, "");
        awake.hold(false, "");
        assert_eq!(now() & 1, 0);
    }
}
