use crate::{
    Proxy, library,
    link::{Link, random},
    send,
};
use axum::{
    Json,
    body::{Body, to_bytes},
    http::{HeaderMap, StatusCode as S},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

pub struct Advert(mdns_sd::ServiceDaemon);
impl Drop for Advert {
    fn drop(&mut self) {
        let _ = self.0.shutdown();
    }
}
pub fn advertise(ip: std::net::Ipv4Addr, port: u16) -> Option<Advert> {
    let service = mdns_sd::ServiceInfo::new(
        "_lumapair._tcp.local.",
        &format!("Luma {port}"),
        &format!("luma-{port}.local."),
        std::net::IpAddr::V4(ip),
        port,
        None,
    )
    .ok()?;
    let daemon = mdns_sd::ServiceDaemon::new().ok()?;
    daemon.register(service).ok()?;
    Some(Advert(daemon))
}

const BLOCK: u64 = 8388608;
struct Upload {
    path: PathBuf,
    name: String,
    key: String,
    size: u64,
    document: bool,
    offset: u64,
    done: bool,
}
impl Drop for Upload {
    fn drop(&mut self) {
        if !self.done {
            let _ = fs::remove_file(&self.path);
        }
    }
}
#[derive(Default)]
pub struct Tools {
    remote: Mutex<Option<Instant>>,
    paused: AtomicBool,
    outbound: Mutex<Vec<u8>>,
    incoming: Mutex<Option<(String, Vec<u8>)>>,
    uploads: Mutex<HashMap<String, Arc<Mutex<Upload>>>>,
    saved: Mutex<HashMap<String, Vec<(PathBuf, u64)>>>,
}
impl Tools {
    pub fn record(&self, id: &str, path: &Path) {
        if let Ok(m) = path.metadata() {
            self.saved
                .lock()
                .unwrap()
                .entry(id.into())
                .or_default()
                .push((path.into(), m.len()));
        }
    }
    fn flow(&self) -> &'static str {
        if self.paused.load(Relaxed) {
            "pause"
        } else {
            "go"
        }
    }
}
type ResultHttp = Result<Response, S>;
fn field<'a>(headers: &'a HeaderMap, k: &str) -> Result<&'a str, S> {
    headers
        .get(k)
        .and_then(|v| v.to_str().ok())
        .ok_or(S::BAD_REQUEST)
}
fn number(h: &HeaderMap, k: &str) -> Result<u64, S> {
    field(h, k)?.parse().map_err(|_| S::BAD_REQUEST)
}
fn version(meta: &fs::Metadata) -> String {
    format!(
        "{}-{}",
        meta.len(),
        meta.modified()
            .ok()
            .and_then(|x| x.duration_since(std::time::UNIX_EPOCH).ok())
            .unwrap_or_default()
            .as_nanos()
    )
}
fn progress(s: &Link, key: &str, name: &str, n: u64, size: u64, incoming: bool) {
    send(
        &s.proxy,
        json!({"meter":key,"label":name,"moved":n,"total":size,"inbound":incoming}),
    );
    send(
        &s.proxy,
        json!({"transfer":key,"progress":n*100/size.max(1)}),
    );
}
fn bulk(s: &Link, op: &str, id: &str, h: &HeaderMap, data: &[u8]) -> ResultHttp {
    let io = |_: std::io::Error| S::INTERNAL_SERVER_ERROR;
    if op == "plan" || op == "piece" {
        let p = s
            .outgoing
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or(S::NOT_FOUND)?;
        let mut file = File::open(&p).map_err(io)?;
        let meta = file.metadata().map_err(io)?;
        let size = meta.len();
        if op == "plan" {
            return Ok(Json(json!({"size":size,"version":version(&meta)})).into_response());
        }
        let offset = number(h, "x-offset")?;
        if field(h, "x-version")? != version(&meta) || offset >= size {
            return Err(S::CONFLICT);
        }
        file.seek(SeekFrom::Start(offset)).map_err(io)?;
        let mut bytes = vec![0; (size - offset).min(BLOCK) as usize];
        file.read_exact(&mut bytes).map_err(io)?;
        if version(&meta) != version(&file.metadata().map_err(io)?) {
            return Err(S::CONFLICT);
        }
        progress(
            s,
            id,
            &p.file_name().unwrap().to_string_lossy(),
            offset + bytes.len() as u64,
            size,
            false,
        );
        return Ok(([("X-Flow", s.tools.flow())], bytes).into_response());
    }
    let entry = {
        let mut map = s.tools.uploads.lock().unwrap();
        if map.len() >= 4096 && !map.contains_key(id) {
            map.retain(|_, entry| !entry.try_lock().is_ok_and(|u| u.done));
        }
        if !map.contains_key(id) {
            if op != "part" || number(h, "x-offset")? != 0 || map.len() >= 4096 {
                return Err(S::CONFLICT);
            }
            let size = number(h, "x-size")?;
            let name = String::from_utf8(
                STANDARD
                    .decode(field(h, "x-name")?)
                    .map_err(|_| S::BAD_REQUEST)?,
            )
            .map_err(|_| S::BAD_REQUEST)?;
            library::validate(&name).map_err(|_| S::BAD_REQUEST)?;
            let key = field(h, "x-key")?.to_string();
            if key.is_empty()
                || key.len() > 80
                || !key.bytes().all(|c| c.is_ascii_alphanumeric())
                || !(1..=200_000_000_000).contains(&size)
            {
                return Err(S::BAD_REQUEST);
            }
            let document = match field(h, "x-mode")? {
                "document" => true,
                "original" => false,
                _ => return Err(S::BAD_REQUEST),
            };
            let dir = if document {
                library::downloads()
            } else {
                s.folder.clone()
            };
            fs::create_dir_all(&dir).map_err(io)?;
            let path = dir.join(format!(".{}.partial", random()));
            File::create_new(&path).map_err(io)?;
            if document {
                send(
                    &s.proxy,
                    json!({"transfer":key,"incoming":true,"name":name,"bytes":size,"progress":0}),
                );
            }
            map.insert(
                id.into(),
                Arc::new(Mutex::new(Upload {
                    path,
                    name,
                    key,
                    size,
                    document,
                    offset: 0,
                    done: false,
                })),
            );
        }
        map.get(id).unwrap().clone()
    };
    let mut u = entry.lock().unwrap();
    if op == "finish" {
        if u.done {
            return Ok(S::OK.into_response());
        }
        if u.offset != u.size {
            return Err(S::CONFLICT);
        }
        File::options()
            .write(true)
            .open(&u.path)
            .map_err(io)?
            .sync_all()
            .map_err(io)?;
        let dest =
            library::publish(u.path.parent().unwrap(), &u.name, &u.path, u.document).map_err(io)?;
        u.done = true;
        s.tools.record(&u.key, &dest);
        let name = dest.file_name().unwrap().to_string_lossy();
        send(
            &s.proxy,
            if u.document {
                json!({"transfer":u.key,"localPath":dest,"result":"Saved in Downloads","name":name})
            } else {
                json!({"saved":u.key,"name":name})
            },
        );
    } else {
        let offset = number(h, "x-offset")?;
        if u.done
            || offset >= u.size
            || data.len() as u64 != (u.size - offset).min(BLOCK)
            || number(h, "x-size")? != u.size
            || field(h, "x-key")? != u.key
        {
            return Err(S::CONFLICT);
        }
        let mut f = File::options()
            .write(true)
            .read(true)
            .open(&u.path)
            .map_err(io)?;
        f.seek(SeekFrom::Start(offset)).map_err(io)?;
        if offset == u.offset {
            f.write_all(data).map_err(io)?;
            u.offset += data.len() as u64;
            progress(s, &u.key, &u.name, u.offset, u.size, true);
        } else if offset + data.len() as u64 == u.offset {
            let mut old = vec![0; data.len()];
            f.read_exact(&mut old).map_err(io)?;
            if old != data {
                return Err(S::CONFLICT);
            }
        } else {
            return Err(S::CONFLICT);
        }
    }
    Ok(s.tools.flow().into_response())
}
fn backup(s: &Link, op: &str, id: &str) -> ResultHttp {
    let dir = s.cache.join("backup-index");
    fs::create_dir_all(&dir).map_err(|_| S::INTERNAL_SERVER_ERROR)?;
    let valid = |p: &Path| -> bool {
        let Some(entries) = fs::read(p)
            .ok()
            .and_then(|d| serde_json::from_slice::<Vec<(PathBuf, u64)>>(&d).ok())
        else {
            return false;
        };
        !entries.is_empty()
            && entries.iter().all(|(path, len)| {
                path.metadata()
                    .is_ok_and(|m| m.is_file() && m.len() == *len)
            })
    };
    if op == "manifest" {
        let mut result = Vec::new();
        for item in fs::read_dir(dir)
            .map_err(|_| S::INTERNAL_SERVER_ERROR)?
            .flatten()
        {
            if valid(&item.path()) {
                result.push(item.file_name().to_string_lossy().to_string())
            }
        }
        return Ok(Json(result).into_response());
    }
    if !matches!(id.len(), 32 | 64) || !id.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err(S::BAD_REQUEST);
    }
    let p = dir.join(id);
    if op == "known" {
        return Ok((if valid(&p) { "yes" } else { "no" }).into_response());
    }
    let mut records = s.tools.saved.lock().unwrap();
    let entries = records.get(id).ok_or(S::NOT_FOUND)?;
    fs::write(p, serde_json::to_vec(entries).map_err(|_| S::BAD_REQUEST)?)
        .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
    records.remove(id);
    Ok(S::OK.into_response())
}

fn remote(s: &Link, key: &str, data: &[u8]) -> ResultHttp {
    use enigo::{Button, Coordinate::Rel, Direction::Click, Enigo, Key, Keyboard, Mouse, Settings};
    if !s
        .tools
        .remote
        .lock()
        .unwrap()
        .is_some_and(|t| t.elapsed() < Duration::from_secs(600))
    {
        return Err(S::FORBIDDEN);
    }
    let mut input = Enigo::new(&Settings::default()).map_err(|_| S::INTERNAL_SERVER_ERROR)?;
    let text = std::str::from_utf8(data).map_err(|_| S::BAD_REQUEST)?;
    match key {
        "click" => input.button(Button::Left, Click),
        "context" => input.button(Button::Right, Click),
        "left" => input.key(Key::LeftArrow, Click),
        "right" => input.key(Key::RightArrow, Click),
        "type" if !text.chars().any(char::is_control) => input.text(text),
        "move" => {
            let (x, y) = text.split_once(',').ok_or(S::BAD_REQUEST)?;
            let parse = |n: &str| {
                n.parse::<i32>()
                    .map(|v| v.clamp(-1024, 1024))
                    .map_err(|_| S::BAD_REQUEST)
            };
            input.move_mouse(parse(x)?, parse(y)?, Rel)
        }
        _ => return Err(S::BAD_REQUEST),
    }
    .map_err(|_| S::BAD_REQUEST)?;
    Ok(S::OK.into_response())
}
pub async fn handle(s: Arc<Link>, op: &str, id: &str, h: HeaderMap, body: Body) -> ResultHttp {
    let limit = match op {
        "clip" if id == "png" => 16 << 20,
        "part" => BLOCK as usize,
        "frame" => 2 << 20,
        "audio" | "clip" => 65536,
        _ => 2048,
    };
    let bytes = to_bytes(body, limit)
        .await
        .map_err(|_| S::PAYLOAD_TOO_LARGE)?;
    let (op, id) = (op.to_owned(), id.to_owned());
    tokio::task::spawn_blocking(move || {
        let id = id.as_str();
        match op.as_str() {
            "plan" | "piece" | "part" | "finish" => return bulk(&s, &op, id, &h, &bytes),
            "manifest" | "known" | "mark" => return backup(&s, &op, id),
            "workspace" if matches!(id, "mic" | "video" | "remote") => {
                send(&s.proxy, json!({"workspace":id}));
            }
            "flow" => return Ok(s.tools.flow().into_response()),
            "remote" => return remote(&s, id, &bytes),
            "pull" => {
                return Ok(std::mem::take(&mut *s.tools.outbound.lock().unwrap()).into_response());
            }
            "clip" if matches!(id, "text" | "png" | "url") => {
                let preview = if id == "png" {
                    "Image".to_owned()
                } else {
                    String::from_utf8_lossy(&bytes).chars().take(180).collect()
                };
                *s.tools.incoming.lock().unwrap() = Some((id.into(), bytes.to_vec()));
                send(
                    &s.proxy,
                    json!({"clip":preview,"notice":"Clipboard received · Open Tools"}),
                )
            }
            "frame" if bytes.starts_with(&[255, 216]) => {
                send(&s.proxy, json!({"frame":STANDARD.encode(bytes)}))
            }
            "audio" => send(
                &s.proxy,
                json!({"samples":STANDARD.encode(bytes),"rate":id}),
            ),
            "live" => send(&s.proxy, json!({"liveStop":true})),
            _ => return Err(S::NOT_FOUND),
        }
        Ok(S::OK.into_response())
    })
    .await
    .map_err(|_| S::INTERNAL_SERVER_ERROR)?
}

fn clipboard(s: &Link, share: bool) -> Option<()> {
    let mut cb = arboard::Clipboard::new().ok()?;
    if share {
        let data = if let Ok(text) = cb.get_text() {
            text.into_bytes()
        } else {
            let im = cb.get_image().ok()?;
            let mut buf = std::io::Cursor::new(Vec::new());
            image::write_buffer_with_format(
                &mut buf,
                &im.bytes,
                im.width as u32,
                im.height as u32,
                image::ColorType::Rgba8,
                image::ImageFormat::Png,
            )
            .ok()?;
            buf.into_inner()
        };
        if data.len() > 16 << 20 {
            return None;
        }
        *s.tools.outbound.lock().unwrap() = data;
    } else {
        let mut guard = s.tools.incoming.lock().unwrap();
        let (kind, bytes) = guard.as_ref()?;
        if kind == "png" {
            let mut reader = image::ImageReader::with_format(
                std::io::Cursor::new(bytes),
                image::ImageFormat::Png,
            );
            let mut limits = image::Limits::default();
            limits.max_alloc = Some(128 << 20);
            limits.max_image_width = Some(8192);
            limits.max_image_height = Some(8192);
            reader.limits(limits);
            let im = reader.decode().ok()?.into_rgba8();
            cb.set_image(arboard::ImageData {
                width: im.width() as usize,
                height: im.height() as usize,
                bytes: im.into_raw().into(),
            })
            .ok()?;
        } else {
            cb.set_text(String::from_utf8(bytes.clone()).ok()?).ok()?;
        }
        *guard = None;
    }
    Some(())
}
// Read only the newest local export for each category, on an explicit request.
fn records(dir: &Path) -> Vec<String> {
    let mut result = Vec::new();
    for (stem, ext) in [("Contacts", "vcf"), ("Calendar", "ics")] {
        let latest = fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|x| {
                let p = x.path();
                let n = p.file_stem().and_then(|n| n.to_str()).unwrap_or("");
                let generated = n
                    .strip_prefix(stem)
                    .and_then(|tail| tail.strip_prefix(" ("))
                    .and_then(|tail| tail.strip_suffix(')'))
                    .is_some_and(|tail| tail.parse::<u32>().is_ok());
                (n == stem || generated)
                    && p.extension().is_some_and(|e| e == ext)
                    && x.file_type().is_ok_and(|t| t.is_file())
                    && x.metadata().is_ok_and(|m| m.len() <= 16 << 20)
            })
            .max_by_key(|x| x.metadata().ok().and_then(|m| m.modified().ok()));
        if let Some(file) = latest.and_then(|x| fs::read_to_string(x.path()).ok()) {
            result.push(file)
        }
    }
    result
}

fn duplicates(dirs: &[PathBuf]) -> (Vec<Vec<String>>, usize) {
    let mut sizes = HashMap::<u64, Vec<PathBuf>>::new();
    let mut skipped = 0;
    for dir in dirs {
        for entry in walkdir::WalkDir::new(dir).follow_links(false) {
            let Ok(item) = entry else {
                skipped += 1;
                continue;
            };
            if item.file_type().is_file() && !item.file_name().to_string_lossy().starts_with('.') {
                if let Ok(m) = item.metadata() {
                    sizes.entry(m.len()).or_default().push(item.into_path())
                }
            }
        }
    }
    let mut hashes = HashMap::<_, Vec<String>>::new();
    for group in sizes.values().filter(|v| v.len() > 1) {
        for path in group {
            let mut hash = Sha256::new();
            if File::open(path)
                .and_then(|mut file| std::io::copy(&mut file, &mut hash))
                .is_err()
            {
                skipped += 1;
                continue;
            }
            hashes
                .entry(hash.finalize())
                .or_default()
                .push(path.display().to_string())
        }
    }
    (
        hashes.into_values().filter(|v| v.len() > 1).collect(),
        skipped,
    )
}
pub fn command(session: Option<&Arc<Link>>, proxy: &Proxy, folder: &Path, v: &Value) {
    let key = v["key"].as_str().unwrap_or("");
    if key == "records" {
        let p = proxy.clone();
        std::thread::spawn(move || {
            let data = records(&library::downloads());
            send(&p, json!({"records":data}));
        });
        return;
    }
    if key == "duplicates" {
        let p = proxy.clone();
        let folder = folder.to_owned();
        std::thread::spawn(move || {
            let (groups, skipped) = duplicates(&[folder, library::downloads()]);
            send(&p, json!({"duplicates":groups,"skipped":skipped}));
        });
        return;
    }
    let Some(s) = session else {
        send(proxy, json!({"toolStatus":"Pair your iPhone first"}));
        return;
    };
    let enabled = v["enabled"] == true;
    match key {
        "remote" => {
            *s.tools.remote.lock().unwrap() = enabled.then(Instant::now);
            send(proxy, json!({"control":enabled}));
        }
        "pause" => {
            s.tools.paused.store(enabled, Relaxed);
            send(proxy, json!({"paused":enabled}));
        }
        "share" | "copy" => {
            let status = if clipboard(s, key == "share").is_none() {
                "Clipboard empty or unavailable"
            } else if key == "share" {
                "Tap Receive clipboard on iPhone"
            } else {
                "Copied to Windows"
            };
            send(proxy, json!({"toolStatus":status}));
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_matches_only() {
        let dir = std::env::temp_dir().join(random());
        fs::create_dir(&dir).unwrap();
        for (name, data) in [
            ("a.mov", "alpha"),
            ("b.mov", "alpha"),
            ("c.mov", "bravo"),
            (".in.partial", "alpha"),
        ] {
            fs::write(dir.join(name), data).unwrap();
        }
        let (groups, skipped) = duplicates(std::slice::from_ref(&dir));
        assert_eq!(skipped, 0);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn personal_records_are_scoped() {
        let dir = std::env::temp_dir().join(random());
        fs::create_dir(&dir).unwrap();
        for name in [
            "Contacts (3).vcf",
            "Calendar.ics",
            "Contacts copy.vcf",
            "Other.ics",
        ] {
            fs::write(dir.join(name), name).unwrap();
        }
        assert_eq!(records(&dir), vec!["Contacts (3).vcf", "Calendar.ics"]);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn no_unfinished_files() {
        let path = std::env::temp_dir().join(random());
        fs::write(&path, b"test").unwrap();
        let transfer = Upload {
            path: path.clone(),
            name: "demo.txt".into(),
            key: "abc".into(),
            size: 20,
            offset: 4,
            document: true,
            done: false,
        };
        drop(transfer);
        assert!(!path.exists());
    }
}
