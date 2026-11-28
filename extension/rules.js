// Settings and the rules both the service worker and the popup use.

export const DEFAULTS = {
  enabled: true,
  idleMinutes: 30, // 0 means never
  maxAwake: 12, // 0 means no limit
  memoryLimit: 90, // percent of the computer's memory in use; 0 means never
  keepPinned: true,
  keepSites: []
};

// A tab's state: a code for styling and logic, and the words the popup shows.
export const STATES = {
  open: "open now",
  sound: "playing sound",
  kept: "kept awake",
  pinned: "pinned",
  awake: "awake",
  asleep: "asleep"
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...settings };
}

export async function saveSettings(patch) {
  const settings = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings });
  return settings;
}

export function onSettingsChanged(listener) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) listener({ ...DEFAULTS, ...changes.settings.newValue });
  });
}

// The site a tab is on: its host for web pages, "" for anything else (new tab, settings, blank).
export function siteOf(tab) {
  try {
    const url = new URL(tab.pendingUrl || tab.url || "");
    return /^https?:$/.test(url.protocol) ? url.hostname : "";
  } catch {
    return "";
  }
}

// What the popup names a tab's place: its site, or the page address without the scheme.
export const placeOf = (tab) => siteOf(tab) || (tab.url || "").replace(/^[a-z-]+:(\/\/)?/, "").split(/[/?#]/)[0];

export const isKept = (tab, settings) => settings.keepSites.includes(siteOf(tab));

// The state code of a tab. Every state but "awake" and "asleep" keeps the tab from sleeping.
export function stateOf(tab, settings) {
  if (tab.discarded) return "asleep";
  if (tab.active) return "open";
  if (tab.audible) return "sound";
  if (isKept(tab, settings)) return "kept";
  if (settings.keepPinned && tab.pinned) return "pinned";
  return "awake";
}

// Awake tabs the rules may put to sleep, least recently used first.
export function sleepable(tabs, settings) {
  const now = Date.now();
  return tabs
    .filter((tab) => stateOf(tab, settings) === "awake")
    .sort((a, b) => (a.lastAccessed || now) - (b.lastAccessed || now));
}

// Puts the tabs to sleep and returns how many went. A tab the browser refuses stays awake.
export async function sleepTabs(tabs) {
  const results = await Promise.allSettled(tabs.map((tab) => chrome.tabs.discard(tab.id)));
  return results.filter((result) => result.status === "fulfilled" && result.value).length;
}

// The computer's memory: percent in use and bytes, or null when it cannot be read.
export async function memoryUse() {
  try {
    const { capacity, availableCapacity } = await chrome.system.memory.getInfo();
    return { percent: Math.round((1 - availableCapacity / capacity) * 100), usedBytes: capacity - availableCapacity, capacity };
  } catch {
    return null;
  }
}

// Tabs put to sleep per minute while memory is over the limit.
export const MEMORY_STEP = 2;

export const overLimit = (memory, settings) => Boolean(settings.memoryLimit && memory && memory.percent >= settings.memoryLimit);

export const tabCount = (n) => `${n} ${n === 1 ? "tab" : "tabs"}`;

export function debounce(fn, ms) {
  let timer;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}
