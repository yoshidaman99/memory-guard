# Chrome Web Store listing: copy and paste

Brave installs extensions from the Chrome Web Store, so this one listing covers Brave, Chrome, Edge
and other Chromium browsers.

Upload: `dist/memory-guard-1.3.0.zip` (make it with `node tools/make-package.mjs`).

## Store listing tab

**Name and summary** come from `manifest.json`:

- Name: `Memory Guard`
- Summary: `Keeps Brave's memory use down by putting idle tabs to sleep, and keeps the sites you choose awake.`

**Description** (paste as is):

```
Memory Guard puts the tabs you are not using to sleep so your browser uses less memory, and never touches the tabs you need awake.

A sleeping tab stays in your tab bar with its title and icon, uses almost no memory, and reloads when you click it.

SLEEPS IDLE TABS ON ITS OWN
Three limits you choose:
• Sleep tabs you have not used for a while (5 minutes to 2 hours)
• Cap how many tabs stay awake at once
• Start sleeping tabs when your computer's memory passes a level you pick

KEEPS WHAT YOU NEED AWAKE
• The tab you are on
• Tabs playing sound: music, calls, videos
• Pinned tabs
• Every tab on a site you keep awake: press the pin once. Your browser's own Memory Saver leaves those sites alone too.

ON OR OFF AT A GLANCE
Amber moon with a count of sleeping tabs: on. Grey moon: off. Alt+Shift+M switches it from any tab.

TIDY UP IN A CLICK
Sleep or wake one tab, close one tab, put every other tab to sleep, or close every sleeping tab at once. Point at any button and it tells you what it does. A built-in guide explains every step with pictures.

PRIVATE
Nothing leaves your computer. No data is collected, there are no network requests, no analytics and no ads, and it asks for no access to the pages you visit.

Free and open source (MIT): https://github.com/yoshidaman99/memory-guard
```

- **Category:** Productivity → Tools (if the dashboard shows the older list: Productivity)
- **Language:** English

**Graphic assets** (all in `store/`):

| Field | File |
|---|---|
| Store icon (128×128) | `extension/icons/on-128.png` |
| Screenshots (1280×800), in this order | `screenshot-1.png` … `screenshot-5.png` |
| Small promo tile (440×280) | `promo-tile-440x280.png` |
| Marquee promo tile | leave empty (optional) |

**Additional fields:**

- Homepage URL: `https://github.com/yoshidaman99/memory-guard`
- Support URL: `https://github.com/yoshidaman99/memory-guard/issues`
- Mature content: No

## Privacy practices tab

**Single purpose description:**

```
Reduces the browser's memory use by putting idle tabs to sleep (discarding them), while keeping the tabs and sites the user chooses awake.
```

**Permission justifications:**

| Permission | Paste this |
|---|---|
| `tabs` | Reads each open tab's title, address, icon, last-used time and audio state to list tabs in the popup, find which site a tab is on (so kept sites stay awake), and pick which idle tabs to put to sleep with chrome.tabs.discard. Nothing is sent anywhere. |
| `storage` | Saves the user's settings (limits, on/off, kept sites) locally with chrome.storage.local. |
| `alarms` | Runs the sleep check once a minute so idle tabs are put to sleep on time. |
| `system.memory` | Reads how much of the computer's memory is in use, to show it in the popup and to sleep tabs when it passes the user's chosen limit. |
| `favicon` | Shows each tab's icon in the popup's tab list. |

**Are you using remote code?** No, I am not using remote code.

**Data usage:** tick none of the data types. The extension reads tab addresses only on the device
to decide which tabs sleep; it does not collect or transmit them.

Then tick all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** `https://github.com/yoshidaman99/memory-guard/blob/main/PRIVACY.md`

## Distribution tab

- Visibility: Public
- Regions: All regions
- Pricing: Free
