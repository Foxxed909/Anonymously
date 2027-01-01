//! Heddle's window: the system webview, in a process of its own.

use heddle::Endpoint;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::time::Duration;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

enum Tell {
    CoreGone,
    Title(String),
}

pub struct WindowOptions {
    pub title: String,
    /// Which page to show, such as `` or `?note=3`.
    pub page: String,
    /// Where Windows keeps the webview's own files. It must be writable, which
    /// the default, next to the program, is not once it is installed.
    pub files: std::path::PathBuf,
    pub width: f64,
    pub height: f64,
}

/// Open links in the user's browser. Only web links leave the app.
fn open_external(url: &str) {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return;
    }
    let mut command = if cfg!(target_os = "macos") {
        Command::new("open")
    } else if cfg!(windows) {
        let mut c = Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        Command::new("xdg-open")
    };
    command.arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    std::thread::spawn(move || {
        let _ = command.status();
    });
}

/// Show the app in the system webview. Ends the process when it is closed;
/// the core keeps running.
pub fn open_window(endpoint: &Endpoint, options: WindowOptions) -> Result<(), String> {
    let events = EventLoopBuilder::<Tell>::with_user_event().build();
    // A later core has another token, so without this one the window is of no use.
    let (core, proxy, titles) = (endpoint.port, events.create_proxy(), events.create_proxy());
    std::thread::spawn(move || {
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, core));
        let mut missed = 0;
        while missed < 2 {
            std::thread::sleep(Duration::from_secs(1));
            // Without a limit, Windows takes two seconds to say that nobody is there.
            missed = if TcpStream::connect_timeout(&address, Duration::from_millis(500)).is_ok() { 0 } else { missed + 1 };
        }
        let _ = proxy.send_event(Tell::CoreGone);
    });
    let window = WindowBuilder::new()
        .with_title(&options.title)
        .with_inner_size(LogicalSize::new(options.width, options.height))
        .with_min_inner_size(LogicalSize::new(480.0, 360.0))
        .build(&events)
        .map_err(|e| e.to_string())?;
    // The program's own icon, where it has one.
    #[cfg(windows)]
    {
        use tao::platform::windows::IconExtWindows;
        window.set_window_icon(tao::window::Icon::from_resource(1, None).ok());
    }
    let origin = format!("{}/", endpoint.origin());
    let mut context = WebContext::new(cfg!(windows).then_some(options.files));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_initialization_script("window.heddleWindow = true")
        .with_document_title_changed_handler(move |title| {
            let _ = titles.send_event(Tell::Title(title));
        })
        .with_navigation_handler(move |url| {
            let ours = url.starts_with(&origin);
            if !ours {
                open_external(&url);
            }
            ours
        })
        .with_new_window_req_handler(|url, _| {
            open_external(&url);
            NewWindowResponse::Deny
        });
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(&window).map_err(|e| e.to_string())?;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().ok_or("the window has no content area")?).map_err(|e| e.to_string())?
    };
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
        use wry::WebViewExtUnix;
        // GPU compositing costs WebKitGTK far more memory than an interface of
        // text and 2D drawing gets back. `HEDDLE_GPU=1` turns it on again.
        if std::env::var_os("HEDDLE_GPU").is_none() {
            if let Some(settings) = webview.webview().settings() {
                settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
            }
        }
    }
    webview.load_url(&format!("{}/{}#{}", endpoint.origin(), options.page, endpoint.token)).map_err(|e| e.to_string())?;
    events.run(move |event, _, flow| {
        // Owned by the loop so that it lives as long as the window.
        let _ = (&webview, &context);
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Tell::Title(title)) => window.set_title(&title),
            Event::UserEvent(Tell::CoreGone) | Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    })
}
