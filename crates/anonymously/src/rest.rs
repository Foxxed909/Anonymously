//! Putting threads out of sight and bringing them back, and side chats.

use crate::loom::{now_ms, title_of, Loom, Res, Status, Thread};
use crate::watch::Mood;
use heddle::Core;
use serde_json::{json, Value};
use std::sync::Arc;

const ROLE: &str = "This is a side chat next to the main work, in the same folder. Answer the question briefly. \
Do not change any files, because the main conversation may be changing them. If something should change, say what.";

impl Loom {
    pub fn sides(&self, id: u32) -> Vec<Thread> {
        self.lock().threads.values().filter(|t| t.side == Some(id)).cloned().collect()
    }

    /// You turned to this thread, so it is back in sight.
    pub fn attend(&self, core: &Core, id: u32) {
        self.edit(core, id, |t| {
            (t.snoozed, t.settled) = (None, None);
            if let Some(p) = &mut t.pull {
                p.rounds = 0;
                // You go on with it after the merge, so it is not put away.
                p.watched &= p.state != "merged";
            }
        });
    }

    /// Put a thread out of sight until then. The agent keeps working.
    pub fn snooze(&self, core: &Core, id: u32, until: Option<u64>) -> Res<()> {
        if self.thread(id)?.mood == Some(Mood::Asking) && until.is_some() {
            return Err("It is waiting for your answer. Give it that first.".into());
        }
        self.edit(core, id, |t| t.snoozed = until);
        Ok(())
    }

    pub fn wake_due(&self, core: &Core) {
        let due = |t: &&Thread| t.snoozed.is_some_and(|at| at > 0 && at <= now_ms());
        let back: Vec<(u32, String)> = self.lock().threads.values().filter(due).map(|t| (t.id, t.title.clone())).collect();
        for (id, title) in back {
            self.edit(core, id, |t| t.snoozed = None);
            self.nudge(core, "A thread is back from its snooze", &title);
        }
    }

    /// Put a thread away as done, or take it out again. Its files, branch and
    /// conversation stay. An idle agent is stopped, because it uses memory.
    pub fn settle(&self, core: &Core, id: u32, yes: bool) -> Res<()> {
        let t = self.thread(id)?;
        if !yes {
            self.edit(core, id, |t| t.settled = None);
            return Ok(());
        }
        let all: Vec<Thread> = self.sides(id).into_iter().chain([t]).collect();
        for t in &all {
            let busy = t.status == Status::Live
                && (t.mood != Some(Mood::Quiet) || t.preparing.is_some() || t.pty.is_some_and(|p| self.owes(p)));
            if busy {
                return Err(format!("“{}” is still busy. Let it finish, or stop it first.", t.title));
            }
            if !t.queue.is_empty() {
                return Err(format!("“{}” still has a message waiting. Send or remove that first.", t.title));
            }
        }
        for t in &all {
            self.stop(core, t.id)?;
        }
        self.edit(core, id, |t| (t.settled, t.snoozed) = (Some(now_ms()), None));
        Ok(())
    }

    /// Merge the answer you prefer, and put the others to the same task away.
    /// Tells how many stay because they are in the middle of something.
    pub fn choose(&self, core: &Core, id: u32, into: &str, others: &[u32]) -> Res<usize> {
        self.merge(core, id, into)?;
        Ok(others.iter().filter(|o| self.put_away(core, **o).is_err()).count())
    }

    /// Unlike for `settle`, a silence that may be a pause is enough: nobody
    /// waits for this answer any more.
    fn put_away(&self, core: &Core, id: u32) -> Res<()> {
        let t = self.thread(id)?;
        if t.status == Status::Live && (t.mood != Some(Mood::Quiet) || t.preparing.is_some()) {
            return Err("It is still busy".into());
        }
        self.halt(core, id)?;
        self.settle(core, id, true)
    }

    /// Ask something next to a thread, without disturbing it. The side chat
    /// knows the conversation so far, and works in the same folder.
    pub fn side(self: &Arc<Self>, core: &Core, id: u32, question: &str) -> Res<Value> {
        let question = question.trim();
        if question.is_empty() {
            return Err("What do you want to ask?".into());
        }
        let parent = self.thread(id)?;
        let agent = self.agents()?.into_iter().find(|a| a.id == parent.agent).ok_or("Unknown agent")?;
        if !agent.takes_task() {
            return Err(format!("{} cannot be asked anything", agent.name));
        }
        if !parent.dir.is_dir() {
            return Err(format!("Its folder is gone: {}", parent.dir.display()));
        }
        crate::agents::installed(&agent, &self.path)?;
        self.guard(&agent.id, parent.account.as_deref())?;
        let mut options = parent.options.clone();
        // It asks before it does anything, whatever the main thread may do.
        options.remove("mode");
        if let Some(mode) = [("codex", "read-only"), ("claude", "manual")].iter().find(|m| m.0 == agent.id) {
            options.insert("mode".into(), mode.1.into());
        }
        let picked = agent.choice_args(&options)?;
        let fork: Option<Vec<String>> = match agent.id.as_str() {
            "claude" => parent
                .session
                .clone()
                .filter(|_| self.transcript(&parent).is_some())
                .map(|s| vec!["--resume".into(), s, "--fork-session".into(), question.into()]),
            "codex" => self.codex_session(&parent).map(|s| vec!["fork".into(), s, format!("{ROLE}\n\n{question}")]),
            _ => None,
        };
        let args = fork.unwrap_or_else(|| agent.start_args(&format!("{}\n\n{ROLE}\n\n{question}", self.brief(&parent, false))));
        let new = {
            let mut saved = self.lock();
            saved.next += 1;
            let new = saved.next;
            let t = Thread {
                id: new,
                title: title_of(question, &agent.name),
                task: question.into(),
                // A side chat of a side chat stands next to it.
                side: Some(parent.side.unwrap_or(id)),
                branch: None,
                created: now_ms(),
                status: Status::Ended,
                finished: None,
                code: None,
                spans: vec![],
                knots: vec![],
                options,
                role: ROLE.into(),
                session: (agent.id == "claude").then(crate::tap::uuid),
                transcript: None,
                queue: vec![],
                info: Value::Null,
                limited: None,
                conductor: false,
                past: vec![],
                since: 0,
                turn: None,
                fresh: false,
                preparing: None,
                snoozed: None,
                settled: None,
                pull: None,
                wants: None,
                pty: None,
                mood: None,
                ..parent
            };
            saved.threads.insert(new, t);
            new
        };
        if let Err(e) = self.launch(core, new, &agent, [picked, args].concat(), 100, 30) {
            self.lock().threads.remove(&new);
            return Err(e);
        }
        Ok(json!(self.thread(new)?.view()))
    }
}
