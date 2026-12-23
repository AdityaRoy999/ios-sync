use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Read, Seek, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, RwLock},
};
use wry::http::{Request, Response};
pub type Index = Arc<RwLock<HashMap<String, PathBuf>>>;
#[derive(Serialize)]
pub struct Item {
    id: String,
    name: String,
    video: bool,
    size: u64,
    time: u64,
}
pub fn kind(p: &Path) -> Option<bool> {
    match p.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mov" | "mp4" | "m4v" | "avi" | "mkv" | "3gp" | "webm" | "m4a" => Some(true),
        "jpg" | "jpeg" | "heic" | "heif" | "png" | "gif" | "webp" | "tif" | "tiff" | "avif"
        | "dng" | "bmp" | "jxl" | "cr2" | "nef" | "arw" => Some(false),
        _ => None,
    }
}
pub fn scan(root: &Path, index: &Index) -> (Vec<Item>, usize) {
    let mut paths = HashMap::new();
    let mut list = vec![];
    let mut skipped = 0;
    for e in walkdir::WalkDir::new(root).follow_links(false) {
        let Ok(e) = e else {
            skipped += 1;
            continue;
        };
        let p = e.path();
        let Some(video) = kind(p) else { continue };
        if !e.file_type().is_file() {
            continue;
        }
        let Ok(m) = e.metadata() else {
            skipped += 1;
            continue;
        };
        let mut h = DefaultHasher::new();
        p.hash(&mut h);
        m.len().hash(&mut h);
        m.modified().ok().hash(&mut h);
        let id = format!("{:016x}", h.finish());
        paths.insert(id.clone(), p.to_owned());
        let time = m
            .modified()
            .ok()
            .and_then(|d| d.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs());
        list.push(Item {
            id,
            name: e.file_name().to_string_lossy().into_owned(),
            video,
            time,
            size: m.len(),
        });
    }
    list.sort_unstable_by(|a, b| b.time.cmp(&a.time).then(a.name.cmp(&b.name)));
    *index.write().unwrap() = paths;
    (list, skipped)
}
// Stage on the destination volume so incomplete files never appear in the gallery.
pub fn save(dir: &Path, name: &str, source: &mut dyn Read, len: u64) -> io::Result<PathBuf> {
    if len == 0 || kind(Path::new(name)).is_none() {
        return Err(io::Error::other("Invalid media"));
    }
    save_checked(dir, name, source, len, false)
}

pub fn downloads() -> PathBuf {
    PathBuf::from(std::env::var_os("USERPROFILE").unwrap())
        .join("Downloads")
        .join("Luma")
}
pub fn document(dir: &Path, name: &str, source: &mut dyn Read, len: u64) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    save_checked(dir, name, source, len, true)
}
pub fn validate(name: &str) -> io::Result<()> {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.ends_with([' ', '.'])
        || matches!(
            base.as_str(),
            "NUL" | "AUX" | "PRN" | "CON" | "CONIN$" | "CONOUT$"
        )
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.chars().count() == 4
            && base.ends_with(|c: char| c.is_numeric()))
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
        || name.starts_with('.')
        || name.encode_utf16().count() > 220
    {
        return Err(io::Error::other("Invalid name or size"));
    }
    Ok(())
}
fn save_checked(
    dir: &Path,
    name: &str,
    source: &mut dyn Read,
    len: u64,
    document: bool,
) -> io::Result<PathBuf> {
    validate(name)?;
    let mut seed = [0; 12];
    getrandom::fill(&mut seed).unwrap();
    let tmp = dir.join(format!(".{:x?}.partial", seed));
    let mut out = File::create_new(&tmp)?;
    let result = (|| {
        let mut buffered = io::BufWriter::with_capacity(256 * 1024, &mut out);
        let written = io::copy(&mut source.take(len), &mut buffered)?;
        buffered.flush()?;
        drop(buffered);
        if written != len {
            return Err(io::Error::other("Incomplete file"));
        }
        out.flush()?;
        out.sync_all()?;
        drop(out);
        publish(dir, name, &tmp, document)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
pub fn publish(dir: &Path, name: &str, tmp: &Path, document: bool) -> io::Result<PathBuf> {
    validate(name)?;
    if !document && kind(Path::new(name)).is_none() {
        return Err(io::Error::other("Unsupported media"));
    }
    let (stem, suffix) = name.rfind('.').map_or((name, ""), |i| name.split_at(i));
    if document {
        let mut zone = tmp.as_os_str().to_os_string();
        zone.push(":Zone.Identifier");
        fs::write(PathBuf::from(zone), b"[ZoneTransfer]\r\nZoneId=3\r\n")?;
    }
    for n in 0..100000 {
        let dest = dir.join(if n == 0 {
            name.to_owned()
        } else {
            format!("{stem} ({n}){suffix}")
        });
        // Windows rename can replace a file. Use MoveFileW for no-clobber publication.
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileW(from: *const u16, to: *const u16) -> i32;
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        if unsafe { MoveFileW(wide(&tmp).as_ptr(), wide(&dest).as_ptr()) } != 0 {
            return Ok(dest);
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::AlreadyExists {
            return Err(err);
        }
    }
    Err(io::Error::other("Too many duplicates"))
}
pub fn copy(p: &Path, dir: &Path) -> io::Result<()> {
    let mut f = File::open(p)?;
    let meta = f.metadata()?;
    let target = save(
        dir,
        &p.file_name().unwrap().to_string_lossy(),
        &mut f,
        meta.len(),
    )?;
    if let Ok(t) = meta.modified() {
        let _ = File::options()
            .write(true)
            .open(target)
            .and_then(|o| o.set_modified(t));
    }
    Ok(())
}
pub fn master_path(dir: &Path, key: &str) -> Option<PathBuf> {
    let (id, ext) = key.split_once('.')?;
    if id.is_empty()
        || id.len() > 80
        || !id
            .bytes()
            .chain(ext.bytes())
            .all(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    let path = dir.join(format!("master{key}"));
    kind(&path)?;
    Some(path)
}

// Decode HEIF and RAW at native dimensions using the installed Windows codecs.
// Only the display surface is converted. The original resource stays untouched.
fn decode_image(path: &Path, thumbnail: bool) -> windows::core::Result<Vec<u8>> {
    use windows::{
        Graphics::Imaging::*,
        Storage::{FileAccessMode, StorageFile, Streams::*},
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    };
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    struct Runtime;
    impl Drop for Runtime {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    let _runtime = Runtime;
    let file = StorageFile::GetFileFromPathAsync(&windows::core::HSTRING::from(path.as_os_str()))?
        .join()?;
    let input = file.OpenAsync(FileAccessMode::Read)?.join()?;
    let decoder = BitmapDecoder::CreateAsync(&input)?.join()?;
    let transform = BitmapTransform::new()?;
    if thumbnail {
        let (w, h) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
        let edge = w.max(h) as u64;
        if edge > 420 {
            transform.SetScaledWidth(((w as u64 * 420 / edge) as u32).max(1))?;
            transform.SetScaledHeight(((h as u64 * 420 / edge) as u32).max(1))?;
        }
    }
    let pixels = decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            if thumbnail {
                BitmapAlphaMode::Ignore
            } else {
                BitmapAlphaMode::Straight
            },
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::ColorManageToSRgb,
        )?
        .join()?;
    let stream = InMemoryRandomAccessStream::new()?;
    let encoder = BitmapEncoder::CreateAsync(
        if thumbnail {
            BitmapEncoder::JpegEncoderId()?
        } else {
            BitmapEncoder::PngEncoderId()?
        },
        &stream,
    )?
    .join()?;
    encoder.SetSoftwareBitmap(&pixels)?;
    encoder.FlushAsync()?.join()?;
    let len = stream.Size()? as u32;
    let buffer = stream
        .GetInputStreamAt(0)?
        .ReadAsync(&Buffer::Create(len)?, len, InputStreamOptions::None)?
        .join()?;
    let mut bytes = vec![0; len as usize];
    DataReader::FromBuffer(&buffer)?.ReadBytes(&mut bytes)?;
    Ok(bytes)
}

fn cache_tile(file: &Path, bytes: &[u8]) {
    let tmp = file.with_extension(format!("{}.part", crate::link::random()));
    if fs::write(&tmp, bytes)
        .and_then(|_| fs::rename(&tmp, file))
        .is_err()
    {
        let _ = fs::remove_file(tmp);
    }
}

pub fn media(req: &Request<Vec<u8>>, idx: &Index, cache: &Path) -> io::Result<Response<Vec<u8>>> {
    let fail = || io::Error::other("Preview unavailable");
    let (mode, id) = req
        .uri()
        .path()
        .trim_start_matches('/')
        .split_once('/')
        .ok_or_else(fail)?;
    let p = if mode == "master" {
        master_path(cache, id).ok_or_else(fail)?
    } else if mode == "clip" && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        cache.join(format!("clip{id}.mp4"))
    } else {
        idx.read().unwrap().get(id).cloned().ok_or_else(fail)?
    };
    if id.starts_with("transfer") && (kind(&p).is_none() || !p.symlink_metadata()?.is_file()) {
        return Err(fail());
    }
    let mut res = Response::builder().header("Cache-Control", "private, max-age=3600");
    if matches!(mode, "play" | "clip" | "master") && kind(&p) == Some(true) {
        let mut f = File::open(&p)?;
        let len = f.metadata()?.len();
        let range = req
            .headers()
            .get("range")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.strip_prefix("bytes="))
            .and_then(|v| v.split_once('-'));
        let (start, end) = range.unwrap_or(("0", ""));
        let start = start.parse::<u64>().unwrap_or_default();
        let end = end
            .parse::<u64>()
            .unwrap_or(len.saturating_sub(1))
            .min(len.saturating_sub(1))
            .min(start.saturating_add(4194303));
        if start > end || len == 0 {
            return Err(fail());
        }
        f.seek(std::io::SeekFrom::Start(start))?;
        let mut buf = vec![0; (end - start + 1) as usize];
        f.read_exact(&mut buf)?;
        if range.is_some() || end + 1 < len {
            res = res
                .status(206)
                .header("Content-Range", format!("bytes {start}-{end}/{len}"));
        }
        return Ok(res
            .header("Accept-Ranges", "bytes")
            .header("Content-Length", buf.len())
            .header("Content-Type", "video/mp4")
            .body(buf)
            .unwrap());
    }
    let executable = Path::new(r"C:\ffmpeg\ffmpeg.exe");
    let small = mode == "thumb";
    let file = cache.join(format!("{id}.jpg"));
    if small {
        if let Ok(bytes) = fs::read(&file) {
            if bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9]) {
                return Ok(res
                    .header("Content-Type", "image/jpeg")
                    .body(bytes)
                    .unwrap());
            }
        }
        if !executable.is_file()
            && kind(&p) == Some(false)
            && let Ok(bytes) = decode_image(&p, true)
        {
            cache_tile(&file, &bytes);
            return Ok(res
                .header("Content-Type", "image/jpeg")
                .body(bytes)
                .unwrap());
        }
    }
    let buf = {
        if (!small || !executable.is_file()) && kind(&p) == Some(false) {
            let mime = match p
                .extension()
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str()
            {
                "jpg" | "jpeg" => "image/jpeg",
                "png" => "image/png",
                "gif" => "image/gif",
                "webp" => "image/webp",
                "avif" => "image/avif",
                "bmp" => "image/bmp",
                _ => {
                    if let Ok(bytes) = decode_image(&p, false) {
                        return Ok(res.header("Content-Type", "image/png").body(bytes).unwrap());
                    }
                    return Err(fail());
                }
            };
            return Ok(res.header("Content-Type", mime).body(fs::read(p)?).unwrap());
        }
        let size = "420";
        let output=Command::new(executable).creation_flags(0x08000000)
 .args(["-nostdin","-v","error","-threads","2","-protocol_whitelist","file,pipe","-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2,image2,jpeg_pipe,png_pipe,webp_pipe,tiff_pipe,bmp_pipe,gif,avi,matroska,webm,heif,avif","-i"]).arg(&p)
 .args(["-frames:v","1","-vf",&format!("scale=w='min({size},iw)':h='min({size},ih)':force_original_aspect_ratio=decrease"),"-q:v","2","-f","image2pipe","-vcodec","mjpeg","pipe:1"]).output()?;
        let bytes = if output.stdout.is_empty() {
            if !small || kind(&p) != Some(false) {
                return Err(fail());
            }
            decode_image(&p, true).map_err(|_| fail())?
        } else {
            output.stdout
        };
        if small {
            cache_tile(&file, &bytes);
        }
        bytes
    };
    Ok(res.header("Content-Type", "image/jpeg").body(buf).unwrap())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_thumbnail_roundtrip() {
        let dir = std::env::temp_dir().join(crate::link::random());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("sample.jpg");
        let original = include_bytes!("assets/lake.jpg");
        fs::write(&path, original).unwrap();
        let start = std::time::Instant::now();
        let jpeg = decode_image(&path, true).unwrap();
        eprintln!("native JPEG thumbnail {:?}", start.elapsed());
        assert!(jpeg.starts_with(&[0xff, 0xd8]) && jpeg.ends_with(&[0xff, 0xd9]));
        assert!(jpeg.len() < original.len());
        let id = "123456789abcdef0";
        cache_tile(&dir.join(format!("{id}.jpg")), &jpeg);
        let index = Index::default();
        index.write().unwrap().insert(id.to_string(), path.clone());
        let req = Request::builder()
            .uri(format!("/thumb/{id}"))
            .body(Vec::new())
            .unwrap();
        assert_eq!(media(&req, &index, &dir).unwrap().body(), &jpeg);
        assert_eq!(fs::read(path).unwrap(), original);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn master_bytes_and_paths() {
        let d = std::env::temp_dir().join(crate::link::random());
        fs::create_dir(&d).unwrap();
        let bytes = b"exact image bytes";
        fs::write(master_path(&d, "abc.jpg").unwrap(), bytes).unwrap();
        let req = Request::builder()
            .uri("/master/abc.jpg")
            .body(vec![])
            .unwrap();
        assert_eq!(media(&req, &Index::default(), &d).unwrap().body(), bytes);
        assert!(master_path(&d, "../abc.jpg").is_none());
        assert!(master_path(&d, "abc.exe").is_none());
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn movie_seeking() {
        let dir = std::env::temp_dir().join(crate::link::random());
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("clipabc.mp4"), b"abcdefghijklmnop").unwrap();
        let req = Request::builder()
            .uri("/clip/abc")
            .header("Range", "bytes=4-8")
            .body(vec![])
            .unwrap();
        let response = media(&req, &Index::default(), &dir).unwrap();
        assert_eq!(response.status(), 206);
        assert_eq!(response.headers()["content-range"], "bytes 4-8/16");
        assert_eq!(response.body(), b"efghi");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn document_roundtrip() {
        let d = std::env::temp_dir().join(crate::link::random());
        for name in ["../x", "NUL.txt", "com1", "alt:stream", "test.", "bad\\x"] {
            assert!(document(&d, name, &mut &b"a"[..], 1).is_err());
        }
        let bytes = b"unmodified\x00data";
        for name in ["README", "README (1)"] {
            let path = document(&d, "README", &mut &bytes[..], bytes.len() as u64).unwrap();
            assert_eq!(path, d.join(name));
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        assert!(document(&d, "empty.txt", &mut &b""[..], 0).is_ok());
        assert!(document(&d, "incomplete.bin", &mut &b"a"[..], 2).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 3);
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn exact_export() {
        let d = std::env::temp_dir().join(format!("luma-test-{}", std::process::id()));
        fs::create_dir(&d).unwrap();
        let data = b"\0metadata\xffpixels";
        let p = save(&d, "IMG_04.HEIC", &mut &data[..], data.len() as u64).unwrap();
        copy(&p, &d).unwrap();
        assert_eq!(fs::read(d.join("IMG_04 (1).HEIC")).unwrap(), data);
        assert!(save(&d, "broken.mov", &mut &data[..], 900).is_err());
        assert!(save(&d, "../x.jpg", &mut &data[..], 1).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 2);
        fs::remove_dir_all(d).unwrap();
    }
}
