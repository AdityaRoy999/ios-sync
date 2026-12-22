"use strict";
const $ = (id) => document.getElementById(id);
const send = (op, ids = []) =>
  window.ipc.postMessage(JSON.stringify({ op, ids }));
const src = "http://luma.localhost/";
const tabs = [...document.querySelectorAll("[data-tab]")];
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
$("toggle").onclick = () => {
  const side = $("sidebar");
  const left = $("toggle").getBoundingClientRect().left,
    edge = side.getBoundingClientRect().left;
  collapsed = !collapsed;
  document.body.dataset.sidebar = collapsed ? "closed" : "open";
  syncSidebar();
  side.getAnimations().forEach((a) => a.cancel());
  $("toggle")
    .getAnimations()
    .forEach((a) => a.cancel());
  const dx = left - $("toggle").getBoundingClientRect().left;
  const start = edge - 14,
    end = collapsed ? -side.offsetWidth - 16 : 0;
  sheetMotion(
    side,
    (p) => "translateX(" + (start + (end - start) * p) + "px)",
    285,
  );
  for (const el of [$("toggle"), $("title").parentNode, $("welcome")])
    if (!el.hidden)
      sheetMotion(el, (p) => "translateX(" + (1 - p) * dx + "px)", 285);
  paint(true);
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
let timer,
  rescan,
  paintTimer,
  anchor,
  dragging = false;
const saved = () => tab === 3;
const mediaUrl = (mode, id) =>
  src + (saved() ? mode + "/" : "phone/" + mode) + id;
const plural = (n) => n.toLocaleString() + (n === 1 ? " item" : " items");
const date = (x) =>
  new Date(x.time * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function notice(msg) {
  const parent = $("viewer").open ? $("viewer") : document.body;
  if ($("toast").parentNode !== parent) parent.append($("toast"));
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 4200);
}
function receive(v) {
  if (v.percent !== undefined)
    notice(
      (v.movie ? "Receiving preview · " : "Saving original · ") +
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
  if (v.offline) {
    online = ready = false;
    remote = [];
    requested.clear();
    images.clear();
    errors.clear();
    downloaded.clear();
    $("grid").replaceChildren();
    $("viewer").close();
    switchTab(tab);
    notice("iPhone disconnected");
  }
  if (v.page) {
    online = true;
    $("pairing").close();
    if (v.first) {
      $("viewer").close();
      anchor = null;
      remote = [];
      ready = false;
      selected.clear();
      errors.clear();
      requested.clear();
      if (saved()) tab = 0;
    }
    remote.push(...v.page);
    schedule();
  }
  if (v.ready) {
    ready = true;
    render();
  }
  if (v.local) {
    const active = saved() && $("viewer").open ? items[position]?.id : null;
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
    images.add(v.mode + v.image);
    if (v.mode === "thumb") setPicture(v.image);
    else if ($("viewer").open && !saved() && items[position]?.id === v.image)
      show(position);
  }
  if (v.failed) {
    errors.add(v.failed);
    setPicture(v.failed);
    if ($("viewer").open && items[position]?.id === v.failed)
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
  const change = tab !== i;
  tab = i;
  selected.clear();
  anchor = null;
  $("search").value = "";
  $("scroll").scrollTop = 0;
  if (saved()) send("scan");
  render();
  if (change) {
    const surface = $("welcome").hidden ? $("library") : $("instruction");
    sheetMotion(surface, (p) => "translateY(" + (1 - p) * 4 + "px)", 180, 0.68);
  }
}
function render() {
  counts();
  tabs.forEach((b, i) => {
    b.classList.toggle("active", tab === i);
    if (tab === i) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("device").classList.toggle("connected", online);
  if (highlighted !== tab) alignTab(highlighted !== -1);
  $("title").textContent = ["Library", "Photos", "Videos", "Saved"][tab];
  $("state").textContent = online
    ? ready
      ? "Connected"
      : "Indexing…"
    : "Disconnected";
  const action = online ? "Disconnect" : "Pair iPhone";
  $("linkBtn").title = action;
  $("linkBtn").setAttribute("aria-label", action);
  $("linkBtn").innerHTML = svg(online ? "power" : "add-circle");
  $("welcome").hidden = online || saved();
  document.body.classList.toggle("scenic", !$("welcome").hidden);
  $("info").hidden = !$("welcome").hidden;
  $("help").hidden = online;
  $("instruction").textContent =
    [
      "Browse photos and videos over Wi‑Fi. Save full-quality originals to this PC.",
      "Browse your iPhone photos over Wi‑Fi and save originals to this PC.",
      "Watch your iPhone videos over Wi‑Fi and save the originals to this PC.",
    ][tab] || "";
  $("tools").hidden = $("library").hidden = !$("welcome").hidden;
  $("hint").textContent = saved()
    ? "Drag files to Explorer"
    : "Drop PC files here to send to iPhone";
  const q = $("search").value.toLowerCase();
  items = (saved() ? local : remote).filter(
    (x) =>
      (tab === 0 || saved() || x.video === (tab === 2)) &&
      x.name.toLowerCase().includes(q),
  );
  if (oldest) items.reverse();
  const empty = $("empty");
  empty.hidden = !!items.length;
  $("bar").hidden = !items.length;
  $("select").hidden = !items.length;
  $("tools").hidden = !$("welcome").hidden || (!items.length && !q && saved());
  if (!items.length) {
    empty.querySelector(".icon").outerHTML = svg(
      q ? "magnifier" : saved() ? "inbox-in" : "gallery",
    );
    empty.querySelector("h2").textContent = q
      ? "No results"
      : saved()
        ? "No saved items"
        : ready
          ? "No items yet"
          : "Reading your library…";
    empty.querySelector("p").textContent = q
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
  $("save").hidden = !selected.size;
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
  if (!saved() && !images.has("thumb" + id)) return;
  const img = new Image();
  img.alt = "";
  img.draggable = false;
  img.onerror = () => {
    let label = document.createElement("small");
    label.textContent = "No preview";
    img.replaceWith(label);
  };
  img.src = mediaUrl("thumb", id);
  box.replaceWith(img);
}
function paint(reset = false) {
  if ($("library").hidden) return;
  const grid = $("grid"),
    sc = $("scroll"),
    w = grid.clientWidth;
  let cols = Math.max(1, Math.floor(w / Number($("scale").value))),
    step = (w + 3) / cols;
  grid.style.height = Math.ceil(items.length / cols) * step + "px";
  const start = Math.max(0, Math.floor(sc.scrollTop / step) - 1) * cols;
  const end = Math.min(
    items.length,
    (Math.ceil((sc.scrollTop + sc.clientHeight) / step) + 1) * cols,
  );
  for (const el of [...grid.children])
    if (reset || +el.dataset.i < start || +el.dataset.i >= end) el.remove();
  let ask = [];
  for (let i = start; i < end; i++) {
    const x = items[i],
      id = x.id;
    if (!saved() && ready && !requested.has(id) && !images.has("thumb" + id)) {
      ask.push(id);
      requested.add(id);
    }
    if ($("t" + id)) continue;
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
    Object.assign(el.style, {
      left: (i % cols) * step + "px",
      top: Math.floor(i / cols) * step + "px",
      width: step - 3 + "px",
      height: step - 3 + "px",
    });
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
  updateSelection();
}
function show(i) {
  if (!items[i]) return;
  position = i;
  const x = items[i],
    box = $("media");
  if (!$("viewer").open) present($("viewer"));
  $("filename").textContent = x.name;
  $("meta").textContent =
    date(x) +
    (saved()
      ? "   ·   " + (x.size / 1048576).toFixed(2) + " MB"
      : "   ·   " +
        x.width +
        " × " +
        x.height +
        (x.video ? "   ·   Video preview" : ""));
  $("prev").disabled = !i;
  $("next").disabled = i === items.length - 1;
  $("download").textContent = saved() ? "Export" : "Save original";
  $("open").hidden = !saved();
  const mode = x.video ? "movie" : "preview";
  if (!saved() && !images.has(mode + x.id)) {
    box.textContent = x.video
      ? "Preparing video on iPhone…"
      : "Loading preview…";
    send(mode, [x.id]);
    return;
  }
  let video = x.video;
  const el = document.createElement(video ? "video" : "img");
  el.onerror = () =>
    (box.textContent =
      "Preview unavailable. " +
      (saved()
        ? "Open in Windows to use your installed codecs."
        : "Try saving the original."));
  if (video) {
    el.controls = true;
    el.autoplay = true;
  }
  el.src =
    video && !saved()
      ? src + "clip/" + x.id
      : mediaUrl(video ? "play" : "preview", x.id);
  box.replaceChildren(el);
}
$("viewer").onclose = () => {
  $("media").replaceChildren();
  position = -1;
};
$("prev").onclick = () => show(position - 1);
$("next").onclick = () => show(position + 1);
$("download").onclick = () => getFiles([items[position].id]);
$("open").onclick = () => send("open", [items[position].id]);
document.onkeydown = (e) => {
  if ($("guide").open) return;
  if (
    e.ctrlKey &&
    e.key.toLowerCase() === "b" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    $("toggle").click();
    return;
  }
  if ($("viewer").open) {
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
  else {
    send("refresh");
    notice("Refreshing library…");
  }
};
$("scale").oninput = () => paint(true);
$("search").oninput = () => {
  selected.clear();
  anchor = null;
  $("scroll").scrollTop = 0;
  render();
};
$("scroll").onscroll = () => requestAnimationFrame(() => paint());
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
  $("scroll").scrollTop = 0;
  render();
};
for (const [id, amount] of [
  ["smaller", -24],
  ["larger", 24],
]) {
  $(id).onclick = () => {
    $("scale").value = Number($("scale").value) + amount;
    paint(true);
  };
}
render();
send("scan");
