#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod agents;
mod chat;
mod check;
mod conduct;
mod git;
mod loom;
mod pulls;
mod rest;
mod system;
mod tap;
mod tools;
mod update;
mod usage;
mod voice;
mod watch;

use heddle::{App, Core, Endpoint};
use loom::Loom;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::{ExitCode, Stdio};
use std::time::Duration;

pub const APP: &str = "anonymously";

const HELP: &str = "\
anonymously          open the window (starts the core if needed)
anonymously serve    start the core and print a link for your browser
anonymously quit     stop every agent and the core
anonymously doctor   check which agents and helpers are installed
anonymously ctl      used by a conductor to start and brief other agents";

#[derive(rust_embed::RustEmbed)]
#[folder = "../../ui/dist"]
struct Ui;

#[derive(Deserialize)]
struct Nothing {}
#[derive(Deserialize)]
struct Id {
    id: u32,
}
#[derive(Deserialize)]
struct Text {
    text: String,
}
#[derive(Deserialize)]
struct Rename {
    id: u32,
    title: String,
}
#[derive(Deserialize)]
struct AtKnot {
    id: u32,
    knot: Option<u32>,
    #[serde(default)]
    turn: bool,
}
#[derive(Deserialize)]
struct Diff {
    id: u32,
    from: String,
    tree: String,
    path: String,
}
#[derive(Deserialize)]
struct File {
    id: u32,
    path: String,
}
#[derive(Deserialize)]
struct Attach {
    name: String,
    data: String,
}
#[derive(Deserialize)]
struct Merge {
    id: u32,
    into: String,
    /// Other answers to the same task, to put away afterwards.
    #[serde(default)]
    others: Vec<u32>,
}
#[derive(Deserialize)]
struct Say {
    ids: Vec<u32>,
    text: String,
}
#[derive(Deserialize)]
struct Queue {
    id: u32,
    text: String,
    #[serde(default)]
    after: u64,
}
#[derive(Deserialize)]
struct Waiting {
    id: u32,
    message: u64,
    #[serde(default)]
    text: String,
}
#[derive(Deserialize)]
struct At {
    id: u32,
    at: u64,
}
#[derive(Deserialize)]
pub struct Handoff {
    id: u32,
    agent: String,
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    options: BTreeMap<String, String>,
}
#[derive(Deserialize)]
struct Account {
    agent: String,
    name: String,
}
#[derive(Deserialize)]
struct Setting {
    key: String,
    value: Value,
}
#[derive(Deserialize)]
struct Dir {
    dir: PathBuf,
}
#[derive(Deserialize)]
struct InDir {
    dir: PathBuf,
    path: String,
}
#[derive(Deserialize)]
struct Write {
    dir: PathBuf,
    path: String,
    text: String,
    was: Option<String>,
}
#[derive(Deserialize)]
struct Pull {
    id: u32,
    title: String,
    body: String,
    #[serde(default)]
    watch: bool,
}
#[derive(Deserialize)]
struct Snooze {
    id: u32,
    until: Option<u64>,
}
#[derive(Deserialize)]
struct Ask {
    id: u32,
    text: String,
}
#[derive(Deserialize)]
struct Yes {
    id: u32,
    yes: bool,
}
#[derive(Deserialize)]
struct Ctl {
    from: u32,
    args: Vec<String>,
}
#[derive(Deserialize)]
struct Days {
    days: u64,
}
#[derive(Deserialize)]
struct Keep {
    keep: bool,
}

fn core() -> Result<(), String> {
    let loom = Loom::load()?;
    loom.sweep_attachments();
    macro_rules! on {
        ($app:expr, $($name:literal => |$loom:ident, $core:ident, $a:ident: $args:ty| $body:expr),* $(,)?) => {
            $app$(.command($name, { let $loom = loom.clone(); move |$core: &Core, $a: $args| $body }))*
        };
    }
    let app = App::new(APP).assets(|path| Ui::get(path).map(|f| f.data)).idle_exit(Duration::from_secs(20));
    let app = on!(app,
        "state" => |l, _c, _a: Nothing| l.state(),
        "project.open" => |l, _c, a: Text| l.open_project(&a.text),
        "folders" => |l, _c, a: Text| l.folders(&a.text),
        "thread.create" => |l, c, a: loom::Create| l.create(c, a),
        "thread.resume" => |l, c, a: Id| { l.attend(c, a.id); l.resume(c, a.id) },
        "thread.stop" => |l, c, a: Id| l.stop(c, a.id),
        "thread.rename" => |l, c, a: Rename| l.rename(c, a.id, &a.title),
        "thread.remove" => |l, c, a: Id| l.remove(c, a.id),
        "thread.checkpoint" => |l, c, a: Id| l.checkpoint(c, a.id, "Saved by you"),
        "thread.restore" => |l, c, a: AtKnot| l.restore(c, a.id, a.knot.ok_or("Choose a checkpoint")?),
        "thread.changes" => |l, _c, a: AtKnot| l.changes(a.id, a.knot, a.turn),
        "thread.diff" => |l, _c, a: Diff| l.diff(a.id, &a.from, &a.tree, &a.path),
        "thread.merge" => |l, c, a: Merge| { l.attend(c, a.id); l.merge(c, a.id, &a.into) },
        "thread.choose" => |l, c, a: Merge| { l.attend(c, a.id); l.choose(c, a.id, &a.into, &a.others) },
        "say" => |l, c, a: Say| { a.ids.iter().for_each(|id| l.attend(c, *id)); l.tell(c, &a.ids, &a.text) },
        "find" => |l, c, a: Text| Ok::<Value, String>(l.find(c, &a.text)),
        "projects" => |l, _c, _a: Nothing| Ok::<Value, String>(l.projects()),
        "looking" => |l, _c, a: Keep| { l.looking(a.keep); Ok::<(), String>(()) },
        "attach" => |l, _c, a: Attach| l.attach(&a.name, &a.data),
        "thread.revert" => |l, c, a: File| l.revert(c, a.id, &a.path),
        "project.close" => |l, _c, a: Dir| l.close_project(&a.dir),
        "thread.chat" => |l, c, a: At| l.chat(c, a.id, a.at),
        "thread.output" => |l, _c, a: Id| l.old_output(a.id),
        "thread.queue" => |l, c, a: Queue| { l.attend(c, a.id); l.queue(c, a.id, &a.text, a.after) },
        "thread.unqueue" => |l, c, a: Waiting| l.unqueue(c, a.id, a.message),
        "thread.reword" => |l, c, a: Waiting| l.reword(c, a.id, a.message, &a.text),
        "thread.send" => |l, c, a: Waiting| { l.attend(c, a.id); l.send_now(c, a.id, a.message) },
        "thread.handoff" => |l, c, a: Handoff| l.hand_off(c, a.id, a),
        "thread.export" => |l, c, a: Id| l.export(c, a.id),
        "thread.pull" => |l, c, a: Pull| l.pull(c, a.id, &a.title, &a.body, a.watch),
        "thread.watch" => |l, c, a: Yes| l.watch_pull(c, a.id, a.yes),
        "thread.look" => |l, c, a: Id| l.look_at_pull(c, a.id),
        "thread.snooze" => |l, c, a: Snooze| l.snooze(c, a.id, a.until),
        "thread.settle" => |l, c, a: Yes| l.settle(c, a.id, a.yes),
        "thread.side" => |l, c, a: Ask| l.side(c, a.id, &a.text),
        "thread.check" => |l, _c, a: Ask| l.check(a.id, &a.text),
        "picture.save" => |l, _c, a: Attach| l.save_picture(&a.name, &a.data),
        "digest" => |l, _c, a: Dir| l.digest(&a.dir),
        "account.add" => |l, _c, a: Account| l.add_account(&a.agent, &a.name),
        "account.remove" => |l, _c, a: Account| l.remove_account(&a.agent, &a.name),
        "set" => |l, c, a: Setting| l.set(c, a.key, a.value),
        "ask.answer" => |l, _c, a: Yes| l.asks.answer(a.id, a.yes),
        "ctl" => |l, c, a: Ctl| l.ctl(c, a.from, a.args),
        "usage" => |l, _c, a: Days| l.usage(a.days),
        "update" => |l, _c, _a: Nothing| Ok::<Value, String>(l.update()),
        "machine" => |l, _c, _a: Nothing| Ok::<Value, String>(l.machine()),
        "files" => |l, _c, a: InDir| l.files(&a.dir, &a.path),
        "files.find" => |l, _c, a: InDir| l.find_files(&a.dir, &a.path),
        "files.read" => |l, _c, a: InDir| l.read_file(&a.dir, &a.path),
        "files.write" => |l, _c, a: Write| l.write_file(&a.dir, &a.path, &a.text, a.was.as_deref()),
        "git.history" => |l, _c, a: Dir| l.history(&a.dir),
        "git.commit" => |l, _c, a: InDir| l.commit(&a.dir, &a.path),
        "git.push" => |l, _c, a: Dir| l.push(&a.dir),
        "github" => |l, _c, a: Dir| l.github(&a.dir),
        "scripts" => |l, _c, a: Dir| l.scripts(&a.dir),
        "ports" => |l, _c, _a: Nothing| l.ports(),
        "docker" => |l, _c, _a: Nothing| l.docker(),
        "env" => |l, _c, a: Dir| l.env(&a.dir),
        "context" => |l, _c, a: Dir| l.context(&a.dir),
        "thread.setup" => |l, c, a: Id| l.prepare_again(c, a.id),
        "setups" => |l, _c, a: Dir| l.setups(&a.dir),
        "crew.repo" => |l, _c, a: Dir| l.repo_crew(&a.dir),
        "voice.state" => |l, _c, _a: Nothing| Ok::<Value, String>(l.voice_state()),
        "voice.start" => |l, _c, _a: Nothing| l.listen(),
        "voice.stop" => |l, _c, a: Keep| l.heard(a.keep),
        "speak" => |l, _c, a: Text| l.speak(&a.text),
        "thread.window" => |_l, _c, a: Id| pop_out(a.id),
        "wallpaper" => |l, _c, _a: Nothing| Ok::<String, String>(l.wallpaper()),
        "wallpaper.set" => |l, c, a: Text| l.set_wallpaper(c, &a.text),
        "quit" => |l, c, _a: Nothing| { l.keep_all_output(c); c.quit(); Ok::<(), String>(()) },
    );
    let (out, typed, gone, tick, later) = (loom.clone(), loom.clone(), loom.clone(), loom.clone(), loom.clone());
    let recall = loom.clone();
    std::thread::spawn(move || recall.recall());
    let served = app
        .pending(move || later.pending())
        .on_output(move |_, pty, data| out.output(pty, data))
        .on_input(move |_, pty, data| typed.input(pty, data))
        .on_exit(move |core, pty, code| gone.exited(core, pty, code))
        .serve(move |core| {
            let core = core.clone();
            std::thread::spawn(move || loop {
                tick.read_all_taps(&core);
                tick.stay_awake();
                tick.watch_pulls(&core);
                for _ in 0..4 {
                    std::thread::sleep(Duration::from_millis(250));
                    tick.tick(&core);
                }
                tick.save();
            });
        });
    match served {
        Ok(()) => {
            loom.awake.hold(false, "");
            loom.save();
            Ok(())
        }
        Err(e) => Err(e.to_string()),
    }
}

fn ensure_core() -> Result<Endpoint, String> {
    match heddle::find_running(APP) {
        Some(endpoint) => Ok(endpoint),
        None => heddle::spawn_core(APP, &["core"]).map_err(|e| e.to_string()),
    }
}

/// The window is a separate program next to this one, so the core never loads
/// a graphical library.
fn window_program() -> Result<PathBuf, String> {
    let window = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(window.with_file_name(format!("anonymously-window{}", std::env::consts::EXE_SUFFIX)))
}

/// Show one thread in a window of its own.
fn pop_out(id: u32) -> Result<(), String> {
    let mut window = std::process::Command::new(window_program()?)
        .arg(id.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not open another window: {e}"))?;
    std::thread::spawn(move || window.wait());
    Ok(())
}

/// This process becomes the window where it can.
fn open() -> Result<(), String> {
    ensure_core()?;
    let window = window_program()?;
    let missing =
        |e: std::io::Error| format!("Could not start {}: {e}\nUse \"anonymously serve\" to work in a browser instead.", window.display());
    let mut command = std::process::Command::new(&window);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(missing(command.exec()))
    }
    #[cfg(not(unix))]
    command.spawn().map(drop).map_err(missing)
}

fn ctl() -> Result<(), String> {
    let from: u32 =
        std::env::var("ANONYMOUSLY_THREAD").ok().and_then(|t| t.parse().ok()).ok_or("This only works inside a conductor thread")?;
    let core = heddle::find_running(APP).ok_or("Anonymously is not running")?;
    let args: Vec<String> = std::env::args().skip(2).collect();
    let answer = core.call("ctl", serde_json::json!({ "from": from, "args": args }))?;
    println!("{}", answer.as_str().unwrap_or(""));
    Ok(())
}

fn doctor() -> Result<(), String> {
    let path = heddle::login_path().or_else(|| std::env::var("PATH").ok()).unwrap_or_default();
    let line = |name: &str, program: &str, why: &str| match agents::find(program, &path) {
        Some(at) => println!("  yes  {name:<14} {}", at.display()),
        None => println!("  no   {name:<14} {why}"),
    };
    println!("Agents");
    for a in agents::load(&heddle::data_dir(APP).join("agents.json"))? {
        line(&a.name, &a.program, "not on your PATH");
    }
    println!("\nHelpers");
    line("git", "git", "required");
    line("GitHub CLI", "gh", "for pull requests and issues");
    line("whisper.cpp", "whisper-cli", "for dictation");
    line("lsof", "lsof", "for the list of ports");
    let running = heddle::find_running(APP).is_some();
    println!("\nThe core is {}. Its files are in {}", if running { "running" } else { "not running" }, heddle::data_dir(APP).display());
    Ok(())
}

fn main() -> ExitCode {
    let command = std::env::args().nth(1);
    let result = match command.as_deref() {
        None => open(),
        Some("core") => core(),
        Some("serve") => ensure_core().map(|e| println!("{}", e.url())),
        Some("quit") => match heddle::find_running(APP) {
            Some(e) => heddle::stop_core(APP, &e).map_err(|e| e.to_string()),
            None => Ok(()),
        },
        Some("tap") => {
            tap::run(&std::env::args().nth(2).unwrap_or_default());
            Ok(())
        }
        Some("ctl") => ctl(),
        Some("doctor") => doctor(),
        Some("help" | "-h" | "--help") => {
            println!("{HELP}");
            Ok(())
        }
        Some(other) => Err(format!("Unknown command {other}\n\n{HELP}")),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
