//! The conductor: an ordinary agent that may start and brief other threads
//! through `anonymously ctl`. Whatever it wants to do is shown to you first.

use crate::loom::{now_ms, Create, Loom, Res, Status};
use crate::watch::Mood;
use heddle::Core;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const ROLE: &str = "\
You are the conductor in Anonymously, an app where several coding agents each work in their own Git worktree, called a thread. \
Your job is to split up what the user wants, start agents on the parts, follow their progress and report back. \
Do not edit files yourself; leave that to the threads. Use these shell commands:
  anonymously ctl agents                                   which agents and models are available
  anonymously ctl threads                                  every thread with its state
  anonymously ctl start --agent claude [--model m] \"task\"  start a thread; prints its number
  anonymously ctl say 3 \"text\"                             send thread 3 a message once it is free
  anonymously ctl read 3                                   the last things thread 3 said
  anonymously ctl changes 3                                files thread 3 changed
  anonymously ctl wait 3                                   wait until thread 3 stops working (up to 9 minutes)
The user approves every start and message in the app, so those commands can take a while; a refusal is an answer, not an error to work around. \
Give each thread a complete, self-contained task, because threads cannot see each other or this conversation. \
Merging is up to the user.";

const PATIENCE: Duration = Duration::from_secs(9 * 60);

struct Ask {
    from: u32,
    what: Value,
    at: u64,
    answer: Option<bool>,
}

#[derive(Default)]
pub struct Asks {
    open: Mutex<(u32, BTreeMap<u32, Ask>)>,
    changed: Condvar,
}

impl Asks {
    pub fn list(&self) -> Value {
        let open = self.open.lock().unwrap();
        json!(open
            .1
            .iter()
            .filter(|(_, a)| a.answer.is_none())
            .map(|(id, a)| json!({ "id": id, "from": a.from, "what": a.what, "at": a.at }))
            .collect::<Vec<_>>())
    }

    fn ask(&self, core: &Core, from: u32, what: Value) -> Res<()> {
        let id = {
            let mut open = self.open.lock().unwrap();
            open.0 += 1;
            let id = open.0;
            open.1.insert(id, Ask { from, what, at: now_ms(), answer: None });
            id
        };
        core.emit("asks", self.list());
        if core.windows() == 0 {
            heddle::notify("Anonymously", "The conductor needs you", "It wants to start or message an agent");
        }
        let open = self.open.lock().unwrap();
        let (mut open, _) = self.changed.wait_timeout_while(open, PATIENCE, |o| o.1.get(&id).is_some_and(|a| a.answer.is_none())).unwrap();
        let answer = open.1.remove(&id).and_then(|a| a.answer);
        drop(open);
        core.emit("asks", self.list());
        match answer {
            Some(true) => Ok(()),
            Some(false) => Err("The user said no. Ask them what they would like instead.".into()),
            None => Err("The user has not answered yet. Try again when they are back.".into()),
        }
    }

    pub fn answer(&self, id: u32, yes: bool) -> Res<()> {
        let mut open = self.open.lock().unwrap();
        open.1.get_mut(&id).ok_or("That request has expired")?.answer = Some(yes);
        self.changed.notify_all();
        Ok(())
    }
}

impl Loom {
    /// `anonymously ctl`, called from inside a conductor's terminal.
    pub fn ctl(self: &Arc<Self>, core: &Core, from: u32, args: Vec<String>) -> Res<Value> {
        let boss = self.thread(from)?;
        if !boss.conductor {
            return Err("Only a conductor thread can do this".into());
        }
        let trusted = self.lock().settings.get("conductorTrusted") == Some(&json!(true));
        let ask = |what: Value| if trusted { Ok(()) } else { self.asks.ask(core, from, what) };
        let mut words = args.into_iter();
        let verb = words.next().unwrap_or_default();
        let rest: Vec<String> = words.collect();
        let target = || -> Res<_> {
            let id = rest.first().and_then(|w| w.parse().ok()).ok_or("Which thread? Give its number.")?;
            self.thread(id).ok().filter(|t| t.project == boss.project && t.id != from).ok_or_else(|| format!("There is no thread {id}"))
        };
        let line = |id: u32| -> String {
            let v = self.thread(id).map(|t| t.view()).unwrap_or_default();
            let state = if v["status"] == "live" { &v["mood"] } else { &v["status"] };
            format!("{id}\t{}\t{}\t{}", state.as_str().unwrap_or(""), v["agent"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""))
        };
        let text = match verb.as_str() {
            "agents" => self
                .agents()?
                .iter()
                .filter(|a| a.takes_task() && crate::agents::find(&a.program, &self.path).is_some())
                .map(|a| {
                    let models = a.choices.iter().find(|c| c.id == "model").map(|c| c.values.iter().map(|v| v[0].as_str()).collect::<Vec<_>>());
                    format!("{}\t{}\t{}", a.id, a.name, models.unwrap_or_default().join(" "))
                })
                .collect::<Vec<_>>()
                .join("\n"),
            "threads" => {
                let ids: Vec<u32> =
                    self.lock().threads.values().filter(|t| t.project == boss.project && t.id != from).map(|t| t.id).collect();
                if ids.is_empty() { "No threads yet".into() } else { ids.into_iter().map(line).collect::<Vec<_>>().join("\n") }
            }
            "start" => {
                let (mut agent, mut options, mut task) = (boss.agent.clone(), BTreeMap::new(), vec![]);
                let mut it = rest.iter();
                while let Some(w) = it.next() {
                    match w.as_str() {
                        "--agent" => agent = it.next().ok_or("--agent needs a name")?.clone(),
                        "--model" => drop(options.insert("model".to_string(), it.next().ok_or("--model needs a name")?.clone())),
                        _ => task.push(w.clone()),
                    }
                }
                let task = task.join(" ");
                if task.trim().is_empty() {
                    return Err("Say what the thread should do".into());
                }
                ask(json!({ "do": "start", "agent": agent, "model": options.get("model"), "text": task }))?;
                let made = self.create(core, Create::plain(boss.project.clone(), agent, task, options))?;
                format!("Started thread {}", made["id"])
            }
            "say" => {
                let t = target()?;
                let text = rest[1..].join(" ");
                ask(json!({ "do": "say", "to": t.id, "text": text }))?;
                if self.queue(core, t.id, &text, 0)? { "Sent".into() } else { "It is busy and gets this next".into() }
            }
            "read" => self.last_words(core, &target()?),
            "changes" => {
                let t = target()?;
                let files = crate::git::changes(&t.dir, &t.base, &crate::git::snapshot(&t.dir)?)?;
                files.iter().map(|f| format!("+{} -{}\t{}", f.added.unwrap_or(0), f.removed.unwrap_or(0), f.path)).collect::<Vec<_>>().join("\n")
            }
            "wait" => {
                let id = target()?.id;
                let started = Instant::now();
                while started.elapsed() < PATIENCE {
                    let t = self.thread(id)?;
                    let resting = t.mood != Some(Mood::Working) && t.queue.is_empty() && !t.pty.is_some_and(|p| self.owes(p));
                    if t.status != Status::Live || t.mood == Some(Mood::Asking) || (t.preparing.is_none() && resting) {
                        break;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                }
                line(id)
            }
            _ => return Err("Use one of: agents, threads, start, say, read, changes, wait".into()),
        };
        Ok(json!(text))
    }

    fn last_words(&self, core: &Core, t: &crate::loom::Thread) -> String {
        let chat = self.chat(core, t.id, 0).unwrap_or_default();
        let said: Vec<&str> = chat["items"].as_array().into_iter().flatten().filter(|i| i["kind"] == "said").filter_map(|i| i["text"].as_str()).collect();
        if !said.is_empty() {
            return said[said.len().saturating_sub(3)..].join("\n\n");
        }
        let text = self.text(core, t);
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(60)..].join("\n")
    }
}
