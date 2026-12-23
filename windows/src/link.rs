use crate::{Proxy, library, send};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    net::{TcpListener, UdpSocket},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::io::{ReaderStream, StreamReader, SyncIoBridge};

// A VPN can own the default route. Bind to one private address only.
fn pairing_ip() -> Option<std::net::Ipv4Addr> {
    use windows::Networking::Connectivity::NetworkInformation;
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("1.1.1.1:53").is_ok()
            && let Ok(std::net::SocketAddr::V4(addr)) = socket.local_addr()
            && (addr.ip().is_private() || addr.ip().is_link_local())
        {
            return Some(*addr.ip());
        }
    }
    NetworkInformation::GetHostNames()
        .ok()?
        .into_iter()
        .find_map(|host| {
            let ip = host
                .CanonicalName()
                .ok()?
                .to_string()
                .parse::<std::net::Ipv4Addr>()
                .ok()?;
            let adapter = host.IPInformation().ok()?.NetworkAdapter().ok()?;
            // IANA ifType 71 is IEEE 802.11.
            (ip.is_private() && adapter.IanaInterfaceType().ok()? == 71).then_some(ip)
        })
}

pub struct Link {
    pub tools: crate::tools::Tools,
    pub proxy: Proxy,
    pub folder: PathBuf,
    pub cache: PathBuf,
    pub pending: WorkQueue,
    pub outgoing: Mutex<HashMap<String, PathBuf>>,
    pub stop: axum_server::Handle,
    pub last_seen: Mutex<Option<std::time::Instant>>,
}
pub fn random() -> String {
    let mut b = [0; 24];
    getrandom::fill(&mut b).unwrap();
    b.iter().map(|v| format!("{v:02x}")).collect()
}
#[derive(Default)]
struct Lanes {
    interactive: VecDeque<Value>,
    thumbnails: VecDeque<Value>,
}

#[derive(Default)]
pub struct WorkQueue {
    lanes: Mutex<Lanes>,
    changed: tokio::sync::Notify,
}

impl WorkQueue {
    fn push(&self, job: Value) {
        let mut lanes = self.lanes.lock().unwrap();
        if job["op"] == "thumb" {
            lanes.thumbnails.push_front(job);
        } else {
            lanes.interactive.push_front(job);
        }
        drop(lanes);
        self.changed.notify_waiters();
    }

    pub fn submit(&self, op: &str, ids: Vec<&str>) {
        let mut lanes = self.lanes.lock().unwrap();
        match op {
            "refresh" => {
                lanes.thumbnails.clear();
                lanes.interactive.push_front(json!({"op":"refresh"}));
            }
            "warm" => lanes
                .thumbnails
                .extend(ids.into_iter().map(|id| json!({"op":"thumb","id":id}))),
            "thumb" => {
                // Promote visible tiles ahead of background work in a single pass.
                let visible: std::collections::HashSet<_> = ids.iter().copied().collect();
                lanes
                    .thumbnails
                    .retain(|job| !visible.contains(job["id"].as_str().unwrap_or_default()));
                for id in ids.into_iter().rev() {
                    lanes.thumbnails.push_front(json!({"op":"thumb","id":id}));
                }
            }
            _ => {
                if op == "master" {
                    lanes.interactive.retain(|v| v["op"] != "master");
                }
                for id in ids.into_iter().rev() {
                    lanes.interactive.push_front(json!({"op":op,"id":id}));
                }
            }
        }
        drop(lanes);
        self.changed.notify_waiters();
    }

    async fn take(&self, tiles: bool, id: &str) -> Vec<Value> {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(1450);
        loop {
            // Subscribe before inspecting the lanes so a simultaneous enqueue isn't lost.
            let changed = self.changed.notified();
            {
                let mut lanes = self.lanes.lock().unwrap();
                if !tiles && !lanes.interactive.is_empty() {
                    let queue = &mut lanes.interactive;
                    let count = if id == "1"
                        && queue[0]["op"] == "original"
                        && queue.get(1).is_some_and(|v| v["op"] == "original")
                    {
                        2
                    } else {
                        1
                    };
                    return queue.drain(..count).collect();
                }
                if (tiles || id == "0") && !lanes.thumbnails.is_empty() {
                    let count = lanes
                        .thumbnails
                        .len()
                        .min(if tiles && id == "3" { 3 } else { 6 });
                    return lanes.thumbnails.drain(..count).collect();
                }
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                return Vec::new();
            }
        }
    }
}

impl Link {
    pub fn queue(&self, v: Value) {
        self.pending.push(v);
    }
    pub fn run(self: Arc<Self>) -> Result<(), Box<dyn std::error::Error>> {
        let ip = pairing_ip().ok_or("Connect Windows to a private Wi-Fi network.")?;
        let socket = TcpListener::bind((ip, 0))?;
        socket.set_nonblocking(true)?;
        let pair = rcgen::generate_simple_self_signed(vec![ip.to_string()])?;
        let der = pair.cert.der().to_vec();
        let address = format!(
            "https://{}/{}/{:x}",
            socket.local_addr()?,
            random(),
            Sha256::digest(&der)
        );
        let (url, _) = address.rsplit_once('/').unwrap();
        let route = format!("{}/{{op}}/{{id}}", &url[url.rfind('/').unwrap()..]);
        let qr = pairing_svg(&address)?;
        let _advert = crate::tools::advertise(ip, socket.local_addr()?.port());
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .enable_all()
            .build()?;
        rt.block_on(async {
            let config = axum_server::tls_rustls::RustlsConfig::from_der(
                vec![der],
                pair.key_pair.serialize_der(),
            )
            .await?;
            let app = Router::new()
                .route(&route, any(handle))
                .with_state(self.clone());
            send(
                &self.proxy,
                json!({"qr":STANDARD.encode(qr),"ip":ip.to_string()}),
            );
            let weak = Arc::downgrade(&self);
            let started = std::time::Instant::now();
            tokio::spawn(async move {
                let mut idle = false;
                loop {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    let Some(link) = weak.upgrade() else { return };
                    let last = *link.last_seen.lock().unwrap();
                    let silent = last.is_some_and(|t| t.elapsed().as_secs() >= 12);
                    if silent != idle {
                        idle = silent;
                        send(&link.proxy, json!({"idle":idle}));
                    }
                    if last.map_or(started.elapsed().as_secs() > 180, |t| {
                        t.elapsed().as_secs() > 900
                    }) {
                        send(&link.proxy, json!({"offline":true,"expired":true}));
                        link.stop.shutdown();
                        return;
                    }
                }
            });
            let mut server = axum_server::from_tcp_rustls(socket, config);
            // Leave room for concurrent originals and control messages on high-bandwidth Wi-Fi.
            server
                .http_builder()
                .http2()
                .initial_stream_window_size(4 * 1024 * 1024)
                .initial_connection_window_size(12 * 1024 * 1024);
            server
                .handle(self.stop.clone())
                .serve(app.into_make_service())
                .await
        })?;
        Ok(())
    }
}
type ResultHttp = Result<Response, StatusCode>;

/// Keep the QR matrix, four-module quiet zone and finder cross-sections intact.
/// Only round exposed corners. Adjacent dark modules share continuous edges.
fn pairing_svg(address: &str) -> Result<String, qrcode::types::QrError> {
    use qrcode::{Color, QrCode};
    use std::fmt::Write;
    let code = QrCode::new(address)?;
    let n = code.width();
    let side = (n + 8) * 10;
    let mut svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{side}" height="{side}" viewBox="0 0 {side} {side}">
      <defs><linearGradient id="ink" x2="1" y2="1">
      <stop stop-color="#075d62"/><stop offset=".54" stop-color="#112738"/><stop offset="1" stop-color="#102331"/>
      </linearGradient></defs>
      <rect width="100%" height="100%" fill="white"/>
      <g transform="translate(40 40)"><path fill="url(#ink)" d=""##
    );
    let dark = |x: usize, y: usize| x < n && y < n && code[(x, y)] == Color::Dark;
    for y in 0..n {
        for x in 0..n {
            if !dark(x, y) || (y < 7 && (x < 7 || x >= n - 7)) || (x < 7 && y >= n - 7) {
                continue;
            }
            let (top, right, bottom, left) = (
                dark(x, y.wrapping_sub(1)),
                dark(x + 1, y),
                dark(x, y + 1),
                dark(x.wrapping_sub(1), y),
            );
            write!(svg, "M{} {} ", x * 10 + 5, y * 10).unwrap();
            for (square, sharp, round) in [
                (top || right, "h5v5", "q5 0 5 5"),
                (right || bottom, "v5h-5", "q0 5 -5 5"),
                (bottom || left, "h-5v-5", "q-5 0 -5 -5"),
                (left || top, "v-5h5", "q0 -5 5 -5"),
            ] {
                svg.push_str(if square { sharp } else { round });
            }
            svg.push('z');
        }
    }
    svg.push_str("\"/>");
    for (x, y) in [(0, 0), (n - 7, 0), (0, n - 7)] {
        write!(
            svg,
            r##"<g transform="translate({} {})">
          <rect width="70" height="70" rx="6" fill="#112738"/>
          <rect x="10" y="10" width="50" height="50" rx="5" fill="white"/>
          <rect x="20" y="20" width="30" height="30" rx="9" fill="#007471"/>
        </g>"##,
            x * 10,
            y * 10
        )
        .unwrap();
    }
    svg.push_str("</g></svg>");
    Ok(svg)
}

#[cfg(test)]
mod qr_tests {
    use super::*;
    #[test]
    fn pairing_artwork() {
        let data = format!(
            "https://192.168.1.49:53784/{}/{}",
            random(),
            random() + "0011223344556677"
        );
        let svg = pairing_svg(&data).unwrap();
        assert_eq!(svg.matches("fill=\"#007471\"").count(), 3);
        assert!(!svg.contains(&data));
        assert!(svg.contains("translate(40 40)"));
        assert!(svg.ends_with("</g></svg>"));
    }
}
async fn handle(
    State(s): State<Arc<Link>>,
    Path((op, id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> ResultHttp {
    use StatusCode as S;
    if id.is_empty() || id.len() > 80 || !id.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Err(S::BAD_REQUEST);
    }
    let emit = |v| send(&s.proxy, v);
    *s.last_seen.lock().unwrap() = Some(std::time::Instant::now());
    match op.as_str() {
        "poll" | "tiles" => {
            let jobs = s.pending.take(op == "tiles", &id).await;
            return Ok(Json(jobs).into_response());
        }
        "list" => {
            let b = to_bytes(body, 4_000_000)
                .await
                .map_err(|_| S::PAYLOAD_TOO_LARGE)?;
            let data: Vec<Value> = serde_json::from_slice(&b).map_err(|_| S::BAD_REQUEST)?;
            if data.iter().any(|v| {
                !v["id"].as_str().is_some_and(|x| {
                    !x.is_empty() && x.len() < 80 && x.bytes().all(|c| c.is_ascii_alphanumeric())
                })
            }) {
                return Err(S::BAD_REQUEST);
            }
            emit(json!({"page":data,"first":id=="0"}));
        }
        "album" => {
            let bytes = to_bytes(body, 200_000)
                .await
                .map_err(|_| S::PAYLOAD_TOO_LARGE)?;
            let album: Value = serde_json::from_slice(&bytes).map_err(|_| S::BAD_REQUEST)?;
            if !album["name"].is_string()
                || !album["key"].is_string()
                || !album["ids"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().all(Value::is_string))
            {
                return Err(S::BAD_REQUEST);
            }
            emit(json!({"album":album}));
        }
        "albumsDone" => emit(json!({"albumsDone":true})),
        "filesReady" => {
            emit(json!({"filesReady":true,"only":id=="only" || id=="quick","quick":id=="quick"}))
        }
        "directory" => {
            let bytes = to_bytes(body, 16_000_000)
                .await
                .map_err(|_| S::PAYLOAD_TOO_LARGE)?;
            let listing: Value = serde_json::from_slice(&bytes).map_err(|_| S::BAD_REQUEST)?;
            if !listing["name"].is_string()
                || !listing["items"].as_array().is_some_and(|rows| {
                    rows.iter().all(|row| {
                        row["id"].is_string()
                            && row["name"].is_string()
                            && row["folder"].is_boolean()
                            && row["size"].is_u64()
                    })
                })
            {
                return Err(S::BAD_REQUEST);
            }
            emit(json!({"directory":listing}));
        }
        "fileAccepted" | "fileError" => {
            let path = s.outgoing.lock().unwrap().remove(&id);
            if op == "fileAccepted" && path.is_none() {
                return Err(S::NOT_FOUND);
            }
            emit(
                json!({"transfer":id,"localPath":path,"outgoing":path.is_some(),"result":if op=="fileAccepted" {"Saved on iPhone"} else {"Transfer failed"}}),
            );
        }
        "ready" => emit(json!({"ready":true,"masters":id=="master"})),
        "bye" => {
            emit(json!({"offline":true}));
            s.stop.graceful_shutdown(Some(Duration::from_secs(1)));
        }
        "failed" => {
            s.outgoing.lock().unwrap().remove(&id);
            let mode = to_bytes(body, 32).await.unwrap_or_default();
            emit(json!({"failed":id,"mode":String::from_utf8_lossy(&mode)}))
        }
        "accepted" => {
            s.outgoing.lock().unwrap().remove(&id);
            emit(json!({"notice":"Saved to iPhone Photos","completedMedia":id}))
        }
        "declined" => {
            s.outgoing.lock().unwrap().remove(&id);
            emit(json!({"transfer":id,"result":"Declined","notice":"Transfer declined on iPhone"}))
        }
        "fetch" => {
            let p = s
                .outgoing
                .lock()
                .unwrap()
                .get(&id)
                .cloned()
                .ok_or(S::NOT_FOUND)?;
            let f = tokio::fs::File::open(p).await.map_err(|_| S::NOT_FOUND)?;
            let len = f.metadata().await.map_err(|_| S::NOT_FOUND)?.len();
            let mut count = 0u64;
            let mut tick = std::time::Instant::now();
            let stream = ReaderStream::with_capacity(f, 256 * 1024).inspect_ok(move |chunk| {
                count += chunk.len() as u64;
                if count == len || tick.elapsed().as_millis() >= 200 {
                    tick = std::time::Instant::now();
                    *s.last_seen.lock().unwrap() = Some(tick);
                    send(
                        &s.proxy,
                        json!({"transfer":id,"progress":count*100/len.max(1)}),
                    );
                }
            });
            return Ok((
                [("Content-Length", len.to_string())],
                Body::from_stream(stream),
            )
                .into_response());
        }
        "thumb" | "preview" => {
            let b = to_bytes(body, 16_000_000)
                .await
                .map_err(|_| S::PAYLOAD_TOO_LARGE)?;
            if !b.starts_with(&[255, 216]) {
                return Err(S::BAD_REQUEST);
            }
            let tmp = s.cache.join(format!("{}.part", random()));
            tokio::fs::write(&tmp, b)
                .await
                .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
            tokio::fs::rename(tmp, s.cache.join(format!("{op}{id}.jpg")))
                .await
                .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
            emit(json!({"image":id,"mode":op}));
        }
        "original" | "movie" | "master" | "document" => {
            let document = op == "document";
            let name = headers
                .get("x-name")
                .and_then(|v| STANDARD.decode(v.as_bytes()).ok())
                .and_then(|v| String::from_utf8(v).ok())
                .ok_or(S::BAD_REQUEST)?;
            let len = headers
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|n| (document || *n > 0) && *n <= 200_000_000_000)
                .ok_or(S::BAD_REQUEST)?;
            let movie = op == "movie";
            let master = op == "master";
            let dir = if document {
                library::downloads()
            } else if movie || master {
                s.cache.clone()
            } else {
                s.folder.clone()
            };
            let name = if master {
                let extension = std::path::Path::new(&name)
                    .extension()
                    .and_then(|x| x.to_str())
                    .ok_or(S::BAD_REQUEST)?
                    .to_ascii_lowercase();
                let key = format!("{id}.{extension}");
                library::master_path(&dir, &key).ok_or(S::BAD_REQUEST)?;
                format!("master{key}")
            } else if movie {
                format!("clip{id}.mp4")
            } else {
                name
            };
            let target_name = name.clone();
            let key = id.clone();
            if document {
                emit(json!({"transfer":id,"name":name,"incoming":true,"progress":0,"bytes":len}));
            }
            let mut received = 0u64;
            let mut update = std::time::Instant::now();
            let progress = s.clone();
            let mut reader = SyncIoBridge::new(StreamReader::new(
                body.into_data_stream()
                    .inspect_ok(move |bytes| {
                        received += bytes.len() as u64;
                        if update.elapsed().as_millis() > 320 {
                            update = std::time::Instant::now();
                            *progress.last_seen.lock().unwrap() = Some(update);
                            send(
                                &progress.proxy,
                                if document {json!({"transfer":key,"progress":received*100/len.max(1)})} else {json!({"percent":received*100/len,"movie":movie,"master":master})},
                            );
                        }
                    })
                    .map_err(std::io::Error::other),
            ));
            let saved = tokio::task::spawn_blocking(move || {
                if document {
                    library::document(&dir, &name, &mut reader, len)
                } else {
                    library::save(&dir, &name, &mut reader, len)
                }
            })
            .await
            .map_err(|_| S::INTERNAL_SERVER_ERROR)?
            .map_err(|_| {
                if document {
                    emit(json!({"transfer":id,"result":"Could not save file"}));
                }
                S::UNPROCESSABLE_ENTITY
            })?;
            if document || op == "original" {
                s.tools.record(&id, &saved);
            }
            if document {
                emit(
                    json!({"transfer":id,"localPath":saved,"result":"Saved in Downloads","name":saved.file_name().unwrap().to_string_lossy()}),
                );
            } else if master {
                let target = s.cache.join(&target_name);
                if saved != target {
                    tokio::fs::rename(saved, target)
                        .await
                        .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
                }
                emit(json!({"image":id,"mode":"master","file":&target_name[6..]}));
            } else if movie {
                let target = s.cache.join(format!("clip{id}.mp4"));
                if target != saved {
                    let _ = tokio::fs::remove_file(saved).await;
                }
                emit(json!({"image":id,"mode":"movie"}));
            } else {
                emit(json!({"saved":id,"name":saved.file_name().unwrap().to_string_lossy()}));
            }
        }
        _ => return crate::tools::handle(s, &op, &id, headers, body).await,
    }
    Ok(S::OK.into_response())
}

#[cfg(test)]
mod dispatch_tests {
    use super::*;

    #[tokio::test]
    async fn wake_waiting_consumers_without_crossing_lanes() {
        let queue = Arc::new(WorkQueue::default());
        let a = queue.clone();
        let b = queue.clone();
        let tiles = tokio::spawn(async move { a.take(true, "3").await });
        let user = tokio::spawn(async move { b.take(false, "1").await });
        tokio::task::yield_now().await;
        queue.submit("warm", vec!["a", "b", "c", "d"]);
        queue.submit("master", vec!["preview"]);
        assert_eq!(tiles.await.unwrap().len(), 3);
        assert_eq!(user.await.unwrap()[0]["id"], "preview");
        assert_eq!(queue.take(true, "6").await[0]["id"], "d");
    }

    #[tokio::test]
    async fn priority_legacy_and_batch_boundaries() {
        let queue = WorkQueue::default();
        queue.submit("warm", vec!["a", "b", "c"]);
        queue.submit("thumb", vec!["b", "x"]);
        queue.submit("original", vec!["1", "2", "3"]);
        queue.submit("master", vec!["old"]);
        queue.submit("master", vec!["new"]);
        assert_eq!(queue.take(false, "0").await[0]["id"], "new");
        let originals = queue.take(false, "1").await;
        assert_eq!(originals.len(), 2);
        assert_eq!(originals[1]["id"], "2");
        assert_eq!(queue.take(false, "1").await[0]["id"], "3");
        let tiles = queue.take(false, "0").await;
        assert_eq!(
            tiles
                .iter()
                .map(|t| t["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["b", "x", "a", "c"]
        );
    }
}
