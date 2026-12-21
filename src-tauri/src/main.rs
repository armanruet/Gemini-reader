mod ai;
mod bundle;
mod db;
mod ingest;
mod models;
mod server;

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::thread;

use muda::accelerator::{Accelerator, Code, Modifiers};
use muda::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::macos::WindowBuilderExtMacOS;
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

use crate::db::AppStore;
use crate::ingest::ingest_uploaded_bytes;
use crate::server::{build_router, ServerState};

enum UserEvent {
    MenuAction(&'static str),
    ReloadPage,
}

const DESKTOP_BRIDGE_JS: &str = r#"
(function () {
  const menuListeners = new Set();
  const importListeners = new Set();

  window.__dispatchDesktopMenu = function (action) {
    menuListeners.forEach(function (fn) {
      try { fn(action); } catch (_) {}
    });
  };

  window.__dispatchDocumentImported = function (doc) {
    importListeners.forEach(function (fn) {
      try { fn(doc); } catch (_) {}
    });
  };

  window.electronAPI = {
    isMacDesktop: true,
    startWindowDrag: function () {
      if (window.ipc && typeof window.ipc.postMessage === 'function') {
        window.ipc.postMessage('drag-window');
      }
    },
    onMenuAction: function (cb) {
      menuListeners.add(cb);
      return function () { menuListeners.delete(cb); };
    },
    onDocumentImported: function (cb) {
      importListeners.add(cb);
      return function () { importListeners.delete(cb); };
    },
    showNotification: function (title, body) {
      return fetch('/api/desktop/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title, body: body }),
      }).then(function () {});
    },
    saveBundle: function (documentId, defaultFilename) {
      return fetch('/api/desktop/save-bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentId: documentId, defaultFilename: defaultFilename }),
      }).then(function (r) { return r.json(); });
    },
    getMemoryStats: function () {
      return fetch('/api/desktop/memory').then(function (r) { return r.json(); });
    },
  };
})();
"#;

fn resolve_data_dir() -> (PathBuf, Option<PathBuf>) {
    if let Ok(custom) = std::env::var("GEMINI_READER_DATA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return (PathBuf::from(trimmed), None);
        }
    }

    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let mac_app_support = PathBuf::from(&home)
        .join("Library")
        .join("Application Support")
        .join("Gemini Reader");

    // Check dev workspace .env.local fallback if user set one in project folder
    let cwd_env = std::env::current_dir()
        .ok()
        .map(|p| p.join(".env.local"))
        .filter(|p| p.exists());

    (mac_app_support, cwd_env)
}

fn resolve_ui_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("GEMINI_READER_UI_DIR") {
        let p = PathBuf::from(custom);
        if p.exists() {
            return p;
        }
    }

    // Inside macOS .app bundle: Contents/MacOS/gemini-reader -> Contents/Resources/ui
    if let Ok(exe) = std::env::current_exe() {
        if let Some(contents_dir) = exe.parent().and_then(|p| p.parent()) {
            let bundled_ui = contents_dir.join("Resources").join("ui");
            if bundled_ui.exists() {
                return bundled_ui;
            }
        }
    }

    // Local development fallback: ./out
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("out")
}

fn import_local_file_path(store: &AppStore, file_path: &std::path::Path) -> Option<(String, String)> {
    let bytes = fs::read(file_path).ok()?;
    let name = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported");
    let doc = ingest_uploaded_bytes(store, name, "", &bytes).ok()?;
    Some((doc.id, doc.title))
}

fn main() {
    // Support `--headless-port <port>` for automated API & RAM benchmark verification
    let args: Vec<String> = std::env::args().collect();
    let headless_port: Option<u16> = args
        .windows(2)
        .find(|w| w[0] == "--headless-port")
        .and_then(|w| w[1].parse::<u16>().ok());

    let (data_dir, fallback_env) = resolve_data_dir();
    let ui_dir = resolve_ui_dir();
    let store = Arc::new(
        AppStore::open(data_dir, fallback_env).expect("Failed to initialize Gemini Reader SQLite store"),
    );

    let http_client = reqwest::Client::builder()
        .pool_max_idle_per_host(2)
        .build()
        .expect("Failed building HTTP client");

    let server_state = ServerState {
        store: store.clone(),
        http: http_client,
        ui_dir,
    };

    if let Some(port) = headless_port {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("Failed building Tokio runtime");

        rt.block_on(async move {
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
                .await
                .expect("Failed binding headless port");
            axum::serve(listener, build_router(server_state))
                .await
                .expect("Headless server error");
        });
        return;
    }

    // Start compact 2-worker-thread Tokio server in background on ephemeral localhost port
    let (port_tx, port_rx) = std::sync::mpsc::channel::<u16>();
    thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("Failed building Tokio runtime");

        rt.block_on(async move {
            // Bind a stable local port first so WKWebView preserves localStorage and Cache Storage
            // (including cached Kokoro-82M TTS weights) across restarts; fall back to ephemeral port if busy.
            let listener = match tokio::net::TcpListener::bind(("127.0.0.1", 47821)).await {
                Ok(l) => l,
                Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0))
                    .await
                    .expect("Failed binding local server"),
            };
            let port = listener.local_addr().expect("No local addr").port();
            let _ = port_tx.send(port);
            axum::serve(listener, build_router(server_state))
                .await
                .expect("Server exited");
        });
    });

    let port = port_rx.recv().expect("Failed receiving local server port");
    let server_url = format!("http://127.0.0.1:{port}");

    // Native macOS EventLoop + Menu + Window + WKWebView
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Build native macOS menu bar
    let menu = Menu::new();

    let app_menu = Submenu::new("Gemini Reader", true);
    let settings_item = MenuItem::new(
        "Settings…",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Comma)),
    );
    let _ = app_menu.append_items(&[
        &PredefinedMenuItem::about(None, None),
        &PredefinedMenuItem::separator(),
        &settings_item,
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::services(None),
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::hide(None),
        &PredefinedMenuItem::hide_others(None),
        &PredefinedMenuItem::show_all(None),
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::quit(None),
    ]);

    let file_menu = Submenu::new("File", true);
    let open_item = MenuItem::new(
        "Open Document or Bundle…",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::KeyO)),
    );
    let save_item = MenuItem::new(
        "Save Portable Bundle (.greader)…",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::KeyS)),
    );
    let _ = file_menu.append_items(&[
        &open_item,
        &save_item,
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::close_window(None),
    ]);

    let edit_menu = Submenu::new("Edit", true);
    let find_item = MenuItem::new(
        "Find…",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::KeyF)),
    );
    let _ = edit_menu.append_items(&[
        &PredefinedMenuItem::undo(None),
        &PredefinedMenuItem::redo(None),
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::cut(None),
        &PredefinedMenuItem::copy(None),
        &PredefinedMenuItem::paste(None),
        &PredefinedMenuItem::select_all(None),
        &PredefinedMenuItem::separator(),
        &find_item,
    ]);

    let view_menu = Submenu::new("View", true);
    let immersive_item = MenuItem::new(
        "Toggle Immersive Mode",
        true,
        Some(Accelerator::new(
            Some(Modifiers::SUPER | Modifiers::SHIFT),
            Code::KeyI,
        )),
    );
    let library_item = MenuItem::new(
        "Toggle Library Sidebar",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Backslash)),
    );
    let reload_item = MenuItem::new(
        "Reload",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::KeyR)),
    );
    let zoom_reset_item = MenuItem::new(
        "Actual Size",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Digit0)),
    );
    let zoom_in_item = MenuItem::new(
        "Zoom In",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Equal)),
    );
    let zoom_out_item = MenuItem::new(
        "Zoom Out",
        true,
        Some(Accelerator::new(Some(Modifiers::SUPER), Code::Minus)),
    );
    let _ = view_menu.append_items(&[
        &immersive_item,
        &library_item,
        &PredefinedMenuItem::separator(),
        &reload_item,
        &PredefinedMenuItem::separator(),
        &zoom_reset_item,
        &zoom_in_item,
        &zoom_out_item,
        &PredefinedMenuItem::separator(),
        &PredefinedMenuItem::fullscreen(None),
    ]);

    let window_menu = Submenu::new("Window", true);
    let _ = window_menu.append_items(&[
        &PredefinedMenuItem::minimize(None),
        &PredefinedMenuItem::maximize(None),
    ]);

    let _ = menu.append_items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu]);
    menu.init_for_nsapp();

    let settings_id = settings_item.id().clone();
    let open_id = open_item.id().clone();
    let save_id = save_item.id().clone();
    let find_id = find_item.id().clone();
    let immersive_id = immersive_item.id().clone();
    let library_id = library_item.id().clone();
    let reload_id = reload_item.id().clone();
    let zoom_reset_id = zoom_reset_item.id().clone();
    let zoom_in_id = zoom_in_item.id().clone();
    let zoom_out_id = zoom_out_item.id().clone();

    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        if event.id == settings_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("open-settings"));
        } else if event.id == open_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("open-file"));
        } else if event.id == save_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("save-bundle"));
        } else if event.id == find_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("open-find"));
        } else if event.id == immersive_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("toggle-immersive"));
        } else if event.id == library_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("toggle-library"));
        } else if event.id == zoom_reset_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("zoom-reset"));
        } else if event.id == zoom_in_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("zoom-in"));
        } else if event.id == zoom_out_id {
            let _ = menu_proxy.send_event(UserEvent::MenuAction("zoom-out"));
        } else if event.id == reload_id {
            let _ = menu_proxy.send_event(UserEvent::ReloadPage);
        }
    }));

    let window = WindowBuilder::new()
        .with_title("Gemini Reader")
        .with_inner_size(LogicalSize::new(1420.0, 920.0))
        .with_min_inner_size(LogicalSize::new(960.0, 620.0))
        .with_titlebar_transparent(true)
        .with_title_hidden(true)
        .with_fullsize_content_view(true)
        .with_traffic_light_inset(LogicalPosition::new(14.0, 15.0))
        .build(&event_loop)
        .expect("Failed creating macOS window");

    let drag_proxy = proxy.clone();
    let _ = drag_proxy;

    let win_ptr = &window as *const tao::window::Window as usize;
    let webview = WebViewBuilder::new()
        .with_url(&server_url)
        .with_clipboard(true)
        .with_accept_first_mouse(true)
        .with_background_color((244, 242, 237, 255))
        .with_initialization_script(DESKTOP_BRIDGE_JS)
        .with_ipc_handler(move |req| {
            if req.body() == "drag-window" {
                // SAFETY: window lives for the duration of event_loop.run on the main thread
                let w = unsafe { &*(win_ptr as *const tao::window::Window) };
                let _ = w.drag_window();
            }
        })
        .with_new_window_req_handler(|url| {
            if url.starts_with("http://") || url.starts_with("https://") {
                let _ = Command::new("/usr/bin/open").arg(&url).spawn();
            }
            false
        })
        .build(&window)
        .expect("Failed creating macOS WKWebView");

    let store_for_events = store.clone();
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {}
            Event::Opened { urls } => {
                for u in urls {
                    if let Ok(path) = u.to_file_path() {
                        if let Some((id, title)) = import_local_file_path(&store_for_events, &path)
                        {
                            let payload = serde_json::json!({ "id": id, "title": title });
                            let _ = webview.evaluate_script(&format!(
                                "window.__dispatchDocumentImported && window.__dispatchDocumentImported({payload});"
                            ));
                        }
                    }
                }
            }
            Event::UserEvent(ue) => match ue {
                UserEvent::MenuAction(act) => {
                    let _ = webview.evaluate_script(&format!(
                        "window.__dispatchDesktopMenu && window.__dispatchDesktopMenu('{act}');"
                    ));
                }
                UserEvent::ReloadPage => {
                    let _ = webview.load_url(&server_url);
                }
            },
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
