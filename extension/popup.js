import { MEMORY_STEP, STATES, debounce, getSettings, memoryUse, onSettingsChanged, overLimit, placeOf, saveSettings, siteOf, sleepTabs, sleepable, stateOf, tabCount } from "./rules.js";

const $ = (id) => document.getElementById(id);
const selects = [...document.querySelectorAll("select[name]")];
const GB = 1024 ** 3;
const GUIDE_SEEN = "guide_seen_v1";
let settings;
let tabsById = new Map();
let note = ""; // a short-lived message that takes the status line's place

function renderStatus() {
  $("status").textContent = note || (settings.enabled ? "Idle tabs sleep to save memory." : "Off. No tabs are put to sleep.");
}

function renderSettings() {
  const on = settings.enabled;
  document.body.dataset.on = on;
  $("power").setAttribute("aria-checked", on);
  $("power-label").textContent = on ? "On" : "Off";
  renderStatus();
  for (const select of selects) select.value = String(settings[select.name]);
  $("pinned").checked = settings.keepPinned;

  // The summary reuses the chosen options' own words.
  const [idle, max, limit] = selects.map((select) => (select.value === "0" ? "" : select.selectedOptions[0].text));
  const parts = [idle && `after ${idle}`, max && `${max} awake`, limit && `${limit} memory`].filter(Boolean);
  $("limits-summary").textContent = parts.length ? parts.join(", ") : "no limits";

  const rows = settings.keepSites.map((site) => {
    const row = $("kept-row").content.firstElementChild.cloneNode(true);
    row.querySelector(".kept-site").textContent = site;
    const remove = row.querySelector("button");
    remove.dataset.site = site;
    remove.setAttribute("aria-label", `Remove ${site}`);
    return row;
  });
  $("kept-list").replaceChildren(...rows);
  $("kept-empty").hidden = rows.length > 0;
}

async function renderMemory() {
  const memory = await memoryUse();
  const limit = settings.memoryLimit;
  const acting = settings.enabled && overLimit(memory, settings);
  const style = document.body.style;
  style.setProperty("--used", memory ? memory.percent / 100 : 0);
  style.setProperty("--limit", limit / 100);
  document.body.dataset.limit = Boolean(limit);
  document.body.dataset.over = acting;
  $("mem-used").textContent = memory ? `${memory.percent}%` : "Reading unavailable";
  $("mem-used").classList.toggle("reading--none", !memory);
  $("mem-detail").textContent = memory ? `${(memory.usedBytes / GB).toFixed(1)} of ${(memory.capacity / GB).toFixed(1)} GB` : "";
  $("limit-note").textContent = !limit
    ? "No memory limit set"
    : acting
      ? `Over your ${limit}% limit: ${MEMORY_STEP} tabs sleep each minute`
      : `Your limit: ${limit}%`;
}

async function renderTabs() {
  const tabs = await chrome.tabs.query({});
  tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
  const asleep = tabs.filter((tab) => tab.discarded).length;
  $("awake").textContent = tabs.length - asleep;
  $("asleep").textContent = asleep;
  renderCloseAsleep();

  const rows = tabs.map((tab) => {
    const row = $("tab-row").content.firstElementChild.cloneNode(true);
    const site = siteOf(tab);
    const state = stateOf(tab, settings);
    const place = placeOf(tab);
    const name = tab.title || place || "New tab";
    row.dataset.state = state;
    row.dataset.id = tab.id;
    row.querySelector(".tab-icon").src = `_favicon/?pageUrl=${encodeURIComponent(tab.url || "")}&size=16`;
    row.querySelector(".tab-title").textContent = name;
    row.querySelector(".tab-site").textContent = place;
    row.querySelector(".tab-state").textContent = STATES[state];

    row.querySelector(".tab-open").dataset.tip = `Go to ${name}`;

    const keep = row.querySelector(".keep");
    const kept = settings.keepSites.includes(site);
    keep.setAttribute("aria-pressed", kept);
    keep.dataset.tip = !site ? "Only websites can be kept awake" : kept ? `Stop keeping ${site} awake` : `Keep ${site} awake`;
    keep.setAttribute("aria-label", keep.dataset.tip);
    keep.disabled = !site;

    const sleep = row.querySelector(".sleep");
    sleep.dataset.tip = state === "open" ? "You are on this tab, so it stays awake" : state === "asleep" ? "Wake this tab" : "Put this tab to sleep";
    sleep.setAttribute("aria-label", state === "asleep" ? `Wake ${name}` : `Put ${name} to sleep`);
    sleep.disabled = state === "open";

    const close = row.querySelector(".close");
    close.dataset.tip = "Close this tab";
    close.setAttribute("aria-label", `Close ${name}`);
    return row;
  });
  $("tab-list").replaceChildren(...rows);
  retip();
}

// Shows a message in the status line for a few seconds; a newer message replaces it.
let noteTimer;
function say(text, ms = 5000) {
  note = text;
  renderStatus();
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    note = "";
    renderStatus();
  }, ms);
}

// Brave keeps closed tabs in its history, so Ctrl+Shift+T brings one back: no confirm step needed.
async function closeTab(tab) {
  try {
    await chrome.tabs.remove(tab.id);
    const name = tab.title || placeOf(tab) || "New tab";
    say(`Closed “${name.length > 40 ? `${name.slice(0, 39)}…` : name}”. Ctrl+Shift+T reopens it.`, 8000);
  } catch {
    say("That tab could not be closed.");
  }
}

// Sleeping tabs the "Close sleeping" button closes. Pinned tabs are left alone: pinning is a choice to keep them.
const closable = () => [...tabsById.values()].filter((tab) => tab.discarded && !tab.pinned);

// Closing many tabs at once takes two clicks: the first asks, the second (within 4 seconds) closes.
// The list redraws often while pages load, so the asking state lives here, not in the button.
let confirming = false;
let confirmTimer;
function setConfirming(on) {
  confirming = on;
  clearTimeout(confirmTimer);
  if (on) confirmTimer = setTimeout(() => setConfirming(false), 4000);
  renderCloseAsleep();
}
function renderCloseAsleep() {
  const button = $("close-asleep");
  const n = closable().length;
  button.hidden = n === 0;
  button.toggleAttribute("data-confirm", confirming && n > 0);
  button.querySelector(".head-btn-label").textContent = confirming ? `Close ${n}?` : "Close asleep";
  button.setAttribute("aria-label", confirming ? `Click again to close ${tabCount(n)}` : `Close ${tabCount(n)} that are asleep`);
}

$("close-asleep").addEventListener("click", async () => {
  await renderTabs(); // the list redraws on a delay; count from Brave's tabs as they are now
  if (!confirming) return setConfirming(true);
  const ids = closable().map((tab) => tab.id);
  setConfirming(false);
  try {
    await chrome.tabs.remove(ids);
    say(`Closed ${tabCount(ids.length)}. History (Ctrl+H) still has them.`, 8000);
  } catch {
    say("Some sleeping tabs could not be closed.");
  }
});

function setKept(site, keep) {
  const keepSites = settings.keepSites.filter((s) => s !== site);
  if (keep) keepSites.push(site);
  return saveSettings({ keepSites });
}

// One listener per list: rows are rebuilt often, so their buttons are not wired one by one.
$("tab-list").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  const tab = button && tabsById.get(Number(button.closest(".tab").dataset.id));
  if (!tab || button.disabled) return;
  if (button.classList.contains("tab-open")) {
    chrome.tabs.update(tab.id, { active: true });
    chrome.windows.update(tab.windowId, { focused: true });
  } else if (button.classList.contains("close")) {
    closeTab(tab);
  } else if (button.classList.contains("keep")) {
    setKept(siteOf(tab), button.getAttribute("aria-pressed") !== "true");
  } else if (tab.discarded) {
    chrome.tabs.reload(tab.id);
  } else {
    sleepTabs([tab]);
  }
});
$("kept-list").addEventListener("click", (event) => {
  const site = event.target.closest("button")?.dataset.site;
  if (site) setKept(site, false);
});

// Tooltips. Buttons carry their help text in `title`; the first hover moves it to data-tip so Brave's own
// slow tooltip never shows twice, and this one appears after a short pause, inside the popup.
const tip = $("tip");
let tipFor = null;
let tipTimer;
const tipText = (el) => {
  if (el.title) {
    el.dataset.tip = el.title;
    el.removeAttribute("title");
  }
  return el.dataset.tip;
};
function placeTip() {
  const text = tipFor?.isConnected && tipText(tipFor);
  if (!text) return hideTip();
  tip.textContent = text;
  tip.hidden = false;
  const r = tipFor.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const gap = 6;
  const edge = document.body.getBoundingClientRect(); // the popup itself, even when opened as a wide tab
  const below = r.bottom + gap + t.height <= Math.min(innerHeight, edge.bottom) - 4;
  tip.style.top = `${below ? r.bottom + gap : r.top - gap - t.height}px`;
  tip.style.left = `${Math.min(Math.max(edge.left + 8, r.left + r.width / 2 - t.width / 2), Math.min(innerWidth, edge.right) - 8 - t.width)}px`;
}
function showTip(el, delay) {
  if (el === tipFor && !tip.hidden) return;
  hideTip();
  tipFor = el;
  tipTimer = setTimeout(placeTip, delay);
}
function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  tip.hidden = true;
}
const tipped = (target) => target.closest?.("[title], [data-tip]");
// The tab list is rebuilt while pages load; keep the tooltip on whatever is under the pointer now.
let pointer = null;
document.addEventListener("pointermove", (event) => (pointer = { x: event.clientX, y: event.clientY }));
function retip(delay = 0) {
  if (!pointer || (tipFor && tipFor.isConnected)) return;
  const el = tipped(document.elementFromPoint(pointer.x, pointer.y) || document.body);
  if (el) showTip(el, delay);
}
document.addEventListener("pointerover", (event) => {
  const el = tipped(event.target);
  if (el) showTip(el, 350);
  else if (tipFor) hideTip();
});
document.addEventListener("pointerleave", () => {
  pointer = null;
  hideTip();
});
document.addEventListener("focusin", (event) => {
  const el = tipped(event.target);
  if (el?.matches(":focus-visible")) showTip(el, 0);
  else hideTip();
});
document.addEventListener("focusout", hideTip);
// Scrolling moves rows under a still pointer: hide, then name whatever settles under it.
document.addEventListener("scroll", () => {
  hideTip();
  retip(350);
}, true);
// A click can change what a button does (wake becomes sleep, Close asleep starts asking): re-read it.
document.addEventListener("click", () => setTimeout(() => tipFor && !tip.hidden && placeTip(), 0));

// The guide opens in a tab of its own, every time the button is pressed.
const openGuide = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("guide.html") });
  window.close();
};
$("guide").addEventListener("click", openGuide);
$("welcome-open").addEventListener("click", openGuide);
$("welcome-close").addEventListener("click", () => {
  $("welcome").hidden = true;
});

// Esc closes the settings and brings the tab list back.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("settings").open) {
    event.preventDefault();
    $("settings").open = false;
    $("settings").querySelector("summary").focus();
  }
});
$("settings").addEventListener("toggle", () => {
  $("settings").querySelector("summary").dataset.tip = $("settings").open ? "Close the settings (Esc)" : "Change the limits and kept sites";
});

$("power").addEventListener("click", () => saveSettings({ enabled: !settings.enabled }));
for (const select of selects) select.addEventListener("change", () => saveSettings({ [select.name]: Number(select.value) }));
$("pinned").addEventListener("change", (event) => saveSettings({ keepPinned: event.target.checked }));
$("sleep-now").addEventListener("click", async () => {
  const slept = await sleepTabs(sleepable(await chrome.tabs.query({}), settings));
  say(slept ? `Put ${tabCount(slept)} to sleep.` : "Nothing to put to sleep.");
});

// Tab events arrive in bursts while pages load; redraw the list once they settle.
const rerenderTabs = debounce(renderTabs, 150);
onSettingsChanged((next) => {
  settings = next;
  renderSettings();
  renderMemory();
  renderTabs();
});
for (const event of ["onCreated", "onRemoved", "onActivated", "onReplaced"]) chrome.tabs[event].addListener(rerenderTabs);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (["discarded", "url", "audible", "pinned", "title", "favIconUrl"].some((key) => key in change)) rerenderTabs();
});

settings = await getSettings();
renderSettings();
// The welcome card shows on the first open only; it is marked seen as soon as it shows.
const { [GUIDE_SEEN]: seen } = await chrome.storage.local.get(GUIDE_SEEN);
if (!seen) {
  $("welcome").hidden = false;
  chrome.storage.local.set({ [GUIDE_SEEN]: true });
}
await Promise.all([renderMemory(), renderTabs()]);
setInterval(renderMemory, 2000);
