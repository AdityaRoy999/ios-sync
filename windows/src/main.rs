#![windows_subsystem = "windows"]
mod catalog;
mod library;
mod link;
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    thread,
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::WindowBuilder,
};
use wry::{DragDropEvent, WebViewBuilder};
enum Action {
    Show(Value),
    Command(Value),
    Drop(Vec<PathBuf>),
    Picked(Arc<link::Link>, Vec<PathBuf>, bool),
}
type Proxy = EventLoopProxy<Action>;
fn send(p: &Proxy, v: Value) {
    let _ = p.send_event(Action::Show(v));
}
fn drag(files: Vec<PathBuf>) -> windows::core::Result<()> {
    use windows::{
        Win32::{
            System::{Com::IDataObject, Ole::DROPEFFECT_COPY},
            UI::Shell::*,
        },
        core::HSTRING,
    };
    unsafe {
        let ids: Vec<_> = files
            .iter()
            .map(|p| ILCreateFromPathW(&HSTRING::from(p.as_os_str())) as *const _)
            .filter(|p: &*const Common::ITEMIDLIST| !p.is_null())
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        let items = SHCreateShellItemArrayFromIDLists(&ids);
        for p in ids {
            ILFree(Some(p))
        }
        let obj: IDataObject = items?.BindToHandler(None, &BHID_DataObject)?;
        SHDoDragDrop(None, &obj, None, DROPEFFECT_COPY)?;
    }
    Ok(())
}
#[derive(Default)]
struct Outbox(Vec<(String, PathBuf)>);

impl Outbox {
    fn add(&mut self, paths: Vec<PathBuf>) {
        let mut known: std::collections::HashSet<_> =
            self.0.iter().map(|(_, p)| p.clone()).collect();
        for path in paths {
            if path.is_file()
                && path.file_name().and_then(|n| n.to_str()).is_some()
                && known.insert(path.clone())
            {
                self.0.push((link::random(), path));
            }
        }
    }
    fn publish(&self, proxy: &Proxy) {
        let rows: Vec<_> = self
            .0
            .iter()
            .map(|(id, path)| {
                json!({
                    "id":id,"name":path.file_name().unwrap().to_string_lossy()
                })
            })
            .collect();
        send(proxy, json!({"outbox":rows}));
    }
    fn take(&mut self, ids: &[&str]) -> Vec<PathBuf> {
        let selected: std::collections::HashSet<_> = ids.iter().copied().collect();
        let mut paths = Vec::new();
        self.0.retain(|(id, path)| {
            if selected.contains(id.as_str()) {
                paths.push(path.clone());
                false
            } else {
                true
            }
        });
        paths
    }
}

fn offer_documents(s: &link::Link, paths: Vec<PathBuf>) {
    let mut files = vec![];
    for path in paths {
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let id = link::random();
        files.push(json!({"id":id,"name":name}));
        send(
            &s.proxy,
            json!({"transfer":id,"name":name,"outgoing":true,"bytes":path.metadata().ok().map(|m|m.len())}),
        );
        s.outgoing.lock().unwrap().insert(id, path);
    }
    if files.is_empty() {
        send(
            &s.proxy,
            json!({"notice":"Choose individual files to send."}),
        );
        return;
    }
    s.queue(json!({"op":"fileOffer","files":files}));
    send(
        &s.proxy,
        json!({"notice":"Approve the files on your iPhone."}),
    );
}
fn main() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use tao::{
        platform::windows::{IconExtWindows, WindowBuilderExtWindows},
        window::Icon,
    };
    let _ = rustls::crypto::ring::default_provider().install_default();
    let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("Luma");
    let folder = PathBuf::from(std::env::var_os("USERPROFILE").unwrap())
        .join("Pictures")
        .join("Luma");
    let cache = base.join("Gallery");
    fs::create_dir_all(&cache).unwrap();
    fs::create_dir_all(&folder).unwrap();
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    let icon = Icon::from_resource(1, None).ok();
    let window = WindowBuilder::new()
        .with_window_icon(icon.clone())
        .with_taskbar_icon(icon)
        .with_title("Luma")
        .with_inner_size(LogicalSize::new(1180., 780.))
        .with_min_inner_size(LogicalSize::new(900., 630.))
        .build(&events)
        .unwrap();
    let index = library::Index::default();
    let (tx, rx) =
        std::sync::mpsc::channel::<(wry::http::Request<Vec<u8>>, wry::RequestAsyncResponder)>();
    let rx = Arc::new(Mutex::new(rx));
    for _ in 0..4 {
        let (rx, idx, cache) = (rx.clone(), index.clone(), cache.clone());
        thread::spawn(move || {
            loop {
                let Ok((req, r)) = rx.lock().unwrap().recv() else {
                    break;
                };
                let path = req.uri().path();
                let result = if path == "/landscape" {
                    Ok(wry::http::Response::builder()
                        .header("Content-Type", "image/jpeg")
                        .body(include_bytes!("assets/lake.jpg").to_vec())
                        .unwrap())
                } else if path == "/logo" {
                    Ok(wry::http::Response::builder()
                        .header("Content-Type", "image/png")
                        .body(include_bytes!("logo.png").to_vec())
                        .unwrap())
                } else if let Some(id) = path
                    .strip_prefix("/phone/")
                    .filter(|x| x.bytes().all(|b| b.is_ascii_alphanumeric()))
                {
                    fs::read(cache.join(format!("{id}.jpg"))).map(|b| {
                        wry::http::Response::builder()
                            .header("Content-Type", "image/jpeg")
                            .body(b)
                            .unwrap()
                    })
                } else {
                    library::media(&req, &idx, &cache)
                };
                r.respond(result.unwrap_or_else(|_| {
                    wry::http::Response::builder()
                        .status(404)
                        .body(Vec::<u8>::new())
                        .unwrap()
                }));
            }
        });
    }
    let proxy = events.create_proxy();
    let history_path = base.join("transfers.json");
    let history = fs::read(&history_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<Value>>(&bytes).ok())
        .unwrap_or_default();
    let (history_tx, history_rx) = std::sync::mpsc::channel::<Value>();
    thread::spawn(move || {
        while let Ok(snapshot) = history_rx.recv() {
            let latest = history_rx.try_iter().last().unwrap_or(snapshot);
            let temp = history_path.with_extension("tmp");
            if fs::write(&temp, latest.to_string()).is_ok() {
                let _ = fs::rename(temp, &history_path);
            }
        }
    });
    let catalog = catalog::worker(cache.clone(), proxy.clone());
    let ipc = proxy.clone();
    let dropper = proxy.clone();
    let mut context = wry::WebContext::new(Some(base.join("WebView")));
    let web = WebViewBuilder::new_with_web_context(&mut context)
        .with_asynchronous_custom_protocol("luma".into(), move |_, req, r| {
            let _ = tx.send((req, r));
        })
        .with_ipc_handler(move |m| {
            if let Ok(v) = serde_json::from_str(m.body()) {
                let _ = ipc.send_event(Action::Command(v));
            }
        })
        .with_navigation_handler(|s| s == "about:blank" || s.starts_with("data:text/html"))
        .with_drag_drop_handler(move |e| {
            match e {
                DragDropEvent::Drop { paths, .. } => {
                    send(&dropper, json!({"drag":false}));
                    let _ = dropper.send_event(Action::Drop(paths));
                }
                DragDropEvent::Enter { .. } => send(&dropper, json!({"drag":true})),
                DragDropEvent::Leave => send(&dropper, json!({"drag":false})),
                _ => {}
            }
            true
        })
        .with_html(
            include_str!("index.html")
                .replace("__CSS__", include_str!("style.css"))
                .replace("__LICENSE__", include_str!("assets/Inter-LICENSE.txt"))
                .replace(
                    "__FONT__",
                    &STANDARD.encode(include_bytes!("assets/inter.woff2")),
                )
                .replace("__SOLAR__", include_str!("assets/solar.svg"))
                .replace("__MOTION__", include_str!("motion.js"))
                .replace(
                    "__SIDEBAR__",
                    if base.join("sidebar-closed").exists() {
                        "closed"
                    } else {
                        "open"
                    },
                )
                .replace(
                    "__JS__",
                    concat!(
                        include_str!("files.js"),
                        "\n",
                        include_str!("controls.js"),
                        "\n",
                        include_str!("gallery.js")
                    ),
                ),
        )
        .build(&window)
        .unwrap();
    let mut session: Option<Arc<link::Link>> = None;
    let mut paired = false;
    let mut files_tab = false;
    let mut quick = false;
    let mut outbox = Outbox::default();
    let mut file_capable = false;
    let mut files_only = false;
    let handle = move |event: Event<'_, Action>,
                       _: &tao::event_loop::EventLoopWindowTarget<Action>,
                       flow: &mut ControlFlow| {
        *flow = ControlFlow::Wait;
        let notice = |s: &str| send(&proxy, json!({"notice":s}));
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if let Some(s) = session.take() {
                    s.stop.shutdown()
                }
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(Action::Show(v)) => {
                if v["filesReady"] == true {
                    file_capable = true;
                    files_only = v["only"] == true;
                    paired = true;
                }
                if v.get("page").is_some() {
                    paired = true
                }
                if v.get("offline").is_some() {
                    paired = false;
                    file_capable = false;
                    outbox.0.clear();
                    files_only = false;
                }
                let _ = web.evaluate_script(&format!("receive({v})"));
            }
            Event::UserEvent(Action::Picked(connection, files, stage)) => {
                if paired
                    && file_capable
                    && session
                        .as_ref()
                        .is_some_and(|s| Arc::ptr_eq(s, &connection))
                {
                    if stage {
                        outbox.add(files);
                        outbox.publish(&proxy);
                    } else {
                        offer_documents(&connection, files);
                    }
                }
            }
            Event::UserEvent(Action::Drop(files)) => {
                if let Some(s) = session.as_ref().filter(|_| paired) {
                    if files_tab || files_only {
                        if file_capable {
                            if quick {
                                outbox.add(files);
                                outbox.publish(&proxy);
                            } else {
                                offer_documents(s, files)
                            }
                        } else {
                            notice("Update Luma on iPhone to send files.")
                        }
                        return;
                    }
                    let mut batch = vec![];
                    for path in files {
                        if path.is_file() && library::kind(&path).is_some() {
                            let id = link::random();
                            batch.push(
                                json!({"id":id,"name":path.file_name().unwrap().to_string_lossy()}),
                            );
                            s.outgoing.lock().unwrap().insert(id, path);
                        }
                    }
                    if batch.is_empty() {
                        notice("Drop image or video files here.")
                    } else {
                        s.queue(json!({"op":"offer","files":batch}));
                        notice("Approve the transfer on your iPhone.")
                    }
                } else {
                    notice("Connect your iPhone first.")
                }
            }
            Event::UserEvent(Action::Command(v)) => {
                let ids: Vec<_> = v["ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|i| i.as_str())
                    .collect();
                let paths = || {
                    ids.iter()
                        .filter_map(|i| index.read().unwrap().get(*i).cloned())
                        .collect::<Vec<_>>()
                };
                match v["op"].as_str().unwrap_or_default() {
                    "restore" | "snapshot" | "forget" => {
                        if v["op"] == "snapshot" || !paired {
                            let _ = catalog.send(v);
                        }
                    }
                    "loadTransfers" => send(&proxy, json!({"history":history})),
                    "saveTransfers" => {
                        if v["records"]
                            .as_array()
                            .is_some_and(|rows| rows.len() <= 100)
                        {
                            let _ = history_tx.send(v["records"].clone());
                        }
                    }
                    "fileTab" => {
                        files_tab = v["active"] == true;
                        quick = v["quick"] == true;
                    }
                    "sendBatch" | "removeItem" => {
                        if let Some(s) =
                            session.as_ref().filter(|_| paired && file_capable && quick)
                        {
                            let paths = outbox.take(&ids);
                            if v["op"] == "sendBatch" && !paths.is_empty() {
                                offer_documents(s, paths);
                            }
                            outbox.publish(&proxy);
                        }
                    }
                    "downloads" => {
                        let dir = library::downloads();
                        if fs::create_dir_all(&dir).is_ok() {
                            let _ = Command::new("explorer.exe").arg(dir).spawn();
                        }
                    }
                    "stageFiles" | "pickFiles" | "browse" | "getFile" => {
                        if let Some(s) = session.as_ref().filter(|_| paired && file_capable) {
                            let stage = v["op"] == "stageFiles";
                            if stage || v["op"] == "pickFiles" {
                                let (p, s) = (proxy.clone(), s.clone());
                                thread::spawn(move || {
                                    if let Some(files) = rfd::FileDialog::new()
                                        .set_title(if stage {
                                            "Add photos, videos or files"
                                        } else {
                                            "Send to iPhone Files"
                                        })
                                        .pick_files()
                                    {
                                        let _ = p.send_event(Action::Picked(s, files, stage));
                                    }
                                });
                            } else {
                                for id in ids {
                                    s.queue(json!({"op":v["op"],"id":id}));
                                }
                            }
                        } else {
                            notice("Pair with Luma Files on iPhone first.")
                        }
                    }
                    "sidebar" => {
                        let flag = base.join("sidebar-closed");
                        if v["closed"] == true {
                            let _ = fs::write(flag, b"");
                        } else {
                            let _ = fs::remove_file(flag);
                        }
                    }
                    "pair" => {
                        if let Some(s) = session.take() {
                            s.stop.shutdown()
                        }
                        paired = false;
                        file_capable = false;
                        files_only = false;
                        let s = Arc::new(link::Link {
                            proxy: proxy.clone(),
                            cache: cache.clone(),
                            folder: folder.clone(),
                            pending: Default::default(),
                            outgoing: Default::default(),
                            stop: Default::default(),
                            last_seen: Default::default(),
                        });
                        session = Some(s.clone());
                        thread::spawn(move || {
                            let p = s.proxy.clone();
                            if let Err(e) = s.run() {
                                send(&p, json!({"error":e.to_string()}))
                            }
                        });
                    }
                    "stop" => {
                        if let Some(s) = session.take() {
                            s.stop.shutdown()
                        }
                        paired = false;
                        file_capable = false;
                        files_only = false;
                        send(&proxy, json!({"offline":true}));
                    }
                    "scan" => {
                        let (p, i, d) = (proxy.clone(), index.clone(), folder.clone());
                        thread::spawn(move || {
                            let (a, n) = library::scan(&d, &i);
                            send(&p, json!({"local":a,"skipped":n,"folder":d}))
                        });
                    }
                    "folder" => {
                        let _ = Command::new("explorer.exe").arg(&folder).spawn();
                    }
                    "saveMaster" => {
                        if let [key, name] = ids.as_slice() {
                            if let Some(file) = library::master_path(&cache, key) {
                                let (name, dir, proxy) =
                                    (name.to_string(), folder.clone(), proxy.clone());
                                let id = key.split_once('.').unwrap().0.to_string();
                                thread::spawn(move || {
                                    let saved = fs::File::open(file).and_then(|mut src| {
                                        let len = src.metadata()?.len();
                                        library::save(&dir, &name, &mut src, len)
                                    });
                                    match saved {
                                        Ok(path) => send(
                                            &proxy,
                                            json!({"saved":id,"name":path.file_name().unwrap().to_string_lossy()}),
                                        ),
                                        Err(_) => send(
                                            &proxy,
                                            json!({"notice":"Could not save the cached original."}),
                                        ),
                                    }
                                });
                            }
                        }
                    }
                    "openMaster" => {
                        if let Some(file) =
                            ids.first().and_then(|id| library::master_path(&cache, id))
                        {
                            if file.is_file() {
                                let _ = Command::new("explorer.exe").arg(file).spawn();
                            }
                        }
                    }
                    "open" => {
                        if let Some(path) = paths().first() {
                            let _ = Command::new("explorer.exe").arg(path).spawn();
                        }
                    }
                    "drag" => {
                        if drag(paths()).is_err() {
                            notice("Drag unavailable. Use Export instead.")
                        }
                    }
                    "copy" => {
                        let (files, p) = (paths(), proxy.clone());
                        thread::spawn(move || {
                            if let Some(dest) = rfd::FileDialog::new()
                                .set_title("Export full-quality files")
                                .pick_folder()
                            {
                                let done = files
                                    .iter()
                                    .filter(|f| library::copy(f, &dest).is_ok())
                                    .count();
                                send(
                                    &p,
                                    json!({"notice":format!("Exported {done} of {} files",files.len())}),
                                );
                            }
                        });
                    }
                    "warm" => {
                        if let Some(s) = session.as_ref().filter(|_| paired) {
                            let mut queue = s.pending.lock().unwrap();
                            queue.extend(ids.into_iter().map(|id| json!({"op":"thumb","id":id})));
                        }
                    }
                    "master" | "thumb" | "preview" | "movie" | "original" | "refresh" => {
                        if let Some(s) = session.as_ref().filter(|_| paired) {
                            if v["op"] == "master" {
                                s.pending
                                    .lock()
                                    .unwrap()
                                    .retain(|job| job["op"] != "master");
                            }
                            if v["op"] == "refresh" {
                                s.pending.lock().unwrap().retain(|a| a["op"] != "thumb");
                                s.queue(json!({"op":"refresh"}));
                            }
                            if v["op"] == "thumb" {
                                s.pending.lock().unwrap().retain(|job| {
                                    job["op"] != "thumb"
                                        || !ids.contains(&job["id"].as_str().unwrap_or_default())
                                });
                            }
                            for id in ids.into_iter().rev() {
                                s.queue(json!({"op":v["op"],"id":id}));
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    };
    events.run(handle);
}

#[cfg(test)]
mod outbox_tests {
    use super::*;

    #[test]
    fn only_reviewed_items_leave_the_outbox() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let first = root.join("Cargo.lock");
        let next = root.join("Cargo.toml");
        let mut queue = Outbox::default();
        queue.add(vec![first.clone(), first.clone(), root]);
        assert_eq!(queue.0.len(), 1);
        let reviewed = queue.0[0].0.clone();
        queue.add(vec![next.clone()]);
        assert_eq!(queue.take(&[&reviewed, &reviewed, "unknown"]), vec![first]);
        assert_eq!(queue.0.len(), 1);
        assert_eq!(queue.0[0].1, next);
        assert!(queue.take(&[&reviewed]).is_empty());
    }
}
