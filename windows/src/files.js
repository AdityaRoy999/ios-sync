"use strict";
let filesReady = false,
  directory = null;
let batch = [];
function renderBatch() {
  const active = online && filesReady && !idle;
  const review = active && batch.length > 0;
  $("quickEmpty").hidden = review;
  $("review").hidden = !review;
  $("quickEmpty").querySelector("h2").textContent = active
    ? "Ready to receive"
    : "Connect your iPhone";
  $("quickEmpty").querySelector("p").textContent = active
    ? "Drop photos, videos or files here. Review your selection before sending."
    : "Choose Send/Receive in Luma on your iPhone and scan the Windows code.";
  const start = $("quickStart");
  start.disabled = online && !active;
  start.innerHTML = active
    ? svg("add-circle") + "Choose items"
    : svg("qr-code") + (online ? "Waiting for iPhone" : "Pair iPhone");
  $("quickHint").textContent = active
    ? "Received items go to Downloads / Luma"
    : "";
  $("batchCount").textContent = batch.length + " selected";
  $("sendBatch").disabled = !review;
  tabs[5].querySelector("b").textContent = batch.length || "";
}
function updateBatch(items) {
  const previous = new Set(batch.map((x) => x.id));
  batch = items;
  const rows = batch.map(({ name, id }) => {
    const row = document.createElement("div");
    row.className = "docRow";
    const icon = /\.(mov|mp4|m4v|webm)$/i.test(name)
      ? "clapperboard-play"
      : /\.(jpg|jpeg|png|heic|webp|gif)$/i.test(name)
        ? "gallery"
        : "file";
    row.innerHTML =
      svg(icon) +
      "<strong></strong><button class='circle'>" +
      svg("close-circle") +
      "</button>";
    row.querySelector("strong").textContent = name;
    const remove = row.querySelector("button");
    remove.setAttribute("aria-label", "Remove " + name);
    remove.onclick = () => send("removeItem", [id]);
    if (!previous.has(id) && !reduced.matches && batch.length <= 60)
      row.classList.add("arrive");
    return row;
  });
  $("batchList").replaceChildren(...rows);
  renderBatch();
  if (tab === 5 && Boolean(previous.size) !== Boolean(batch.length)) {
    const target = batch.length ? $("review") : $("quickEmpty");
    if (!target.hidden)
      sheetMotion(
        target,
        (p) => "translateY(" + (1 - p) * 6 + "px)",
        235,
        0.25,
      );
  }
}
const fileTransfers = new Map();
function resetDocuments() {
  filesReady = false;
  updateBatch([]);
  directory = null;
  tabs.slice(0, 3).forEach((b) => (b.disabled = false));
  tabs[4].querySelector("b").textContent = "";
  for (const entry of fileTransfers.values()) {
    if (!entry.done) {
      entry.status.textContent = "Interrupted";
      entry.node.classList.remove("moving");
      entry.bar.hidden = entry.done = true;
    }
  }
}
function fileTransfer(v) {
  let row = fileTransfers.get(v.transfer);
  if (!row) {
    const node = document.createElement("div");
    node.className = "docRow arrive";
    node.classList.toggle("outgoing", !!v.outgoing);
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
  }
  if (v.name) row.title.textContent = row.title.title = v.name;
  if (v.name && !v.result) {
    row.done = row.bar.hidden = false;
    row.node.classList.remove("complete");
    row.bar.setAttribute("aria-label", v.name);
  }
  if (v.outgoing) row.status.textContent = "Awaiting approval";
  if (v.progress !== undefined && !row.done) {
    if (!row.node.classList.contains("moving")) {
      row.node.classList.add("moving");
      $("fileLog").prepend(row.node);
    }
    row.bar.value = v.progress;
    row.status.textContent =
      v.progress === 100 ? "Finishing…" : v.progress + "%";
  }
  if (v.result) {
    row.node.classList.remove("moving");
    row.node.classList.toggle("complete", v.result.startsWith("Saved"));
    row.status.textContent = v.result;
    row.bar.hidden = row.done = true;
    for (const b of $("fileRows").children)
      if (b.dataset.handle === v.transfer) b.disabled = !online || idle;
    if (!row.title.textContent) row.title.textContent = "File transfer";
    // Keep active transfers visible even when the batch exceeds the history limit.
    if (fileTransfers.size > 100) {
      for (const [id, old] of fileTransfers) {
        if (!old.done) continue;
        old.node.remove();
        fileTransfers.delete(id);
        if (fileTransfers.size <= 100) break;
      }
    }
    if (tab < 4 || v.result.includes("failed"))
      notice(v.result + " · " + row.title.textContent);
  }
}
function receiveFileEvent(v) {
  if (v.outbox) {
    updateBatch(v.outbox);
    return true;
  }
  if (v.filesReady) {
    filesReady = true;
    tabs.slice(0, 3).forEach((b) => (b.disabled = v.only));
    if (v.only) {
      online = true;
      idle = false;
      $("pairing").close();
      switchTab(v.quick || tab === 5 ? 5 : 4);
    } else if (tab >= 4) renderDocuments();
    return true;
  }
  if (v.directory) {
    directory = v.directory.name ? v.directory : null;
    $("fileSearch").value = "";
    $("fileRows").scrollTop = 0;
    tabs[4].querySelector("b").textContent =
      directory?.items.length.toLocaleString() || "";
    if (directory && tab !== 4) switchTab(4);
    else if (tab >= 4) renderDocuments();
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
  $("documents").classList.toggle("directMode", tab === 5);
  $("direct").hidden = tab !== 5;
  if (tab === 5) {
    $("info").textContent = idle
      ? "Paused"
      : online && filesReady
        ? "Connected to iPhone"
        : "Local Wi-Fi";
    renderBatch();
    return;
  }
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
  $("quickStart").onclick = () =>
    online ? send("stageFiles") : $("pair").click();
  $("addMore").onclick = () => send("stageFiles");
  $("sendBatch").onclick = () => {
    $("sendBatch").disabled = true;
    send(
      "sendBatch",
      batch.map((item) => item.id),
    );
  };
  $("filePair").onclick = () => $("pair").click();
  $("sendFiles").onclick = () => send("pickFiles");
  $("fileDownloads").onclick = $("downloads").onclick = () => send("downloads");
  $("fileSearch").oninput = renderDocuments;
  $("upDir").onclick = () => send("browse", ["up"]);
  $("reloadDir").onclick = () => send("browse", ["refresh"]);
}
