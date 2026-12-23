"use strict";
const $ = (id) => document.getElementById(id);
const send = (op, ids = []) =>
  window.ipc.postMessage(JSON.stringify({ op, ids }));
const src = "http://luma.localhost/";
const tabs = [...document.querySelectorAll("[data-tab]")].sort(
  (a, b) => a.dataset.tab - b.dataset.tab,
);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const svg = (name) =>
  '<svg class="icon" aria-hidden="true"><use href="#solar-' +
  name +
  '"></use></svg>';
document
  .querySelectorAll("[data-icon]")
  .forEach((el) => (el.outerHTML = svg(el.dataset.icon)));
let oldest = false;
let collapsed = document.body.dataset.sidebar === "closed";
function syncSidebar() {
  const label = collapsed ? "Show sidebar" : "Hide sidebar";
  $("toggle").title = label + " (Ctrl+B)";
  $("toggle").setAttribute("aria-label", label);
  $("toggle").setAttribute("aria-expanded", String(!collapsed));
  $("sidebar").inert = collapsed;
}
syncSidebar();
// Sample D3 Motion's soft spring once for compositor-driven Web Animations.
function sheetMotion(el, from, duration, opacity = 1) {
  el.getAnimations().forEach((a) => a.cancel());
  if (reduced.matches) return;
  const spring = createSpring(0, "soft");
  spring.setTarget(1);
  const frames = [];
  for (let j = 0; j <= 42; j++) {
    const p = j === 42 ? 1 : Math.min(1, spring.value);
    frames.push({ transform: from(p), opacity: opacity + (1 - opacity) * p });
    spring.step(1 / 120);
  }
  el.animate(frames, { duration });
}
function present(dialog) {
  dialog.showModal();
  sheetMotion(
    dialog,
    (p) =>
      "translateY(" + (1 - p) * 8 + "px) scale(" + (0.975 + p * 0.025) + ")",
    245,
    0.55,
  );
}
// The highlight follows the visible position, including during rapid navigation.
const highlight = $("tabHighlight");
let highlighted = -1;
function alignTab(animate = false) {
  const target = tabs[tab];
  const top = target.getBoundingClientRect().top;
  const from = highlight.getBoundingClientRect().top - top;
  const y = top - $("sidebar").getBoundingClientRect().top;
  highlight.getAnimations().forEach((a) => a.cancel());
  highlight.style.transform = "translateY(" + y + "px)";
  if (animate && !collapsed && Math.abs(from) > 0.5) {
    sheetMotion(
      highlight,
      (p) => "translateY(" + (y + (1 - p) * from) + "px)",
      255,
    );
  }
  highlighted = tab;
}
// Animate the glyph alone so the hit area never moves.
document.addEventListener(
  "click",
  (event) => {
    if (reduced.matches) return;
    const icon = event.target
      .closest("button:not(:disabled)")
      ?.querySelector(".icon");
    if (!icon) return;
    icon.getAnimations().forEach((a) => a.cancel());
    const release = createSpring(0.88, "settle");
    release.setTarget(1);
    const frames = [{ transform: "scale(1)", offset: 0 }];
    for (let j = 0; j <= 48; j++) {
      const size = j === 48 ? 1 : release.value;
      frames.push({
        transform: "scale(" + size + ")",
        offset: (12 + j) / 60,
      });
      release.step(1 / 120);
    }
    icon.animate(frames, { duration: 230 });
  },
  true,
);
// Measure each anchor independently. Centered content travels half as far
// as the toggle, while controls pinned to the right stay in place.
const sidebarSlides = new Map();
$("toggle").onclick = () => {
  const before = captureTiles();
  const anchors = document.querySelectorAll(
    "#sidebar, #toggle, .heading, #welcome, .filters, #dirName, #upDir, #fileEmpty, #fileHint, #quickEmpty",
  );
  const positions = Array.from(anchors, (el) => el.getBoundingClientRect());
  for (const animation of sidebarSlides.values()) animation.cancel();
  sidebarSlides.clear();
  collapsed = !collapsed;
  document.body.dataset.sidebar = collapsed ? "closed" : "open";
  syncSidebar();
  if (!reduced.matches) {
    const shifts = Array.from(anchors, (el, i) => {
      const rect = el.getBoundingClientRect();
      return rect.width && positions[i].width
        ? positions[i].left - rect.left
        : 0;
    });
    anchors.forEach((el, i) => {
      if (Math.abs(shifts[i]) < 0.25) return;
      const animation = el.animate(
        [{ translate: shifts[i] + "px" }, { translate: "0px" }],
        { duration: 320, easing: gridCurve },
      );
      sidebarSlides.set(el, animation);
      animation.onfinish = () => {
        if (sidebarSlides.get(el) === animation) sidebarSlides.delete(el);
      };
    });
  }
  paint(true, before);
  window.ipc.postMessage(JSON.stringify({ op: "sidebar", closed: collapsed }));
};
let tab = 0,
  online = false,
  ready = false,
  remote = [],
  local = [],
  items = [],
  selected = new Set(),
  requested = new Set(),
  images = new Set(),
  errors = new Set(),
  downloaded = new Map(),
  position = -1;
const albums = new Map();
const masters = new Map();
let supportsOriginals = false;
let viewerRequest = "";
const pending = new Set();
let idle = false,
  cursor = 0,
  synced = 0,
  activeIds = new Set(),
  backgroundTimer,
  firstVisible = 0;
const dateFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
function addAlbum(album) {
  let item = albums.get(album.key);
  if (!item) {
    item = { name: album.name, ids: new Set() };
    albums.set(album.key, item);
  }
  for (const id of album.ids) item.ids.add(id);
  $("albumPicker").hidden = saved();
  if (albumPanel.matches(":popover-open")) refreshAlbumList();
}
function resetAlbums() {
  albums.clear();
  albumPanel.hidePopover();
  setAlbum("");
}
function snapshot() {
  const data = {
    items: remote,
    albums: Array.from(albums, ([key, a]) => ({
      key,
      name: a.name,
      ids: [...a.ids],
    })),
  };
  window.ipc.postMessage(JSON.stringify({ op: "snapshot", data }));
}
function prefetch() {
  if (!online || !ready || backgroundTimer) return;
  backgroundTimer = setTimeout(() => {
    backgroundTimer = null;
    if (!online || !ready) return;
    const ids = [];
    while (pending.size < 36 && cursor < remote.length) {
      const id = remote[cursor++].id;
      if (images.has("thumb" + id) || requested.has(id)) continue;
      requested.add(id);
      pending.add(id);
      ids.push(id);
    }
    if (ids.length) send("warm", ids);
    statusLine();
  }, 16);
}
function statusLine() {
  const x = items[firstVisible];
  const summary = saved()
    ? "Drag to Explorer"
    : !online
      ? "Offline"
      : idle
        ? "Sync paused"
        : !ready
          ? "Indexing"
          : synced === remote.length
            ? "Synced"
            : synced.toLocaleString() +
              " / " +
              remote.length.toLocaleString() +
              " previews";
  $("hint").textContent = summary;
  $("captureDate").textContent = x ? date(x) : "";
  $("hint").title = saved()
    ? "Drag files to Explorer"
    : online
      ? "Drop PC files here to send to iPhone"
      : "Pair to sync more previews";
}
let timer,
  rescan,
  paintTimer,
  anchor,
  dragging = false;
const saved = () => tab === 3;
// Freeze the visible transfer order while new arrivals update the list behind the dialog.
let transferSlides = null;
const viewerItems = () => transferSlides ?? items;
const localViewer = () => saved() || transferSlides !== null;
const mediaUrl = (mode, id) =>
  src + (saved() ? mode + "/" : "phone/" + mode) + id;
const plural = (n) => n.toLocaleString() + (n === 1 ? " item" : " items");
const date = (x) => (x.time ? dateFormat.format(x.time * 1000) : "Undated");
function notice(msg) {
  const parent = $("viewer").open ? $("viewer") : document.body;
  if ($("toast").parentNode !== parent) parent.append($("toast"));
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 4200);
}
function receive(v) {
  if(toolEvent(v)) return;
  if (receiveFileEvent(v)) return;
  if (v.percent !== undefined)
    notice(
      (v.master
        ? "Loading original · "
        : v.movie
          ? "Receiving preview · "
          : "Saving original · ") +
        v.percent +
        "%",
    );
  if (v.expired) {
    $("pairing").close();
    notice("Session expired. Pair again to reconnect.");
  }
  if (v.error) {
    $("qr").textContent = v.error;
    return;
  }
  if (v.qr) {
    let qr = new Image();
    qr.alt = "Scan this pairing code with Luma on your iPhone";
    qr.src = "data:image/svg+xml;base64," + v.qr;
    $("qr").replaceChildren(qr);
    $("address").textContent = v.ip + "  ·  Encrypted Wi-Fi";
    return;
  }
  if (v.notice) notice(v.notice);
  if (v.drag !== undefined) $("drop").hidden = !v.drag;
  if (v.idle !== undefined && online) {
    idle = v.idle;
    render();
    if (
      $("viewer").open &&
      !localViewer() &&
      !masters.has(viewerItems()[position]?.id)
    )
      show(position);
    if (idle) notice("Sync paused · Reopen Luma on iPhone to resume");
  }
  if (v.restored && !online && !remote.length && v.restored.items?.length) {
    remote = v.restored.items;
    images = new Set(v.cached);
    for (const file of v.files ?? []) masters.set(file.split(".")[0], file);
    for (const album of v.restored.albums) addAlbum(album);
    render();
  }
  if (v.forgot) {
    $("grid").replaceChildren();
    remote = [];
    images.clear();
    masters.clear();
    errors.clear();
    downloaded.clear();
    activeIds.clear();
    resetAlbums();
    switchTab(0);
    notice("Offline library cleared");
  }
  if (v.offline) {
    resetDocuments();
    idle = online = ready = false;
    requested.clear();
    pending.clear();
    render();
    if (
      $("viewer").open &&
      !localViewer() &&
      !masters.has(viewerItems()[position]?.id)
    )
      show(position);
    if (!$("pairing").open && remote.length)
      notice("Offline · Synced previews are still available");
  }
  if (v.page) {
    idle = false;
    online = true;
    $("pairing").close();
    if (v.first) {
      $("viewer").close();
      $("scroll").scrollTop = 0;
      anchor = null;
      remote = [];
      ready = false;
      supportsOriginals = false;
      resetAlbums();
      activeIds.clear();
      cursor = synced = 0;
      pending.clear();
      selected.clear();
      errors.clear();
      requested.clear();
      if (saved()) tab = 0;
    }
    for (const x of v.page) {
      if (activeIds.has(x.id)) continue;
      activeIds.add(x.id);
      remote.push(x);
      if (images.has("thumb" + x.id)) synced++;
    }
    if (v.first) render();
    else schedule();
  }
  if (v.ready) {
    clearTimeout(paintTimer);
    paintTimer = null;
    ready = true;
    supportsOriginals = !!v.masters;
    remote.sort((a, b) => b.time - a.time);
    render();
    snapshot();
    prefetch();
    if (
      $("viewer").open &&
      !localViewer() &&
      !masters.has(viewerItems()[position]?.id)
    )
      show(position);
  }
  if (v.album && online) addAlbum(v.album);
  if (v.albumsDone) {
    snapshot();
    if (albumKey) render();
  }
  if (v.local) {
    const active =
      saved() && $("viewer").open ? viewerItems()[position]?.id : null;
    local = v.local;
    $("folder").title = v.folder;
    if (saved()) {
      const valid = new Set(local.map((x) => x.id));
      selected = new Set([...selected].filter((id) => valid.has(id)));
      anchor = null;
      render();
      if (active) {
        position = items.findIndex((x) => x.id === active);
        if (position < 0) $("viewer").close();
      }
    } else counts();
  }
  if (v.saved) {
    const files = downloaded.get(v.saved) || [];
    files.push(v.name);
    downloaded.set(v.saved, files);
    notice("Saved " + v.name + " to Pictures / Luma");
    clearTimeout(rescan);
    rescan = setTimeout(() => send("scan"), 300);
  }
  if (v.image) {
    if (v.mode === "master") masters.set(v.image, v.file);
    if (v.mode === "thumb") {
      pending.delete(v.image);
      if (activeIds.has(v.image) && !images.has("thumb" + v.image)) synced++;
      prefetch();
    }
    images.add(v.mode + v.image);
    if (v.mode === "thumb") {
      setPicture(v.image);
      if (
        $("viewer").open &&
        viewerItems()[position]?.id === v.image &&
        !$("media").firstElementChild
      ) {
        const poster = new Image();
        poster.src = mediaUrl("thumb", v.image);
        poster.className = "poster";
        $("media").replaceChildren(poster);
      }
    } else if (
      $("viewer").open &&
      !localViewer() &&
      viewerItems()[position]?.id === v.image
    )
      show(position);
  }
  if (v.failed) {
    if (v.mode === "master" && viewerItems()[position]?.id === v.failed) {
      $("meta").textContent =
        date(viewerItems()[position]) + " · Original unavailable";
      viewerRequest = "";
    }
    if (v.mode === "thumb" || (!v.mode && pending.has(v.failed))) {
      pending.delete(v.failed);
      errors.add(v.failed);
      setPicture(v.failed);
      prefetch();
      return;
    }
    setPicture(v.failed);
    if (
      $("viewer").open &&
      viewerItems()[position]?.id === v.failed &&
      !$("media").firstElementChild
    )
      $("media").textContent = "Unavailable on this iPhone.";
    notice(
      "Could not transfer an item. Check local availability and disk space.",
    );
  }
}
function schedule() {
  if (!paintTimer)
    paintTimer = setTimeout(() => {
      paintTimer = null;
      render();
    }, 250);
}
function counts() {
  let videos = remote.reduce((n, x) => n + Number(x.video), 0);
  [remote.length, remote.length - videos, videos, local.length].forEach(
    (n, i) =>
      (tabs[i].querySelector("b").textContent = n ? n.toLocaleString() : ""),
  );
}
function switchTab(i) {
  if (tabs[i].disabled) i = 4;
  const change = tab !== i;
  tab = i;
  window.ipc.postMessage(
    JSON.stringify({ op: "fileTab", active: i >= 4, quick: i === 5 }),
  );
  $("drop").textContent =
    i === 5
      ? "Add to selection"
      : i === 4
        ? "Send to iPhone Files"
        : "Drop to send to iPhone";
  setAlbum("");
  selected.clear();
  anchor = null;
  $("search").value = "";
  $("scroll").scrollTop = 0;
  if (saved()) send("scan");
  render();
  if (change) {
    const surface =
      tab >= 4
        ? $("documents")
        : $("welcome").hidden
          ? $("library")
          : $("instruction");
    sheetMotion(surface, (p) => "translateY(" + (1 - p) * 4 + "px)", 180, 0.68);
  }
}
function render() {
  counts();
  tabs.forEach((b, i) => {
    const label = [
      "Library",
      "Photos",
      "Videos",
      "Saved",
      "Files",
      "Send/Receive",
    ][i];
    const count = b.querySelector("b").textContent;
    b.title = label + (count ? " · " + count : "");
    b.setAttribute("aria-label", b.title);
    b.classList.toggle("active", tab === i);
    if (tab === i) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("device").classList.toggle("connected", online);
  if (highlighted !== tab) alignTab(highlighted !== -1);
  $("title").textContent = [
    "Library",
    "Photos",
    "Videos",
    "Saved",
    "Files",
    "Send/Receive",
  ][tab];
  $("state").textContent = idle
    ? "Sync paused"
    : online
      ? ready || filesReady
        ? "Connected"
        : "Indexing…"
      : "Disconnected";
  const action = online ? "Disconnect" : "Pair iPhone";
  $("device").title = "iPhone · " + $("state").textContent;
  $("linkBtn").title = $("state").textContent + " · " + action;
  $("linkBtn").setAttribute("aria-label", action);
  $("linkBtn").innerHTML = svg(online ? "power" : "add-circle");
  $("documents").hidden = $("fileActions").hidden = tab < 4;
  $("sendFiles").hidden = tab !== 4;
  $("welcome").hidden = online || saved() || tab >= 4 || !!remote.length;
  document.body.classList.toggle("scenic", !$("welcome").hidden);
  $("info").hidden = !$("welcome").hidden;
  $("help").hidden = online || !!remote.length;
  if (tab >= 4) {
    $("library").hidden = $("help").hidden = $("tools").hidden = true;
    renderDocuments();
    return;
  }
  $("refresh").title =
    (!online || idle) && !saved() ? "Pair iPhone" : "Refresh";
  $("refresh").setAttribute("aria-label", $("refresh").title);
  $("refresh").innerHTML = svg(
    (!online || idle) && !saved() ? "qr-code" : "refresh",
  );
  $("clearCache").hidden = online || saved();
  $("albumPicker").hidden = !albums.size || saved();
  $("instruction").textContent =
    [
      "Browse photos and videos over Wi‑Fi. Save full-quality originals to this PC.",
      "Browse your iPhone photos over Wi‑Fi and save originals to this PC.",
      "Watch your iPhone videos over Wi‑Fi and save the originals to this PC.",
    ][tab] || "";
  $("tools").hidden = $("library").hidden = !$("welcome").hidden;

  const album = saved() ? null : albums.get(albumKey);
  const q = $("search").value.toLowerCase();
  items = (saved() ? local : remote).filter(
    (x) =>
      (tab === 0 || saved() || x.video === (tab === 2)) &&
      (!album || album.ids.has(x.id)) &&
      (rangeStart === null || (x.time >= rangeStart && x.time < rangeEnd)) &&
      (!q || x.name.toLowerCase().includes(q)),
  );
  if (oldest) items.reverse();
  const empty = $("empty");
  empty.hidden = !!items.length;
  $("bar").hidden =
    rangeStart === null && !items.length && !album && (saved() || !albums.size);
  $("frost").hidden = !items.length;
  $("select").hidden = !items.length;
  $("tools").hidden = !$("welcome").hidden || (!items.length && !q && saved());
  if (!items.length) {
    empty.querySelector(".icon").outerHTML = svg(
      q ? "magnifier" : saved() ? "inbox-in" : "gallery",
    );
    empty.querySelector("h2").textContent =
      album && !q
        ? "No items in this album"
        : q
          ? "No results"
          : saved()
            ? "No saved items"
            : ready
              ? "No items yet"
              : "Reading your library…";
    empty.querySelector("p").textContent =
      album && !q
        ? "Choose another album or media type."
        : q
          ? "Try a different filename."
          : saved()
            ? "Photos and videos you save from your iPhone will appear here."
            : ready
              ? "Refresh after adding photos or videos on your iPhone."
              : "Keep Luma open on your iPhone.";
    $("emptyAction").textContent = q
      ? "Clear search"
      : saved()
        ? online
          ? "View library"
          : "Pair iPhone"
        : "Refresh";
    $("emptyAction").hidden = !saved() && !ready && !q;
    if (rangeStart !== null) {
      empty.querySelector("h2").textContent = "No items in this range";
      empty.querySelector("p").textContent =
        "Try another date or clear the date filter.";
      $("emptyAction").hidden = false;
      $("emptyAction").textContent = "Clear dates";
    }
  }
  updateSelection();
  paint(true);
}
function updateSelection() {
  $("info").textContent = selected.size
    ? selected.size + " selected"
    : plural(items.length);
  $("save").textContent = saved() ? "Export" : "Save originals";
  $("save").disabled = !selected.size || (!saved() && !ready);
  $("save").hidden = !selected.size || (!online && !saved());
  $("grid").classList.toggle("selecting", !!selected.size);
  $("select").textContent = selected.size ? "Clear" : "Select all";
  $("select").disabled = !items.length;
  for (let el of $("grid").children) {
    let on = selected.has(el.dataset.id);
    el.classList.toggle("selected", on);
    el.querySelector("button").setAttribute("aria-pressed", String(on));
    el.querySelector("button").textContent = on ? "✓" : "";
  }
}
function selectAt(i, shift) {
  if (shift && anchor != null) {
    for (let j = Math.min(i, anchor); j <= Math.max(i, anchor); j++)
      selected.add(items[j].id);
  } else {
    let id = items[i].id;
    selected.has(id) ? selected.delete(id) : selected.add(id);
    anchor = i;
  }
  updateSelection();
}
function getFiles(ids) {
  if (!ids.length) return;
  if (saved()) send("copy", ids);
  else if (!online) $("pair").click();
  else {
    send("original", ids);
    notice("Requested " + plural(ids) + " from iPhone");
  }
}
function setPicture(id) {
  let el = $("t" + id);
  if (!el) return;
  let box = el.firstElementChild;
  if (errors.has(id) && !images.has("thumb" + id)) {
    box.textContent = "Unavailable";
    return;
  }
  if (!saved() && !images.has("thumb" + id)) {
    box.textContent = online ? "" : "Not synced";
    return;
  }
  const img = new Image();
  img.decoding = "async";
  img.alt = "";
  img.draggable = false;
  img.onerror = () => {
    let label = document.createElement("small");
    label.textContent = "No preview";
    img.replaceWith(label);
  };
  img.onload = () => {
    if (!el.dataset.reveal || !img.isConnected) return;
    delete el.dataset.reveal;
    if (!reduced.matches && !el.getAnimations().length)
      img.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 165,
        easing: "cubic-bezier(.2,.7,.3,1)",
      });
  };
  img.src = mediaUrl("thumb", id);
  box.replaceWith(img);
}
// Animate only the visible tiles. Snapshot in viewport coordinates so a
// sidebar change and an interrupted zoom both start at the displayed position.
const gridCurve = (() => {
  const spring = createSpring(0, "follow");
  spring.setTarget(1);
  const samples = [];
  for (let i = 0; i < 28; i++) {
    samples.push(spring.value.toFixed(4));
    spring.step(1 / 120);
  }
  return "linear(" + samples.join(",") + ",1)";
})();
// Filter changes only. Scrolling and sync updates never restart this motion.
function revealResults() {
  $("scroll").scrollTop = 0;
  render();
  if (reduced.matches || $("library").hidden) return;
  if (!items.length) {
    sheetMotion(
      $("empty"),
      (p) => "translateY(" + (1 - p) * 5 + "px)",
      185,
      0.15,
    );
    return;
  }
  const rows = Math.ceil($("scroll").clientHeight / layout.step);
  for (const tile of $("grid").children) {
    const row = Math.floor(Number(tile.dataset.i) / layout.cols);
    if (row >= rows) continue;
    tile.getAnimations().forEach((a) => a.cancel());
    tile.animate(
      [
        { opacity: 0, transform: "translateY(7px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      {
        id: "filter-in",
        duration: 245,
        delay: Math.min(54, row * 13),
        easing: gridCurve,
        fill: "backwards",
      },
    );
    // A photo may arrive after the row animation, particularly on first sync.
    tile.dataset.reveal = "pending";
  }
}
function captureTiles() {
  if (reduced.matches) return null;
  return new Map(
    [...$("grid").children].map((el) => [el.id, el.getBoundingClientRect()]),
  );
}
let layout,
  visibleKey = "",
  zoomFrame,
  scrollFrame;
function resizeGrid() {
  $("scale").style.setProperty(
    "--fill",
    ((Number($("scale").value) - 105) / 195) * 100 + "%",
  );
  if (zoomFrame) return;
  zoomFrame = requestAnimationFrame(() => {
    zoomFrame = 0;
    paint(true, captureTiles());
  });
}
function placeTile(el, i, cols, step) {
  const size = step - 3 + "px";
  Object.assign(el.style, {
    left: (i % cols) * step + "px",
    top: Math.floor(i / cols) * step + "px",
    width: size,
    height: size,
  });
}
function paint(reset = false, before = null) {
  if ($("library").hidden) return;
  const grid = $("grid"),
    sc = $("scroll"),
    w = grid.clientWidth;
  const cols = Math.max(1, Math.round((w + 3) / Number($("scale").value)));
  const step = (w + 3) / cols;
  const reflow = layout && (layout.cols !== cols || layout.step !== step);
  const previous = layout;
  const top = sc.scrollTop;
  layout = { cols, step };
  grid.style.height = Math.ceil(items.length / cols) * step + "px";
  if (reflow && previous && top > 0) {
    const row = top / previous.step;
    const index = Math.floor(row) * previous.cols;
    sc.scrollTop = (Math.floor(index / cols) + (row % 1)) * step;
  }
  firstVisible = Math.floor(sc.scrollTop / step) * cols;
  syncRail(sc);
  const start = Math.max(0, firstVisible - cols);
  const end = Math.min(
    items.length,
    (Math.ceil((sc.scrollTop + sc.clientHeight) / step) + 2) * cols,
  );
  const key = [start, end, cols, step].join("/");
  if (!reset && visibleKey === key) return;
  visibleKey = key;
  statusLine();
  for (const el of [...grid.children]) {
    const i = +el.dataset.i;
    if (i < start || i >= end || items[i]?.id !== el.dataset.id) el.remove();
    else if (reflow) placeTile(el, i, cols, step);
  }
  const ask = [];
  for (let i = start; i < end; i++) {
    const x = items[i],
      id = x.id;
    const existing = $("t" + id);
    if (
      !saved() &&
      online &&
      !images.has("thumb" + id) &&
      !errors.has(id) &&
      (!requested.has(id) || (!existing && pending.has(id)))
    ) {
      ask.push(id);
      requested.add(id);
      pending.add(id);
    }
    if (existing) {
      if (existing.firstElementChild.tagName !== "IMG" && !saved())
        setPicture(id);
      continue;
    }
    const el = document.createElement("div");
    el.id = "t" + id;
    el.dataset.i = i;
    el.dataset.id = id;
    el.className = "tile";
    el.title = x.name + " · " + date(x);
    el.tabIndex = 0;
    el.setAttribute("aria-label", el.title);
    el.onkeydown = (e) => {
      if (e.target !== el) return;
      if (e.key === "Enter") {
        e.preventDefault();
        show(i);
      }
      if (e.key === " ") {
        e.preventDefault();
        selectAt(i, e.shiftKey);
      }
    };
    placeTile(el, i, cols, step);
    let placeholder = document.createElement("small"),
      mark = document.createElement("button");
    mark.title = "Select";
    mark.setAttribute("aria-label", "Select " + x.name);
    mark.onclick = (e) => {
      e.stopPropagation();
      selectAt(i, e.shiftKey);
    };
    el.append(placeholder, mark);
    const caption = document.createElement("div");
    caption.className = "caption";
    caption.textContent = date(x);
    el.append(caption);
    if (x.video || x.live) {
      let badge = document.createElement("span");
      badge.innerHTML = svg(x.live ? "record-circle" : "play");
      badge.append(
        x.live
          ? "LIVE"
          : x.duration
            ? Math.floor(x.duration / 60) +
              ":" +
              String(x.duration % 60).padStart(2, "0")
            : "Video",
      );
      el.append(badge);
    }
    if (!saved() && downloaded.has(id)) el.title += " · Saved on PC";
    el.onclick = (e) => {
      if (dragging) return;
      if (e.ctrlKey || e.shiftKey || selected.size) selectAt(i, e.shiftKey);
      else show(i);
    };
    el.onpointerdown = (e) => {
      if (e.button || e.target === mark) return;
      dragging = false;
      el.setPointerCapture(e.pointerId);
      el.onpointermove = (m) => {
        if (
          !m.buttons ||
          Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 9
        )
          return;
        el.onpointermove = null;
        dragging = true;
        const ids = selected.has(id) ? [...selected] : [id];
        const available = new Map(local.map((file) => [file.name, file.id]));
        const readyFiles = ids.map((key) =>
          downloaded.get(key)?.map((name) => available.get(name)),
        );
        if (saved()) send("drag", ids);
        else if (
          readyFiles.every((files) => files?.length && files.every(Boolean))
        )
          send("drag", readyFiles.flat());
        else {
          tabs[3].classList.add("dragTarget");
          el.onpointerup = (u) => {
            tabs[3].classList.remove("dragTarget");
            if (
              tabs[3].contains(document.elementFromPoint(u.clientX, u.clientY))
            )
              getFiles(ids);
            else notice("Drag to Saved, then drag saved files to Explorer.");
            el.onpointerup = null;
          };
        }
      };
    };
    el.onlostpointercapture = () => {
      el.onpointermove = null;
      if (!saved()) tabs[3].classList.remove("dragTarget");
    };
    grid.append(el);
    setPicture(id);
  }
  if (ask.length) send("thumb", ask);
  if (before && reflow) {
    const bounds = grid.getBoundingClientRect();
    for (const el of grid.children) {
      const old = before.get(el.id);
      el.getAnimations().forEach((animation) => animation.cancel());
      if (!old) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 155 });
        continue;
      }
      const i = +el.dataset.i;
      const dx = old.left - bounds.left - (i % cols) * step;
      const dy = old.top - bounds.top - Math.floor(i / cols) * step;
      const transform =
        "translate(" +
        dx +
        "px," +
        dy +
        "px) scale(" +
        old.width / (step - 3) +
        ")";
      el.animate([{ transform }, { transform: "none" }], {
        duration: 230,
        easing: gridCurve,
      });
    }
  }
  updateSelection();
}
function show(i) {
  if (!viewerItems()[i]) return;
  stopPlayback();
  position = i;
  const x = viewerItems()[i],
    box = $("media");
  if (!$("viewer").open) present($("viewer"));
  $("filename").textContent = x.name;
  const file = !localViewer() && masters.get(x.id);
  const mode = supportsOriginals ? "master" : x.video ? "movie" : "preview";
  const connected = online && ready && !idle;
  const legacy =
    !file &&
    !localViewer() &&
    images.has((x.video ? "movie" : "preview") + x.id);
  $("prev").disabled = !i;
  $("next").disabled = i === viewerItems().length - 1;
  $("download").textContent = localViewer() ? "Export" : "Save original";
  $("download").disabled = !localViewer() && !connected && (!file || x.live);
  $("open").hidden = !localViewer() && !file;
  const meta = (text) => ($("meta").textContent = date(x) + " · " + text);
  const placeholder = () => {
    if (!images.has("thumb" + x.id)) {
      box.textContent = online
        ? "Waiting for iPhone…"
        : "Pair iPhone to load the original";
      return;
    }
    const img = new Image();
    img.src = mediaUrl("thumb", x.id);
    img.alt = x.name;
    img.className = "poster";
    box.replaceChildren(img);
  };
  if (
    !file &&
    !localViewer() &&
    ((connected && supportsOriginals) || !legacy)
  ) {
    placeholder();
    if (!connected) {
      meta(
        online && !idle
          ? "Indexing…"
          : "Thumbnail only · Reconnect for original",
      );
      viewerRequest = "";
    } else {
      meta(
        supportsOriginals
          ? "Loading original…"
          : "Loading preview · Update Luma on iPhone for originals",
      );
      if (viewerRequest !== mode + x.id) send(mode, [x.id]);
      viewerRequest = mode + x.id;
    }
    return;
  }
  viewerRequest = "";
  const el = document.createElement(x.video ? "video" : "img");
  const isOriginal = !!file || localViewer();
  meta(
    isOriginal
      ? "Opening original…"
      : "Cached preview · Reconnect for original",
  );
  const readyMedia = () => {
    if (viewerItems()[position]?.id !== x.id || !$("viewer").open) return;
    const width = x.video ? el.videoWidth : el.naturalWidth;
    const height = x.video ? el.videoHeight : el.naturalHeight;
    meta(
      width +
        " × " +
        height +
        " · " +
        (isOriginal ? "Original" : "Preview only"),
    );
    if (!x.video) box.replaceChildren(el);
  };
  el.onerror = () => {
    if (viewerItems()[position]?.id !== x.id || !$("viewer").open) return;
    if (x.video) stopPlayback();
    meta(isOriginal ? "Original available" : "Preview unavailable");
    box.textContent = isOriginal
      ? "Use Open in Windows to view this format."
      : "Reconnect your iPhone for the original.";
  };
  if (x.video) {
    attachPlayer(el);
    el.autoplay = true;
    el.onloadedmetadata = readyMedia;
    box.replaceChildren(el);
  } else {
    el.onload = readyMedia;
    el.alt = x.name;
    if (!localViewer()) placeholder();
    else box.textContent = "Opening original…";
  }
  el.src = file
    ? src + "master/" + file
    : transferSlides
      ? src + (x.video ? "play/" : "preview/") + x.id
      : x.video && !localViewer()
        ? src + "clip/" + x.id
        : mediaUrl(x.video ? "play" : "preview", x.id);
}
$("media").onclick = (event) => {
  if (event.target === $("media")) $("viewer").close();
};
$("viewer").onclose = () => {
  stopPlayback();
  $("media").replaceChildren();
  transferSlides = null;
  position = -1;
  viewerRequest = "";
};
$("prev").onclick = () => show(position - 1);
$("next").onclick = () => show(position + 1);
$("download").onclick = () => {
  const x = viewerItems()[position];
  const file = masters.get(x.id);
  if (!localViewer() && file && !x.live) send("saveMaster", [file, x.name]);
  else if (transferSlides) send("copy", [x.id]);
  else getFiles([x.id]);
};
$("open").onclick = () => {
  const id = viewerItems()[position].id;
  if (localViewer()) send("open", [id]);
  else if (masters.has(id)) send("openMaster", [masters.get(id)]);
};
document.onkeydown = (e) => {
  if ($("guide").open || document.querySelector(":popover-open")) return;
  if (
    e.ctrlKey &&
    e.key.toLowerCase() === "b" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    $("toggle").click();
    return;
  }
  if (tab >= 4 && !$("viewer").open) return;
  if ($("viewer").open) {
    if (playbackKeys(e)) return;
    if (e.key === "ArrowRight") show(position + 1);
    if (e.key === "ArrowLeft") show(position - 1);
  } else if (!$("pairing").open && e.target !== $("search")) {
    if (e.key === "Escape") {
      selected.clear();
      updateSelection();
    }
    if (e.ctrlKey && e.key === "a") {
      e.preventDefault();
      $("select").click();
    }
  }
};
$("select").onclick = () => {
  selected = selected.size ? new Set() : new Set(items.map((x) => x.id));
  updateSelection();
};
$("save").onclick = () => getFiles([...selected]);
$("refresh").onclick = () => {
  if (saved()) send("scan");
  else if (idle) {
    send("stop");
    $("pair").click();
  } else if (!online) $("pair").click();
  else {
    send("refresh");
    notice("Refreshing library…");
  }
};
$("scale").oninput = resizeGrid;
$("search").oninput = () => {
  selected.clear();
  anchor = null;
  revealResults();
};
$("scroll").onscroll = () => {
  if (!scrollFrame)
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      paint();
    });
};
window.onresize = () => {
  alignTab();
  paint(true);
};
document.fonts.ready.then(() => alignTab());
tabs.forEach((b, i) => (b.onclick = () => switchTab(i)));
$("folder").onclick = () => send("folder");
$("linkBtn").onclick = $("pair").onclick = () => {
  if (online) {
    send("stop");
    return;
  }
  $("qr").textContent = "Starting local connection…";
  $("address").textContent = "";
  present($("pairing"));
  send("pair");
};
$("pairing").onclose = () => {
  if (!online) send("stop");
};
document
  .querySelectorAll(".close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));

$("help").onclick = () => present($("guide"));
$("guideAction").onclick = () => {
  $("guide").close();
  $("pair").click();
};
$("emptyAction").onclick = () => {
  if (rangeStart !== null) return applyRange(null, null);
  if ($("search").value) {
    $("search").value = "";
    $("search").oninput();
  } else if (saved()) online ? switchTab(0) : $("pair").click();
  else $("refresh").click();
};
$("order").onclick = () => {
  oldest = !oldest;
  $("order").querySelector("span").textContent = oldest
    ? "Oldest first"
    : "Newest first";
  anchor = null;
  revealResults();
};
for (const [id, amount] of [
  ["smaller", -24],
  ["larger", 24],
]) {
  $(id).onclick = () => {
    const targetCols = Math.max(1, layout.cols - Math.sign(amount));
    $("scale").value = Math.round(($("grid").clientWidth + 3) / targetCols);
    resizeGrid();
  };
}
const albumPanel = $("albumPanel");
const albumQuery = $("albumQuery");
const albumList = $("albumList");
let albumKey = "",
  activeOption = -1,
  albumFrame;

function setAlbum(key) {
  albumKey = key;
  const name = albums.get(key)?.name ?? "All albums";
  $("albumName").textContent = name;
  $("albumPicker").title = name;
}

function chooseAlbum(key) {
  albumPanel.hidePopover();
  $("albumPicker").focus({ preventScroll: true });
  if (key === albumKey) return;
  setAlbum(key);
  selected.clear();
  anchor = null;
  revealResults();
}
$("clearCache").onclick = () => present($("forget"));
document.querySelector(".closeCache").onclick = () => $("forget").close();
$("confirmClear").onclick = () => {
  $("forget").close();
  send("forget");
};
function positionAlbums() {
  const rect = $("albumPicker").getBoundingClientRect();
  albumPanel.style.left =
    Math.max(
      12,
      Math.min(rect.left, innerWidth - albumPanel.offsetWidth - 12),
    ) + "px";
  albumPanel.style.top = rect.bottom + 8 + "px";
  albumPanel.style.maxHeight = innerHeight - rect.bottom - 22 + "px";
}

function focusAlbum(index, scroll = true) {
  const rows = albumList.children;
  rows[activeOption]?.classList.remove("cursor");
  activeOption = Math.min(rows.length - 1, Math.max(0, index));
  const row = rows[activeOption];
  if (!row) {
    albumQuery.removeAttribute("aria-activedescendant");
    return;
  }
  row.classList.add("cursor");
  albumQuery.setAttribute("aria-activedescendant", row.id);
  if (scroll) row.scrollIntoView({ block: "nearest" });
}

function renderAlbums(preferred) {
  const query = albumQuery.value.trim().toLocaleLowerCase();
  const fragment = document.createDocumentFragment();
  let index = 0,
    target = 0;
  for (const [key, album] of [["", null], ...albums]) {
    const name = album?.name ?? "All albums";
    if (!name.toLocaleLowerCase().includes(query)) continue;
    const row = document.createElement("div");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(key === albumKey));
    row.dataset.key = key;
    row.dataset.index = index;
    row.id = "albumOption" + index;
    row.title = name;
    if (key === preferred) target = index;
    index++;
    row.innerHTML =
      '<span class="cover">' +
      svg(album ? "gallery" : "album") +
      '</span><span class="albumTitle" dir="auto"></span><span class="albumCount"></span><span class="tick" aria-hidden="true"></span>';
    row.children[1].textContent = name;
    row.children[2].textContent = (
      album ? album.ids.size : remote.length
    ).toLocaleString();
    // Use existing local artwork only. Opening the picker never queues phone requests.
    if (album)
      for (const id of album.ids) {
        if (!images.has("thumb" + id)) continue;
        const img = new Image();
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.src = mediaUrl("thumb", id);
        img.onerror = () => img.remove();
        row.firstChild.append(img);
        break;
      }
    fragment.append(row);
  }
  albumList.replaceChildren(fragment);
  $("noAlbums").hidden = index !== 0;
  focusAlbum(target);
}

function refreshAlbumList() {
  if (albumFrame) return;
  albumFrame = requestAnimationFrame(() => {
    albumFrame = 0;
    if (albumPanel.matches(":popover-open"))
      renderAlbums(albumList.children[activeOption]?.dataset.key ?? albumKey);
  });
}

albumPanel.addEventListener("beforetoggle", (e) => {
  const open = e.newState === "open";
  $("albumPicker").setAttribute("aria-expanded", String(open));
  if (!open) return;
  albumQuery.value = "";
  renderAlbums(albumKey);
  requestAnimationFrame(() => {
    if (!albumPanel.matches(":popover-open")) return;
    positionAlbums();
    focusAlbum(activeOption);
    albumQuery.focus({ preventScroll: true });
    sheetMotion(
      albumPanel,
      (p) =>
        "translateY(" + -4 * (1 - p) + "px) scale(" + (0.985 + 0.015 * p) + ")",
      170,
      0.4,
    );
  });
});
window.addEventListener("resize", () => {
  if (albumPanel.matches(":popover-open")) positionAlbums();
});
albumQuery.oninput = () => {
  const start = albumPanel.offsetHeight;
  albumPanel.getAnimations().forEach((a) => a.cancel());
  renderAlbums(null);
  const end = albumPanel.offsetHeight;
  if (reduced.matches || start === end) return;
  albumPanel.animate([{ height: start + "px" }, { height: end + "px" }], {
    duration: 210,
    easing: gridCurve,
  });
};
albumQuery.onkeydown = (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    focusAlbum(activeOption + (e.key === "ArrowDown" ? 1 : -1));
  } else if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    const row = albumList.children[activeOption];
    if (row) chooseAlbum(row.dataset.key);
  } else if (e.key === "Escape") {
    e.preventDefault();
    albumPanel.hidePopover();
    $("albumPicker").focus();
  } else if (e.key === "Tab") {
    albumPanel.hidePopover();
    $("albumPicker").focus();
  }
};
albumList.onpointermove = (e) => {
  const row = e.target.closest('[role="option"]');
  if (row && row !== albumList.children[activeOption])
    focusAlbum(Number(row.dataset.index), false);
};
albumList.onmousedown = (e) => e.preventDefault();
albumList.onclick = (e) => {
  const row = e.target.closest('[role="option"]');
  if (row) chooseAlbum(row.dataset.key);
};
initDocuments();
initControls();
render();
send("restore");
send("scan");
