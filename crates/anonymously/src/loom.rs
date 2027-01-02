//! The app's state: projects, and the threads agents work on.

use crate::pulls::Proposal;
use crate::agents::{self, Agent};
use crate::git;
use crate::watch::{Mood, Text, Watch};
use heddle::{Core, PtySpec};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const APP: &str = crate::APP;
const MAX_DIFF: usize = 400_000;

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Live,
    Ended,
    Merged,
}

/// A checkpoint of a thread's files.
#[derive(Clone, Serialize, Deserialize)]
pub struct Knot {
    pub n: u32,
    pub at: u64,
    pub label: String,
    pub tree: String,
    pub files: usize,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Thread {
    pub id: u32,
    pub project: PathBuf,
    pub title: String,
    pub task: String,
    pub agent: String,
    /// Set when the thread has its own worktree.
    pub branch: Option<String>,
    pub dir: PathBuf,
    pub base: String,
    pub created: u64,
    pub status: Status,
    pub finished: Option<u64>,
    pub code: Option<u32>,
    /// When the agent was printing, as [start, end] in milliseconds.
    pub spans: Vec<[u64; 2]>,
    pub knots: Vec<Knot>,
    /// What was picked for the agent, such as its model.
    #[serde(default)]
    pub options: BTreeMap<String, String>,
    /// Name of the account it runs under; none is the agent's own default.
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub role: String,
    /// The agent's own id for the conversation, when it lets us choose one.
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub transcript: Option<PathBuf>,
    /// Messages to send once the agent is free.
    #[serde(default)]
    pub queue: Vec<Queued>,
    /// What the agent last reported about itself: model, context, cost.
    #[serde(default)]
    pub info: Value,
    /// Set when it ran into a usage limit: when that limit resets, or 0.
    #[serde(default)]
    pub limited: Option<u64>,
    /// May start and brief other threads.
    #[serde(default)]
    pub conductor: bool,
    /// Agents that worked on this before the current one.
    #[serde(default)]
    pub past: Vec<String>,
    /// When the current agent took over. Zero means it always had the thread.
    #[serde(default)]
    pub since: u64,
    /// The files as they were when the agent was last given something to do.
    #[serde(default)]
    pub turn: Option<String>,
    /// The agent has never been started, because its set-up did not finish.
    #[serde(default)]
    pub fresh: bool,
    /// The set-up command that is running before the agent may start.
    #[serde(default)]
    pub preparing: Option<String>,
    /// Out of sight until this time, or with 0 until it needs someone.
    #[serde(default)]
    pub snoozed: Option<u64>,
    /// When you put it away as done. Everything it has is kept.
    #[serde(default)]
    pub settled: Option<u64>,
    /// The thread this one is a side chat of. It works in the same folder.
    #[serde(default)]
    pub side: Option<u32>,
    /// Its pull request on GitHub, as last seen.
    #[serde(default)]
    pub pull: Option<Proposal>,
    /// What it is asking permission for, when it told us.
    #[serde(skip)]
    pub wants: Option<Value>,
    /// Kept after the agent ends so its last output can still be read.
    #[serde(skip)]
    pub pty: Option<u32>,
    #[serde(skip)]
    pub mood: Option<Mood>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Queued {
    /// Tells messages apart when one is sent while you edit another.
    #[serde(default = "queue_id")]
    pub id: u64,
    pub text: String,
    /// Not before this time.
    #[serde(default)]
    pub after: u64,
}

fn queue_id() -> u64 {
    static LAST: Mutex<u64> = Mutex::new(0);
    // Counts on from the time, so ids kept from an earlier run stay unique.
    let mut last = LAST.lock().unwrap();
    *last = now_ms().max(*last + 1);
    *last
}
impl Queued {
    pub fn new(text: &str, after: u64) -> Self {
        Queued { id: queue_id(), text: text.trim().into(), after }
    }
}

impl Thread {
    pub fn view(&self) -> Value {
        let mut v = serde_json::to_value(self).unwrap_or_default();
        v["pty"] = json!(self.pty);
        v["wants"] = json!(self.wants);
        v["mood"] = json!(match self.mood {
            Some(Mood::Working) => "working",
            Some(Mood::Asking) => "asking",
            _ => "quiet",
        });
        v
    }
    fn refs(&self) -> String {
        format!("refs/anonymously/{}", self.id)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct Saved {
    pub next: u32,
    pub projects: Vec<PathBuf>,
    pub threads: BTreeMap<u32, Thread>,
    /// Extra accounts as (agent, name).
    #[serde(default)]
    pub accounts: Vec<(String, String)>,
    /// Usage limits last reported, by "agent/account".
    #[serde(default)]
    pub limits: BTreeMap<String, Value>,
    /// Preferences, crews, snippets and task lists. The UI owns the contents.
    #[serde(default)]
    pub settings: BTreeMap<String, Value>,
}

pub struct Loom {
    saved: Mutex<Saved>,
    watches: Mutex<HashMap<u32, Watch>>,
    /// Paths each thread has changed, as of its last checkpoint or look.
    touched: Mutex<HashMap<u32, Vec<String>>>,
    /// When to ask about each watched pull request next, and whether someone is.
    pub pulls_due: Mutex<HashMap<u32, Instant>>,
    pub pulls_busy: AtomicBool,
    /// A newer version, if there is one, and when to look again.
    pub newest: Mutex<Option<(Instant, Option<String>)>>,
    pub dirty: AtomicBool,
    /// When a window last had the user's attention.
    seen: AtomicU64,
    /// Messages are typed one at a time, or two would run together.
    typing: Mutex<()>,
    /// Git steps that rewrite files or history run one at a time.
    pub git: Mutex<()>,
    pub path: String,
    pub dir: PathBuf,
    pub asks: crate::conduct::Asks,
    pub voice: crate::voice::Voice,
    pub awake: crate::system::Awake,
}

pub type Res<T> = Result<T, String>;

#[derive(Deserialize)]
pub struct Create {
    project: PathBuf,
    task: String,
    agent: String,
    #[serde(default)]
    isolate: bool,
    #[serde(default)]
    options: BTreeMap<String, String>,
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    role: String,
    /// Typed into a shell as soon as it is up.
    #[serde(default)]
    command: String,
    #[serde(default)]
    conductor: bool,
    /// Work in this thread's folder instead.
    #[serde(default)]
    beside: Option<u32>,
    #[serde(default = "cols")]
    cols: u16,
    #[serde(default = "rows")]
    rows: u16,
}
impl Create {
    pub fn plain(project: PathBuf, agent: String, task: String, options: BTreeMap<String, String>) -> Self {
        Create {
            project,
            task,
            agent,
            isolate: true,
            options,
            account: None,
            role: String::new(),
            command: String::new(),
            conductor: false,
            beside: None,
            cols: cols(),
            rows: rows(),
        }
    }
}
fn cols() -> u16 {
    100
}
fn rows() -> u16 {
    30
}

impl Loom {
    pub fn load() -> Res<Arc<Self>> {
        let dir = heddle::data_dir(APP);
        let file = dir.join("state.json");
        let mut saved: Saved = match std::fs::read(&file) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|e| format!("{} is damaged: {e}", file.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Saved::default(),
            Err(e) => return Err(format!("Could not read {}: {e}", file.display())),
        };
        for t in saved.threads.values_mut().filter(|t| t.status == Status::Live) {
            t.status = Status::Ended;
            t.preparing = None;
            t.finished = Some(t.spans.last().map_or(t.created, |s| s[1]));
        }
        Ok(Arc::new(Loom {
            saved: Mutex::new(saved),
            watches: Mutex::default(),
            touched: Mutex::default(),
            pulls_due: Mutex::default(),
            pulls_busy: AtomicBool::new(false),
            newest: Mutex::default(),
            dirty: AtomicBool::new(true),
            seen: AtomicU64::new(0),
            typing: Mutex::default(),
            git: Mutex::default(),
            asks: Default::default(),
            voice: Default::default(),
            awake: Default::default(),
            path: heddle::login_path().or_else(|| std::env::var("PATH").ok()).unwrap_or_default(),
            dir,
        }))
    }

    pub fn lock(&self) -> MutexGuard<'_, Saved> {
        self.saved.lock().unwrap()
    }

    pub fn save(&self) {
        if !self.dirty.swap(false, Ordering::SeqCst) {
            return;
        }
        // Never put nothing in the place of what was saved before.
        let raw = match serde_json::to_vec(&*self.lock()) {
            Ok(raw) => raw,
            Err(e) => return eprintln!("could not write down the state: {e}"),
        };
        if let Err(e) = heddle::write_private(&self.dir.join("state.json"), &raw) {
            eprintln!("could not save state: {e}");
            self.dirty.store(true, Ordering::SeqCst);
        }
    }

    pub fn thread(&self, id: u32) -> Res<Thread> {
        self.lock().threads.get(&id).cloned().ok_or_else(|| "That thread no longer exists".into())
    }

    /// Change a thread, tell the windows, and mark the state for saving.
    pub fn edit(&self, core: &Core, id: u32, change: impl FnOnce(&mut Thread)) {
        let view = {
            let mut saved = self.lock();
            let Some(t) = saved.threads.get_mut(&id) else { return };
            change(t);
            t.view()
        };
        self.dirty.store(true, Ordering::SeqCst);
        core.emit("thread", view);
    }

    pub fn agents(&self) -> Res<Vec<Agent>> {
        agents::load(&self.dir.join("agents.json"))
    }

    pub fn state(&self) -> Res<Value> {
        let (own, problem) = match self.agents() {
            Ok(list) => (list, None),
            Err(e) => (agents::built_in(), Some(e)),
        };
        let agents: Vec<Value> = own
            .iter()
            .map(|a| json!({ "id": a.id, "name": a.name, "found": agents::find(&a.program, &self.path).is_some(), "task": a.takes_task(), "resume": !a.resume.is_empty(), "choices": a.choices, "accounts": a.home.is_some() }))
            .collect();
        // Asks Git about each of them, which every agent would otherwise wait for.
        let projects = self.projects();
        let saved = self.lock();
        let threads: Vec<Value> = saved.threads.values().map(Thread::view).collect();
        Ok(json!({
            "agents": agents, "problem": problem, "projects": projects, "threads": threads, "now": now_ms(),
            "accounts": saved.accounts, "limits": saved.limits, "settings": saved.settings, "asks": self.asks.list(),
            "home": home(),
        }))
    }

    pub fn open_project(&self, path: &str) -> Res<Value> {
        let (root, _) = git::open(&expand(path))?;
        let view = project_view(&root);
        let mut saved = self.lock();
        saved.projects.retain(|p| *p != root);
        saved.projects.insert(0, root);
        self.dirty.store(true, Ordering::SeqCst);
        Ok(view)
    }

    /// The open projects, each with the branch it is on right now.
    pub fn projects(&self) -> Value {
        let paths = self.lock().projects.clone();
        json!(paths.iter().map(|p| project_view(p)).collect::<Vec<_>>())
    }

    /// Folders under a partly typed path, for completion.
    pub fn folders(&self, typed: &str) -> Res<Value> {
        let full = expand(typed);
        let (dir, prefix) = if typed.is_empty() || typed.ends_with('/') || typed.ends_with('\\') || typed == "~" {
            (full, String::new())
        } else {
            let name = full.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            (full.parent().map(Path::to_path_buf).unwrap_or_default(), name)
        };
        let mut found: Vec<(bool, String)> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().is_dir())
            .filter(|e| {
                let name = e.file_name().to_string_lossy().to_lowercase();
                name.starts_with(&prefix) && (prefix.starts_with('.') || !name.starts_with('.'))
            })
            .map(|e| (e.path().join(".git").exists(), e.path().to_string_lossy().into_owned()))
            .collect();
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        found.truncate(40);
        Ok(json!(found.iter().map(|(repo, path)| json!({ "path": path, "repo": repo })).collect::<Vec<_>>()))
    }

    /// The command to run in every new worktree of this project. Only what you
    /// chose yourself is ever run; a repository can merely suggest one.
    fn setup(&self, project: &Path) -> Option<String> {
        let saved = self.lock();
        let command = saved.settings.get("setup")?.get(project.to_string_lossy().as_ref())?.as_str()?.replace(['\r', '\n'], " ");
        Some(command.trim().to_owned()).filter(|c| !c.is_empty())
    }

    pub fn create(self: &Arc<Self>, core: &Core, a: Create) -> Res<Value> {
        let agent = self.agents()?.into_iter().find(|x| x.id == a.agent).ok_or("Unknown agent")?;
        agents::installed(&agent, &self.path)?;
        let (project, _) = git::open(&a.project)?;
        let base = git::head(&project)?;
        self.guard(&agent.id, a.account.as_deref())?;
        let picked = agent.choice_args(&a.options)?;
        let role = if a.conductor { crate::conduct::ROLE.to_owned() } else { a.role.trim().to_owned() };
        let beside = a.beside.map(|id| self.thread(id)).transpose()?;
        let id = {
            let mut saved = self.lock();
            saved.next += 1;
            saved.next
        };
        let title = match (a.command.is_empty(), a.conductor) {
            (false, _) => title_of(&a.command, &agent.name),
            (_, true) if a.task.trim().is_empty() => "Conductor".into(),
            _ => title_of(&a.task, &agent.name),
        };
        let (dir, branch) = if a.isolate {
            let slug = format!("{}-{id}", slug(&title));
            let repo = project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
            let dir = self.dir.join("worktrees").join(repo).join(&slug);
            std::fs::create_dir_all(dir.parent().unwrap_or(&dir)).map_err(|e| e.to_string())?;
            let branch = format!("loom/{slug}");
            let _one = self.git.lock().unwrap();
            git::add_worktree(&project, &dir, &branch)?;
            (dir, Some(branch))
        } else {
            (beside.map_or(project.clone(), |t| t.dir), None)
        };
        let session = (agent.id == "claude").then(crate::tap::uuid);
        let thread = Thread {
            id,
            project: project.clone(),
            title,
            task: a.task.clone(),
            agent: agent.id.clone(),
            branch: branch.clone(),
            dir: dir.clone(),
            base,
            created: now_ms(),
            status: Status::Ended,
            finished: None,
            code: None,
            spans: vec![],
            knots: vec![],
            options: a.options,
            account: a.account,
            role: role.clone(),
            session,
            transcript: None,
            queue: vec![],
            info: Value::Null,
            limited: None,
            conductor: a.conductor,
            past: vec![],
            since: 0,
            turn: None,
            fresh: false,
            preparing: None,
            snoozed: None,
            settled: None,
            side: None,
            pull: None,
            wants: None,
            pty: None,
            mood: None,
        };
        self.lock().threads.insert(id, thread);
        let setup = if a.isolate { self.setup(&project) } else { None };
        let started = match setup {
            Some(command) => self.prepare(core, id, &command, a.cols, a.rows),
            None => self.launch(core, id, &agent, [picked, first_args(&agent, &role, &a.task)].concat(), a.cols, a.rows),
        };
        if let Err(e) = started {
            self.lock().threads.remove(&id);
            if let Some(branch) = branch {
                let _ = git::remove_worktree(&project, &dir, &branch);
            }
            return Err(e);
        }
        let t = self.thread(id)?;
        if let (Some(pty), false) = (t.pty, a.command.is_empty()) {
            core.write_pty(pty, format!("{}\r", a.command.replace(['\r', '\n'], " ")).into_bytes());
        }
        Ok(t.view())
    }

    /// Run the project's set-up command in a new worktree. The agent starts
    /// when it succeeds.
    fn prepare(&self, core: &Core, id: u32, command: &str, cols: u16, rows: u16) -> Res<()> {
        let view = {
            let mut saved = self.lock();
            let t = saved.threads.get_mut(&id).ok_or("That thread no longer exists")?;
            // cmd puts the command in place itself. Passed as an argument, its
            // quotes would be escaped in a way cmd does not understand.
            let (shell, args) = if cfg!(windows) { ("cmd", ["/d", "/c", "%ANONYMOUSLY_SETUP%"]) } else { ("sh", ["-e", "-c", command]) };
            let program = agents::find(shell, &self.path).ok_or_else(|| format!("There is no {shell} here to run the set-up with"))?;
            let env = vec![
                ("PATH".into(), self.path.clone()),
                ("ANONYMOUSLY_SETUP".into(), command.to_owned()),
                ("ANONYMOUSLY_PROJECT".into(), t.project.to_string_lossy().into_owned()),
            ];
            let args = args.iter().map(|a| a.to_string()).collect();
            let pty = core.spawn_pty(PtySpec { program, args, cwd: t.dir.clone(), env, cols, rows })?;
            self.watches.lock().unwrap().insert(pty, Watch::default());
            (t.pty, t.status, t.mood) = (Some(pty), Status::Live, Some(Mood::Working));
            (t.fresh, t.preparing) = (true, Some(command.to_owned()));
            t.view()
        };
        self.dirty.store(true, Ordering::SeqCst);
        core.emit("thread", view);
        Ok(())
    }

    /// Try a set-up that did not finish once more.
    pub fn prepare_again(&self, core: &Core, id: u32) -> Res<()> {
        let t = self.thread(id)?;
        if t.status != Status::Ended || !t.fresh || t.branch.is_none() || !t.dir.is_dir() {
            return Err("There is no set-up to run here".into());
        }
        let command = self.setup(&t.project).ok_or("This project has no set-up command any more")?;
        self.prepare(core, id, &command, cols(), rows())
    }

    /// The set-up is done, so the agent takes its place.
    fn begin(self: &Arc<Self>, core: &Core, id: u32) -> Res<()> {
        let t = self.thread(id)?;
        let agent = self.agents()?.into_iter().find(|x| x.id == t.agent).ok_or("Unknown agent")?;
        let args = [agent.choice_args(&t.options)?, first_args(&agent, &t.role, &t.task)].concat();
        // What the set-up wrote is not the agent's work.
        self.mark_turn(core, id);
        self.launch(core, id, &agent, args, cols(), rows())
    }

    pub fn launch(&self, core: &Core, id: u32, agent: &Agent, args: Vec<String>, cols: u16, rows: u16) -> Res<()> {
        let program = agents::installed(agent, &self.path)?;
        let view = {
            // Held across the spawn so that even an instant exit finds its thread.
            let mut saved = self.lock();
            let t = saved.threads.get_mut(&id).ok_or("That thread no longer exists")?;
            // While preparing, only the end of the set-up leads here.
            if t.status == Status::Live && t.preparing.is_none() {
                return Err("This thread is already running".into());
            }
            if let Some(old) = t.pty.take() {
                core.forget_pty(old);
            }
            let mut env = vec![("PATH".into(), self.path.clone()), ("ANONYMOUSLY_THREAD".into(), id.to_string())];
            env.extend(self.home_env(agent, t.account.as_deref())?);
            // A fork goes on from a conversation, but as a new one.
            let fresh = !args.iter().any(|a| a == "--resume") || args.iter().any(|a| a == "--fork-session");
            let extra = self.tap(agent, t, fresh, &mut env)?;
            // Coming back to a conversation gives it nothing to do yet.
            let task = t.task.trim();
            let given = !task.is_empty() && agent.id != "shell" && args.last().is_some_and(|a| a.trim_end().ends_with(task));
            let (program, args) = agents::past_batch(program, [extra, args].concat(), &self.path)?;
            let pty = core.spawn_pty(PtySpec { program, args, cwd: t.dir.clone(), env, cols, rows })?;
            let mut watch = Watch::of(&agent.id);
            if given {
                watch.expect(Instant::now());
            }
            self.watches.lock().unwrap().insert(pty, watch);
            (t.fresh, t.preparing, t.settled) = (false, None, None);
            t.pty = Some(pty);
            t.status = Status::Live;
            t.mood = Some(Mood::Quiet);
            (t.finished, t.code, t.limited, t.wants) = (None, None, None, None);
            t.view()
        };
        self.dirty.store(true, Ordering::SeqCst);
        core.emit("thread", view);
        Ok(())
    }

    pub fn resume(&self, core: &Core, id: u32) -> Res<()> {
        let t = self.thread(id)?;
        if t.status == Status::Merged {
            return Err("This thread is already merged. Start a new one to keep going.".into());
        }
        if !t.dir.is_dir() {
            return Err(format!("Its folder is gone: {}", t.dir.display()));
        }
        let agent = self.agents()?.into_iter().find(|x| x.id == t.agent).ok_or("Unknown agent")?;
        self.guard(&agent.id, t.account.as_deref())?;
        let picked = agent.choice_args(&t.options)?;
        let same = match (&t.session, agent.id.as_str()) {
            _ if t.fresh => first_args(&agent, &t.role, &t.task),
            (Some(session), "claude") if self.transcript(&t).is_some() => vec!["--resume".into(), session.clone()],
            // Nothing was ever said, so there is no conversation to continue.
            (Some(_), "claude") => agent.start_args(&t.task),
            // "The last one in this folder" may belong to another thread.
            (_, "codex") if agent.resume == ["resume", "--last"] => match self.codex_session(&t) {
                Some(session) => vec!["resume".into(), session],
                None if t.branch.is_none() => first_args(&agent, &t.role, &t.task),
                None => agent.resume.clone(),
            },
            _ => agent.resume.clone(),
        };
        self.launch(core, id, &agent, [picked, same].concat(), cols(), rows())
    }

    pub fn stop(&self, core: &Core, id: u32) -> Res<()> {
        self.edit(core, id, |t| t.pull.iter_mut().for_each(|p| p.watched = false));
        self.end(core, id)
    }

    fn end(&self, core: &Core, id: u32) -> Res<()> {
        // Whoever stops it does not want it to go on by itself later.
        self.edit(core, id, |t| {
            t.preparing = None;
            t.queue.iter_mut().for_each(|q| q.after = 0);
        });
        if let Some(pty) = self.thread(id)?.pty {
            core.stop_pty(pty);
        }
        Ok(())
    }

    pub fn rename(&self, core: &Core, id: u32, title: &str) -> Res<()> {
        let title = title.trim();
        if title.is_empty() {
            return Err("A thread needs a name".into());
        }
        self.edit(core, id, |t| t.title = title.chars().take(80).collect());
        Ok(())
    }

    pub fn halt(&self, core: &Core, id: u32) -> Res<()> {
        self.end(core, id)?;
        for _ in 0..80 {
            if self.thread(id)?.status != Status::Live {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err("The agent did not stop. Try again in a moment.".into())
    }

    pub fn remove(&self, core: &Core, id: u32) -> Res<()> {
        let t = self.thread(id)?;
        if t.branch.is_some() {
            let saved = self.lock();
            let mut beside = saved.threads.values().filter(|o| o.id != id && o.side != Some(id) && o.status == Status::Live && o.dir.starts_with(&t.dir));
            if let Some(other) = beside.next() {
                return Err(format!("“{}” is still running in this thread's folder. Stop it first.", other.title));
            }
        }
        for side in self.sides(id) {
            self.remove(core, side.id)?;
        }
        self.halt(core, id)?;
        let t = self.thread(id)?;
        {
            let _one = self.git.lock().unwrap();
            if let Some(branch) = &t.branch {
                // Only ever a folder this app made.
                if t.dir.starts_with(self.dir.join("worktrees")) {
                    git::remove_worktree(&t.project, &t.dir, branch)?;
                }
            }
            if t.project.is_dir() {
                git::drop_refs(&t.project, &t.refs());
            }
            self.lock().threads.remove(&id);
        }
        if let Some(pty) = t.pty {
            core.forget_pty(pty);
        }
        let _ = std::fs::remove_file(self.output_file(id));
        self.touched.lock().unwrap().remove(&id);
        self.dirty.store(true, Ordering::SeqCst);
        core.emit("removed", id);
        Ok(())
    }

    /// Tie a knot if the files differ from the last one.
    pub fn checkpoint(&self, core: &Core, id: u32, label: &str) -> Res<bool> {
        let _one = self.git.lock().unwrap();
        self.checkpoint_held(core, id, label)
    }

    fn checkpoint_held(&self, core: &Core, id: u32, label: &str) -> Res<bool> {
        let t = self.thread(id)?;
        if t.branch.is_none() || t.preparing.is_some() || !t.dir.is_dir() {
            return Ok(false);
        }
        let tree = git::snapshot(&t.dir)?;
        let last = match t.knots.last() {
            Some(k) => k.tree.clone(),
            None => git::tree_of(&t.dir, &t.base)?,
        };
        if tree == last {
            return Ok(false);
        }
        let n = t.knots.last().map_or(1, |k| k.n + 1);
        git::keep(&t.dir, &tree, &t.base, label, &format!("{}/{n}", t.refs()))?;
        let paths: Vec<String> = git::changes(&t.dir, &t.base, &tree)?.into_iter().map(|c| c.path).collect();
        let knot = Knot { n, at: now_ms(), label: label.into(), tree, files: paths.len() };
        self.touched.lock().unwrap().insert(id, paths);
        self.edit(core, id, |t| t.knots.push(knot));
        Ok(true)
    }

    pub fn restore(&self, core: &Core, id: u32, n: u32) -> Res<()> {
        let _one = self.git.lock().unwrap();
        let t = self.thread(id)?;
        if t.branch.is_none() || t.status == Status::Merged {
            return Err("Only an unmerged thread with its own worktree can go back".into());
        }
        if t.mood == Some(Mood::Working) {
            return Err("The agent is still working. Wait for it to go quiet, or stop it first.".into());
        }
        let knot = t.knots.iter().find(|k| k.n == n).ok_or("That checkpoint no longer exists")?;
        self.checkpoint_held(core, id, "Before going back")?;
        git::restore(&t.dir, &knot.tree)?;
        self.checkpoint_held(core, id, &format!("Back to checkpoint {n}"))?;
        Ok(())
    }

    /// Undo what a thread did to one file. The state before is kept as a checkpoint.
    pub fn revert(&self, core: &Core, id: u32, path: &str) -> Res<()> {
        let _one = self.git.lock().unwrap();
        let t = self.thread(id)?;
        if t.branch.is_none() || t.status == Status::Merged {
            return Err("Only an unmerged thread with its own worktree can undo a file".into());
        }
        if t.mood == Some(Mood::Working) {
            return Err("The agent is still working. Wait for it to go quiet, or stop it first.".into());
        }
        self.checkpoint_held(core, id, "Before undoing a file")?;
        git::revert(&t.dir, &t.base, path)?;
        self.checkpoint_held(core, id, &format!("Undid {path}"))?;
        Ok(())
    }

    fn tree_at(&self, t: &Thread, knot: Option<u32>) -> Res<String> {
        match knot {
            Some(n) => t.knots.iter().find(|k| k.n == n).map(|k| k.tree.clone()).ok_or_else(|| "That checkpoint no longer exists".into()),
            None => git::snapshot(&t.dir),
        }
    }

    /// Find out what each thread had changed, so that a collision is seen
    /// right after a start too.
    pub fn recall(&self) {
        let all: Vec<Thread> = self.lock().threads.values().filter(|t| t.status != Status::Merged && t.dir.is_dir()).cloned().collect();
        for t in all {
            let Some(knot) = t.knots.last() else { continue };
            if let Ok(files) = git::changes(&t.dir, &t.base, &knot.tree) {
                self.touched.lock().unwrap().entry(t.id).or_insert_with(|| files.into_iter().map(|f| f.path).collect());
            }
        }
    }

    /// Remember the files as they are now: what differs from here on is the
    /// agent's latest turn. Waits a moment, but never long, for that to be done.
    pub fn mark_turn(self: &Arc<Self>, core: &Core, id: u32) {
        let Ok(t) = self.thread(id) else { return };
        if t.agent == "shell" || !t.dir.is_dir() {
            return;
        }
        let (loom, core) = (self.clone(), core.clone());
        let (done, wait) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let kept = git::snapshot(&t.dir).and_then(|tree| {
                git::keep(&t.dir, &tree, &t.base, "Before the latest turn", &format!("{}/turn", t.refs()))?;
                Ok(tree)
            });
            match kept {
                Ok(tree) => loom.edit(&core, id, |t| t.turn = Some(tree)),
                Err(e) => eprintln!("could not mark the turn of thread {id}: {e}"),
            }
            drop(done);
        });
        let _ = wait.recv_timeout(Duration::from_millis(400));
    }

    /// Everything a thread changed, or only what its latest turn did.
    pub fn changes(&self, id: u32, knot: Option<u32>, turn: bool) -> Res<Value> {
        let t = self.thread(id)?;
        if !t.dir.is_dir() {
            return Err(format!("Its folder is gone: {}", t.dir.display()));
        }
        let tree = self.tree_at(&t, knot)?;
        let from = t.turn.as_ref().filter(|_| turn).unwrap_or(&t.base);
        let files = git::changes(&t.dir, from, &tree)?;
        if knot.is_none() && !turn {
            self.touched.lock().unwrap().insert(id, files.iter().map(|f| f.path.clone()).collect());
        }
        // Which other unmerged threads of this project changed the same files?
        let others: Vec<u32> = self
            .lock()
            .threads
            .values()
            .filter(|o| o.id != id && o.project == t.project && o.dir != t.dir && o.status != Status::Merged)
            .map(|o| o.id)
            .collect();
        let touched = self.touched.lock().unwrap();
        let mut shared: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
        for f in files.iter().filter(|_| t.status != Status::Merged) {
            let who: Vec<u32> = others.iter().copied().filter(|o| touched.get(o).is_some_and(|p| p.contains(&f.path))).collect();
            if !who.is_empty() {
                shared.insert(&f.path, who);
            }
        }
        Ok(json!({ "from": from, "tree": tree, "files": files, "shared": shared, "into": git::branch(&t.project) }))
    }

    pub fn diff(&self, id: u32, from: &str, tree: &str, path: &str) -> Res<Value> {
        if [from, tree].iter().any(|v| v.is_empty() || !v.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err("Invalid version".into());
        }
        let t = self.thread(id)?;
        let mut text = git::diff(&t.dir, from, tree, path)?;
        let cut = text.len() > MAX_DIFF;
        if cut {
            let mut at = MAX_DIFF;
            while !text.is_char_boundary(at) {
                at -= 1;
            }
            text.truncate(at);
        }
        Ok(json!({ "text": text, "cut": cut }))
    }

    pub fn merge(&self, core: &Core, id: u32, into: &str) -> Res<()> {
        let t = self.thread(id)?;
        let branch = t.branch.clone().ok_or("This thread works directly in the repository, so there is nothing to merge")?;
        if t.status == Status::Merged {
            return Err("This thread is already merged".into());
        }
        let actual = git::branch(&t.project);
        if actual != into {
            return Err(format!("The repository is now on {actual}, not {into}. Look again before merging."));
        }
        // They work in the same folder.
        for side in self.sides(id).iter().filter(|o| o.status == Status::Live) {
            self.halt(core, side.id)?;
        }
        self.halt(core, id)?;
        self.checkpoint(core, id, "Before merging")?;
        {
            let _one = self.git.lock().unwrap();
            git::commit_all(&t.dir, &t.title)?;
            if git::head(&t.dir)? == t.base {
                return Err("There is nothing to merge yet: no files changed".into());
            }
            git::merge(&t.project, &branch, &format!("Merge thread: {}", t.title))?;
        }
        self.edit(core, id, |t| {
            t.status = Status::Merged;
            t.pull.iter_mut().for_each(|p| p.watched = false);
            t.finished = Some(now_ms());
        });
        Ok(())
    }

    /// Tell several agents the same. One that has a question open gets it after
    /// that is answered, because Enter would answer it.
    pub fn tell(self: &Arc<Self>, core: &Core, ids: &[u32], text: &str) -> Res<Value> {
        if text.trim().is_empty() {
            return Err("There is nothing to send".into());
        }
        let (mut now, mut later) = (vec![], 0);
        for id in ids {
            // It may have asked since the last look.
            self.read_taps(core, *id);
            let Ok(t) = self.thread(*id) else { continue };
            let Some(pty) = t.pty.filter(|_| t.status == Status::Live) else { continue };
            if t.preparing.is_some() || !self.ready_or_busy(pty) || self.watched(pty, |w| w.blocked()) {
                self.edit(core, *id, |t| t.queue.push(Queued::new(text, 0)));
                later += 1;
            } else {
                now.push(*id);
            }
        }
        if now.is_empty() && later == 0 {
            return Err("That agent is not running. Continue it first.".into());
        }
        let sent = if now.is_empty() { 0 } else { self.say(core, &now, text)? };
        Ok(json!({ "sent": sent, "later": later }))
    }

    /// Type the same text into several agents and press Enter.
    fn say(self: &Arc<Self>, core: &Core, ids: &[u32], text: &str) -> Res<usize> {
        let live: Vec<(Thread, u32)> = ids
            .iter()
            .filter_map(|id| self.thread(*id).ok().filter(|t| t.status == Status::Live && t.preparing.is_none()))
            .filter_map(|t| Some((t.pty?, t)).map(|(pty, t)| (t, pty)))
            .collect();
        let text = text.trim().replace('\x1b', "");
        if text.is_empty() {
            return Err("There is nothing to send".into());
        }
        if live.is_empty() {
            return Err("That agent is not running. Continue it first.".into());
        }
        let body = if text.contains('\n') { format!("\x1b[200~{text}\x1b[201~") } else { text };
        for (t, pty) in &live {
            // A message to an agent in the middle of something belongs to that turn.
            if !self.watched(*pty, |w| w.mood(Instant::now()) == Mood::Working) {
                self.mark_turn(core, t.id);
            }
        }
        let _one = self.typing.lock().unwrap();
        for (_, pty) in &live {
            self.input(*pty, Some(b"\r"));
            self.watched(*pty, |w| w.expect(Instant::now()));
            core.write_pty(*pty, body.as_bytes());
        }
        // Agents treat an Enter that arrives with the text as part of a paste.
        std::thread::sleep(Duration::from_millis(120));
        for (_, pty) in &live {
            core.write_pty(*pty, &b"\r"[..]);
        }
        Ok(live.len())
    }

    /// Send now if the agent is free, or as soon as it is.
    pub fn queue(self: &Arc<Self>, core: &Core, id: u32, text: &str, after: u64) -> Res<bool> {
        let t = self.thread(id)?;
        if text.trim().is_empty() {
            return Err("There is nothing to send".into());
        }
        if t.status == Status::Merged {
            return Err("This thread is already merged. Start a new one to keep going.".into());
        }
        let ready = t.preparing.is_none() && t.pty.is_some_and(|p| self.ready(p) && !self.watched(p, |w| w.blocked()));
        if t.status == Status::Live && t.mood == Some(Mood::Quiet) && ready && t.queue.is_empty() && after <= now_ms() {
            if t.limited.is_some() {
                self.edit(core, id, |t| t.limited = None);
            }
            return self.say(core, &[id], text).map(|_| true);
        }
        self.edit(core, id, |t| t.queue.push(Queued::new(text, after)));
        Ok(false)
    }

    /// Take a waiting message off the queue.
    pub fn unqueue(&self, core: &Core, id: u32, message: u64) -> Res<Queued> {
        let mut taken = None;
        self.edit(core, id, |t| {
            if let Some(at) = t.queue.iter().position(|q| q.id == message) {
                taken = Some(t.queue.remove(at));
            }
        });
        taken.ok_or_else(|| "That message has already been sent or removed".into())
    }

    /// Change the words of a waiting message.
    pub fn reword(&self, core: &Core, id: u32, message: u64, text: &str) -> Res<()> {
        if text.trim().is_empty() {
            return self.unqueue(core, id, message).map(drop);
        }
        let mut found = false;
        self.edit(core, id, |t| {
            if let Some(q) = t.queue.iter_mut().find(|q| q.id == message) {
                q.text = text.trim().into();
                found = true;
            }
        });
        if found { Ok(()) } else { Err("That message has already been sent or removed".into()) }
    }

    /// Send a waiting message without waiting for the agent to finish.
    pub fn send_now(self: &Arc<Self>, core: &Core, id: u32, message: u64) -> Res<()> {
        self.read_taps(core, id);
        let t = self.thread(id)?;
        if t.preparing.is_some() {
            return Err("The set-up is still running. The message goes out after that.".into());
        }
        if t.status == Status::Merged {
            return Err("This thread is already merged. Start a new one to keep going.".into());
        }
        let Some(pty) = t.pty.filter(|_| t.status == Status::Live) else {
            // First in line, and sent as soon as the agent is up again.
            let mut first = self.unqueue(core, id, message)?;
            first.after = 0;
            self.edit(core, id, |t| t.queue.insert(0, first));
            return self.resume(core, id);
        };
        if self.watched(pty, |w| w.prompts()) {
            return Err("The agent is waiting for an answer. Give it that first.".into());
        }
        if !self.ready_or_busy(pty) {
            return Err("The agent is still starting. The message goes out after that.".into());
        }
        let taken = self.unqueue(core, id, message)?;
        self.edit(core, id, |t| t.limited = None);
        if let Err(e) = self.say(core, &[id], &taken.text) {
            self.edit(core, id, |t| t.queue.insert(0, taken));
            return Err(e);
        }
        Ok(())
    }

    /// Ask one terminal's watch something. False if there is none.
    fn watched<T: Default>(&self, pty: u32, ask: impl FnOnce(&mut Watch) -> T) -> T {
        self.watches.lock().unwrap().get_mut(&pty).map(ask).unwrap_or_default()
    }

    pub fn owes(&self, pty: u32) -> bool {
        self.watched(pty, |w| w.owes(Instant::now()))
    }

    /// Did the message an agent just reported come from here?
    pub fn given(&self, pty: u32) -> bool {
        self.watched(pty, |w| w.given())
    }

    pub fn finished(&self, pty: u32) {
        self.watched(pty, |w| w.finished());
    }

    fn output_file(&self, id: u32) -> PathBuf {
        self.dir.join("output").join(format!("{id}.log"))
    }

    /// Keep the end of what a run printed, so it survives the core.
    pub fn keep_output(&self, core: &Core, id: u32, pty: u32) {
        let all = core.scrollback(pty);
        let _ = std::fs::create_dir_all(self.dir.join("output"));
        let _ = heddle::write_private(&self.output_file(id), &all[all.len().saturating_sub(400_000)..]);
    }

    pub fn keep_all_output(&self, core: &Core) {
        let live: Vec<_> =
            self.lock().threads.values().filter(|t| t.status == Status::Live).filter_map(|t| Some((t.id, t.pty?))).collect();
        for (id, pty) in live {
            self.keep_output(core, id, pty);
        }
    }

    pub fn old_output(&self, id: u32) -> Res<String> {
        std::fs::read(self.output_file(id))
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .map_err(|_| "The output of this run is no longer kept.".into())
    }

    /// Plain text of everything a thread printed.
    pub fn text(&self, core: &Core, t: &Thread) -> String {
        let raw = match t.pty {
            Some(pty) => core.scrollback(pty),
            None => std::fs::read(self.output_file(t.id)).unwrap_or_default(),
        };
        Text::default().feed(&raw).0
    }

    /// Lines matching `query` in everything agents printed, ended ones included.
    pub fn find(&self, core: &Core, query: &str) -> Value {
        let query = query.trim().to_lowercase();
        if query.len() < 2 {
            return json!([]);
        }
        let all: Vec<Thread> = self.lock().threads.values().cloned().collect();
        let mut hits = vec![];
        for t in all {
            let text = self.text(core, &t);
            let mut seen = vec![];
            for line in text.lines().rev().map(str::trim).filter(|l| l.to_lowercase().contains(&query)) {
                let line: String = line.chars().take(200).collect();
                if !seen.contains(&line) {
                    seen.push(line);
                }
                if seen.len() == 5 {
                    break;
                }
            }
            hits.extend(seen.into_iter().map(|line| json!({ "id": t.id, "line": line })));
        }
        json!(hits)
    }

    pub fn output(&self, pty: u32, data: &[u8]) {
        if let Some(w) = self.watches.lock().unwrap().get_mut(&pty) {
            w.output(data, Instant::now());
        }
    }

    pub fn input(&self, pty: u32, typed: Option<&[u8]>) {
        if let Some(w) = self.watches.lock().unwrap().get_mut(&pty) {
            w.touch(Instant::now());
            if let Some([b'\x1b' | b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z'] | [.., b'\r']) = typed {
                w.answered(Instant::now());
            }
        }
    }

    pub fn exited(self: &Arc<Self>, core: &Core, pty: u32, code: u32) {
        self.watches.lock().unwrap().remove(&pty);
        let Some(id) = self.lock().threads.values().find(|t| t.pty == Some(pty)).map(|t| t.id) else { return };
        self.keep_output(core, id, pty);
        self.read_taps(core, id);
        if code == 0 && self.thread(id).is_ok_and(|t| t.preparing.is_some()) {
            match self.begin(core, id) {
                Ok(()) => return,
                Err(e) => {
                    eprintln!("thread {id} could not start after its set-up: {e}");
                    self.nudge(core, "A thread could not start", &e);
                }
            }
        }
        self.edit(core, id, |t| {
            t.preparing = None;
            t.mood = None;
            t.wants = None;
            t.status = Status::Ended;
            t.finished = Some(now_ms());
            t.code = Some(code);
            // More than 128 means it was stopped from outside.
            if (1..=128).contains(&code) {
                t.snoozed = None;
            }
        });
        self.checkpoint_soon(core, id);
    }

    fn checkpoint_soon(self: &Arc<Self>, core: &Core, id: u32) {
        let (loom, core) = (self.clone(), core.clone());
        std::thread::spawn(move || {
            if let Err(e) = loom.checkpoint(&core, id, "Went quiet") {
                eprintln!("checkpoint failed for thread {id}: {e}");
            }
        });
    }

    /// Runs four times a second: turns raw output into moods and pulses.
    pub fn tick(self: &Arc<Self>, core: &Core) {
        self.wake_due(core);
        self.continue_due(core);
        let now = Instant::now();
        let seen: HashMap<u32, (Mood, usize)> =
            self.watches.lock().unwrap().iter_mut().map(|(pty, w)| (*pty, (w.mood(now), std::mem::take(&mut w.bytes)))).collect();
        if seen.is_empty() {
            return;
        }
        let live: Vec<_> = self
            .lock()
            .threads
            .values()
            .filter_map(|t| Some((t.id, t.pty?, t.mood, t.title.clone(), t.agent.clone(), !t.queue.is_empty(), t.preparing.is_some(), t.snoozed.is_some())))
            .collect();
        let mut pulses = BTreeMap::new();
        for (id, pty, before, title, agent, busy, preparing, snoozed) in live {
            let Some(&(mood, bytes)) = seen.get(&pty) else { continue };
            // An installer can be silent for a long time.
            let mood = if preparing && mood == Mood::Quiet { Mood::Working } else { mood };
            if bytes > 0 && mood == Mood::Working {
                pulses.insert(id, bytes);
                let at = now_ms();
                let mut saved = self.lock();
                if let Some(t) = saved.threads.get_mut(&id) {
                    match t.spans.last_mut() {
                        // The clock can be set back while an agent works.
                        Some(last) if before == Some(Mood::Working) || at.saturating_sub(last[1]) < 2000 => last[1] = at.max(last[1]),
                        _ => t.spans.push([at, at + 1]),
                    }
                    // Merge the oldest pair rather than grow without limit.
                    if t.spans.len() > 400 {
                        let first = t.spans.remove(0);
                        t.spans[0][0] = first[0];
                    }
                }
                self.dirty.store(true, Ordering::SeqCst);
            }
            if before == Some(Mood::Quiet) && mood == Mood::Quiet && self.ready(pty) {
                self.send_next(core, id);
            }
            if before != Some(mood) {
                self.edit(core, id, |t| {
                    t.mood = Some(mood);
                    if mood == Mood::Asking {
                        t.snoozed = None;
                    } else {
                        t.wants = None;
                    }
                });
                if before == Some(Mood::Working) {
                    self.checkpoint_soon(core, id);
                    if agent == "codex" {
                        let (loom, core) = (self.clone(), core.clone());
                        std::thread::spawn(move || loom.codex_usage(&core, id));
                    }
                }
                if mood == Mood::Asking {
                    self.nudge(core, "An agent needs you", &title);
                } else if mood == Mood::Quiet && before == Some(Mood::Working) && agent != "shell" && !busy && !snoozed {
                    self.nudge(core, "An agent is done", &title);
                }
            }
        }
        if !pulses.is_empty() {
            core.emit("pulse", pulses);
        }
    }

    /// Is something planned that the core has to be there for?
    pub fn pending(&self) -> bool {
        let waits = |t: &Thread| t.status == Status::Ended && t.queue.iter().any(|q| q.after > 0);
        self.lock().threads.values().any(|t| waits(t) || t.pull.as_ref().is_some_and(|p| p.watched))
    }

    /// Start threads again whose message is due, such as after a usage limit
    /// reset. It may have come due while the app was closed.
    fn continue_due(self: &Arc<Self>, core: &Core) {
        let due: Vec<(u32, String)> = self
            .lock()
            .threads
            .values_mut()
            .filter(|t| t.status == Status::Ended && t.queue.iter().any(|q| q.after > 0 && q.after <= now_ms()))
            .map(|t| {
                // Tried once. The message stays and waits for you if that fails.
                t.queue.iter_mut().filter(|q| q.after <= now_ms()).for_each(|q| q.after = 0);
                (t.id, t.title.clone())
            })
            .collect();
        for (id, title) in due {
            self.dirty.store(true, Ordering::SeqCst);
            let (loom, core) = (self.clone(), core.clone());
            std::thread::spawn(move || {
                if let Err(e) = loom.resume(&core, id) {
                    eprintln!("thread {id} could not continue by itself: {e}");
                    loom.edit(&core, id, |_| ());
                    loom.nudge(&core, "A thread could not continue", &title);
                }
            });
        }
    }

    fn send_next(self: &Arc<Self>, core: &Core, id: u32) {
        let next = {
            let mut saved = self.lock();
            let Some(t) = saved.threads.get_mut(&id) else { return };
            if t.queue.first().is_none_or(|q| q.after > now_ms()) {
                return;
            }
            // Working until proven otherwise, so the next message waits its turn.
            t.mood = Some(Mood::Working);
            t.queue.remove(0)
        };
        self.edit(core, id, |t| t.limited = None);
        let (loom, core) = (self.clone(), core.clone());
        std::thread::spawn(move || {
            // It may have ended in the meantime. Then the message waits for the next run.
            if loom.say(&core, &[id], &next.text).is_err() {
                loom.edit(&core, id, |t| t.queue.insert(0, next));
            }
        });
    }

    /// Started and past its first silence, or well into something.
    fn ready_or_busy(&self, pty: u32) -> bool {
        self.watched(pty, |w| w.settled(Instant::now()))
    }

    fn ready(&self, pty: u32) -> bool {
        self.watches.lock().unwrap().get(&pty).is_some_and(|w| w.ready(Instant::now()))
    }

    /// A window says whether it is being looked at. It repeats that while it is.
    pub fn looking(&self, yes: bool) {
        self.seen.store(if yes { now_ms() } else { 0 }, Ordering::Relaxed);
    }

    /// Tell someone who is looking elsewhere, if they want to be told.
    pub fn nudge(&self, core: &Core, title: &str, body: &str) {
        let wanted = self.lock().settings.get("notify") != Some(&json!(false));
        let away = core.windows() == 0 || now_ms().saturating_sub(self.seen.load(Ordering::Relaxed)) > 30_000;
        if wanted && away {
            heddle::notify("Anonymously", title, body);
        }
    }

    /// The agent itself said it needs an answer.
    /// `at` is when it said so. False if you have answered since.
    pub fn waits(&self, pty: u32, yes: bool, at: u64) -> bool {
        let now = Instant::now();
        let when = now.checked_sub(Duration::from_millis(now_ms().saturating_sub(at))).unwrap_or(now);
        self.watches.lock().unwrap().get_mut(&pty).is_some_and(|w| w.reported(yes, when))
    }

    pub fn set(&self, core: &Core, key: String, value: Value) -> Res<()> {
        self.lock().settings.insert(key.clone(), value.clone());
        self.dirty.store(true, Ordering::SeqCst);
        core.emit("setting", json!({ "key": key, "value": value }));
        Ok(())
    }

    /// The picture behind the window, as a data URL, or nothing. It has a file
    /// of its own because the state is written often.
    pub fn wallpaper(&self) -> String {
        std::fs::read_to_string(self.dir.join("wallpaper.txt")).unwrap_or_default()
    }

    pub fn set_wallpaper(&self, core: &Core, picture: &str) -> Res<()> {
        let file = self.dir.join("wallpaper.txt");
        if picture.is_empty() {
            let _ = std::fs::remove_file(file);
            return self.set(core, "wallpaper".into(), json!(0));
        }
        if !picture.starts_with("data:image/jpeg;base64,") || picture.len() > 8_000_000 {
            return Err("This picture cannot be used".into());
        }
        heddle::write_private(&file, picture.as_bytes()).map_err(|e| e.to_string())?;
        // Tells every window to fetch it again.
        self.set(core, "wallpaper".into(), json!(now_ms()))
    }

    /// Take a project off the list. Nothing on disk changes.
    pub fn close_project(&self, dir: &Path) -> Res<()> {
        let mut saved = self.lock();
        if saved.threads.values().any(|t| t.project == dir) {
            return Err("Remove this project's threads first".into());
        }
        saved.projects.retain(|p| p != dir);
        self.dirty.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn add_account(&self, agent: &str, name: &str) -> Res<Value> {
        let name = slug(name);
        let agent = self.agents()?.into_iter().find(|a| a.id == agent && a.home.is_some()).ok_or("This agent can only use one account")?;
        let dir = self.dir.join("accounts").join(&agent.id).join(&name);
        if dir.exists() {
            return Err(format!("There is already an account called {name}"));
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut saved = self.lock();
        saved.accounts.push((agent.id, name));
        self.dirty.store(true, Ordering::SeqCst);
        Ok(json!(saved.accounts))
    }

    /// Forget an account and delete its folder, sign-in included.
    pub fn remove_account(&self, agent: &str, name: &str) -> Res<Value> {
        let mut saved = self.lock();
        let at = saved.accounts.iter().position(|a| a.0 == agent && a.1 == name).ok_or("There is no such account")?;
        if saved.threads.values().any(|t| t.status == Status::Live && t.agent == agent && t.account.as_deref() == Some(name)) {
            return Err("An agent is using this account. Stop it first.".into());
        }
        std::fs::remove_dir_all(self.dir.join("accounts").join(agent).join(name)).map_err(|e| e.to_string())?;
        saved.accounts.remove(at);
        saved.limits.remove(&format!("{agent}/{name}"));
        self.dirty.store(true, Ordering::SeqCst);
        Ok(json!(saved.accounts))
    }

    pub fn stay_awake(&self) {
        let on = {
            let saved = self.lock();
            saved.settings.get("keepAwake") == Some(&json!(true)) && saved.threads.values().any(|t| t.mood == Some(Mood::Working))
        };
        self.awake.hold(on, &self.path);
    }

    /// Folders the UI may read from: known projects and thread folders.
    pub fn known(&self, dir: &Path) -> Res<PathBuf> {
        let saved = self.lock();
        if saved.projects.iter().any(|p| p == dir) || saved.threads.values().any(|t| t.dir == dir) {
            return Ok(dir.to_path_buf());
        }
        Err("That folder is not open here".into())
    }
}

/// What a thread's agent is started with. Agents without a place for standing
/// instructions get them in front of the task.
fn first_args(agent: &Agent, role: &str, task: &str) -> Vec<String> {
    if agent.role.is_empty() && !role.is_empty() {
        return agent.start_args(&format!("{role}\n\n{task}"));
    }
    agent.start_args(task)
}

fn project_view(path: &Path) -> Value {
    json!({
        "path": path,
        "name": path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default(),
        "branch": git::branch(path),
    })
}

pub fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default()
}

fn expand(typed: &str) -> PathBuf {
    let home = home();
    match typed.trim() {
        "" | "~" => home,
        t => match t.strip_prefix("~/").or(t.strip_prefix("~\\")) {
            Some(rest) => home.join(rest),
            None => PathBuf::from(t),
        },
    }
}

pub fn title_of(task: &str, agent: &str) -> String {
    let line = task.trim().lines().next().unwrap_or("").trim();
    if line.is_empty() {
        return agent.to_owned();
    }
    if line.chars().count() <= 48 {
        return line.to_owned();
    }
    let cut: String = line.chars().take(47).collect();
    let end = cut.rfind(' ').filter(|i| *i > 20).unwrap_or(cut.len());
    format!("{}…", cut[..end].trim_end())
}

pub fn slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 32 {
            break;
        }
    }
    let out = out.trim_matches('-');
    if out.is_empty() {
        "thread".into()
    } else {
        out.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_safe_branch_names() {
        assert_eq!(slug("Fix: the ../login bug!"), "fix-the-login-bug");
        assert_eq!(slug("日本語"), "thread");
    }

    #[test]
    fn long_titles_cut_at_a_word() {
        let t = title_of("Rewrite the authentication middleware so that tokens rotate daily\nmore", "x");
        assert_eq!(t, "Rewrite the authentication middleware so that…");
        assert_eq!(title_of(" ", "Shell"), "Shell");
    }
}
