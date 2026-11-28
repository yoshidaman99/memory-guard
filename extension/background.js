import { MEMORY_STEP, debounce, getSettings, isKept, memoryUse, onSettingsChanged, overLimit, saveSettings, sleepTabs, sleepable, tabCount } from "./rules.js";

const CHECK = "check";
const MEMORY_STEP_GAP = 50_000; // ms between memory steps: under the 60 s alarm, well over event bursts
// sRGB copies of tokens.css values: the badge cannot read CSS.
const BADGE = {
  on: { color: "#68b2ee", text: "#0d1a26" }, // --color-cool
  off: { color: "#4c5359", text: "#eef0f2" } // --color-rule-2, --color-ink
};
const icons = (state) => Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${state}-${size}.png`]));

// Many tab events arrive together; act once they settle.
const schedule = debounce(refresh, 400);

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // People updating from an earlier version already know the popup: no welcome card for them.
  if (reason === "update") chrome.storage.local.set({ guide_seen_v1: true });
  start();
});
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener((alarm) => alarm.name === CHECK && refresh());
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle") await saveSettings({ enabled: !(await getSettings()).enabled });
});
onSettingsChanged(schedule);
for (const event of ["onCreated", "onRemoved", "onReplaced", "onActivated"]) chrome.tabs[event].addListener(schedule);
chrome.tabs.onUpdated.addListener((id, change) => {
  if ("discarded" in change || "url" in change || "audible" in change || "pinned" in change) schedule();
});

function start() {
  chrome.alarms.create(CHECK, { periodInMinutes: 1 });
  schedule();
}

async function refresh() {
  const [settings, tabs] = await Promise.all([getSettings(), chrome.tabs.query({})]);
  await holdKeptSites(tabs, settings);
  const slept = settings.enabled ? await enforce(tabs, settings) : 0;
  await showState(settings.enabled, tabs.filter((tab) => tab.discarded).length + slept);
}

// Kept sites are also hidden from Brave's own Memory Saver. Only tabs this extension held are
// released again, so a hold set by anything else is left alone.
async function holdKeptSites(tabs, settings) {
  const { held = [] } = await chrome.storage.session.get("held");
  const was = new Set(held);
  const now = new Set();
  const updates = [];
  for (const tab of tabs) {
    if (isKept(tab, settings)) {
      if (tab.autoDiscardable) updates.push(chrome.tabs.update(tab.id, { autoDiscardable: false }));
      if (tab.autoDiscardable || was.has(tab.id)) now.add(tab.id);
    } else if (was.has(tab.id)) {
      updates.push(chrome.tabs.update(tab.id, { autoDiscardable: true }));
    }
  }
  await Promise.allSettled(updates);
  if (now.size !== was.size || [...now].some((id) => !was.has(id))) await chrome.storage.session.set({ held: [...now] });
}

async function enforce(tabs, settings) {
  const candidates = sleepable(tabs, settings);
  const chosen = new Set();
  const rest = () => candidates.filter((tab) => !chosen.has(tab));

  if (settings.idleMinutes) {
    const cutoff = Date.now() - settings.idleMinutes * 60_000;
    for (const tab of candidates) if (tab.lastAccessed && tab.lastAccessed <= cutoff) chosen.add(tab);
  }
  if (settings.maxAwake) {
    const over = tabs.filter((tab) => !tab.discarded).length - chosen.size - settings.maxAwake;
    rest().slice(0, Math.max(0, over)).forEach((tab) => chosen.add(tab));
  }
  // One memory step a minute, on the minute alarm: each sleep fires tab events that run this again,
  // and freed memory takes a moment to show in the reading. The slack lets an alarm that fires a
  // little early still take its step.
  if (overLimit(await memoryUse(), settings)) {
    const now = Date.now();
    const { memoryStepAt = 0 } = await chrome.storage.session.get("memoryStepAt");
    const step = rest().slice(0, MEMORY_STEP);
    if (step.length && now - memoryStepAt >= MEMORY_STEP_GAP) {
      step.forEach((tab) => chosen.add(tab));
      await chrome.storage.session.set({ memoryStepAt: now });
    }
  }
  return sleepTabs([...chosen]);
}

let shown = "";
async function showState(on, asleep) {
  const key = `${on}:${asleep}`;
  if (key === shown) return;
  shown = key;
  const badge = on ? BADGE.on : BADGE.off;
  await Promise.all([
    chrome.action.setIcon({ path: icons(on ? "on" : "off") }),
    chrome.action.setBadgeText({ text: on ? String(asleep || "") : "off" }),
    chrome.action.setBadgeBackgroundColor({ color: badge.color }),
    chrome.action.setBadgeTextColor({ color: badge.text }),
    chrome.action.setTitle({
      title: on ? `Memory Guard is on. ${tabCount(asleep)} asleep.` : "Memory Guard is off. No tabs are put to sleep."
    })
  ]);
}

schedule();
