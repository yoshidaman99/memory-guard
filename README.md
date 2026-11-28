# Memory Guard

A Brave extension that keeps memory use down by putting idle tabs to sleep, and never touches the
tabs you need awake.

A sleeping tab stays in your tab bar with its title and icon, uses almost no memory, and reloads when
you click it. It works in Chrome and other Chromium browsers too (version 121 or later).

<img src="extension/guide-img/popup-parts.png" width="432" alt="The Memory Guard popup: an on/off switch, how much of the computer's memory is in use, a list of open tabs with pin, sleep and close buttons, and the limits panel.">

## What it does

- **Sleeps idle tabs on its own.** Three limits you choose: tabs unused for a while, a cap on how
  many stay awake, and a memory level that starts sleeping tabs early.
- **Keeps what you need awake.** The tab you are on, tabs playing sound, pinned tabs, and every tab
  on a site you pin in the popup. Kept sites are also hidden from Brave's own Memory Saver.
- **Shows on or off at a glance.** Amber moon with a count of sleeping tabs means on. Grey moon with
  `off` means off. `Alt+Shift+M` switches it.
- **Lets you tidy up.** Sleep or wake one tab, close one tab, put every other tab to sleep, or close
  every sleeping tab in two clicks. Point at any button and it says what it does.
- **Has a built-in guide.** Click **Guide** in the popup for step-by-step help with real screenshots.

## Install

Memory Guard is not in the Chrome Web Store, so it is loaded from this folder:

1. Download this repository (**Code → Download ZIP**) and unzip it, or `git clone` it.
2. Open `brave://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension` folder.
5. Click the puzzle-piece icon in the toolbar and pin **Memory Guard** so the moon is always in view.

To update later, replace the files and press the reload arrow on the Memory Guard card.

## How it limits memory

An extension cannot set a hard memory cap on a browser. Memory Guard limits memory the way Brave's
Memory Saver does: it *discards* tabs, which unloads the page but keeps the tab. While it is on, it
checks every minute and whenever tabs change.

| Limit | Default | What happens |
|---|---|---|
| Sleep tabs unused for | 30 min | A tab you have not used for that long goes to sleep |
| Most tabs awake at once | 12 | Past that number, the least recently used tabs sleep |
| Sleep tabs when memory passes | 90% | While the computer's memory use is above it, the two least recently used tabs sleep each minute |

Change them under **Limits and kept sites** in the popup.

A page reloads when it wakes, so text typed into a form and not yet sent may be lost. Keep sites
awake where that matters.

## Privacy

Nothing leaves your computer. There is no server, no analytics and no network request. Settings are
stored with `chrome.storage.local`.

| Permission | Why |
|---|---|
| `tabs` | Tab titles and addresses for the list and kept sites. Brave describes this as reading your browsing history |
| `storage` | Your settings |
| `alarms` | The one-minute check |
| `system.memory` | The memory reading |
| `favicon` | Tab icons in the list |

It requests no site access and injects nothing into pages.

## Development

There is no build step: the `extension` folder is the extension. The tools need
[Node.js](https://nodejs.org) 22 or later and Brave installed (or set `BROWSER` to a Chromium
browser's path).

```powershell
node tests/run.mjs
```

This opens Brave with a throwaway profile, loads the extension, serves local test pages, and runs 62
end-to-end checks: each limit, kept sites, the toolbar icon states, every popup control (including
mouse hovers), the guide, the popup fitting Brave's 600px height, and no console errors. Set `SHOT`
to a file path to also save screenshots.

```powershell
node tools/make-guide-shots.mjs
```

Retakes the guide's screenshots from the real popup, using stand-in sites on the reserved
`.example` domain. `node tools/make-icons.mjs` redraws the toolbar icons.

To publish a new version on the Chrome Web Store (which is also where Brave gets extensions), raise
`version` in `extension/manifest.json`, then:

```powershell
node tools/make-guide-shots.mjs
node tools/make-store-assets.mjs
node tools/make-package.mjs
```

That retakes the pictures, renders the store images into `store/`, and writes
`dist/memory-guard-<version>.zip` to upload. The listing text is in
[`store/LISTING.md`](store/LISTING.md) and the privacy policy in [`PRIVACY.md`](PRIVACY.md).

| Path | What it is |
|---|---|
| `extension/background.js` | Service worker: runs the limits, draws the toolbar icon |
| `extension/rules.js` | Settings and the rules shared by the worker and the popup |
| `extension/popup.*` | The popup |
| `extension/guide.*`, `extension/guide-img/` | The user guide |
| `tests/` | End-to-end tests over the DevTools protocol |
| `tools/` | Icon, screenshot, store image and package generators |
| `store/` | Chrome Web Store images and listing text |

## License

[MIT](LICENSE). The bundled fonts are under the SIL Open Font License; see
[`extension/fonts/FONTS.md`](extension/fonts/FONTS.md).
