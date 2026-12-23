"use strict";
let filesReady = false,
  directory = null;
let batch = [];
let sentView = false,
  reviewing = false,
  unseen = 0;
const transferTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
function direction(sent) {
  sentView = sent;
  reviewing = false;
  renderBatch();
  $("fileLog").scrollTop = 0;
  sheetMotion(
    $("fileLog").hidden ? $("quickEmpty") : $("fileLog"),
    (p) => "translateY(" + (1 - p) * 5 + "px)",
    190,
    0.5,
  );
}
function renderBatch() {
  const direct = tab === 5;
  const active = online && filesReady && !idle;
  const review = direct && active && reviewing && batch.length > 0;
  const counts = [0, 0];
  let visible = 0;
  for (const entry of fileTransfers.values()) {
    counts[Number(entry.outgoing)]++;
    entry.node.hidden = direct ? entry.outgoing !== sentView : entry.restored;
    if (!entry.node.hidden) visible++;
  }
  if (direct && !review && !sentView) unseen = 0;
  $("historyBar").hidden = !direct;
  $("fileLog").hidden = review || !visible;
  $("direct").hidden = !direct || (!review && visible > 0);
  $("directions").classList.toggle("sent", sentView);
  for (const [i, id] of ["received", "sent"].entries()) {
    const button = $(id);
    button.setAttribute(
      "aria-pressed",
      String(Boolean(i) === sentView && !review),
    );
    button.querySelector("b").textContent = counts[i] || "";
  }
  $("received").classList.toggle("unread", unseen > 0);
  $("directions").classList.toggle("reviewing", review);
  $("quickEmpty").hidden = review;
  $("review").hidden = !review;
  const empty = $("quickEmpty");
  empty.querySelector(".exchange").innerHTML = svg(
    sentView ? "upload" : "download",
  );
  empty.querySelector("h2").textContent = !online
    ? "Connect your iPhone"
    : sentView
      ? "Nothing sent yet"
      : "Ready to receive";
  empty.querySelector("p").textContent = !online
    ? "Choose Send/Receive on your iPhone and scan the pairing code."
    : sentView
      ? "Choose items or drop them here to review before sending."
      : "Send from your iPhone to see items here. Windows saves them in Downloads / Luma.";
  const start = $("quickStart");
  start.disabled = online && !active;
  start.hidden = review;
  start.innerHTML = !active
    ? svg("qr-code") + (online ? "Waiting for iPhone" : "Pair iPhone")
    : batch.length
      ? svg("upload") + "Review (" + batch.length + ")"
      : svg("add-circle") + "Choose items";
  $("batchCount").textContent = batch.length + " selected";
  $("sendBatch").disabled = !review;
  tabs[5].querySelector("b").textContent = unseen || batch.length || "";
  tabs[5].classList.toggle("unread", unseen > 0);
}
function saveHistory() {
  const records = Array.from(fileTransfers.values())
    .filter((row) => row.success)
    .sort((a, b) => b.at - a.at)
    .slice(0, 100)
    .map(({ title, at, outgoing, bytes, localKey }) => ({
      localKey,
      name: title.textContent,
      at,
      outgoing,
      bytes,
    }));
  window.ipc.postMessage(JSON.stringify({ op: "saveTransfers", records }));
}
function updateBatch(items) {
  const previous = new Set(batch.map((x) => x.id));
  batch = items;
  reviewing = items.length > 0;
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
    const target = batch.length ? $("review") : $("fileLog");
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
function viewTransfer(row) {
  const byNode = new Map();
  for (const entry of fileTransfers.values()) {
    if (entry.media && entry.outgoing === row.outgoing)
      byNode.set(entry.node, entry.media);
  }
  const slides = Array.from($("fileLog").children, (node) =>
    byNode.get(node),
  ).filter(Boolean);
  const i = slides.indexOf(row.media);
  if (i < 0) return;
  transferSlides = slides;
  show(i);
}
function decorateTransfer(row, v) {
  row.localKey = v.localKey;
  const name = row.title.textContent;
  if (!v.available || !v.localKey) {
    row.status.textContent =
      row.outgoing && !v.localKey ? "Source unknown" : "File unavailable";
    return;
  }
  const reveal = document.createElement("button");
  reveal.className = "circle revealTransfer";
  reveal.title = "Show in folder";
  reveal.setAttribute("aria-label", "Show " + name + " in folder");
  reveal.innerHTML = svg("folder-open");
  reveal.onclick = () => send("revealTransfer", [row.localKey]);
  row.node.append(reveal);
  if (typeof v.video !== "boolean") return;
  row.media = { name, id: v.localKey, video: v.video, time: row.at / 1000 };
  const preview = document.createElement("button");
  preview.className = "transferPreview";
  preview.setAttribute("aria-label", "View " + name);
  preview.title = name;
  const tile = document.createElement("span");
  tile.className = "transferThumb";
  tile.innerHTML = svg(v.video ? "clapperboard-play" : "gallery");
  const image = new Image();
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.onerror = () => image.remove();
  image.src = src + "thumb/" + row.localKey;
  tile.append(image);
  if (v.video) tile.insertAdjacentHTML("beforeend", svg("play-bold"));
  row.node.firstElementChild.replaceWith(preview);
  preview.append(tile, row.title.parentElement);
  preview.onclick = () => viewTransfer(row);
}
function fileTransfer(v) {
  let row = fileTransfers.get(v.transfer);
  if (row?.done && v.name && !v.result) {
    // The phone reuses a folder handle when the same item is downloaded twice.
    fileTransfers.delete(v.transfer);
    fileTransfers.set(Symbol(), row);
    row = null;
  }
  if (!row) {
    const node = document.createElement("div");
    node.className = "docRow arrive";
    node.classList.toggle("outgoing", !!v.outgoing);
    node.innerHTML =
      svg(v.outgoing ? "upload" : "download") +
      '<div class="fileIdentity"><strong></strong><small></small></div><progress max="100"></progress><span></span>';
    $("fileLog").hidden = false;
    $("fileLog").prepend(node);
    row = {
      node,
      outgoing: !!v.outgoing,
      restored: !!v.restored,
      title: node.querySelector("strong"),
      bar: node.querySelector("progress"),
      status: node.querySelector("span"),
    };
    fileTransfers.set(v.transfer, row);
  }
  if (v.name) {
    row.title.textContent = row.title.title = v.name;
    row.bytes = v.bytes ?? row.bytes;
    row.at = v.at ?? Date.now();
    row.node.querySelector("small").textContent = [
      Number.isFinite(row.bytes) ? fileSize(row.bytes) : "",
      transferTime.format(row.at),
    ]
      .filter(Boolean)
      .join("   ·   ");
  }
  if (v.name && !v.result) {
    row.done = row.bar.hidden = false;
    row.node.classList.remove("complete");
    row.bar.setAttribute("aria-label", v.name);
  }
  if (v.outgoing && !v.result) {
    row.status.textContent = "Awaiting approval";
    if (tab === 5) sentView = true;
  }
  if (v.incoming) {
    if (!reviewing && tab === 5) {
      sentView = false;
      $("fileLog").scrollTop = 0;
    } else {
      unseen++;
      if (!reviewing) sentView = false;
    }
  }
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
    row.success = v.result.startsWith("Saved");
    row.node.classList.toggle("complete", row.success);
    row.status.textContent = row.success
      ? row.outgoing
        ? "Sent"
        : "Received"
      : v.result;
    if (row.success) decorateTransfer(row, v);
    if (row.success && !row.restored) {
      $("fileLog").prepend(row.node);
      saveHistory();
    }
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
    if (!v.restored && (tab < 4 || v.result.includes("failed")))
      notice(v.result + " · " + row.title.textContent);
  }
  if (!v.restored && (v.name || v.result)) renderBatch();
}
function receiveFileEvent(v) {
  if (Array.isArray(v.history)) {
    for (const [i, item] of v.history.slice(0, 100).reverse().entries()) {
      if (
        typeof item?.name !== "string" ||
        !Number.isFinite(item.at) ||
        Math.abs(item.at) > 8.64e15
      )
        continue;
      fileTransfer({
        ...item,
        transfer: "past-" + i,
        restored: true,
        result: "Saved",
      });
    }
    renderBatch();
    return true;
  }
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
  renderBatch();
  if (tab === 5) {
    $("info").textContent = idle
      ? "Paused"
      : online && filesReady
        ? "Connected to iPhone"
        : "Local Wi-Fi";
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
  send("loadTransfers");
  $("sent").onclick = () => direction(true);
  $("received").onclick = () => direction(false);
  $("quickStart").onclick = () => {
    if (!online) $("pair").click();
    else if (batch.length) {
      reviewing = true;
      renderBatch();
    } else send("stageFiles");
  };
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
