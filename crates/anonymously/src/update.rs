//! Looks for a newer release. Nothing about you or your work is sent along.

use crate::agents::find;
use crate::loom::Loom;
use crate::system::run;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

const REPO: &str = "Foxxed909/Anonymously";
const VERSION: &str = env!("CARGO_PKG_VERSION");

fn numbers(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.strip_prefix('v').unwrap_or(version).split('.').map(|p| p.parse().ok());
    let all = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(all)
}

/// The version in GitHub's answer, if it is newer than `mine`.
fn newer(answer: &str, mine: &str) -> Option<String> {
    let release: Value = serde_json::from_str(answer).ok()?;
    let found = numbers(release["tag_name"].as_str()?)?;
    (found > numbers(mine)?).then(|| found.map(|n| n.to_string()).join("."))
}

impl Loom {
    /// This version, and a newer one if there is one.
    pub fn update(&self) -> Value {
        let on = self.lock().settings.get("updates") != Some(&json!(false));
        let mut known = self.newest.lock().unwrap();
        if on && known.as_ref().is_none_or(|(next, _)| *next <= Instant::now()) {
            let ask = |program: &str, args: &[&str]| run(&find(program, &self.path)?, args, Path::new(&self.dir), &self.path, Duration::from_secs(12)).ok();
            let path = format!("repos/{REPO}/releases/latest");
            let answer = ask("curl", &["-fsSL", "--max-time", "10", &format!("https://api.github.com/{path}")])
                // Signed in, it is not held back by the limit on requests without an account.
                .or_else(|| ask("gh", &["api", &path]));
            let wait = Duration::from_secs(3600 * if answer.is_some() { 12 } else { 1 });
            *known = Some((Instant::now() + wait, answer.and_then(|a| newer(&a, VERSION))));
        }
        let latest = known.as_ref().filter(|_| on).and_then(|k| k.1.clone());
        let url = latest.as_ref().map(|v| format!("https://github.com/{REPO}/releases/tag/v{v}"));
        json!({ "version": VERSION, "latest": latest, "url": url })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_higher_version_counts() {
        let tag = |t: &str| json!({ "tag_name": t }).to_string();
        assert_eq!(newer(&tag("v0.10.0"), "0.9.3").as_deref(), Some("0.10.0"));
        for old in ["v0.9.3", "v0.9.2", "v1.0", "v1.0.0-beta", "nightly", "v1.0.0/../evil"] {
            assert_eq!(newer(&tag(old), "0.9.3"), None, "{old}");
        }
        assert_eq!(newer("not json", "0.9.3"), None);
    }
}
