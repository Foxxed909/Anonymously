//! What the agents' own transcripts say was used, and what that would cost at
//! Anthropic's API prices. Subscriptions are billed differently.

use crate::chat::walk;
use crate::loom::{now_ms, Loom, Res};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

/// Dollars per million tokens: input, output, cache read.
type Price = [f64; 3];

/// First-party API prices as of December 2026. `prices.json` in the data
/// folder adds to or replaces them.
const PRICES: [(&str, Price); 14] = [
    ("claude-fable-5-2", [8.0, 40.0, 0.2]),
    ("claude-fable-5-1", [10.0, 50.0, 0.25]),
    ("claude-fable-5", [10.0, 50.0, 1.0]),
    ("claude-opus-5-6", [4.0, 20.0, 0.2]),
    ("claude-opus-5-5", [4.0, 20.0, 0.2]),
    ("claude-opus-5", [5.0, 25.0, 0.5]),
    ("claude-opus-4-8", [5.0, 25.0, 0.5]),
    ("claude-opus-4-7", [5.0, 25.0, 0.5]),
    ("claude-opus-4-6", [5.0, 25.0, 0.5]),
    ("claude-sonnet-5-6", [2.0, 10.0, 0.1]),
    ("claude-sonnet-5-5", [2.0, 10.0, 0.1]),
    ("claude-sonnet-5", [2.0, 10.0, 0.2]),
    ("claude-sonnet-4-6", [3.0, 15.0, 0.3]),
    ("claude-haiku-4-5", [1.0, 5.0, 0.1]),
];
/// Haiku 5.5 costs five times as much once a prompt passes 100,000 tokens.
const HAIKU: (&str, Price) = ("claude-haiku-5-5", [0.1, 0.5, 0.01]);

#[derive(Default, Clone, Serialize)]
struct Sum {
    input: u64,
    output: u64,
    read: u64,
    written: u64,
    cost: f64,
    /// Tokens of models without a known price.
    unpriced: u64,
}

#[derive(Default, Deserialize)]
struct Usage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_creation: Option<Written>,
    #[serde(default)]
    speed: Option<String>,
}
#[derive(Default, Deserialize)]
struct Written {
    #[serde(default)]
    ephemeral_1h_input_tokens: u64,
}
#[derive(Deserialize)]
struct Message {
    id: String,
    model: String,
    usage: Usage,
}
#[derive(Deserialize)]
struct Line {
    message: Message,
    timestamp: String,
    #[serde(default)]
    cwd: String,
}

fn price(model: &str, own: &BTreeMap<String, Price>) -> Option<Price> {
    // Dated ids are the same model.
    let base = match model.rsplit_once('-') {
        Some((head, tail)) if tail.len() == 8 && tail.bytes().all(|b| b.is_ascii_digit()) => head,
        _ => model,
    };
    own.get(model).or(own.get(base)).copied().or_else(|| PRICES.iter().chain([&HAIKU]).find(|p| p.0 == base).map(|p| p.1))
}

impl Usage {
    fn cost(&self, model: &str, own: &BTreeMap<String, Price>) -> Option<f64> {
        let [input, output, read] = price(model, own)?;
        let prompt = self.input_tokens + self.cache_read_input_tokens + self.cache_creation_input_tokens;
        let factor = if self.speed.as_deref() == Some("fast") {
            2.0
        } else if model.starts_with(HAIKU.0) && prompt > 100_000 {
            5.0
        } else {
            1.0
        };
        let hour = self.cache_creation.as_ref().map_or(0, |c| c.ephemeral_1h_input_tokens).min(self.cache_creation_input_tokens);
        let writes = (self.cache_creation_input_tokens - hour) as f64 * 1.25 + hour as f64 * 2.0;
        let tokens = (self.input_tokens as f64 + writes) * input + self.output_tokens as f64 * output + self.cache_read_input_tokens as f64 * read;
        Some(tokens * factor / 1e6)
    }
}

impl Loom {
    pub fn usage(&self, days: u64) -> Res<Value> {
        let days = days.clamp(1, 366);
        let own: BTreeMap<String, Price> = match std::fs::read(self.dir.join("prices.json")) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|e| format!("prices.json: {e}"))?,
            Err(_) => BTreeMap::new(),
        };
        let mut homes: Vec<PathBuf> = self.account_dir("claude", None).into_iter().collect();
        for (agent, name) in self.lock().accounts.iter().filter(|a| a.0 == "claude") {
            homes.extend(self.account_dir(agent, Some(name)));
        }
        let oldest = SystemTime::now() - Duration::from_secs(days * 86_400);
        let since = now_ms() - days * 86_400_000;
        // A worktree counts towards the repository it belongs to.
        let owners: Vec<(PathBuf, PathBuf)> = self.lock().threads.values().map(|t| (t.dir.clone(), t.project.clone())).collect();
        let (mut by_day, mut by_model, mut by_project) = (BTreeMap::new(), BTreeMap::new(), BTreeMap::new());
        let mut seen: HashSet<u64> = HashSet::new();
        for home in homes {
            let mut files = vec![];
            walk(&home.join("projects"), 4, &mut files);
            for file in files {
                if file.metadata().and_then(|m| m.modified()).is_ok_and(|m| m < oldest) {
                    continue;
                }
                let Ok(open) = std::fs::File::open(&file) else { continue };
                // Every block of one reply repeats its usage; the last is final.
                let mut replies: BTreeMap<u64, Line> = BTreeMap::new();
                for line in BufReader::new(open).split(b'\n').map_while(Result::ok) {
                    if !contains(&line, b"\"usage\"") {
                        continue;
                    }
                    let Ok(line) = serde_json::from_slice::<Line>(&line) else { continue };
                    let mut h = DefaultHasher::new();
                    line.message.id.hash(&mut h);
                    replies.insert(h.finish(), line);
                }
                for (key, l) in replies {
                    // Resumed and moved conversations repeat earlier replies.
                    if millis(&l.timestamp).is_none_or(|t| t < since) || !seen.insert(key) || l.message.model.starts_with('<') {
                        continue;
                    }
                    let u = &l.message.usage;
                    let cost = u.cost(&l.message.model, &own);
                    let dir = PathBuf::from(&l.cwd);
                    let project = owners.iter().find(|o| dir.starts_with(&o.0)).map_or(l.cwd.clone(), |o| o.1.to_string_lossy().into_owned());
                    let sums: [&mut Sum; 3] = [
                        by_day.entry(l.timestamp[..10].to_string()).or_default(),
                        by_model.entry(l.message.model.clone()).or_default(),
                        by_project.entry(project).or_default(),
                    ];
                    for s in sums {
                        s.input += u.input_tokens;
                        s.output += u.output_tokens;
                        s.read += u.cache_read_input_tokens;
                        s.written += u.cache_creation_input_tokens;
                        match cost {
                            Some(c) => s.cost += c,
                            None => s.unpriced += u.input_tokens + u.output_tokens,
                        }
                    }
                }
            }
        }
        Ok(json!({ "days": by_day, "models": by_model, "projects": by_project, "since": since }))
    }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// Milliseconds since 1970 of a UTC time like 2026-12-30T17:21:00.000Z.
pub fn millis(iso: &str) -> Option<u64> {
    let n = |a: usize, b: usize| iso.get(a..b)?.parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let days = y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 2) / 5 + d - 1 - 719_468;
    u64::try_from((days * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?) * 1000).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prices_add_up() {
        let none = BTreeMap::new();
        let u = Usage { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, ..Usage::default() };
        assert_eq!(u.cost("claude-opus-5-6", &none), Some(24.2));
        assert_eq!(u.cost("claude-haiku-4-5-20251001", &none), Some(6.1));
        assert_eq!(u.cost("someone-elses", &none), None);
        let w = Usage {
            cache_creation_input_tokens: 2_000_000,
            cache_creation: Some(Written { ephemeral_1h_input_tokens: 1_000_000 }),
            ..Usage::default()
        };
        assert_eq!(w.cost("claude-sonnet-5-6", &none), Some(6.5));
    }

    #[test]
    fn reads_dates() {
        assert_eq!(millis("1970-01-02T00:00:01.000Z"), Some(86_401_000));
        assert_eq!(millis("2024-02-29T12:00:00.000Z"), Some(1_709_208_000_000));
        assert_eq!(millis("nope"), None);
    }
}
