// Takes the screenshots in the user guide from the real popup, in a real Brave with a throwaway
// profile. Each shot marks the one control its step talks about.
// Run: node tools/make-guide-shots.mjs   (writes extension/guide-img/*.png)
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER, Cdp, until, wait } from "../tests/brave.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = join(ROOT, "extension");
const OUT = join(EXTENSION, "guide-img");
const RAW = join(ROOT, "store", "raw"); // whole-popup shots that tools/make-store-assets.mjs lays out
const DEBUG_PORT = 9342;
const AMBER = "oklch(82% 0.15 80)"; // --color-accent

// Stand-in sites on the reserved .example domain, served locally. Order is tab order.
const SITES = [
  { host: "docs.example", title: "Trip plan", color: "#4f8ef7" },
  { host: "mail.example", title: "Inbox (3)", color: "#e5534b" },
  { host: "music.example", title: "Focus playlist", color: "#3fb950" },
  { host: "news.example", title: "Morning news", color: "#d29922" },
  { host: "recipes.example", title: "Chicken adobo recipe", color: "#db6d28" },
  { host: "video.example", title: "Fix a bike chain", color: "#a371f7" },
  { host: "shop.example", title: "Desk lamp", color: "#39c5cf" }
];
const ASLEEP = ["news.example", "recipes.example", "shop.example"];
const KEPT = "mail.example";

function startServer() {
  return new Promise((ready) => {
    const server = createServer((request, response) => {
      const site = SITES.find((s) => s.host === (request.headers.host || "").split(":")[0]) || SITES[0];
      if (request.url === "/icon.svg") {
        response.writeHead(200, { "Content-Type": "image/svg+xml" });
        return response.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${site.color}"/><text x="8" y="12" font-family="Arial" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">${site.host[0].toUpperCase()}</text></svg>`);
      }
      if (request.url !== "/") {
        response.writeHead(204);
        return response.end();
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<!doctype html><title>${site.title}</title><link rel="icon" href="/icon.svg" type="image/svg+xml"><h1>${site.title}</h1>`);
    });
    server.listen(0, "127.0.0.1", () => ready(server));
  });
}

// Runs in the popup: draws a ring round one element, or numbered markers beside several.
const MARKER = `(() => {
  window.__clear = () => document.querySelectorAll(".__mark").forEach((el) => el.remove());
  const add = (style, text = "") => {
    const el = document.createElement("div");
    el.className = "__mark";
    el.textContent = text;
    el.style.cssText = "position:fixed;pointer-events:none;z-index:99;" + style;
    document.body.append(el);
  };
  window.__ring = (selector) => {
    const r = document.querySelector(selector).getBoundingClientRect();
    add(\`left:\${r.left - 4}px;top:\${r.top - 4}px;width:\${r.width + 8}px;height:\${r.height + 8}px;border:2.5px solid ${AMBER};border-radius:10px;box-sizing:border-box;box-shadow:0 0 0 3px rgb(0 0 0 / .45)\`);
  };
  window.__number = (selector, n, side = "left") => {
    const r = document.querySelector(selector).getBoundingClientRect();
    const x = side === "left" ? 7 : document.documentElement.getBoundingClientRect().width - 29;
    add(\`left:\${x}px;top:\${r.top + r.height / 2 - 11}px;width:22px;height:22px;display:grid;place-items:center;border-radius:50%;background:${AMBER};color:oklch(18% 0.04 75);font:700 12px/1 'Host Grotesk',sans-serif;box-shadow:0 1px 4px rgb(0 0 0 / .5)\`, n);
  };
  window.__box = (...selectors) => {
    const rects = selectors.map((s) => document.querySelector(s).getBoundingClientRect());
    const top = Math.min(...rects.map((r) => r.top)), bottom = Math.max(...rects.map((r) => r.bottom));
    return { top, bottom };
  };
})()`;

async function main() {
  if (!BROWSER) throw new Error("Brave not found; set BROWSER to its path");
  const server = await startServer();
  const port = server.address().port;
  const profile = mkdtempSync(join(tmpdir(), "memory-guard-shots-"));
  const browser = spawn(
    BROWSER,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--load-extension=${EXTENSION}`,
      `--disable-extensions-except=${EXTENSION}`,
      `--host-resolver-rules=MAP *.example 127.0.0.1`,
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      `http://${SITES[0].host}:${port}/`
    ],
    { stdio: "ignore" }
  );
  let cdp;
  try {
    const version = await until(async () => (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json(), 40000);
    cdp = new Cdp(version.webSocketDebuggerUrl);
    await cdp.open();
    const worker = await until(async () => (await cdp.send("Target.getTargets")).targetInfos.find((t) => t.type === "service_worker" && t.url.endsWith("/background.js")), 15000);
    if (!worker) throw new Error("extension did not load");
    const extensionId = new URL(worker.url).host;
    const { sessionId: ws } = await cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true });
    const w = (expression) => cdp.evaluate(ws, expression);
    await until(() => w("Boolean(chrome.tabs)"));

    for (const site of SITES.slice(1)) await cdp.send("Target.createTarget", { url: `http://${site.host}:${port}/`, background: true });
    const tabsReady = () => w(`chrome.tabs.query({}).then((t) => t.filter((x) => x.status === "complete" && x.url.includes(".example")).length)`);
    if (!(await until(async () => (await tabsReady()) === SITES.length, 20000))) {
      const seen = await w(`chrome.tabs.query({}).then((t) => t.map((x) => x.status + " " + x.url).join("\\n"))`);
      throw new Error(`stand-in sites did not load:\n${seen}`);
    }
    await wait(1500); // favicons settle
    await w(`chrome.storage.local.set({ guide_seen_v1: true })`);
    await w(`chrome.storage.local.get("settings").then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, keepSites: ["${KEPT}"] } }))`);
    await w(`chrome.tabs.query({}).then((tabs) => Promise.all(tabs.filter((t) => ${JSON.stringify(ASLEEP)}.includes(new URL(t.url).hostname)).map((t) => chrome.tabs.discard(t.id))))`);

    // The popup, as a page in its own window so it does not change which tab is open.
    const { targetId } = await cdp.send("Target.createTarget", { url: `chrome-extension://${extensionId}/popup.html`, newWindow: true });
    const { sessionId: popup } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, popup);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 600, deviceScaleFactor: 2, mobile: false }, popup);
    const p = (expression) => cdp.evaluate(popup, expression);
    await until(() => p(`document.querySelectorAll(".tab").length >= ${SITES.length}`));
    await p(MARKER);
    const popupTabId = await w(`chrome.tabs.query({}).then((t) => t.find((x) => x.url.endsWith("/popup.html")).id)`);

    // The popup's own page is not part of the picture: take its row out and fix the awake count.
    const tidy = async () => {
      await wait(700);
      await p(`(() => {
        const row = document.querySelector('.tab[data-id="${popupTabId}"]');
        if (row) { row.remove(); document.getElementById("awake").textContent = Number(document.getElementById("awake").textContent) - 1; }
        __clear();
      })()`);
    };
    const row = (host) => `[...document.querySelectorAll('.tab')].find((r) => r.querySelector('.tab-site').textContent === '${host}')`;
    const rowSel = async (host, name) => {
      await p(`${row(host)}.id = "${name}"`);
      return `#${name}`;
    };
    mkdirSync(OUT, { recursive: true });
    const shoot = async (name, top = 0, bottom = 600, width = 360) => {
      await wait(150);
      const y = Math.max(0, Math.floor(top));
      const { data } = await cdp.send("Page.captureScreenshot", { clip: { x: 0, y, width, height: Math.min(600, Math.ceil(bottom)) - y, scale: 1 } }, popup);
      writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
      console.log(`wrote guide-img/${name}.png`);
    };
    // The whole popup at 2x, for the store screenshots.
    mkdirSync(RAW, { recursive: true });
    const shootRaw = async (name) => {
      await wait(150);
      const { data } = await cdp.send("Page.captureScreenshot", {}, popup);
      writeFileSync(join(RAW, `${name}.png`), Buffer.from(data, "base64"));
      console.log(`wrote store/raw/${name}.png`);
    };
    const box = (...selectors) => p(`__box(${selectors.map((s) => JSON.stringify(s)).join(",")})`);

    // 1. The whole popup, its five parts numbered in a margin either side, so no number covers it.
    const GUTTER = 36;
    const frame = (width) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 600, deviceScaleFactor: 2, mobile: false }, popup);
    await frame(360 + GUTTER * 2);
    await p(`document.documentElement.style.cssText = "padding-inline: ${GUTTER}px; width: max-content; background: var(--color-paper)"`);
    await tidy();
    await p(`__number("#power", "1", "right"); __number(".panels", "2"); __number(".tab-list", "3"); __number("#sleep-now", "4", "right"); __number("#settings summary", "5")`);
    await shoot("popup-parts", 0, 600, 360 + GUTTER * 2);
    await p(`document.documentElement.style.cssText = ""`);
    await frame(360);
    await tidy();
    await shootRaw("popup");

    // 2. The pin on a kept site's row.
    await tidy();
    const mail = await rowSel("mail.example", "row-mail");
    const music = await rowSel("music.example", "row-music");
    await p(`__ring("${mail} .keep")`);
    await shootRaw("popup-keep");
    let b = await box(mail, music);
    await shoot("keep-pin", b.top - 1, b.bottom + 1);

    // 3. Moon and sun: one awake row, one asleep.
    await tidy();
    await rowSel("music.example", "row-music");
    const news = await rowSel("news.example", "row-news");
    await p(`__ring("${news} .sleep")`);
    b = await box("#row-music", news);
    await shoot("sleep-wake", b.top - 1, b.bottom + 1);

    // 3b. The close button on a row.
    await tidy();
    await rowSel("news.example", "row-news");
    const recipes = await rowSel("recipes.example", "row-recipes");
    await p(`__ring("${recipes} .close")`);
    b = await box("#row-news", recipes);
    await shoot("close-tab", b.top - 1, b.bottom + 1);

    // 4. The open settings, the close button marked.
    await tidy();
    await p(`document.querySelector("#settings summary").click()`);
    await until(() => p(`getComputedStyle(document.querySelector(".tabs-block")).display === "none"`));
    await wait(300);
    await shootRaw("popup-settings");
    await p(`__ring(".settings-toggle")`);
    b = await box("#settings summary", "#kept-list");
    await shoot("settings", b.top - 2, b.bottom + 12);
    await p(`__clear(); document.getElementById("settings").open = false`);

    // 5. Off: the switch and its status line.
    await p(`document.getElementById("power").click()`);
    await until(() => p(`document.getElementById("power-label").textContent === "Off"`));
    await tidy();
    await shootRaw("popup-off");
    await p(`__ring("#power")`);
    b = await box(".bar", "#status");
    await shoot("off", b.top, b.bottom + 8);
    await p(`document.getElementById("power").click()`);
    await until(() => p(`document.getElementById("power-label").textContent === "On"`));

    // 6. Sleep other tabs, and the line that says what it did.
    await tidy();
    await p(`document.getElementById("sleep-now").click()`);
    await until(() => p(`/^Put /.test(document.getElementById("status").textContent)`));
    await tidy();
    await p(`__ring("#sleep-now")`);
    b = await box("#status", ".block-head");
    await shoot("sleep-others", b.top - 8, b.bottom + 10);

    // 7. Close asleep, on its asking click.
    await tidy();
    await p(`document.getElementById("close-asleep").click()`);
    await until(() => p(`document.getElementById("close-asleep").hasAttribute("data-confirm")`));
    await p(`__ring("#close-asleep")`);
    await shootRaw("popup-asking");
    b = await box(".tabs-block .block-head", ".tabs-block .block-head");
    await shoot("close-asleep", b.top - 10, b.bottom + 10);
  } finally {
    cdp?.send("Browser.close").catch(() => {});
    await Promise.race([new Promise((done) => browser.once("exit", done)), wait(5000)]);
    if (browser.exitCode === null) browser.kill();
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Brave may still hold a file for a moment; the temp folder is cleared later.
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
