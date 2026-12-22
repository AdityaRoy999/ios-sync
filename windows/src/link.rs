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

pub struct Link {
    pub proxy: Proxy,
    pub folder: PathBuf,
    pub cache: PathBuf,
    pub pending: Mutex<VecDeque<Value>>,
    pub outgoing: Mutex<HashMap<String, PathBuf>>,
    pub stop: axum_server::Handle,
    pub last_seen: Mutex<Option<std::time::Instant>>,
}
pub fn random() -> String {
    let mut b = [0; 24];
    getrandom::fill(&mut b).unwrap();
    b.iter().map(|v| format!("{v:02x}")).collect()
}
impl Link {
    pub fn queue(&self, v: Value) {
        let mut q = self.pending.lock().unwrap();
        if v["op"] == "thumb" {
            let pos = q.iter().position(|x| x["op"] == "thumb").unwrap_or(q.len());
            q.insert(pos, v)
        } else {
            q.push_front(v)
        }
    }
    pub fn run(self: Arc<Self>) -> Result<(), Box<dyn std::error::Error>> {
        let s = UdpSocket::bind("0.0.0.0:0")?;
        s.connect("1.1.1.1:53")?;
        let ip = s.local_addr()?.ip();
        if !matches!(ip,std::net::IpAddr::V4(a) if a.is_private()||a.is_link_local()) {
            return Err("Connect Windows to a private Wi-Fi network.".into());
        }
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
        let qr = qrcode::QrCode::new(&address)?
            .render::<qrcode::render::svg::Color>()
            .build();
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
                loop {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    let Some(link) = weak.upgrade() else { return };
                    let last = *link.last_seen.lock().unwrap();
                    if last.map_or(started.elapsed().as_secs() > 180, |t| {
                        t.elapsed().as_secs() > 900
                    }) {
                        send(&link.proxy, json!({"offline":true,"expired":true}));
                        link.stop.shutdown();
                        return;
                    }
                }
            });
            axum_server::from_tcp_rustls(socket, config)
                .handle(self.stop.clone())
                .serve(app.into_make_service())
                .await
        })?;
        Ok(())
    }
}
type ResultHttp = Result<Response, StatusCode>;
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
        "poll" => {
            for _ in 0..20 {
                let mut jobs = vec![];
                {
                    let mut q = s.pending.lock().unwrap();
                    while jobs.len() < 12 {
                        let Some(item) = q.pop_front() else { break };
                        let more = item["op"] == "thumb";
                        jobs.push(item);
                        if !more {
                            break;
                        }
                    }
                }
                if !jobs.is_empty() {
                    return Ok(Json(jobs).into_response());
                }
                tokio::time::sleep(Duration::from_millis(75)).await;
            }
            return Ok(Json(json!([])).into_response());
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
        "ready" => emit(json!({"ready":true})),
        "bye" => {
            emit(json!({"offline":true}));
            s.stop.graceful_shutdown(Some(Duration::from_secs(1)));
        }
        "failed" => {
            s.outgoing.lock().unwrap().remove(&id);
            emit(json!({"failed":id}))
        }
        "accepted" => {
            s.outgoing.lock().unwrap().remove(&id);
            emit(json!({"notice":"Saved to iPhone Photos"}))
        }
        "declined" => {
            s.outgoing.lock().unwrap().remove(&id);
            emit(json!({"notice":"Transfer declined on iPhone"}))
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
            return Ok((
                [("Content-Length", len.to_string())],
                Body::from_stream(ReaderStream::new(f)),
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
            tokio::fs::write(s.cache.join(format!("{op}{id}.jpg")), b)
                .await
                .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
            emit(json!({"image":id,"mode":op}));
        }
        "original" | "movie" => {
            let name = headers
                .get("x-name")
                .and_then(|v| STANDARD.decode(v.as_bytes()).ok())
                .and_then(|v| String::from_utf8(v).ok())
                .ok_or(S::BAD_REQUEST)?;
            let len = headers
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|n| *n > 0 && *n <= 200_000_000_000)
                .ok_or(S::BAD_REQUEST)?;
            let movie = op == "movie";
            let dir = if movie {
                s.cache.clone()
            } else {
                s.folder.clone()
            };
            let name = if movie { format!("clip{id}.mp4") } else { name };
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
                                json!({"percent":received*100/len,"movie":movie}),
                            );
                        }
                    })
                    .map_err(std::io::Error::other),
            ));
            let saved =
                tokio::task::spawn_blocking(move || library::save(&dir, &name, &mut reader, len))
                    .await
                    .map_err(|_| S::INTERNAL_SERVER_ERROR)?
                    .map_err(|_| S::UNPROCESSABLE_ENTITY)?;
            if movie {
                let target = s.cache.join(format!("clip{id}.mp4"));
                if target != saved {
                    let _ = tokio::fs::remove_file(saved).await;
                }
                emit(json!({"image":id,"mode":"movie"}));
            } else {
                emit(json!({"saved":id,"name":saved.file_name().unwrap().to_string_lossy()}));
            }
        }
        _ => return Err(S::NOT_FOUND),
    }
    Ok(S::OK.into_response())
}
