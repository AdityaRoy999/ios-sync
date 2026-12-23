"use strict";
// Dates are local calendar days. Use next midnight as the exclusive upper bound.
let rangeStart = null,
  rangeEnd = null,
  fromDay,
  toDay,
  pageMonth,
  monthPicker = false;
const daySeconds = (d) => Math.floor(d.getTime() / 1000);
const dayAfter = (d) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
const shortDay = (d) =>
  d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
function applyRange(a, b) {
  rangeStart = a ? daySeconds(a) : null;
  rangeEnd = b ? daySeconds(dayAfter(b)) : null;
  $("calendar").setAttribute("aria-pressed", String(!!a));
  $("calendar").title = a
    ? shortDay(a) + " – " + shortDay(b)
    : "Filter by date";
  $("dates").hidePopover();
  selected.clear();
  anchor = null;
  revealResults();
}
function drawCalendar(clicked = null) {
  const year = pageMonth.getFullYear(),
    month = pageMonth.getMonth();
  const days = $("days");
  days.replaceChildren();
  days.classList.toggle("months", monthPicker);
  $("monthTitle").textContent = monthPicker
    ? year
    : pageMonth.toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      });
  $("monthBack").setAttribute(
    "aria-label",
    monthPicker ? "Previous year" : "Previous month",
  );
  $("monthNext").setAttribute(
    "aria-label",
    monthPicker ? "Next year" : "Next month",
  );
  $("period").textContent = !fromDay
    ? "Select a start date"
    : !toDay
      ? shortDay(fromDay) + " · Choose end date"
      : shortDay(fromDay) + " – " + shortDay(toDay);
  $("applyDates").disabled = !fromDay || monthPicker;
  if (monthPicker) {
    for (let i = 0; i < 12; i++) {
      const b = document.createElement("button");
      b.textContent = new Date(year, i, 1).toLocaleDateString(undefined, {
        month: "short",
      });
      b.classList.toggle("edge", i === month);
      b.onclick = () => {
        pageMonth = new Date(year, i, 1);
        monthPicker = false;
        drawCalendar();
      };
      days.append(b);
    }
    return;
  }
  for (let i = 0; i < 7; i++) {
    const label = document.createElement("span");
    label.textContent = new Date(2024, 0, 7 + i).toLocaleDateString(undefined, {
      weekday: "narrow",
    });
    days.append(label);
  }
  for (let i = 0; i < pageMonth.getDay(); i++)
    days.append(document.createElement("span"));
  const today = new Date().toDateString();
  for (let i = 1; i <= new Date(year, month + 1, 0).getDate(); i++) {
    const day = new Date(year, month, i);
    const b = document.createElement("button");
    b.textContent = i;
    b.setAttribute("aria-label", shortDay(day));
    if (day.toDateString() === today) b.setAttribute("aria-current", "date");
    const edge = (fromDay && +day === +fromDay) || (toDay && +day === +toDay);
    const selected = edge || (fromDay && toDay && day > fromDay && day < toDay);
    b.setAttribute("aria-pressed", String(!!selected));
    if (edge) b.classList.add("edge");
    b.onclick = () => {
      if (!fromDay || toDay) {
        fromDay = day;
        toDay = null;
      } else if (day < fromDay) {
        toDay = fromDay;
        fromDay = day;
      } else toDay = day;
      drawCalendar(day);
      days.querySelectorAll("button")[i - 1]?.focus({ preventScroll: true });
    };
    days.append(b);
  }
  drawSelection(days, clicked);
}

// One continuous band per week. The number of cells controls each week's
// share of the sweep, including partial weeks at the month boundaries.
function drawSelection(days, clicked) {
  const cells = [...days.querySelectorAll('button[aria-pressed="true"]')];
  if (!cells.length) return;
  const backwards = clicked && toDay && +clicked === +fromDay;
  const animate = clicked && !reduced.matches;
  const duration = Math.min(320, 130 + cells.length * 10);
  if (cells.length > 1 || (toDay && +fromDay !== +toDay)) {
    const weeks = new Map();
    for (const cell of cells) {
      const index = pageMonth.getDay() + Number(cell.textContent) - 1;
      const row = 2 + Math.floor(index / 7);
      if (!weeks.has(row)) weeks.set(row, { col: 1 + (index % 7), length: 0 });
      weeks.get(row).length++;
    }
    let elapsed = 0;
    const rows = [...weeks];
    if (backwards) rows.reverse();
    for (const [row, { col, length }] of rows) {
      const band = document.createElement("div");
      band.className = "weekBand";
      band.setAttribute("aria-hidden", "true");
      band.style.gridRow = row + " / span 1";
      band.style.gridColumn = col + " / span " + length;
      days.append(band);
      if (!animate) continue;
      const ms = (duration * length) / cells.length;
      band.style.transformOrigin = backwards ? "right" : "left";
      band.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
        delay: elapsed,
        duration: ms,
        fill: "backwards",
        easing: "cubic-bezier(.28,.15,.52,1)",
      });
      elapsed += ms;
    }
  }
  if (animate) {
    const end = backwards ? cells[0] : cells.at(-1);
    end.animate(
      [
        { transform: "scale(.84)", opacity: 0.52 },
        { transform: "scale(1)", opacity: 1 },
      ],
      {
        duration: 175,
        delay: cells.length > 1 ? duration * 0.68 : 0,
        easing: gridCurve,
        fill: "backwards",
      },
    );
  }
}
function wireCalendar() {
  const panel = $("dates");
  panel.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    fromDay = rangeStart !== null ? new Date(rangeStart * 1000) : null;
    toDay = rangeEnd !== null ? new Date(rangeEnd * 1000 - 1) : null;
    const d =
      fromDay ||
      new Date((items[firstVisible]?.time || Date.now() / 1000) * 1000);
    pageMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    monthPicker = false;
    drawCalendar();
    requestAnimationFrame(() => {
      if (!panel.matches(":popover-open")) return;
      const rect = $("calendar").getBoundingClientRect();
      panel.style.left =
        Math.max(12, Math.min(innerWidth - panel.offsetWidth - 12, rect.left)) +
        "px";
      panel.style.top = rect.bottom + 8 + "px";
      sheetMotion(
        panel,
        (p) => "translateY(" + -5 * (1 - p) + "px)",
        165,
        0.45,
      );
    });
  });
  $("monthTitle").onclick = () => {
    monthPicker = !monthPicker;
    drawCalendar();
  };
  for (const [id, step] of [
    ["monthBack", -1],
    ["monthNext", 1],
  ])
    $(id).onclick = () => {
      pageMonth.setMonth(pageMonth.getMonth() + step * (monthPicker ? 12 : 1));
      drawCalendar();
    };
  $("unfilter").onclick = () => applyRange(null, null);
  $("applyDates").onclick = () => applyRange(fromDay, toDay || fromDay);
  window.addEventListener("resize", () => panel.hidePopover());
}

let railTimer, railStamp;
function syncRail(sc) {
  const span = sc.scrollHeight - sc.clientHeight;
  $("rail").hidden = span <= 0;
  if (span <= 0) return;
  const fraction = sc.scrollTop / span;
  $("scrub").value = Math.round(fraction * 10000);
  $("railDate").style.top =
    14 + fraction * ($("rail").clientHeight - 28) + "px";
  const stamp = items[firstVisible]?.time;
  if (railStamp !== stamp) {
    railStamp = stamp;
    const text = stamp
      ? new Date(stamp * 1000).toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        })
      : "Undated";
    $("railDate").textContent = text;
    $("scrub").setAttribute("aria-valuetext", text);
  }
}
function wireRail() {
  const sc = $("scroll"),
    rail = $("rail"),
    thumb = $("scrub");
  thumb.oninput = () => {
    sc.scrollTop =
      (Number(thumb.value) / 10000) * (sc.scrollHeight - sc.clientHeight);
    syncRail(sc);
  };
  thumb.onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(e.key)) return;
    e.preventDefault();
    const delta = e.key.startsWith("Page") ? sc.clientHeight : layout.step;
    sc.scrollTop += e.key.endsWith("Up") ? -delta : delta;
  };
  sc.addEventListener(
    "scroll",
    () => {
      rail.classList.add("moving");
      clearTimeout(railTimer);
      railTimer = setTimeout(() => rail.classList.remove("moving"), 750);
    },
    { passive: true },
  );
}

let currentVideo,
  hideTimer,
  volume = 1,
  muted = false,
  speed = 1;
function clockLabel(seconds) {
  const t = Math.max(0, Math.floor(seconds || 0));
  return (
    (t >= 3600 ? Math.floor(t / 3600) + ":" : "") +
    String(Math.floor(t / 60) % 60).padStart(t >= 3600 ? 2 : 1, "0") +
    ":" +
    String(t % 60).padStart(2, "0")
  );
}
function glyph(id, name, label) {
  const b = $(id);
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = svg(name);
}
function progress(input, v) {
  input.value = v;
  input.style.setProperty("--played", v * 100 + "%");
}
function wakePlayer() {
  $("stage").classList.remove("quiet");
  clearTimeout(hideTimer);
  if (currentVideo && !currentVideo.paused)
    hideTimer = setTimeout(() => $("stage").classList.add("quiet"), 2300);
}
let seekFrame = null;
function stopSeekFrame() {
  if (seekFrame !== null) cancelAnimationFrame(seekFrame);
  seekFrame = null;
}
function stopPlayback() {
  stopSeekFrame();
  clearTimeout(hideTimer);
  const old = currentVideo;
  currentVideo = null;
  if (old) {
    old.onerror = old.onloadedmetadata = null;
    old.pause();
    old.removeAttribute("src");
    old.load();
  }
  clearTimeout(feedbackTimer);
  $("playerValue").hidden = true;
  $("player").hidden = true;
  $("stage").classList.remove("quiet");
}
function updateSound() {
  if (!currentVideo) return;
  currentVideo.volume = volume;
  currentVideo.muted = muted;
  const silent = muted || !volume;
  glyph(
    "mute",
    silent ? "volume-cross" : "volume-loud",
    silent ? "Unmute" : "Mute",
  );
  progress($("loudness"), muted ? 0 : volume);
}
function seekBy(seconds) {
  const v = currentVideo;
  if (v && Number.isFinite(v.duration))
    v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + seconds));
  wakePlayer();
}
function togglePlay() {
  const v = currentVideo;
  if (!v) return;
  if (v.paused) v.play().catch(() => wakePlayer());
  else v.pause();
}
function attachPlayer(v) {
  currentVideo = v;
  $("player").hidden = false;
  v.playbackRate = speed;
  updateSound();
  const seek = $("seek");
  let lastSecond = -1,
    lastDuration = -1;
  // Read the media clock on display frames. The clock already accounts for
  // speed changes and stalls, so no extrapolation or CSS delay is needed.
  function updateTime() {
    if (v !== currentVideo) return;
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const time = v.currentTime;
    if (!seek.matches(":active"))
      progress(seek, duration ? Math.min(1, time / duration) : 0);
    if (Math.floor(time) === lastSecond && duration === lastDuration) return;
    lastSecond = Math.floor(time);
    lastDuration = duration;
    const elapsed = clockLabel(time),
      total = clockLabel(duration);
    $("elapsed").textContent = elapsed;
    $("duration").textContent = total;
    seek.setAttribute("aria-valuetext", elapsed + " of " + total);
  }
  function frame() {
    seekFrame = null;
    if (v !== currentVideo) return;
    updateTime();
    if (!v.paused && !v.ended) seekFrame = requestAnimationFrame(frame);
  }
  function syncPlayback() {
    if (v !== currentVideo) return;
    stopSeekFrame();
    frame();
  }
  const updateState = () => {
    if (v !== currentVideo) return;
    syncPlayback();
    glyph(
      "playPause",
      v.ended ? "restart" : v.paused ? "play-bold" : "pause-bold",
      v.ended ? "Replay" : v.paused ? "Play" : "Pause",
    );
    wakePlayer();
  };
  v.onplaying = v.onseeked = syncPlayback;
  v.ontimeupdate = () => {
    if (seekFrame === null) updateTime();
  };
  v.ondurationchange = v.onseeking = updateTime;
  v.onwaiting = () => {
    if (v === currentVideo) stopSeekFrame();
  };
  v.onpause = v.onplay = v.onended = updateState;
  v.onclick = togglePlay;
  updateState();
}
function playbackKeys(e) {
  if (!currentVideo) return false;
  if (e.target instanceof HTMLInputElement) return true;
  if (e.code === "Space" && !(e.target instanceof HTMLButtonElement))
    togglePlay();
  else if (e.key === "ArrowRight") seekBy(5);
  else if (e.key === "ArrowLeft") seekBy(-5);
  else if (e.key.toLowerCase() === "m") $("mute").click();
  else if (e.key.toLowerCase() === "f") $("expand").click();
  else return false;
  e.preventDefault();
  return true;
}
// Keep the actual audio level and seek position in lockstep with the pointer.
// Animate the feedback independently, including changes made by keyboard.
let feedbackTimer;
function rangeFeedback(input) {
  const bubble = $("playerValue");
  const isVolume = input.id === "loudness";
  const fraction = Number(input.value);
  const text = isVolume
    ? Math.round(100 * fraction) + "%"
    : clockLabel(fraction * (currentVideo?.duration || 0));
  input.setAttribute("aria-valuetext", text);
  const rect = input.getBoundingClientRect(),
    panel = $("player").getBoundingClientRect();
  const x = rect.left - panel.left + 5.5 + fraction * (rect.width - 11);
  bubble.style.left = Math.min(panel.width - 34, Math.max(34, x)) + "px";
  bubble.textContent = text;
  if (bubble.hidden || bubble.dataset.source !== input.id) {
    bubble.hidden = false;
    bubble.dataset.source = input.id;
    sheetMotion(
      bubble,
      (p) =>
        "translate(-50%," +
        (1 - p) * 5 +
        "px) scale(" +
        (0.94 + 0.06 * p) +
        ")",
      165,
      0,
    );
  }
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    bubble.hidden = true;
  }, 700);
}
function respondToPress(input) {
  if (reduced.matches) return;
  input.getAnimations().forEach((a) => a.cancel());
  input.animate(
    [
      { transform: "scaleY(1)" },
      { transform: "scaleY(1.32)", offset: 0.32 },
      { transform: "scaleY(1)" },
    ],
    { duration: 245, easing: "cubic-bezier(.25,.7,.35,1)" },
  );
}
function showSpeed() {
  const button = $("speed"),
    value = button.querySelector("span");
  const old = value.textContent;
  value.textContent = speed + "×";
  button.setAttribute("aria-label", "Playback speed " + speed + " times");
  button.querySelector(".oldSpeed")?.remove();
  if (reduced.matches) return;
  const ghost = document.createElement("span");
  ghost.className = "oldSpeed";
  ghost.textContent = old;
  ghost.setAttribute("aria-hidden", "true");
  button.append(ghost);
  const exit = ghost.animate(
    [
      { transform: "translateY(0)", opacity: 1 },
      { transform: "translateY(-8px)", opacity: 0 },
    ],
    { duration: 125, easing: "ease-out", fill: "forwards" },
  );
  exit.onfinish = () => ghost.remove();
  sheetMotion(value, (p) => "translateY(" + (1 - p) * 9 + "px)", 225, 0);
}
function wirePlayer() {
  for (const id of ["loudness", "seek"]) {
    const input = $(id);
    input.addEventListener("pointerdown", () => respondToPress(input));
    input.addEventListener("keydown", (e) => {
      if (e.key.startsWith("Arrow")) respondToPress(input);
    });
    input.addEventListener("input", () => rangeFeedback(input));
  }
  $("stage").onpointermove = wakePlayer;
  $("stage").onpointerdown = wakePlayer;
  $("viewer").addEventListener("cancel", (e) => {
    if (document.fullscreenElement) {
      e.preventDefault();
      document.exitFullscreen();
    }
  });
  $("playPause").onclick = togglePlay;
  $("mute").onclick = () => {
    if (!volume) {
      volume = 1;
      muted = false;
    } else muted = !muted;
    updateSound();
    respondToPress($("loudness"));
    rangeFeedback($("loudness"));
  };
  $("loudness").oninput = (e) => {
    volume = Number(e.target.value);
    muted = false;
    updateSound();
  };
  $("seek").oninput = (e) => {
    if (currentVideo && Number.isFinite(currentVideo.duration)) {
      progress(e.target, Number(e.target.value));
      currentVideo.currentTime = Number(e.target.value) * currentVideo.duration;
    }
  };
  $("rewind").onclick = () => seekBy(-10);
  $("forward").onclick = () => seekBy(10);
  $("speed").onclick = () => {
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
    speed = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
    if (currentVideo) currentVideo.playbackRate = speed;
    showSpeed();
  };
  $("expand").onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await $("stage").requestFullscreen();
    } catch {
      notice("Full screen unavailable");
    }
  };
  document.addEventListener("fullscreenchange", () => {
    glyph(
      "expand",
      document.fullscreenElement ? "quit-full-screen" : "full-screen",
      document.fullscreenElement ? "Exit full screen" : "Full screen",
    );
    wakePlayer();
  });
}
function initControls() {
  wireCalendar();
  wireRail();
  wirePlayer();
}
