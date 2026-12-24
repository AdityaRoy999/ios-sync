# Luma Tools

Open **Tools** in the Windows sidebar or in the top bar on iPhone. Use a private Wi-Fi network. Choose **Pair iPhone** on Windows, then scan the code in Luma. The nearby list advertises the temporary PC service name while pairing is available. It never supplies the QR secret. Scan again after disconnecting.

## Sync all with one code

Choose **Sync all with one code** on the iPhone and scan the normal Windows pairing code. Verify the PC address before confirming. This shares the Photos catalog and albums, enables transfers and opens On My iPhone → Luma for browsing. Use **Files → Stop sharing** to revoke folder access. Other folders require the Files picker. Full Photos access is required. Originals download on demand or via **Back up Photos**.

Each universal pairing also exports a snapshot of accessible contacts and event titles and times within a year either side of today to Downloads / Luma. Denied exports are listed separately. Use a regular scan to skip these exports. No live capture, remote control or vault access starts when pairing.

## Switching apps

- **Tools → Capture → Broadcast screen** opens the system picker. Tap the broadcast button within one minute, choose **Start Broadcast**, then switch apps. View it in Windows **Tools → Live**. Stop from the iOS status indicator or Control Center. Notifications can be visible. Audio is off. This streams live without saving a recording. Keep the broadcast extension and shared app group when installing. Protected video may be blank.
- **Tools → Continuity → Clipboard shortcuts** enables unlocked transfers for 15 minutes. Universal pairing also enables them. Disconnect to revoke. Create a shortcut with **Get Clipboard → Send text to Luma** and use **Copy received** on Windows. For the other direction, choose **Share clipboard** on Windows, then run **Receive text from Luma → Copy to Clipboard**. Use the matching image actions for pictures. Each PC share is retrieved once. You can run these shortcuts from other apps. Luma does not watch the background clipboard.
- iOS can suspend the main app. Open it again to resume normal gallery and file requests. Force-quitting or locking can interrupt sharing.

## Transfers

- Send/Receive retains the regular Sent and Received lists. Open **Tools → Transfers** on Windows for large-file activity, approximate throughput and remaining time. Pause applies to the whole session after the current block. Resume in the same panel.
- Documents and originals of at least 16 MiB use 8 MiB blocks with an updated peer. Interrupted requests retry the current block up to four times during a live session. After a disconnect or app restart, reselect the files. Keep Luma open. Progress reflects bytes processed by Windows, with a separate confirmation from the receiver.
- In **Tools → Storage**, compare local Luma folders by exact file contents. Scan results are read-only.

## Continuity

- **Send clipboard** sends text, a link or a PNG image to the PC. Choose **Copy received** in Windows. In the other direction, use **Share clipboard** on Windows and **Receive clipboard** on iPhone. Clipboard access is manual. Clear the pairing to discard pending clipboard data.
- **Continue on PC** sends a web or Maps link. Copy it on Windows and paste it into your browser. Links never open automatically.
- For **Remote & presenter**, choose **Allow** in Windows Tools. Slide to move, tap to click, use Back and Next for slides, or type into the focused Windows app. Access expires after ten minutes or when you revoke it or close Tools.

## Capture

- **Scan to PDF** and **Take photo** send new scans and JPEG captures to Downloads / Luma. To preserve an existing camera original, send it through Photos.
- On Windows choose **Tools → Live**. Start a stream on iPhone. Mirror Luma shares the current Luma screen only. Use **Stop streaming** to end the stream. Keep Luma in the foreground.
- For calls, capture the full-screen feed in OBS Studio and start its [Virtual Camera](https://obsproject.com/kb/virtual-camera-guide). For microphone playback choose **Listen to microphone**. Use headphones. Routing it into a conferencing app requires a separate audio loopback device. Choose Audio output or the Windows volume mixer. Luma installs no drivers.

## Backups and privacy

- Pair in Photos mode for **Back up Photos**. Files mode can back up specifically selected documents. Backups are manually initiated and incremental. Keep independent backups. The PC checks saved paths and lengths, so same-size modifications on disk may go undetected. Clearing the local index may cause subsequent backups to save duplicates.
- Export authorized contacts as VCF and a one-year window in each direction of calendar titles and times as ICS. These plain files stay in Downloads / Luma. Choose **People & dates → Load latest** to browse or refresh. This is a read-only snapshot and never edits your phone.
- **Protect a copy** encrypts a local copy of a file up to 32 MiB. The original remains in place. Unlock & export writes a decrypted copy to the location you choose. The vault key uses the device keychain and current biometric enrollment. Keep originals elsewhere. Removing Luma, removing the passcode or changing biometric enrollment may permanently prevent recovery.

