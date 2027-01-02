#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // `anonymously-window 3` shows only thread 3.
    let thread: Option<u32> = std::env::args().nth(1).and_then(|id| id.parse().ok());
    let (width, height) = if thread.is_some() { (820.0, 760.0) } else { (1360.0, 860.0) };
    let options = heddle_window::WindowOptions {
        title: "Anonymously".into(),
        page: thread.map(|id| format!("?thread={id}")).unwrap_or_default(),
        files: heddle::data_dir("anonymously").join("webview"),
        width,
        height,
    };
    let result = match heddle::find_running("anonymously") {
        Some(core) => heddle_window::open_window(&core, options),
        None => Err("The core is not running. Start the app with: anonymously".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
