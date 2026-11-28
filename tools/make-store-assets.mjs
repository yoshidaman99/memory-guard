// Renders the Chrome Web Store images from store/compose.html: five 1280x800 screenshots and the
// 440x280 small promo tile, written to store/. Run tools/make-guide-shots.mjs first: it takes the real
// popup pictures (store/raw/) these are built from. Run: node tools/make-store-assets.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BROWSER, Cdp, until, wait } from "../tests/brave.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STORE = join(ROOT, "store");
const PAGE = pathToFileURL(join(STORE, "compose.html")).href;
const DEBUG_PORT = 9343;
const IMAGES = [
  ...[1, 2, 3, 4, 5].map((n) => ({ shot: String(n), file: `screenshot-${n}.png`, width: 1280, height: 800 })),
  { shot: "tile", file: "promo-tile-440x280.png", width: 440, height: 280 }
];

async function main() {
  if (!BROWSER) throw new Error("Brave not found; set BROWSER to its path");
  const profile = mkdtempSync(join(tmpdir(), "memory-guard-store-"));
  const browser = spawn(BROWSER, [`--user-data-dir=${profile}`, `--remote-debugging-port=${DEBUG_PORT}`, "--headless=new", "--allow-file-access-from-files", "--no-first-run", "about:blank"], { stdio: "ignore" });
  let cdp;
  try {
    const version = await until(async () => (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json(), 40000);
    cdp = new Cdp(version.webSocketDebuggerUrl);
    await cdp.open();
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: page } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, page);
    for (const { shot, file, width, height } of IMAGES) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, page);
      await cdp.send("Page.navigate", { url: `${PAGE}?shot=${shot}` }, page);
      const ready = await until(() => cdp.evaluate(page, "document.readyState === 'complete' && [...document.images].every((i) => i.complete && i.naturalWidth > 0) && document.fonts.status === 'loaded'"), 10000);
      if (!ready) throw new Error(`${file}: an image or font did not load`);
      await wait(200);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } }, page);
      writeFileSync(join(STORE, file), Buffer.from(data, "base64"));
      console.log(`wrote store/${file}`);
    }
  } finally {
    cdp?.send("Browser.close").catch(() => {});
    await Promise.race([new Promise((done) => browser.once("exit", done)), wait(5000)]);
    if (browser.exitCode === null) browser.kill();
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
