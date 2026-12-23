"use strict";
let filesReady = false,
  directory = null;
const fileTransfers = new Map();
function resetDocuments() {
  filesReady = false;
  directory = null;
  tabs.slice(0, 3).forEach((b) => (b.disabled = false));
  tabs[4].querySelector("b").textContent = "";
  for (const entry of fileTransfers.values()) {
    if (!entry.done) {
      entry.status.textContent = "Interrupted";
      entry.done = true;
    }
  }
}
function fileTransfer(v) {
  let row = fileTransfers.get(v.transfer);
  if (!row) {
    const node = document.createElement("div");
    node.className = "docRow";
    node.innerHTML =
      svg(v.outgoing ? "upload" : "download") +
      '<strong></strong><progress max="100"></progress><span></span>';
    $("fileLog").hidden = false;
    $("fileLog").prepend(node);
    row = {
      node,
      title: node.querySelector("strong"),
      bar: node.querySelector("progress"),
      status: node.querySelector("span"),
    };
    fileTransfers.set(v.transfer, row);
    if (fileTransfers.size > 100) {
      const oldest = fileTransfers.keys().next().value;
      fileTransfers.get(oldest).node.remove();
      fileTransfers.delete(oldest);
    }
  }
  if (v.name) row.title.textContent = row.title.title = v.name;
  if (v.name && !v.result) row.done = row.bar.hidden = false;
  if (v.outgoing) row.status.textContent = "Awaiting approval";
  if (v.progress !== undefined && !row.done) {
    row.bar.value = v.progress;
    row.status.textContent =
      v.progress === 100 ? "Finishing…" : v.progress + "%";
  }
  if (v.result) {
    row.status.textContent = v.result;
    row.bar.hidden = row.done = true;
    for (const b of $("fileRows").children)
      if (b.dataset.handle === v.transfer) b.disabled = !online || idle;
    if (!row.title.textContent) row.title.textContent = "File transfer";
    if (tab !== 4 || v.result.includes("failed"))
      notice(v.result + " · " + row.title.textContent);
  }
}
function receiveFileEvent(v) {
  if (v.filesReady) {
    filesReady = true;
    tabs.slice(0, 3).forEach((b) => (b.disabled = v.only));
    if (v.only) {
      online = true;
      idle = false;
      $("pairing").close();
      switchTab(4);
    } else if (tab === 4) renderDocuments();
    return true;
  }
  if (v.directory) {
    directory = v.directory.name ? v.directory : null;
    $("fileSearch").value = "";
    $("fileRows").scrollTop = 0;
    tabs[4].querySelector("b").textContent =
      directory?.items.length.toLocaleString() || "";
    if (directory && tab !== 4) switchTab(4);
    else if (tab === 4) renderDocuments();
    return true;
  }
  if (v.transfer) {
    if (v.name || (v.result && !v.notice) || fileTransfers.has(v.transfer))
      fileTransfer(v);
    return !v.notice;
  }
  return false;
}
function fileSize(n) {
  if (n < 1024) return n + " B";
  const k = Math.min(4, Math.floor(Math.log2(n) / 10));
  return (n / 1024 ** k).toFixed(1) + " " + ["", "KB", "MB", "GB", "TB"][k];
}
function renderDocuments() {
  const active = online && filesReady && !idle;
  $("info").textContent = idle
    ? "Sync paused"
    : active
      ? "Local Wi-Fi"
      : "iPhone transfer";
  $("sendFiles").disabled = !active;
  $("filePair").hidden = online;
  $("upDir").hidden = !directory?.parent;
  $("dirName").textContent = directory?.name || "Shared folder";
  $("fileHint").textContent = active
    ? "Drop files here to send to iPhone · Received files go to Downloads / Luma"
    : "";
  $("reloadDir").disabled = !directory || !active;
  $("fileSearch").disabled = !directory;
  const q = $("fileSearch").value.trim().toLowerCase();
  const entries = (directory?.items || []).filter((x) =>
    x.name.toLowerCase().includes(q),
  );
  entries.sort(
    (a, b) =>
      Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name),
  );
  $("fileRows").replaceChildren();
  $("fileRows").hidden = !entries.length;
  $("fileEmpty").hidden = !!entries.length;
  if (!entries.length) {
    const [title, detail] = !online
      ? [
          "Connect your iPhone",
          "Choose Files in Luma on your iPhone and scan the Windows code.",
        ]
      : !filesReady
        ? ["Waiting for Files", "Use Luma 1.0.6 or later on your iPhone."]
        : !directory
          ? [
              "Share a folder",
              "On iPhone, open Files in Luma and tap Choose folder. You can also send individual files from either device.",
            ]
          : q
            ? ["No matches", "Try another filename."]
            : [
                "Empty folder",
                "Use the back arrow to return to the parent folder.",
              ];
    $("fileEmpty").querySelector("h2").textContent = title;
    $("fileEmpty").querySelector("p").textContent = detail;
  }
  let shown = 0;
  function more() {
    const fragment = document.createDocumentFragment();
    for (const x of entries.slice(shown, shown + 100)) {
      const b = document.createElement("button");
      b.className = "docRow";
      b.disabled = !active || fileTransfers.get(x.id)?.done === false;
      b.innerHTML =
        svg(x.folder ? "folder" : "file") +
        "<strong></strong><span></span>" +
        svg(x.folder ? "alt-arrow-right" : "download");
      b.querySelector("strong").textContent = x.name;
      b.title = (x.folder ? "Open " : "Download ") + x.name;
      b.querySelector("span").textContent = x.folder
        ? "Folder"
        : fileSize(x.size);
      b.onclick = () => {
        if (!x.folder) {
          fileTransfer({ transfer: x.id, name: x.name, progress: 0 });
          b.disabled = true;
        }
        send(x.folder ? "browse" : "getFile", [x.id]);
      };
      b.dataset.handle = x.id;
      fragment.append(b);
    }
    shown += 100;
    $("fileRows").append(fragment);
  }
  more();
  $("fileRows").onscroll = ({ target }) => {
    if (
      shown < entries.length &&
      target.scrollTop + target.clientHeight + 240 >= target.scrollHeight
    )
      more();
  };
}
function initDocuments() {
  $("filePair").onclick = () => $("pair").click();
  $("sendFiles").onclick = () => send("pickFiles");
  $("fileDownloads").onclick = $("downloads").onclick = () => send("downloads");
  $("fileSearch").oninput = renderDocuments;
  $("upDir").onclick = () => send("browse", ["up"]);
  $("reloadDir").onclick = () => send("browse", ["refresh"]);
}
