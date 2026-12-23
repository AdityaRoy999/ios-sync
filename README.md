# Luma

Transfer files in either direction and browse the photos and videos on an iPhone from a Windows PC over a private Wi-Fi network. Luma uses a Rust Windows app and an Expo companion with a Swift PhotoKit module. Open both apps for pairing and full transfers. Synced previews are available offline on the PC. No Apple ID, cloud relay or iCloud Photos sync is required by Luma.

## Install

1. Download the **Luma-Windows-x64** artifact from a successful [Windows build](https://github.com/AdityaRoy999/ios-sync/actions/workflows/windows.yml) and unzip it. Launch `luma.exe` on Windows x64 with Microsoft Edge WebView2. Windows may show a warning for this unsigned application. Allow network access on private networks only.
2. In SideStore, open **Sources**, tap **+** and paste the URL below. Add the source and install **Luma**. The source becomes available after the first successful iPhone release. You can also sideload the unsigned [IPA from Releases](https://github.com/AdityaRoy999/ios-sync/releases) with SideStore.
3. Join the same private Wi-Fi network. In Windows click **Pair iPhone**. In Luma on iPhone tap **Scan Windows code**. Allow Camera and Local Network. For photo sync, also allow Full Access to Photos. The PC can request any accessible original while paired. Keep the QR code private and only scan codes from your own computer.

```text
https://raw.githubusercontent.com/AdityaRoy999/ios-sync/main/source.json
```

## Sync performance

Windows 0.7.0 separates gallery previews and video reads from thumbnail generation. Local thumbnails are keyed by file path, length and modification time. At startup, Luma discards local thumbnails older than 30 days. Clear cache also removes them. Your original files are unchanged.

The updated iPhone companion prepares the next catalog page while the current one uploads. It processes up to six thumbnail requests and up to two selected Photos originals at a time. Keep Luma open and leave room for temporary originals on your iPhone.

## Send/Receive

Use Windows 0.6.0 and the latest SideStore build. Choose **Send/Receive** on both devices, click **Pair iPhone** on Windows and scan the code in Luma. This mode skips library indexing and folder sharing.

- On iPhone, add items from **Photos & videos** and **Files** to one selection. Remove anything you don't want, then tap **Send**. Failed items remain available to retry. Windows saves incoming items in Downloads → Luma.
- On Windows, drag individual files into **Send/Receive** or click **Choose items**. Review the list and click **Send**. Approve the batch on iPhone to save it under On My iPhone → Luma. Use the Photos tab instead to import into the Photos library.

Windows 0.6.1 adds **Transfers → Send/Receive** with separate **Sent** and **Received** lists. Incoming files bring Received forward in this view unless you are reviewing a selection. In that case, the Received count highlights and you can switch back to your selection with **Review**. The last 100 successful file transfers are recorded locally in `%LOCALAPPDATA%\Luma\transfers.json` with filenames, sizes, direction and timestamps. This history starts with transfers made after the update. It contains no file contents. Starting in Windows 0.6.2, the history also records the local source path of each sent file so Luma can reopen it. Older Sent entries lack this path. Received files are located by their saved name in Downloads → Luma. Click a media thumbnail or filename to use the gallery viewer, or click the folder icon to select the file in Explorer. Transferring a file does not require creating a second local copy for the viewer.

Keep both apps open. The iPhone photo picker supplies the current representation of selected media. For a Live Photo with its paired movie, use the full Photos library export.

## Transfer files over Wi-Fi

Use Windows 0.5.0 and iPhone 1.0.6 or later. Keep both apps open during transfers. Select **Files** on the iPhone before scanning to pair without Photos access. If you paired in Photos mode, you can switch to Files after indexing.

- **iPhone to Windows** — Tap **Send files** to pick documents. On Windows, **Downloads** opens the received files in `%USERPROFILE%\Downloads\Luma`.
- **Windows to iPhone** — Open **Files** in Windows and drop individual files or choose **Send files**. Approve the batch on iPhone. Find it in **Files → Browse → On My iPhone → Luma**.
- **Browse a folder** — Tap **Choose folder** on iPhone to give the paired PC read access to that folder and its contents. Open subfolders or click files to download them. Tap **Stop sharing** or disconnect to end access.

Files travel over the paired HTTPS connection without conversion. If the destination already has that filename, Luma adds a number to the new copy. Review incoming filenames before accepting and open only files you trust.

## Browse and transfer

Use the sidebar button or **Ctrl+B** to hide and restore navigation. Luma remembers this setting on the PC. Use the magnifiers to change thumbnail size and **Newest first** to reverse the order. Click the question mark on the disconnected screen for pairing instructions.

- **Browse** — the iPhone sends an index in capture order. Windows requests visible rows first and fills the remaining thumbnails in the background. The toolbar shows the capture date of the top row and sync progress. Use All albums to select a PhotoKit album. Drag the right timeline to jump by date. Use the calendar near the sort button to choose a day or an inclusive date range. Click the month heading to switch years. Library dates use capture time in your PC time zone. Saved dates use file modification time.

- **View** — Luma for iPhone 1.0.5 and Windows 0.4.0 request the original primary resource when you open an item. The viewer labels thumbnails and older previews separately. The first open needs a connection and enough space for the entire file, including large videos. Click the empty margins to return. Windows decodes HEIC with installed codecs into a full-resolution sRGB display image. Use Open in Windows for formats the embedded player cannot display. The video controls include speed, volume, full screen, seeking and 10-second jumps. Use Refresh after changing the library.
- **Save originals** — use the circular checkmarks, Ctrl-click, Shift-click or Select all. Click Save originals or drag to Saved. The destination is `%USERPROFILE%\Pictures\Luma`. Duplicate names receive numbered suffixes. A Live Photo can produce a still and a separate video. The original camera resource may look different from the current Photos edit.
- **From iPhone** — tap Select & send in the paired companion. This uses the native Photos picker and reads selected resources from PhotoKit.
- **From Windows** — drop media files from Explorer into Luma. Approve on iPhone to add them to Photos. Use standard Photos-compatible formats such as JPEG, HEIC, PNG, MOV or MP4. Dropping a still and a video separately does not reconstruct a Live Photo.
- **Export** — in Saved, drag files to Explorer or select Export to choose a folder. Windows copies the received files without re-encoding. FFmpeg at `C:\ffmpeg\ffmpeg.exe` enables additional Saved thumbnails and previews including supported HEIC and video formats. Windows codecs determine local playback. Use Open in Windows for other viewers.

## Limits and privacy

The gallery covers PhotoKit-accessible photos and videos, including bursts. Hidden, restricted, recently deleted and cloud-only originals may be inaccessible. Album names and membership reflect the PhotoKit collections available to the app at refresh time. Folders are flattened. Luma does not sync edit history or delete originals. Transfers need enough temporary storage on both devices. iOS grants limited background time and can suspend transfers. Force-quitting stops them. Reopen Luma or pair again to resume missing thumbnails. The QR code expires after about three minutes before pairing. A paired session expires after about 15 minutes without requests. A VPN or guest network can block local access.

The QR code contains a random session path and a SHA-256 fingerprint for a temporary TLS certificate. The iPhone checks the certificate before it sends library data. Windows keeps the latest catalog, albums, thumbnails, requested previews and opened original files under `%LOCALAPPDATA%\Luma\Gallery` in your Windows account. This cache is not separately encrypted. Original files opened in the viewer persist offline and can take substantial space. Legacy video previews expire at the next start. Disconnect and use **Clear cache** to remove offline data without touching Saved originals. Uncached originals, Live Photo sidecars and bulk saves from the phone require a connection. No telemetry or project backend is needed for media transfer.

## Build

- On Windows with Rust stable MSVC and the Windows SDK, run `cargo test --release --locked` and `cargo build --release --locked` inside `windows`.
- In `phone`, use Node 24 and `npm ci`, then `npm run typecheck`. A custom iOS build is required because Expo Go does not contain LumaBridge. On a Mac run `npx expo run:ios --device` with a suitable signing team.
- The macOS workflow builds an unsigned arm64 Release app, packages the IPA, then publishes a GitHub release and updates `source.json` on main. Version, bundle identifier, privacy permissions and minimum OS come from the built app. The last 20 versions are retained in the feed. Only phone, workflow and generator changes trigger a new iOS version. A manual Actions run also produces a version.

## Windows design credits

- [Solar icons by 480 Design](https://www.figma.com/community/file/1166831539721848736) via Iconify, adapted into SVG symbols under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Inter](https://github.com/rsms/inter) under the [SIL Open Font License](windows/src/assets/Inter-LICENSE.txt).
- [Lake landscape](https://images.unsplash.com/photo-1470770841072-f978cf4d019e) under the [Unsplash License](https://unsplash.com/license). The disconnected view uses this bundled image offline.
- Sidebar and dialog transitions use the D3 Motion Pro spring solver.

