//! Heddle: a small desktop framework whose core outlives its window.
//!
//! An app runs as two processes:
//!
//! * the **core** owns state, child processes and terminals, and serves the UI
//!   on a private loopback port;
//! * the **window** (the `heddle-window` crate) is a system webview pointed at
//!   that port. The core never loads any graphical library.
//!
//! Closing the window gives all of the webview's memory back while the core
//! keeps working. Opening it again re-attaches and replays terminals.

mod pty;
mod runtime;
mod server;

pub use pty::PtySpec;
pub use runtime::{data_dir, find_running, helper, login_path, notify, spawn_core, stop_core, write_private, Endpoint};
pub use server::{App, Core};
