use crate::pty::{PtySpec, Ptys};
use crate::runtime::{data_dir, endpoint_file, find_running, write_private, Endpoint};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tungstenite::protocol::{Role, WebSocketConfig};
use tungstenite::{Message, WebSocket};

type Handler = Box<dyn Fn(&Core, Value) -> Result<Value, String> + Send + Sync>;
type Assets = Box<dyn Fn(&str) -> Option<Cow<'static, [u8]>> + Send + Sync>;
type OutputHook = Box<dyn Fn(&Core, u32, &[u8]) + Send + Sync>;
type InputHook = Box<dyn Fn(&Core, u32, Option<&[u8]>) + Send + Sync>;
type ExitHook = Box<dyn Fn(&Core, u32, u32) + Send + Sync>;

/// Terminal bytes a window may have in flight before the program that is
/// printing gets paused.
const IN_FLIGHT: usize = 512 * 1024;
/// A window that stops acknowledging for this long is dropped; it reconnects
/// and replays instead of holding a program hostage.
const STALL: Duration = Duration::from_secs(5);

/// Describes an app: its UI files, commands and hooks.
pub struct App {
    name: String,
    assets: Assets,
    commands: HashMap<String, Handler>,
    on_output: Option<OutputHook>,
    on_input: Option<InputHook>,
    on_exit: Option<ExitHook>,
    idle_exit: Option<Duration>,
    pending: Option<Box<dyn Fn() -> bool + Send + Sync>>,
}

/// Handle to the running core. Cheap to clone.
#[derive(Clone)]
pub struct Core(Arc<Inner>);

struct Inner {
    app: App,
    endpoint: Endpoint,
    clients: Mutex<Vec<Arc<Client>>>,
    ptys: Ptys,
    quitting: AtomicBool,
}

struct Client {
    stream: TcpStream,
    outbox: Mutex<Outbox>,
    changed: Condvar,
    attached: Mutex<HashSet<u32>>,
    /// A command line call rather than a window.
    guest: AtomicBool,
}

#[derive(Default)]
struct Outbox {
    queue: VecDeque<Message>,
    in_flight: usize,
    closed: bool,
}

impl App {
    pub fn new(name: &str) -> Self {
        App {
            name: name.into(),
            assets: Box::new(|_| None),
            commands: HashMap::new(),
            on_output: None,
            on_input: None,
            on_exit: None,
            idle_exit: None,
            pending: None,
        }
    }

    /// Where UI files come from. Paths have no leading slash.
    pub fn assets(mut self, load: impl Fn(&str) -> Option<Cow<'static, [u8]>> + Send + Sync + 'static) -> Self {
        self.assets = Box::new(load);
        self
    }

    /// Register a command the UI can call. Arguments and results are typed;
    /// bad arguments are rejected before the handler runs.
    pub fn command<A, R>(mut self, name: &str, run: impl Fn(&Core, A) -> Result<R, String> + Send + Sync + 'static) -> Self
    where
        A: DeserializeOwned,
        R: Serialize,
    {
        let handler: Handler = Box::new(move |core, args| {
            let args = serde_json::from_value(args).map_err(|e| format!("Invalid arguments: {e}"))?;
            serde_json::to_value(run(core, args)?).map_err(|e| e.to_string())
        });
        self.commands.insert(name.into(), handler);
        self
    }

    /// Called with everything any terminal prints. Must return quickly.
    pub fn on_output(mut self, hook: impl Fn(&Core, u32, &[u8]) + Send + Sync + 'static) -> Self {
        self.on_output = Some(Box::new(hook));
        self
    }

    /// Called when a window types into a terminal, or with `None` when it
    /// resizes one.
    pub fn on_input(mut self, hook: impl Fn(&Core, u32, Option<&[u8]>) + Send + Sync + 'static) -> Self {
        self.on_input = Some(Box::new(hook));
        self
    }

    /// Called with the exit code when a terminal's program ends.
    pub fn on_exit(mut self, hook: impl Fn(&Core, u32, u32) + Send + Sync + 'static) -> Self {
        self.on_exit = Some(Box::new(hook));
        self
    }

    /// Stop the core after this long with no window and nothing running.
    pub fn idle_exit(mut self, after: Duration) -> Self {
        self.idle_exit = Some(after);
        self
    }

    /// Do not stop for being idle while this returns true, for example because
    /// something is planned for later.
    pub fn pending(mut self, check: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        self.pending = Some(Box::new(check));
        self
    }

    /// Run the core on this thread until it quits.
    pub fn serve(self, ready: impl FnOnce(&Core)) -> io::Result<()> {
        std::fs::create_dir_all(data_dir(&self.name))?;
        // One core per data directory. The lock is released by the system even
        // if the process is killed.
        let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(data_dir(&self.name).join("core.lock"))?;
        if lock.try_lock().is_err() || find_running(&self.name).is_some() {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, "already running"));
        }
        // Webviews file a UI's saved settings under its port, so ask for the
        // same one as last time.
        let port_file = data_dir(&self.name).join("port");
        let last = std::fs::read_to_string(&port_file).ok().and_then(|p| p.trim().parse().ok()).unwrap_or(0u16);
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, last)).or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))?;
        write_private(&port_file, listener.local_addr()?.port().to_string().as_bytes())?;
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).map_err(|e| io::Error::other(e.to_string()))?;
        let endpoint = Endpoint {
            pid: std::process::id(),
            port: listener.local_addr()?.port(),
            token: secret.iter().map(|b| format!("{b:02x}")).collect(),
        };
        let core = Core(Arc::new(Inner {
            endpoint: endpoint.clone(),
            clients: Mutex::default(),
            ptys: Ptys::default(),
            quitting: AtomicBool::new(false),
            app: self,
        }));
        ready(&core);
        write_private(&endpoint_file(&core.0.app.name), &serde_json::to_vec(&endpoint)?)?;
        if let Some(after) = core.0.app.idle_exit {
            let core = core.clone();
            std::thread::spawn(move || core.watch_idle(after));
        }
        for stream in listener.incoming() {
            if core.0.quitting.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = stream else { continue };
            let core = core.clone();
            let _ = std::thread::Builder::new().stack_size(512 * 1024).spawn(move || {
                let _ = core.handle(stream);
            });
        }
        core.0.ptys.kill_all();
        let _ = std::fs::remove_file(endpoint_file(&core.0.app.name));
        // Kept until the process ends: the app may still have things to save.
        std::mem::forget(lock);
        Ok(())
    }
}

impl Core {
    pub fn endpoint(&self) -> &Endpoint {
        &self.0.endpoint
    }

    /// Send an event to every window.
    pub fn emit(&self, event: &str, data: impl Serialize) {
        let clients = self.0.clients.lock().unwrap().clone();
        if clients.is_empty() {
            return;
        }
        let text = json!({ "event": event, "data": data }).to_string();
        for client in clients {
            client.push(Message::text(text.clone()), 0);
        }
    }

    /// Number of connected windows.
    pub fn windows(&self) -> usize {
        self.0.clients.lock().unwrap().iter().filter(|c| !c.guest.load(Ordering::Relaxed)).count()
    }

    pub fn spawn_pty(&self, spec: PtySpec) -> Result<u32, String> {
        self.0.ptys.spawn(self, spec)
    }

    pub fn write_pty(&self, id: u32, data: impl Into<Vec<u8>>) {
        if let Some(pty) = self.0.ptys.get(id) {
            pty.write(data.into());
        }
    }

    pub fn resize_pty(&self, id: u32, cols: u16, rows: u16) {
        if let Some(pty) = self.0.ptys.get(id) {
            pty.resize(cols, rows);
        }
    }

    /// Hang up, then force-stop three seconds later if it is still running.
    pub fn stop_pty(&self, id: u32) {
        if let Some(pty) = self.0.ptys.get(id) {
            pty.stop();
        }
    }

    /// Drop a terminal's scrollback.
    pub fn forget_pty(&self, id: u32) {
        self.0.ptys.forget(id);
    }

    pub fn scrollback(&self, id: u32) -> Vec<u8> {
        self.0.ptys.get(id).map(|p| p.scrollback.lock().unwrap().iter().copied().collect()).unwrap_or_default()
    }

    /// Stop every program and end the core.
    pub fn quit(&self) {
        self.0.quitting.store(true, Ordering::SeqCst);
        // Wakes the accept loop.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.0.endpoint.port));
    }

    fn touched(&self, id: u32, typed: Option<&[u8]>) {
        if let Some(hook) = &self.0.app.on_input {
            hook(self, id, typed);
        }
    }

    pub(crate) fn pty_output(&self, id: u32, data: &[u8]) {
        if let Some(hook) = &self.0.app.on_output {
            hook(self, id, data);
        }
    }

    pub(crate) fn pty_exited(&self, id: u32, code: u32) {
        if let Some(hook) = &self.0.app.on_exit {
            hook(self, id, code);
        }
        self.emit("heddle.exit", json!({ "id": id, "code": code }));
    }

    pub(crate) fn send_output(&self, id: u32, data: &[u8]) {
        let clients = self.0.clients.lock().unwrap().clone();
        for client in clients {
            if client.attached.lock().unwrap().contains(&id) {
                client.push(frame(id, data), data.len());
            }
        }
    }

    fn watch_idle(&self, after: Duration) {
        let mut since = Instant::now();
        loop {
            std::thread::sleep(Duration::from_secs(1));
            if self.windows() > 0 || self.0.ptys.live() > 0 || self.0.app.pending.as_ref().is_some_and(|p| p()) {
                since = Instant::now();
            } else if since.elapsed() > after {
                return self.quit();
            }
        }
    }

    fn handle(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(Duration::from_secs(10)))?;
        let mut raw = Vec::new();
        let mut chunk = [0u8; 2048];
        while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = stream.read(&mut chunk)?;
            if n == 0 || raw.len() > 32 * 1024 {
                return Ok(());
            }
            raw.extend_from_slice(&chunk[..n]);
        }
        let head = String::from_utf8_lossy(&raw).into_owned();
        // Anything after the empty line is not a header.
        let mut lines = head.split("\r\n\r\n").next().unwrap_or("").split("\r\n");
        let mut request = lines.next().unwrap_or("").split(' ');
        let (method, target) = (request.next().unwrap_or(""), request.next().unwrap_or("/"));
        let headers: HashMap<String, &str> =
            lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim())).collect();
        let header = |name: &str| headers.get(name).copied().unwrap_or("");

        // Only our own address is served, so a web page that points its domain
        // at 127.0.0.1 gets nothing.
        let port = self.0.endpoint.port;
        if ![format!("127.0.0.1:{port}"), format!("localhost:{port}")].iter().any(|h| h == header("host")) {
            return respond(&mut stream, "403 Forbidden", "text/plain", b"wrong host");
        }
        if method != "GET" {
            return respond(&mut stream, "405 Method Not Allowed", "text/plain", b"");
        }
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        match path {
            "/_heddle/ping" => respond(&mut stream, "200 OK", "text/plain", format!("heddle {}", self.0.endpoint.pid).as_bytes()),
            "/_heddle/socket" => {
                if header("origin") != format!("http://{}", header("host")) || !same(query, &self.0.endpoint.token) {
                    return respond(&mut stream, "403 Forbidden", "text/plain", b"not allowed");
                }
                let accept = tungstenite::handshake::derive_accept_key(header("sec-websocket-key").as_bytes());
                write!(
                    stream,
                    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                )?;
                stream.set_read_timeout(None)?;
                self.converse(stream)
            }
            "/_heddle/quit" if same(query, &self.0.endpoint.token) => {
                respond(&mut stream, "200 OK", "text/plain", b"stopping")?;
                self.quit();
                Ok(())
            }
            _ => {
                let name = if path == "/" { "index.html" } else { &path[1..] };
                match (self.0.app.assets)(name) {
                    Some(body) => respond(&mut stream, "200 OK", mime(name), &body),
                    None => respond(&mut stream, "404 Not Found", "text/plain", b"not found"),
                }
            }
        }
    }

    /// One window's connection: this thread reads, a second one writes.
    fn converse(&self, stream: TcpStream) -> io::Result<()> {
        let client =
            Arc::new(Client { stream: stream.try_clone()?, outbox: Mutex::default(), changed: Condvar::new(), attached: Mutex::default(), guest: AtomicBool::new(false) });
        let config = WebSocketConfig::default().read_buffer_size(16 * 1024).write_buffer_size(16 * 1024);
        let mut writer = WebSocket::from_raw_socket(stream.try_clone()?, Role::Server, Some(config));
        let outgoing = client.clone();
        std::thread::spawn(move || {
            while let Some(message) = outgoing.next() {
                if writer.send(message).is_err() {
                    break;
                }
            }
            outgoing.close();
        });
        self.0.clients.lock().unwrap().push(client.clone());

        let mut reader = WebSocket::from_raw_socket(stream, Role::Server, Some(config));
        while let Ok(message) = reader.read() {
            match message {
                Message::Text(text) => self.call(&client, &text),
                Message::Binary(data) => self.binary(&client, &data),
                Message::Close(_) => break,
                _ => {}
            }
        }
        client.close();
        self.0.clients.lock().unwrap().retain(|c| !Arc::ptr_eq(c, &client));
        Ok(())
    }

    /// Binary frames from the window: `0 id:u32 bytes…` is typed input,
    /// `1 n:u32` acknowledges n bytes of output.
    fn binary(&self, client: &Client, data: &[u8]) {
        let Some((&[op, a, b, c, d], rest)) = data.split_first_chunk::<5>() else { return };
        let number = u32::from_be_bytes([a, b, c, d]);
        match op {
            0 => {
                self.touched(number, Some(rest));
                self.write_pty(number, rest);
            }
            1 => client.acknowledge(number as usize),
            _ => {}
        }
    }

    fn call(&self, client: &Arc<Client>, text: &str) {
        let Ok(mut request) = serde_json::from_str::<Value>(text) else { return };
        let (id, args) = (request["id"].take(), request["args"].take());
        if request["guest"] == true {
            client.guest.store(true, Ordering::Relaxed);
        }
        let name = request["cmd"].as_str().unwrap_or("").to_owned();
        let pty = args["id"].as_u64().unwrap_or(0) as u32;
        let reply = |result: Result<Value, String>| {
            let body = match result {
                Ok(value) => json!({ "id": id, "ok": value }),
                Err(error) => json!({ "id": id, "error": error }),
            };
            Message::text(body.to_string())
        };
        match name.as_str() {
            // Built-ins run inline so they stay in order with typed input.
            "heddle.attach" => {
                if let Some(pty) = self.0.ptys.get(pty) {
                    let scrollback = pty.scrollback.lock().unwrap();
                    client.push(reply(Ok(Value::Null)), 0);
                    let (a, b) = scrollback.as_slices();
                    for part in [a, b].into_iter().filter(|p| !p.is_empty()) {
                        client.push_now(frame(pty.id, part), part.len());
                    }
                    client.attached.lock().unwrap().insert(pty.id);
                } else {
                    client.push(reply(Err("That terminal is gone".into())), 0);
                }
            }
            "heddle.detach" => {
                client.attached.lock().unwrap().remove(&pty);
                client.push(reply(Ok(Value::Null)), 0);
            }
            "heddle.resize" => {
                let dim = |k: &str| args[k].as_u64().unwrap_or(80).min(1000) as u16;
                self.touched(pty, None);
                self.resize_pty(pty, dim("cols"), dim("rows"));
                client.push(reply(Ok(Value::Null)), 0);
            }
            _ => {
                let (core, client, id) = (self.clone(), client.clone(), id.clone());
                std::thread::spawn(move || {
                    let result = match core.0.app.commands.get(&name) {
                        // Whoever asked gets an answer even if it crashes.
                        Some(run) => std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&core, args)))
                            .unwrap_or_else(|_| Err("Something went wrong. The details are in core.log.".into())),
                        None => Err(format!("Unknown command {name}")),
                    };
                    let body = match result {
                        Ok(value) => json!({ "id": id, "ok": value }),
                        Err(error) => json!({ "id": id, "error": error }),
                    };
                    client.push(Message::text(body.to_string()), 0);
                });
            }
        }
    }
}

impl Client {
    /// Queue a message. Terminal output (`weight` > 0) waits for the window to
    /// catch up, which in turn pauses the program that is printing.
    fn push(&self, message: Message, weight: usize) {
        let mut outbox = self.outbox.lock().unwrap();
        if weight > 0 {
            let (guard, wait) = self.changed.wait_timeout_while(outbox, STALL, |o| !o.closed && o.in_flight > IN_FLIGHT).unwrap();
            outbox = guard;
            if wait.timed_out() {
                drop(outbox);
                return self.close();
            }
        }
        self.enqueue(outbox, message, weight);
    }

    fn push_now(&self, message: Message, weight: usize) {
        self.enqueue(self.outbox.lock().unwrap(), message, weight);
    }

    fn enqueue(&self, mut outbox: std::sync::MutexGuard<Outbox>, message: Message, weight: usize) {
        if outbox.closed {
            return;
        }
        outbox.in_flight += weight;
        outbox.queue.push_back(message);
        self.changed.notify_all();
    }

    fn acknowledge(&self, bytes: usize) {
        let mut outbox = self.outbox.lock().unwrap();
        outbox.in_flight = outbox.in_flight.saturating_sub(bytes);
        self.changed.notify_all();
    }

    fn next(&self) -> Option<Message> {
        let mut outbox = self.changed.wait_while(self.outbox.lock().unwrap(), |o| !o.closed && o.queue.is_empty()).unwrap();
        if outbox.closed {
            return None;
        }
        outbox.queue.pop_front()
    }

    fn close(&self) {
        let mut outbox = self.outbox.lock().unwrap();
        outbox.closed = true;
        outbox.queue.clear();
        self.changed.notify_all();
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

fn frame(id: u32, data: &[u8]) -> Message {
    let mut out = Vec::with_capacity(4 + data.len());
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(data);
    Message::binary(out)
}

/// Compare without revealing where the first difference is.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "txt" => "text/plain; charset=utf-8",
        "woff2" => "font/woff2",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn respond(stream: &mut TcpStream, status: &str, kind: &str, body: &[u8]) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; \
         connect-src 'self' ws://127.0.0.1:* ws://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\r\n\
         Connection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)?;
    stream.flush()
}
