use crate::server::Core;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// Output kept per terminal so a new window can replay it.
const SCROLLBACK: usize = 1024 * 1024;

pub struct PtySpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
}

pub(crate) struct Pty {
    pub(crate) id: u32,
    pub(crate) scrollback: Mutex<VecDeque<u8>>,
    input: mpsc::Sender<Vec<u8>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    pid: Option<u32>,
    alive: AtomicBool,
}

#[derive(Default)]
pub(crate) struct Ptys {
    next: AtomicU32,
    map: Mutex<HashMap<u32, Arc<Pty>>>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 1000), rows: rows.clamp(2, 1000), pixel_width: 0, pixel_height: 0 }
}

fn push_capped(ring: &mut VecDeque<u8>, data: &[u8], cap: usize) {
    let data = &data[data.len().saturating_sub(cap)..];
    let excess = (ring.len() + data.len()).saturating_sub(cap);
    ring.drain(..excess);
    ring.extend(data);
}

/// Before a program may start, a Windows terminal asks where the cursor is and
/// waits for the answer. A window would give it, but a program has to start
/// without one too. The question is taken out, so that a window which replays
/// the output later does not answer again: that would arrive as a key press.
struct Greeting {
    waiting: bool,
    held: Vec<u8>,
}

const WHERE: &[u8] = b"\x1b[6n";

impl Greeting {
    /// What to show of this output, and whether the question was in it.
    fn pass(&mut self, data: &[u8]) -> (Vec<u8>, bool) {
        let mut all = std::mem::take(&mut self.held);
        all.extend_from_slice(data);
        if !self.waiting {
            return (all, false);
        }
        if let Some(at) = all.windows(WHERE.len()).position(|w| w == WHERE) {
            all.drain(at..at + WHERE.len());
            self.waiting = false;
            return (all, true);
        }
        // The question may be split between two reads.
        let cut = (1..WHERE.len()).rev().find(|n| all.ends_with(&WHERE[..*n])).unwrap_or(0);
        self.held = all.split_off(all.len() - cut);
        (all, false)
    }
}

impl Ptys {
    pub(crate) fn get(&self, id: u32) -> Option<Arc<Pty>> {
        self.map.lock().unwrap().get(&id).cloned()
    }

    pub(crate) fn live(&self) -> usize {
        self.map.lock().unwrap().values().filter(|p| p.alive.load(Ordering::Relaxed)).count()
    }

    pub(crate) fn forget(&self, id: u32) {
        self.map.lock().unwrap().remove(&id);
    }

    pub(crate) fn kill_all(&self) {
        let all: Vec<_> = self.map.lock().unwrap().values().cloned().collect();
        for pty in &all {
            pty.signal(false);
        }
        if self.live() > 0 {
            std::thread::sleep(Duration::from_millis(400));
        }
        for pty in &all {
            pty.signal(true);
        }
    }

    pub(crate) fn spawn(&self, core: &Core, spec: PtySpec) -> Result<u32, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let pair = native_pty_system().openpty(size(spec.cols, spec.rows)).map_err(|e| format!("Could not open a terminal: {e}"))?;
        let mut command = CommandBuilder::new(&spec.program);
        command.args(&spec.args);
        command.cwd(&spec.cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        for (key, value) in &spec.env {
            command.env(key, value);
        }
        let child = pair.slave.spawn_command(command).map_err(|e| format!("Could not start {}: {e}", spec.program.display()))?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;

        // Writes get their own thread: a program that stops reading must not
        // block the connection that delivers acknowledgements.
        let (input, inbox) = mpsc::channel::<Vec<u8>>();
        thread("pty-in", move || {
            for chunk in inbox {
                if writer.write_all(&chunk).and_then(|_| writer.flush()).is_err() {
                    break;
                }
            }
        });

        let pty = Arc::new(Pty {
            id,
            scrollback: Mutex::default(),
            input,
            pid: child.process_id(),
            master: Mutex::new(pair.master),
            alive: AtomicBool::new(true),
        });
        self.map.lock().unwrap().insert(id, pty.clone());
        let core = core.clone();
        thread("pty-out", move || pump(core, pty, reader, child));
        Ok(id)
    }
}

fn thread(name: &str, work: impl FnOnce() + Send + 'static) {
    std::thread::Builder::new().name(name.into()).stack_size(256 * 1024).spawn(work).expect("the system refused a new thread");
}

fn pump(core: Core, pty: Arc<Pty>, mut reader: Box<dyn Read + Send>, mut child: Box<dyn Child + Send + Sync>) {
    // The leader can exit while a background job still holds the terminal
    // open, so its exit is awaited separately from end-of-output.
    let (waiter_core, waiter_pty) = (core.clone(), pty.clone());
    thread("pty-wait", move || {
        let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
        // Let the last output arrive before announcing the end.
        std::thread::sleep(Duration::from_millis(60));
        waiter_pty.alive.store(false, Ordering::Relaxed);
        waiter_core.pty_exited(waiter_pty.id, code);
    });
    let mut greeting = Greeting { waiting: cfg!(windows), held: vec![] };
    let mut buffer = vec![0u8; 32 * 1024];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                let passed;
                let data = if greeting.waiting || !greeting.held.is_empty() {
                    let (shown, asked) = greeting.pass(&buffer[..n]);
                    if asked {
                        pty.write(b"\x1b[1;1R".to_vec());
                    }
                    passed = shown;
                    &passed[..]
                } else {
                    &buffer[..n]
                };
                if data.is_empty() {
                    continue;
                }
                {
                    // Held while sending so that an attaching window sees each
                    // byte exactly once: in the replay or live, never both.
                    let mut scrollback = pty.scrollback.lock().unwrap();
                    push_capped(&mut scrollback, data, SCROLLBACK);
                    core.send_output(pty.id, data);
                }
                core.pty_output(pty.id, data);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

impl Pty {
    pub(crate) fn write(&self, data: Vec<u8>) {
        let _ = self.input.send(data);
    }

    pub(crate) fn resize(&self, cols: u16, rows: u16) {
        let _ = self.master.lock().unwrap().resize(size(cols, rows));
    }

    pub(crate) fn stop(self: Arc<Self>) {
        self.signal(false);
        thread("pty-stop", move || {
            std::thread::sleep(Duration::from_secs(3));
            self.signal(true);
        });
    }

    /// Signal the whole session, so an agent's own children stop with it.
    fn signal(&self, force: bool) {
        if !self.alive.load(Ordering::Relaxed) {
            return;
        }
        let Some(pid) = self.pid else { return };
        #[cfg(unix)]
        // SAFETY: plain syscall. The child called setsid, so its pid is also
        // its group id, and it has not been reaped while `alive` holds.
        unsafe {
            libc::killpg(pid as i32, if force { libc::SIGKILL } else { libc::SIGHUP });
        }
        #[cfg(windows)]
        {
            let _ = force;
            let _ = crate::helper("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrollback_keeps_only_the_newest_bytes() {
        let mut ring = VecDeque::new();
        push_capped(&mut ring, b"abcdef", 8);
        push_capped(&mut ring, b"ghij", 8);
        assert_eq!(ring.iter().copied().collect::<Vec<_>>(), b"cdefghij");
        push_capped(&mut ring, b"0123456789", 8);
        assert_eq!(ring.iter().copied().collect::<Vec<_>>(), b"23456789");
    }

    #[test]
    fn the_first_cursor_question_is_answered_and_not_shown() {
        let fresh = || Greeting { waiting: true, held: vec![] };
        assert_eq!(fresh().pass(b"\x1b[6nhello"), (b"hello".to_vec(), true));
        let mut split = fresh();
        assert_eq!(split.pass(b"a\x1b["), (b"a".to_vec(), false));
        assert_eq!(split.pass(b"6nb"), (b"b".to_vec(), true));
        assert_eq!(split.pass(b"\x1b[6n"), (b"\x1b[6n".to_vec(), false));
        let mut other = fresh();
        assert_eq!(other.pass(b"\x1b"), (vec![], false));
        assert_eq!(other.pass(b"[2J"), (b"\x1b[2J".to_vec(), false));
    }
}
