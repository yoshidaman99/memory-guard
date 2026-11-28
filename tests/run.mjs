// End-to-end checks for Memory Guard in a real Brave (or Chrome) with the extension loaded.
// Run: node tests/run.mjs   (set BROWSER=<path to brave.exe or chrome> to override)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { BROWSER, Cdp, until, wait } from "./brave.mjs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(ROOT, "extension");
const DEBUG_PORT = 9341;

const results = [];
function check(name, pass, detail = "") {
  results.push(Boolean(pass));
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

function startServer() {
  return new Promise((ready) => {
    const server = createServer((request, response) => {
      if (request.url.endsWith(".ico")) {
        response.writeHead(204);
        return response.end();
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<!doctype html><title>Page ${request.url.replace(/\W/g, "")}</title><p>${request.url.replace(/\W/g, "")}</p>`);
    });
    server.listen(0, "127.0.0.1", () => ready(server));
  });
}

async function main() {
  if (!BROWSER) throw new Error("Brave not found; set BROWSER to its path");
  const server = await startServer();
  const port = server.address().port;
  const profile = mkdtempSync(join(tmpdir(), "memory-guard-test-"));
  const errors = [];
  const browser = spawn(
    BROWSER,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--load-extension=${EXTENSION}`,
      `--disable-extensions-except=${EXTENSION}`,
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank"
    ],
    { stdio: "ignore" }
  );

  let cdp;
  try {
    const version = await until(async () => (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json(), 40000);
    cdp = new Cdp(version.webSocketDebuggerUrl);
    await cdp.open();
    const labels = new Map();
    cdp.listeners.push((message) => {
      const label = labels.get(message.sessionId);
      if (!label) return;
      if (message.method === "Runtime.exceptionThrown" || (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")) {
        errors.push(`${label}: ${JSON.stringify(message.params).slice(0, 300)}`);
      }
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") errors.push(`${label}: ${message.params.entry.text}`);
    });

    const worker = await until(async () => {
      const { targetInfos } = await cdp.send("Target.getTargets");
      return targetInfos.find((t) => t.type === "service_worker" && t.url.endsWith("/background.js"));
    }, 15000);
    check("Extension loads and its service worker starts", worker);
    if (!worker) throw new Error("extension did not load");
    const extensionId = new URL(worker.url).host;
    const { sessionId: ws } = await cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    labels.set(ws, "service worker");
    await cdp.send("Runtime.enable", {}, ws);
    const w = (expression) => cdp.evaluate(ws, expression);
    await until(() => w("Boolean(chrome.tabs && chrome.action)"));

    const setSettings = (patch) => w(`chrome.storage.local.get("settings").then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, ...${JSON.stringify(patch)} } }))`);
    const testTabs = () => w(`chrome.tabs.query({}).then((tabs) => tabs.filter((t) => /:${port}\\//.test(t.url)).map((t) => ({ id: t.id, url: t.url, discarded: t.discarded, active: t.active, autoDiscardable: t.autoDiscardable })))`);
    const awake = async () => (await testTabs()).filter((t) => !t.discarded).length;
    const badge = () => w(`Promise.all([chrome.action.getBadgeText({}), chrome.action.getTitle({})]).then(([text, title]) => ({ text, title }))`);
    const wakeAll = async () => {
      await w(`chrome.tabs.query({ discarded: true }).then((tabs) => Promise.all(tabs.map((t) => chrome.tabs.reload(t.id))))`);
      await until(async () => (await awake()) === 6);
    };

    const manifest = await w("chrome.runtime.getManifest()");
    check("Alt+Shift+M is the on/off shortcut", manifest.commands?.toggle?.suggested_key?.default === "Alt+Shift+M");
    check("No site access is requested and nothing is injected into pages", !manifest.host_permissions && !manifest.content_scripts);

    // Start with every rule off so tabs open undisturbed.
    await setSettings({ enabled: true, idleMinutes: 0, maxAwake: 0, memoryLimit: 0, keepPinned: true, keepSites: [] });
    await wait(800);
    const on = await badge();
    check("On: the toolbar title says it is on", /is on/.test(on.title), on.title);
    check("On: no badge while no tab sleeps", on.text === "", JSON.stringify(on.text));

    for (const host of ["127.0.0.1", "127.0.0.1", "127.0.0.1", "127.0.0.1", "localhost", "localhost"]) {
      await cdp.send("Target.createTarget", { url: `http://${host}:${port}/p${Math.random().toString(36).slice(2, 6)}`, background: true });
    }
    await until(async () => (await testTabs()).length === 6);
    await wait(1200);
    check("Six test tabs open and stay awake with every rule off", (await awake()) === 6);

    // Cap rule.
    await setSettings({ maxAwake: 4 });
    const capped = await until(async () => {
      const total = await w("chrome.tabs.query({ discarded: false }).then((t) => t.length)");
      return total <= 4 ? total : 0;
    });
    check("Awake-tab cap: at most 4 tabs stay awake", capped && capped <= 4, `awake ${capped}`);
    const onBadge = await until(async () => {
      const b = await badge();
      return Number(b.text) > 0 ? b : null;
    });
    check("On: the badge counts sleeping tabs", onBadge && /\d+ tabs? asleep/.test(onBadge.title), JSON.stringify(onBadge));

    // Kept sites are never put to sleep and are hidden from Brave's own Memory Saver.
    await setSettings({ maxAwake: 0 });
    await wakeAll();
    await setSettings({ keepSites: ["localhost"], maxAwake: 1 });
    await wait(1500);
    const kept = (await testTabs()).filter((t) => t.url.includes("localhost"));
    check("Kept site: its tabs stay awake under a cap of 1", kept.length === 2 && kept.every((t) => !t.discarded), JSON.stringify(kept.map((t) => t.discarded)));
    check("Kept site: its tabs are hidden from Brave's Memory Saver", kept.every((t) => t.autoDiscardable === false));
    await setSettings({ keepSites: [], maxAwake: 0 });
    await wait(1000);
    check("Removing a kept site hands its tabs back to Memory Saver", (await testTabs()).filter((t) => t.url.includes("localhost")).every((t) => t.autoDiscardable === true));

    // Idle rule (a 3 second limit stands in for minutes).
    await wakeAll();
    await wait(3500);
    await setSettings({ idleMinutes: 0.05 });
    const idled = await until(async () => (await awake()) === 0);
    check("Idle rule: tabs unused past the limit go to sleep", idled, `awake ${await awake()}`);
    await setSettings({ idleMinutes: 0 });

    // Memory rule: a 1% limit is always passed, so two tabs sleep, then no more for a minute.
    await wakeAll();
    await setSettings({ memoryLimit: 1 });
    check("Memory rule: two least recently used tabs sleep when memory is over the limit", await until(async () => (await awake()) === 4), `awake ${await awake()}`);
    await setSettings({ keepPinned: false }); // a settings change runs the rules again
    await wait(4000);
    check("Memory rule: no more than two tabs a minute (tab events do not repeat it)", (await awake()) === 4, `awake ${await awake()}`);
    await setSettings({ memoryLimit: 0, keepPinned: true });

    // Off: nothing sleeps, and the icon says so.
    await wakeAll();
    await setSettings({ enabled: false, maxAwake: 1 });
    await wait(1500);
    const off = await badge();
    check("Off: the badge reads off", off.text === "off", off.text);
    check("Off: the toolbar title says it is off", /is off/.test(off.title), off.title);
    check("Off: the rules do not run", (await awake()) === 6);
    await setSettings({ enabled: true, maxAwake: 0 });

    // The popup, opened as a page so the test can drive it.
    const { targetId: popupTarget } = await cdp.send("Target.createTarget", { url: `chrome-extension://${extensionId}/popup.html` });
    const { sessionId: popup } = await cdp.send("Target.attachToTarget", { targetId: popupTarget, flatten: true });
    labels.set(popup, "popup");
    await cdp.send("Runtime.enable", {}, popup);
    await cdp.send("Log.enable", {}, popup);
    await cdp.send("Page.enable", {}, popup);
    await cdp.send("Page.reload", {}, popup); // so errors during first load are caught
    const p = (expression) => cdp.evaluate(popup, expression);
    await until(() => p("document.querySelectorAll('.tab').length >= 7"));
    check("Popup lists every open tab", (await p("document.querySelectorAll('.tab').length")) >= 7);
    check("Popup shows the switch as on", (await p("document.getElementById('power').getAttribute('aria-checked') + document.getElementById('power-label').textContent")) === "trueOn");
    check("Popup shows memory in use", /^\d+%$/.test(await p("document.getElementById('mem-used').textContent")));
    const fits = () => p("document.body.getBoundingClientRect().height <= 600 && document.body.scrollHeight <= document.body.clientHeight");
    check("Popup fits Brave's 600px popup with nothing overflowing", await fits());

    // First-run welcome card: shown on the first open only, marked seen the moment it shows.
    const welcomeShown = () => p("!document.getElementById('welcome').hidden");
    const marked = await until(() => w("chrome.storage.local.get('guide_seen_v1').then((s) => s.guide_seen_v1 === true)"));
    await cdp.send("Page.reload", {}, popup);
    await until(() => p("document.querySelectorAll('.tab').length >= 7"));
    check("Welcome card is marked seen after the first open and not shown again", marked && !(await welcomeShown()));
    await w("chrome.storage.local.remove('guide_seen_v1')");
    await cdp.send("Page.reload", {}, popup);
    await until(() => p("document.querySelectorAll('.tab').length >= 7"));
    check("A fresh install shows the welcome card, and the popup still fits", (await until(welcomeShown)) && (await fits()));
    await p("document.getElementById('welcome-close').click()");
    check("Not now hides the welcome card", !(await welcomeShown()));
    await cdp.send("Page.reload", {}, popup);
    await until(() => p("document.querySelectorAll('.tab').length >= 7"));
    check("The welcome card does not come back after it was dismissed", !(await welcomeShown()));
    check("The Guide button is in the header with a label", await p("document.querySelector('.bar #guide')?.getAttribute('aria-label') === 'Open the guide' && document.getElementById('guide').getBoundingClientRect().height >= 44"));
    await p("window.close = () => {}; document.getElementById('guide').click()");
    const guideTab = async () => (await cdp.send("Target.getTargets")).targetInfos.find((t) => t.url.endsWith("/guide.html"));
    check("The Guide button opens the guide in a new tab", Boolean(await until(guideTab)));
    const guideTarget = await guideTab();
    if (guideTarget) {
      const { sessionId: guide } = await cdp.send("Target.attachToTarget", { targetId: guideTarget.targetId, flatten: true });
      const g = (expression) => cdp.evaluate(guide, expression);
      const pictures = await until(() => g("document.readyState === 'complete' && [...document.images].length > 0 && [...document.images].every((i) => i.complete) && [...document.images].map((i) => ({ ok: i.naturalWidth > 0, alt: i.hasAttribute('alt') }))"));
      check("Every picture in the guide loads and has alt text", Array.isArray(pictures) && pictures.length >= 8 && pictures.every((i) => i.ok && i.alt), JSON.stringify(pictures));
      if (process.env.SHOT) {
        for (const [width, name] of [[1280, "guide"], [760, "guide-narrow"]]) {
          await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, guide);
          await wait(500);
          const shot = await cdp.send("Page.captureScreenshot", { captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: await g("document.documentElement.scrollHeight"), scale: 1 } }, guide);
          writeFileSync(process.env.SHOT.replace(/(\.png)?$/, `-${name}.png`), Buffer.from(shot.data, "base64"));
        }
        // Two real-size crops, to judge the detail the full page shrinks away.
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, guide);
        await wait(300);
        for (const id of ["parts", "keep"]) {
          const top = await g(`document.getElementById("${id}").getBoundingClientRect().top + scrollY - 24`);
          const crop = await cdp.send("Page.captureScreenshot", { captureBeyondViewport: true, clip: { x: 260, y: top, width: 1000, height: 720, scale: 1 } }, guide);
          writeFileSync(process.env.SHOT.replace(/(\.png)?$/, `-guide-${id}.png`), Buffer.from(crop.data, "base64"));
        }
      }
    }
    if (guideTarget) await cdp.send("Target.closeTarget", { targetId: guideTarget.targetId });
    const rowsShown = await p("Math.floor(document.getElementById('tab-list').clientHeight / document.querySelector('.tab').offsetHeight)");
    check("The tab list gets the room: at least 5 rows show", rowsShown >= 5, `${rowsShown} rows`);
    check("Settings summary shows the current limits", (await p("document.getElementById('limits-summary').textContent")) === "no limits");
    check("Only websites can be kept awake: the pin is off on about:blank", await p("[...document.querySelectorAll('.tab')].find((r) => r.querySelector('.tab-site').textContent === 'blank').querySelector('.keep').disabled"));
    check("Popup marks the open tab's sleep button disabled", await p("document.querySelector('.tab[data-state=open] .sleep').disabled"));

    await p("document.getElementById('power').click()");
    await until(async () => (await badge()).text === "off");
    check("Popup switch turns it off (badge reads off)", (await badge()).text === "off");
    check("Popup switch label reads Off", (await until(() => p("document.getElementById('power-label').textContent === 'Off'"))) === true);
    await p("document.getElementById('power').click()");
    await until(async () => /is on/.test((await badge()).title));

    await p(`[...document.querySelectorAll('.tab')].find((r) => r.querySelector('.tab-site').textContent === 'localhost').querySelector('.keep').click()`);
    await until(() => p("document.querySelectorAll('.kept').length === 1"));
    check("Pin on a row keeps its site awake", (await w("chrome.storage.local.get('settings').then(({ settings }) => settings.keepSites.join())")) === "localhost");
    check("Kept site appears in Always awake and its rows say kept awake", await p("document.querySelector('.kept-site').textContent === 'localhost' && document.getElementById('kept-empty').hidden && [...document.querySelectorAll('.tab[data-state=kept]')].length === 2"));

    await p("document.getElementById('sleep-now').click()");
    const said = await until(() => p("/^(Put|Nothing)/.test(document.getElementById('status').textContent) && document.getElementById('status').textContent"));
    check("Sleep other tabs reports what it did", /^Put \d+ tabs? to sleep\.$/.test(said), said);
    check("The result shows without overflowing the popup", await fits());
    check("Sleep other tabs leaves kept sites awake", (await testTabs()).filter((t) => t.url.includes("localhost")).every((t) => !t.discarded));
    await until(() => p("document.querySelectorAll('.tab[data-state=asleep]').length > 0"));
    const sleeping = await p("document.querySelectorAll('.tab[data-state=asleep]').length");
    await p("document.querySelector('.tab[data-state=asleep] .sleep').click()");
    check("Wake button reloads a sleeping tab", await until(() => p(`document.querySelectorAll('.tab[data-state=asleep]').length === ${sleeping - 1}`)));

    // Close: a tab you do not want goes away from Brave and the list, and the status says how to get it back.
    await cdp.send("Target.createTarget", { url: `http://127.0.0.1:${port}/closeme`, background: true });
    const closeRow = "[...document.querySelectorAll('.tab')].find((r) => r.querySelector('.tab-title').textContent === 'Page closeme')";
    await until(() => p(`Boolean(${closeRow})`));
    check("Each tab row has a labelled close button", await p(`${closeRow}.querySelector('.close').getAttribute('aria-label') === 'Close Page closeme' && [...document.querySelectorAll('.tab')].every((r) => r.querySelector('.close'))`));
    check("The close button keeps the tab title readable (row fits the popup)", await p("[...document.querySelectorAll('.tab')].every((r) => r.scrollWidth <= r.clientWidth) && document.querySelector('.tab-title').getBoundingClientRect().width >= 150"));
    await p(`${closeRow}.querySelector('.close').click()`);
    const closedGone = await until(async () => !(await w(`chrome.tabs.query({}).then((t) => t.some((x) => x.url.endsWith('/closeme')))`)) && (await p(`!${closeRow}`)));
    check("Close removes the tab from Brave and from the list", closedGone);
    check("The status line names the closed tab and how to reopen it", /^Closed “Page closeme”\. Ctrl\+Shift\+T reopens it\.$/.test(await p("document.getElementById('status').textContent")) && (await fits()));

    // Close sleeping: every sleeping tab goes in two clicks; awake tabs stay.
    await p("document.getElementById('sleep-now').click()");
    await until(() => p("document.querySelectorAll('.tab[data-state=asleep]').length > 0 && !document.getElementById('close-asleep').hidden"));
    const asleepIds = await w("chrome.tabs.query({}).then((t) => t.filter((x) => x.discarded && !x.pinned).map((x) => x.id))");
    const awakeBefore = await w("chrome.tabs.query({}).then((t) => t.filter((x) => !x.discarded).length)");
    // One line each: no label in the header wraps, in the plain or the asking state.
    const headOneLine = "(() => { const h = document.querySelector('.tabs-block .block-head'); const line = (el) => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) * 1.5 + 2; return h.scrollWidth <= h.clientWidth && line(h.querySelector('h2')) && [...h.querySelectorAll('button:not([hidden])')].every((b) => b.getBoundingClientRect().height <= 36); })()";
    check("Close asleep shows while tabs sleep, both tab actions are labelled icons, and nothing wraps", asleepIds.length > 0 && (await p("['close-asleep', 'sleep-now'].every((id) => { const b = document.getElementById(id); return b.querySelector('svg') && b.getAttribute('aria-label') && b.querySelector('.head-btn-label').getBoundingClientRect().width < 1; })")) && (await p(headOneLine)) && (await fits()));
    await p("document.getElementById('close-asleep').click()");
    const asking = await p("document.getElementById('close-asleep').textContent");
    check("While asking, the header still fits on one line", await p(headOneLine));
    if (process.env.SHOT) {
      const box = await p("JSON.stringify(document.querySelector('.tabs-block').getBoundingClientRect())");
      const r = JSON.parse(box);
      const crop = await cdp.send("Page.captureScreenshot", { clip: { x: 0, y: r.y - 8, width: 360, height: 120, scale: 2 } }, popup);
      writeFileSync(process.env.SHOT.replace(/(\.png)?$/, "-close-asleep.png"), Buffer.from(crop.data, "base64"));
    }
    check("The first click only asks, naming how many", asking.trim() === `Close ${asleepIds.length}?` && (await p("document.getElementById('close-asleep').getAttribute('aria-label')")) === `Click again to close ${asleepIds.length} ${asleepIds.length === 1 ? "tab" : "tabs"}` && (await w("chrome.tabs.query({}).then((t) => t.filter((x) => x.discarded).length)")) >= asleepIds.length, `${asking} / ${asleepIds.length} asleep`);
    await p("document.getElementById('close-asleep').click()");
    const allClosed = await until(async () => (await w(`chrome.tabs.query({}).then((t) => !t.some((x) => ${JSON.stringify(asleepIds)}.includes(x.id)))`)) && (await p("document.getElementById('close-asleep').hidden")));
    check("The second click closes every sleeping tab and the button hides", allClosed, await w("chrome.tabs.query({}).then((t) => t.map((x) => x.id + (x.discarded ? 'z' : '')).join())"));
    check("Awake tabs are not closed", (await w("chrome.tabs.query({}).then((t) => t.filter((x) => !x.discarded).length)")) === awakeBefore);
    const closedSaid = await p("document.getElementById('status').textContent");
    check("The status line says how many closed and where to find them", closedSaid === `Closed ${asleepIds.length} ${asleepIds.length === 1 ? "tab" : "tabs"}. History (Ctrl+H) still has them.`, closedSaid);

    // Hover help: one tooltip names what each icon does, after a short pause, inside the popup.
    const hover = async (selector) => {
      const c = JSON.parse(await p(`JSON.stringify((() => { const r = document.querySelector("${selector}").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })())`));
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y }, popup);
      return until(() => p("(() => { const t = document.getElementById('tip'); const r = t.getBoundingClientRect(); return !t.hidden && (() => { const b = document.body.getBoundingClientRect(); return r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom; })() && t.textContent; })()"), 3000);
    };
    await hover("#sleep-now");
    const slid = await until(() => p("(() => { const l = document.querySelector('#sleep-now .head-btn-label'); const b = document.getElementById('sleep-now').getBoundingClientRect(); return l.getBoundingClientRect().width > 60 && b.left >= document.querySelector('#tabs-head').getBoundingClientRect().right && b.right <= document.body.getBoundingClientRect().right && l.textContent; })()"));
    check("Hovering Sleep other tabs slides out its name, inside the popup", slid === "Sleep other tabs", slid);
    check("No tooltip doubles the slid-out name", await p("document.getElementById('tip').hidden"));
    if (process.env.SHOT) {
      const r = JSON.parse(await p("JSON.stringify(document.querySelector('.tabs-block').getBoundingClientRect())"));
      const crop = await cdp.send("Page.captureScreenshot", { clip: { x: 0, y: r.y - 8, width: 360, height: 130, scale: 2 } }, popup);
      writeFileSync(process.env.SHOT.replace(/(.png)?$/, "-tip.png"), Buffer.from(crop.data, "base64"));
    }
    const tipClose = await hover(".tab .close");
    check("Hovering a row's ✕ shows Close this tab", tipClose === "Close this tab", tipClose);
    if (process.env.SHOT) {
      const r = JSON.parse(await p("JSON.stringify(document.querySelector('.tab').getBoundingClientRect())"));
      const crop = await cdp.send("Page.captureScreenshot", { clip: { x: 0, y: r.y - 4, width: 360, height: 100, scale: 2 } }, popup);
      writeFileSync(process.env.SHOT.replace(/(.png)?$/, "-tip-row.png"), Buffer.from(crop.data, "base64"));
    }
    const tipName = await hover(".tab .tab-open");
    check("Hovering a tab name shows its full title", /^Go to ./.test(tipName), tipName);
    check("Every icon button has hover help, and Brave's own tooltip is not doubled", await p("[...document.querySelectorAll('.icon-btn, .guide-btn, #power')].every((b) => b.dataset.tip && !b.title)"));
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 180, y: 20 }, popup);
    await p("document.querySelector('#settings summary').click()");
    check("Opening settings swaps out the tab list, so only one region scrolls", await until(() => p("getComputedStyle(document.querySelector('.tabs-block')).display === 'none'")) && (await fits()));
    check("Open settings show a close (X) button in place of the arrow", await p("getComputedStyle(document.querySelector('.close-x')).display !== 'none' && getComputedStyle(document.querySelector('.chevron')).display === 'none'"));
    await p("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    check("Esc closes the settings and the tab list comes back", await until(() => p("!document.getElementById('settings').open && getComputedStyle(document.querySelector('.tabs-block')).display !== 'none'")));
    await p("document.getElementById('settings').open = true");
    await p("document.querySelector('.kept button').click()");
    check("Remove takes a site off the list and the empty note returns", await until(() => p("document.querySelectorAll('.kept').length === 0 && !document.getElementById('kept-empty').hidden")));

    await p("const s = document.getElementById('idle'); s.value = '15'; s.dispatchEvent(new Event('change'))");
    check("Changing a limit saves it", (await until(() => w("chrome.storage.local.get('settings').then(({ settings }) => settings.idleMinutes === 15)"))) === true);
    check("The settings summary follows the change", await until(() => p("document.getElementById('limits-summary').textContent === 'after 15 min'")));

    await wait(500);
    check("No console errors in the popup or service worker", errors.length === 0, errors.join(" | "));
    if (process.env.SHOT) {
      await p("document.getElementById('settings').open = false");
      await wait(5500); // the status note clears
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 600, deviceScaleFactor: 2, mobile: false }, popup);
      const { data } = await cdp.send("Page.captureScreenshot", {}, popup);
      writeFileSync(process.env.SHOT, Buffer.from(data, "base64"));
      await p("document.getElementById('settings').open = true");
      await wait(300);
      const open = await cdp.send("Page.captureScreenshot", {}, popup);
      writeFileSync(process.env.SHOT.replace(/(\.png)?$/, "-settings.png"), Buffer.from(open.data, "base64"));
    }
  } finally {
    // Brave may exit before it answers Browser.close, so never wait on the reply for long.
    cdp?.send("Browser.close").catch(() => {});
    await Promise.race([new Promise((done) => browser.once("exit", done)), wait(5000)]);
    if (browser.exitCode === null) browser.kill();
    server.close();
    await wait(1000);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
