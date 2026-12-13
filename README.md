# Patreon & Fantia Image Batch Downloader

Manifest V3 extension (v1.20) for Chrome and desktop Firefox. It batch-extracts and downloads high-resolution images from Patreon posts, from Fantia posts the current browser session can already see, and from other gallery pages whose thumbnails point at an original photo.

A download is finished only after the browser reports that the file was saved. Transient network and server errors are retried. On Patreon, a failure that looks like an expired or rejected media link is refreshed from that post's own media and tried again. While files are still saving, the popup shows a progress bar, how many files are finished, and the name of each file in flight. When the browser reports a known file size, that row also shows bytes received. **中止下載** is shown with that progress. It stops the batch from starting further files and cancels downloads that are still in progress. Files the browser has already saved stay on disk, including files saved with overwrite. The popup then says the batch was aborted and how many files finished and how many were not downloaded, for example `已中止下載。已完成 3 個檔案，未下載 5 個。` A retry that has not finished is stopped too. The duplicate warning, skip, overwrite, download-again, and cancel choices are unchanged; abort applies only after a batch has started. You can scan and download again afterward. When every file succeeds, the popup only says so. When some still fail, it lists each filename, a Traditional Chinese reason, and the browser error code. The message does not include the media URL. Cancelling one file from the browser's own download UI is still a normal failure for that file. **中止下載** is the batch abort.

Before any file is saved again, the popup checks whether that image was already downloaded. If it was, the Traditional Chinese popup lists how many files and which ones, and waits. Skip downloads only the files that are not already saved. Download again saves the whole batch with `conflictAction: uniquify`, so the browser keeps the existing file and writes another copy. Overwrite replaces only the listed files, at the path shown in the warning, and still saves any new files with `uniquify`. Cancel starts nothing. Patreon, Fantia, and other gallery batches share this check. Files that were not listed are never overwritten.

The check reads completed downloads from `chrome.downloads.search` (the same API in Firefox) and a local ledger of files this extension has successfully saved. Interrupted downloads are ignored. A match is any of:

- The same relative path under `Patreon_Downloads/`, `Fantia_Downloads/`, or `Gallery_Downloads/`, including a browser `file (1)` suffix from an earlier uniquify.
- The same Patreon media id, or the same content key: a 32-character Patreon file hash (so two renditions of one file match), a Patreon `/file` identity using only `h`, `m`, and `i`, or the URL with signed query parameters and JWT-like path segments removed. A hash key and a `/file` key are not treated as proof that the files differ.
- The same filename when the folder differs only by sanitizing (spaces, underscores, a trailing `~`), by shortening a long title, or by the post-id folder used after `INVALID_FILENAME`. The same filename in two different posts is not a match. A flat file and a per-post folder match when the post id or the content key agrees, or when the filename is specific rather than a generated name such as `image_001`.

A file that was downloaded and later moved or deleted still produces the warning; the line says the file may no longer be in place. Signed query parameters and share tokens are not stored in the ledger and are not shown in the warning. The recent broad search is capped at 1000 completed downloads per query; a targeted filename search still finds an older file whose saved name matches.

On a supported page, open the popup and scan. The extension collects images (preferring original / download URLs), shows a preview, and can filter by minimum width or height. Optional auto-load scrolls Patreon feeds, and on Fantia it follows listing pagination, before the scan. A single Patreon post page queues only that post's images, even when auto-load is checked. On a creator feed, each image stays with the post it came from. Patreon downloads are saved under `Patreon_Downloads/`. Fantia downloads are saved under `Fantia_Downloads/`.

## Keyboard shortcut

The command **掃瞄目前頁面的圖片** is registered with the browser `commands` API, so you can view and change the keys yourself. Chrome lists it at `chrome://extensions/shortcuts`. Firefox lists it in the Add-ons Manager (`about:addons`), under the gear menu, **Manage Extension Shortcuts**. The suggested default is Ctrl+Shift+Y, and Command+Shift+Y on macOS. If that combination is already used, the browser leaves the shortcut unset until you choose one. Later extension updates do not overwrite a shortcut you changed. The extension does not call `commands.update`.

The shortcut starts the same scan as **掃瞄頁面圖片** on the active tab: a Patreon post or feed, a Fantia page, or another gallery. A Piwigo album still loads nearby pages of that same album, at most 20. The saved auto-load preference still applies. The first generic gallery scan on a site still opens the permission window; after you allow it, the scan runs and the popup shows the preview the next time you open it.

The shortcut also calls `action.openPopup()`. Chrome 127 and later, and Firefox 140, open the toolbar popup from that call, and the popup shows the scan status and then the preview. If the popup is already open, the browser usually rejects a second open, and the open popup updates in place. Chrome 121–126 do not open the popup from a command. In that case the scan still runs. Open the popup yourself and the result for that tab is there, including a scan that is still running. Results are kept for 10 minutes for that tab and page. The popup does not start a second scan when it opens.

## Per-post folders

The popup field **下載資料夾** chooses where the batch goes. The choice and the last custom name are stored in extension storage.

- **不分子資料夾** — files stay directly in `Patreon_Downloads/` or `Fantia_Downloads/` (the default).
- **個別資料夾：日期_標題** — one folder per post, `Patreon_Downloads/20261026_Some Post Title/file.jpg` (Fantia uses `Fantia_Downloads/`). The date and title come from the post. A missing date uses today. A missing title uses the post id, or `untitled`. A month-only value uses that month's first day. The popup says when a fallback was used. Two posts that would share a name get the post id appended.
- **個別資料夾：自訂名稱** — one folder name you type, under the same root, for the whole batch.

Windows still limits the full path to about 260 characters (`MAX_PATH`), and `chrome.downloads` does not opt into long paths. This extension treats a relative path longer than **200 characters** as too long to save, leaving about 59 characters for the drive and the Downloads directory. The check runs while you edit a custom name and again when a date-plus-title folder is computed. Before a scan it estimates with a typical filename; after a scan it uses the real filenames.

Auto mode shortens an over-long title and shows the shortened folder before download. A custom name that does not fit is not shortened silently: the popup warns **資料夾路徑超過 200 字元，無法儲存**, download stays disabled, and **改用縮短名稱** fills in a name that fits. Filenames that are still too long after the folder fits are shortened, with a separate warning, on both Patreon and Fantia.

Each segment of the relative path is also made safe for `chrome.downloads` and Firefox before the save. Control and format characters are removed, a leading or trailing `~` is removed, an 8.3-style name that contains `~` is rewritten, reserved device names are prefixed, and shell extensions (`.local`, `.lnk`, `.scf`, `.url`) gain a trailing `_`. A leading slash, a drive prefix, and `..` are dropped so the file stays under the download root. Ampersands and other ordinary letters stay, so `Chun & Refill` and `Our Cute Sparkle` remain recognizable. Patreon, Fantia, and generic gallery downloads share this path. If the browser still reports an unusable filename, that file is tried once more under a safe folder and the same leaf name. The media link is not swapped for a different post.

The popup UI is in Traditional Chinese.

## Other gallery pages

On a page that is not Patreon or Fantia, **掃瞄頁面圖片** looks for thumbnail controls and for full-size URLs already present in the page. The first time you scan a given site, the extension asks for that origin only (`optional_host_permissions` plus `permissions.request`). It does not request access to every site at install, and it does not keep a list of supported gallery hosts.

Controls it understands:

- An `<a target="_blank">` around a thumbnail, or an inline `onclick` that calls `window.open("...")`.
- A lightbox-style anchor (`data-lightbox`, `data-fancybox`, `data-gallery`, `rel="lightbox"`, or a gallery/lightbox class) even when it stays in the same tab.
- An anchor whose `href` is an image file, including a CDN host that is different from the page.
- An image-only anchor (a thumbnail with no heading or paragraph) that points at a viewer page.
- Full-size attributes on the thumb or its wrapper: `data-org`, `data-original`, `data-full`, `data-full-url`, `data-hires`, `data-zoom-url`, and the same family (`data-large`, `data-hd`, `data-download-url`).
- The largest `srcset` / `data-srcset` candidate, and lazy URLs (`data-src`, `data-lazy-src`) when the current `src` is a placeholder or a thumb.
- A plain grid of four or more content images, a container whose class or id marks it as a gallery, or a detail page with a single content image.

The download target is the original URL, not the thumbnail file. A direct image URL (file extension, or a known image-CDN pattern such as `format=jpg` on an image host) is queued. Paths and query sizes that look like thumbs (`/mip/`, `/thumb/`, `?w=200`, Cloudinary `w_200`, and Piwigo `-th` / `-sq` derivatives under `_data/i/`) lose to an explicit original or a wider srcset candidate. A link that opens an HTML page, a video, an archive, an ad, or any other non-image document is not saved as a picture. If that page's response is `image/*`, or the HTML clearly contains one photo, that photo URL is queued instead of the page. A Piwigo picture page counts as one photo: it has `#theMainImage`, previous/next thumbs, and a loader. The loader (`ajax_loader.gif` and the same kind of spinner) is not a photo. On a flat category page the thumb path `_data/i/upload/.../name-th.jpg` is the original file at `upload/.../name.jpg`, and that file is what the popup lists. The original file linked from `phpWGOpenWindow` is kept when a picture page is probed. When the original is only `action.php?id=…&part=e&download` or an `i.php` URL, that URL is kept only after its response is `image/*`; otherwise the displayed derivative (not the category thumbnail) is kept. Any other page with several photos, or a page we cannot read, is skipped. The scan does not open a visible tab per thumbnail. Probes use a short HEAD request and fall back to GET, a few at a time, so one dead link does not stall the rest. If a site only reveals the file URL after client-side navigation, that thumbnail is skipped.

On a Piwigo album listing, the scan also loads the other pages of that same album and lists their photos with the open page. The listing is `index.php?/category/<id>` or `index.php?/categories/flat`, including a `/start-<offset>` page such as `start-4122`. The open page's pagination links supply the album, the page size, and the last page. Offsets between the first and last link are filled with that step. Links to other albums (`/category/<other id>`), picture pages, sort orders (`image_order`), display sizes, and languages are not followed, and the scan does not walk the rest of the site. At most **20 pages** are fetched, counting the open page. The pages kept are the ones nearest the open page. A 644-page flat view therefore adds the 19 neighboring pages, not all 644. The popup says how many pages were loaded and states the 20-page limit when the album is larger. A page that fails to load is skipped. Patreon posts, Fantia, and other galleries still scan only the page that is open. Signed query parameters are not kept on the page URLs that are fetched.

The same folder and minimum-size controls apply. Files go under `Gallery_Downloads/`. The toolbar icon stays idle on these pages; Patreon and Fantia are still the only hosts marked supported. Auto-scroll applies only to Patreon and Fantia. Piwigo same-album pages are part of the gallery scan, not that auto-scroll option.

One checked example is `https://www.smlsy.com/video_detail.php?id=405258`. Each preview is a `div.preview-picture` whose `onclick` is `window.open` of a `.jpeg`. The `<img>` `src` is a `/mip/` thumbnail and `data-org` repeats the original file. Those originals are downloaded. Links on the same page that open another web page, an app, or a non-image file are not.

Chrome and Firefox need separate manifests. Chrome Manifest V3 loads `background.service_worker`. `background.scripts` is a Manifest V2 key, and Chrome reports `'background.scripts' requires manifest version of 2 or lower.` when that key is rejected. Firefox desktop release builds start an event page from `background.scripts` (`gallery-scan.js`, `scan-command.js`, then `background.js`) and do not support `background.service_worker` ([Firefox bug 1573659](https://bugzilla.mozilla.org/show_bug.cgi?id=1573659)).

`manifest.json` is what Chrome loads. `manifest.firefox.json` is the same manifest with `background.scripts` instead of `background.service_worker`. Firefox's temporary add-on loader reads a file named `manifest.json`, so stage `dist/firefox` before loading there. Both browsers run the same `background.js`. Scripts call `chrome.*`, which Firefox implements for these APIs. Current Chrome leaves `browser_specific_settings` unused.

Firefox 140 is the minimum desktop release because it is the first one that accepts this manifest's `data_collection_permissions` entry. Event pages have been available since Firefox 121.

## Fantia

Fantia support uses the same popup flow as Patreon: scan the open page, preview the images, then batch-download them. The scanner reads Fantia's post JSON (`/api/v1/posts/<id>`, with the page CSRF token) and keeps original image URLs only. It does not collect credentials and it does not bypass paywalls.

Pages that scan:

1. **貼文 / individual posts** — `https://fantia.jp/posts/<id>` (and `www.fantia.jp`). Opening the original-image viewer under that post (`/posts/<id>/post_content_photo/<photoId>`) still scans the parent post.
2. **相簿 / albums and gallery-style pages** — a post's 画像ギャラリー (`photo_gallery`) plus blog images stored as album images (`album_image`, including `/posts/<id>/album_image`). Fanclub post grids at `https://fantia.jp/fanclubs/<id>` and `https://fantia.jp/fanclubs/<id>/posts` are scanned as galleries: each post card on the page is fetched. With auto-load checked, the scanner follows `rel="next"` pagination (up to 20 pages / 200 posts).
3. **付費內容 / paid content you can already view** — members-only blocks inside a post, and backnumber month pages at `https://fantia.jp/fanclubs/<id>/backnumbers`. Fantia returns `visible_status: "visible"` only when this login can see the block, including a paid plan you have already joined. Those images are included. Blocks still marked locked (`members_only`, `catchable`, `uncatchable`) are skipped and counted in the popup. You must already be logged in to Fantia in this browser. If you are not entitled to a post, the extension will not try to reconstruct its files.

Public posts work without a paid plan. Image files are the originals Fantia gives that session (`url.original`, blog `fantiaImage` files, and image attachments). Video, audio, and zip attachments are left out. Derivative thumbnails (`thumb_`, `micro_`, and similar) are not substituted for originals.

## Toolbar icon states

The toolbar icon switches among three states in both browsers (`action.setIcon`):

- **Idle** (`icons/default16.png`, `default48.png`, `default128.png`) — not on a Patreon or Fantia page (red download badge).
- **Supported** (`icons/supported16.png`, `supported48.png`, `supported128.png`) — the active tab is a Patreon or Fantia page (green check + red download badges).
- **Complete** (`icons/complete16.png`, `complete48.png`, `complete128.png`) — a batch download just finished (green check badge). The icon returns to idle or supported after a few seconds.

Status badges are drawn large with thick glyphs so they stay readable at the 16px toolbar size.

`icons/icon128.png` is the same image as the idle 128px icon. `background.js` applies these states from tab changes and from popup messages (`SET_ICON_STATE`, `DOWNLOAD_COMPLETE`).

## Load unpacked in Chrome

Chrome 121 or newer.

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder (the one that contains `manifest.json`).

Load this folder (`background.service_worker`). `dist/firefox` is the Firefox package (`background.scripts` only); Chrome does not start a service worker from that folder.

After code changes, open `chrome://extensions` and click **Reload** on this extension.

## Load a temporary add-on in Firefox

Firefox 140 or newer (desktop).

From the repo root, stage a folder whose manifest is named `manifest.json` and uses `background.scripts`:

```bash
python3 scripts/stage-firefox.py
```

The script checks that `manifest.json` and `manifest.firefox.json` match except for `background`, then writes `dist/firefox/` (`dist/` is gitignored), including `fantia.js`, `download-path.js`, `gallery-scan.js`, `scan-command.js`, and `gallery-content.js`. Firefox's event page loads `gallery-scan.js` and `scan-command.js` before `background.js`. Chrome's service worker imports those same files.

1. Open `about:debugging`.
2. In the left sidebar, click **This Firefox**.
3. Click **Load Temporary Add-on…**.
4. Select `dist/firefox/manifest.json`.

Firefox drops temporary add-ons when the browser closes, so stage the folder if it is missing and load the add-on again after a restart. After code changes, run `python3 scripts/stage-firefox.py` again, then open `about:debugging#/runtime/this-firefox` and click **Reload** next to this extension. Reload reads the staged folder, so restage before Reload when sources or `manifest.firefox.json` change.

Packaging and signing for addons.mozilla.org is out of scope. `manifest.firefox.json` includes a Firefox extension id, `strict_min_version` of 140.0, and `data_collection_permissions` set to `none` (the auto-load preference stays in the browser, and downloads stay on this device). `gecko_android` is omitted, so this package is desktop Firefox only. Keep that gecko block in `manifest.json` as well so the two files stay aligned; the stage script refuses to run if anything other than `background` drifts.

## Permissions

| Permission | Why |
| --- | --- |
| `activeTab` | Read the tab you invoke the extension on. |
| `scripting` | Inject `content.js` (and `fantia.js` on Fantia) into that tab to scan the page. |
| `downloads` | Save the selected images. |
| `storage` | Remember auto-load, the folder naming mode, the last custom folder name, and the latest shortcut scan so the popup can show it. |
| `tabs` | Read the active tab URL so the toolbar icon can switch between idle and supported. |
| `https://patreon.com/*`, `https://*.patreon.com/*` | Run on Patreon and request post media from the page. |
| `https://fantia.jp/*`, `https://*.fantia.jp/*` | Run on Fantia, including `www`, and download images from `c.fantia.jp` and `cc.fantia.jp`. |
| Optional `https://*/*` and `http://*/*` | Not granted at install. The first generic gallery scan on a site asks for that origin so the extension can read the page and check links that open an HTML document. Patreon and Fantia keep their install-time host permissions and do not use this prompt. |

Scanning stays on demand, the same as Patreon. The extension does not register a content script that runs on every page load.
