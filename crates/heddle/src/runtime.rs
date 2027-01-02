use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Where a running core can be reached. Stored in a file only the user can
/// read, because the token grants a shell.
#[derive(Clone, Serialize, Deserialize)]
pub struct Endpoint {
    pub pid: u32,
    pub port: u16,
    pub token: String,
}

impl Endpoint {
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
    /// Run one of the app's commands from another process and wait for the reply.
    pub fn call(&self, cmd: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        use tungstenite::client::IntoClientRequest;
        let broken = |e: &dyn std::fmt::Display| format!("Could not reach the core: {e}");
        let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).map_err(|e| broken(&e))?;
        let mut request =
            format!("ws://127.0.0.1:{}/_heddle/socket?{}", self.port, self.token).into_client_request().map_err(|e| broken(&e))?;
        let origin = self.origin().parse().map_err(|_| "Invalid address")?;
        request.headers_mut().insert("Origin", origin);
        let (mut socket, _) = tungstenite::client(request, stream).map_err(|e| broken(&e))?;
        let body = serde_json::json!({ "id": 1, "cmd": cmd, "args": args, "guest": true }).to_string();
        socket.send(tungstenite::Message::text(body)).map_err(|e| broken(&e))?;
        loop {
            let tungstenite::Message::Text(text) = socket.read().map_err(|e| broken(&e))? else { continue };
            let mut reply: serde_json::Value = serde_json::from_str(&text).map_err(|e| broken(&e))?;
            if reply["id"] != 1 {
                continue;
            }
            return match reply["error"].as_str() {
                Some(error) => Err(error.to_owned()),
                None => Ok(reply["ok"].take()),
            };
        }
    }
    /// The token travels in the fragment, which browsers never send to a server.
    pub fn url(&self) -> String {
        format!("{}/#{}", self.origin(), self.token)
    }
}

/// Per-user data directory. `HEDDLE_DATA_DIR` overrides it.
pub fn data_dir(app: &str) -> PathBuf {
    if let Some(dir) = std::env::var_os("HEDDLE_DATA_DIR") {
        return PathBuf::from(dir);
    }
    let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|h| h.join("Library/Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local/share")))
    };
    base.unwrap_or_else(std::env::temp_dir).join(app)
}

/// Write a file atomically, readable by the current user only.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)
}

pub(crate) fn endpoint_file(app: &str) -> PathBuf {
    data_dir(app).join("core.json")
}

/// The core that is already running for this app, if it answers.
pub fn find_running(app: &str) -> Option<Endpoint> {
    let raw = std::fs::read(endpoint_file(app)).ok()?;
    let endpoint: Endpoint = serde_json::from_slice(&raw).ok()?;
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, endpoint.port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    // The token is not sent: after a crash the port may belong to someone else.
    write!(stream, "GET /_heddle/ping HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", endpoint.port).ok()?;
    let mut reply = String::new();
    stream.take(2048).read_to_string(&mut reply).ok()?;
    reply.ends_with(&format!("heddle {}", endpoint.pid)).then_some(endpoint)
}

/// Ask a running core to stop everything, and wait until it is gone.
pub fn stop_core(app: &str, endpoint: &Endpoint) -> io::Result<()> {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, endpoint.port))?;
    write!(stream, "GET /_heddle/quit?{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", endpoint.token, endpoint.port)?;
    // On Windows the connection breaks if the core is gone before this is read.
    // Whether it stopped is for the lock to say.
    let _ = stream.read_to_end(&mut Vec::new());
    // The core holds this lock for as long as it lives.
    let lock = std::fs::OpenOptions::new().write(true).open(data_dir(app).join("core.lock"))?;
    for _ in 0..200 {
        if lock.try_lock().is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(io::Error::new(io::ErrorKind::TimedOut, "The core is still stopping"))
}

/// Start this executable again as a detached core and wait until it answers.
pub fn spawn_core(app: &str, args: &[&str]) -> io::Result<Endpoint> {
    let dir = data_dir(app);
    std::fs::create_dir_all(&dir)?;
    let log = std::fs::File::create(dir.join("core.log"))?;
    let mut command = Command::new(std::env::current_exe()?);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(log);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is async-signal-safe and touches no shared state.
        unsafe {
            command.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0000_0008 | 0x0000_0200); // detached, new group
        keep_streams();
    }
    let mut child = command.spawn()?;
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(10) {
        if let Some(endpoint) = find_running(app) {
            return Ok(endpoint);
        }
        if let Some(status) = child.try_wait()? {
            // Another launch may have won the race.
            return find_running(app)
                .ok_or_else(|| io::Error::other(format!("the core stopped ({status}); see {}", dir.join("core.log").display())));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    Err(io::Error::other("the core did not start within 10 seconds"))
}

/// Windows hands every inheritable handle to a child. The core outlives this
/// process, so whoever reads our output would wait for the core to end.
#[cfg(windows)]
fn keep_streams() {
    use std::os::windows::io::{AsRawHandle, RawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
    }
    const INHERIT: u32 = 1;
    for stream in [io::stdin().as_raw_handle(), io::stdout().as_raw_handle(), io::stderr().as_raw_handle()] {
        // SAFETY: only changes a flag; an invalid or missing handle is refused.
        unsafe { SetHandleInformation(stream, INHERIT, 0) };
    }
}

/// A helper program that never flashes a console window. The core has no
/// console of its own, so on Windows every child would open one.
pub fn helper(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // no window
    }
    command
}

/// PATH as the user's login shell sees it. Apps started from a dock or menu
/// inherit a bare PATH, which hides most developer tools.
pub fn login_path() -> Option<String> {
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").ok()?;
        let mut child = Command::new(shell)
            .args(["-lc", "printf 'HEDDLE_PATH=%s\\n' \"$PATH\""])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let started = Instant::now();
        loop {
            if child.try_wait().ok()?.is_some() {
                break;
            }
            if started.elapsed() > Duration::from_secs(3) {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let mut out = String::new();
        child.stdout.take()?.read_to_string(&mut out).ok()?;
        out.lines().find_map(|l| l.strip_prefix("HEDDLE_PATH=")).map(str::to_owned)
    }
    #[cfg(not(unix))]
    None
}

/// Windows shows who sent a notification if the app has registered its name, as
/// an installer does. Otherwise it is sent under PowerShell's name.
const TOAST: &str = "$ErrorActionPreference = 'Stop'
$manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$xml = $manager::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName('text')
$null = $text.Item(0).AppendChild($xml.CreateTextNode($env:HEDDLE_TITLE))
$null = $text.Item(1).AppendChild($xml.CreateTextNode($env:HEDDLE_BODY))
$id = $env:HEDDLE_APP
if (-not (Test-Path -LiteralPath ('HKCU:\\Software\\Classes\\AppUserModelId\\' + $id))) {
  $id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
}
$manager::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($xml))";

fn notification(app: &str, title: &str, body: &str) -> Command {
    let mut c;
    if cfg!(target_os = "macos") {
        c = Command::new("osascript");
        c.args(["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]);
    } else if cfg!(windows) {
        c = helper("powershell");
        // The words go in as variables, so nothing in them is ever run.
        c.args(["-NoProfile", "-NonInteractive", "-Command", TOAST]);
        c.envs([("HEDDLE_APP", app), ("HEDDLE_TITLE", title), ("HEDDLE_BODY", body)]);
    } else {
        c = Command::new("notify-send");
        c.args(["--app-name", app, "--", title, body]);
    }
    c.stdin(Stdio::null());
    c
}

/// Show a desktop notification through whatever the system already has.
/// Does nothing where there is no such helper.
pub fn notify(app: &str, title: &str, body: &str) {
    let mut command = notification(app, title, body);
    command.stdout(Stdio::null()).stderr(Stdio::null());
    std::thread::spawn(move || {
        let _ = command.status();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_takes_a_notification() {
        let out = notification("Heddle test", "A \"title\" $(exit 3)", "It's <b>done</b> & 'quoted'").output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn a_core_that_hangs_up_while_stopping_has_stopped() {
        let dir = std::env::temp_dir().join(format!("heddle-stop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("HEDDLE_DATA_DIR", &dir);
        std::fs::write(data_dir("test").join("core.lock"), "").unwrap();
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let endpoint = Endpoint { port: listener.local_addr().unwrap().port(), token: "t".into(), pid: 0 };
        let core = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            // Closing with part of the request unread resets the connection.
            stream.read_exact(&mut [0]).unwrap();
            std::thread::sleep(Duration::from_millis(100));
        });
        let stopped = stop_core("test", &endpoint);
        core.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        stopped.unwrap();
    }
}
