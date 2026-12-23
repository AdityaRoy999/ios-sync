use crate::{Proxy, send};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
};

fn snapshot(dir: &Path, data: &Value) -> io::Result<()> {
    let tmp = dir.join("index.tmp");
    fs::write(&tmp, serde_json::to_vec(data)?)?;
    fs::rename(tmp, dir.join("index.json"))
}

// Inventory once at startup. Drop orphaned previews and session-only videos.
fn restore(dir: &Path) -> io::Result<Value> {
    let index = dir.join("index.json");
    let data: Value = if index.exists() {
        serde_json::from_slice(&fs::read(index)?)?
    } else {
        json!({"items":[],"albums":[]})
    };
    let ids: HashSet<_> = data["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["id"].as_str())
        .collect();
    let mut cached = Vec::new();
    let mut masters = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let file = entry.file_name();
        let name = file.to_string_lossy();
        if let Some(key) = name.strip_prefix("master") {
            if crate::library::master_path(dir, key).is_some()
                && key.split_once('.').is_some_and(|(id, _)| ids.contains(id))
            {
                masters.push(key.to_string());
                continue;
            }
        } else if let Some(key) = name.strip_suffix(".jpg") {
            // Local thumbnails are keyed by path, length and modification time.
            // They aren't iPhone catalog IDs. Keep recent ones across restarts.
            let local = key.strip_prefix("transfer").unwrap_or(key);
            if local.len() == 16
                && local.bytes().all(|b| b.is_ascii_hexdigit())
                && entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mtime| mtime.elapsed().ok())
                    .is_some_and(|age| age.as_secs() < 30 * 86400)
            {
                continue;
            }
            if key
                .strip_prefix("thumb")
                .or_else(|| key.strip_prefix("preview"))
                .is_some_and(|id| ids.contains(id))
            {
                cached.push(key.to_string());
                continue;
            }
        } else if !name.ends_with(".part") && !name.ends_with(".mp4") {
            continue;
        }
        let _ = fs::remove_file(entry.path());
    }
    Ok(json!({"restored":data,"cached":cached,"files":masters}))
}

pub fn worker(dir: PathBuf, proxy: Proxy) -> mpsc::Sender<Value> {
    let (tx, rx) = mpsc::channel::<Value>();
    thread::spawn(move || {
        for msg in rx {
            let result = match msg["op"].as_str() {
                Some("snapshot") => snapshot(&dir, &msg["data"]),
                Some("restore") => restore(&dir).map(|v| send(&proxy, v)),
                Some("forget") => fs::remove_dir_all(&dir)
                    .and_then(|_| fs::create_dir_all(&dir))
                    .map(|_| send(&proxy, json!({"forgot":true}))),
                _ => continue,
            };
            if result.is_err() {
                send(
                    &proxy,
                    json!({"notice":"Could not access the offline library. Check disk space and permissions."}),
                );
            }
        }
    });
    tx
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_roundtrip() {
        let dir = std::env::temp_dir().join(crate::link::random());
        fs::create_dir(&dir).unwrap();
        let data = json!({"items":[{"id":"A","time":10}],"albums":[{"name":"旅行","ids":["A"]}]});
        snapshot(&dir, &data).unwrap();
        snapshot(&dir, &data).unwrap();
        for file in [
            "thumbA.jpg",
            "thumbB.jpg",
            "0123456789abcdef.jpg",
            "transferfedcba9876543210.jpg",
            "unfinished.part",
            "masterA.heic",
            "masterB.mov",
        ] {
            fs::write(dir.join(file), [1]).unwrap();
        }
        let v = restore(&dir).unwrap();
        assert_eq!(v["restored"], data);
        assert_eq!(v["cached"], json!(["thumbA"]));
        assert_eq!(v["files"], json!(["A.heic"]));
        assert!(!dir.join("masterB.mov").exists());
        assert!(!dir.join("thumbB.jpg").exists());
        assert!(dir.join("0123456789abcdef.jpg").exists());
        assert!(dir.join("transferfedcba9876543210.jpg").exists());
        assert!(!dir.join("unfinished.part").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
