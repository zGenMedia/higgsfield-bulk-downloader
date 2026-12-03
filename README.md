# Higgsfield Bulk Downloader by zGenMedia

**Download your whole Higgsfield library in one run: every image and video, the prompt for each one, your uploads and your Soul IDs.**

A free, open-source browser extension for Microsoft Edge and Google Chrome. No account, no ads, nothing sent to us.

[**Download the extension (zip)**](https://zgenmedia.github.io/higgsfield-bulk-downloader/downloads/higgsfield-bulk-downloader.zip) · [Website and install guide](https://zgenmedia.github.io/higgsfield-bulk-downloader/) · [Support on Ko-fi](https://ko-fi.com/zgenmedia/tiers) · [zGenMedia](https://zgenmedia.com)

![The downloader tab: account signed in, folder chosen, tick boxes for images, videos, prompts, uploads and Soul IDs](docs/assets/screen-setup.png)

## Why this exists

Higgsfield's own download button handles 100 items at a time. A library of thousands takes hours that way, and the prompts are not included at all.

Meanwhile Higgsfield's [Terms of Use](https://higgsfield.ai/terms) (last updated October 23, 2026) say it may suspend or terminate an account immediately and without notice, including over content, and that it has no obligation to store your content. If an account closes, the work and the prompts behind it go with it unless you already have a copy. This tool makes that copy.

## What it saves

| | |
|---|---|
| **Generated images and videos** | Full-quality originals, sorted into month folders |
| **Prompts** | A `.txt` file with the same name as each image or video |
| **Your uploads** | The images, videos and audio you gave Higgsfield, with original file names kept |
| **Soul IDs** | Each Soul's cover image and a list with name, type and photo count |

```
Higgsfield/
  2026-11/
    2026-11-30_142210_seedream-v4-5_3ee05630.png
    2026-11-30_142210_seedream-v4-5_3ee05630.txt     <- the prompt
  Uploads/
    2026-11/
      2026-11-28_091455_upload-reference-shot_aa41c2d0.jpg
  Soul IDs/
    2026-05-28_202640_soul-star-cover_dd000001.webp
    Soul IDs.txt
  _zGenMedia-report.txt                              <- saved, skipped, failed, and why
```

## Install

It is not in the Chrome Web Store, so you load it from a folder. Once.

1. [Download the zip](https://zgenmedia.github.io/higgsfield-bulk-downloader/downloads/higgsfield-bulk-downloader.zip) and unzip it somewhere it can stay.
2. Open `edge://extensions` (Edge) or `chrome://extensions` (Chrome).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the unzipped `higgsfield-bulk-downloader` folder.
5. Pin the extension to the toolbar.

Using Higgsfield in an InPrivate or Incognito window? Open the extension's Details and turn on **Allow in InPrivate** / **Allow in Incognito**.

## Use

1. Sign in at higgsfield.ai and leave that tab open.
2. Click the extension icon. The downloader opens in its own tab.
3. Choose a folder on any drive and press **Start download**.

Anything already in the folder is skipped, so you can stop at any time and start again later, or run it again next month to fetch only what is new. If you are signed out, go offline, or the drive fills up, the run pauses and tells you what to do.

## Updates and warnings

The extension reads [`docs/status.json`](docs/status.json) from this site when it opens, before each run, and every 20 minutes during one. That file can:

- announce a new version: the toolbar icon shows **NEW** and the downloader offers the zip with update steps
- block versions older than `minimum`, for when Higgsfield changes something they depend on
- post a **caution** notice, or a **stop** that disables Start and pauses running downloads (the person can still choose to run anyway)
- switch everyone to Careful mode

Reading it sends nothing about you or your library.

## Going easy on Higgsfield

- **Speed: Careful** downloads two files at a time, waits between library pages and rests two minutes every 400 files.
- **Files per run** stops after 500 to 5,000 files; start again later and it carries on.
- **Pause if Higgsfield asks us to slow down** (on by default) pauses instead of retrying.

These lower the load on Higgsfield's servers. They do not hide anything: Higgsfield can see the requests on its own servers.

## Read this first

- **Not a Higgsfield product.** zGenMedia is not affiliated with Higgsfield.
- **Higgsfield's Terms restrict automated downloading** (section 5.2). This tool reads only your own account, through your own signed-in tab, and paces itself. Using it is your decision and your risk.
- **Soul training photos are not returned by Higgsfield.** It reports the photo count only. Photos you uploaded yourself are in the Uploads folder.
- **Some originals may already be gone.** The tool saves the preview copy when one exists and lists the rest in its report.
- **Nothing about you leaves your computer.** The extension talks to higgsfield.ai and Higgsfield's file servers, and reads the public status file on this site.

## How it works

The extension runs entirely in a browser tab. It asks your signed-in Higgsfield tab for the library list one page at a time, streams each file straight to the folder you chose with the File System Access API, and looks up each item's prompt. Long runs are protected: stalled transfers are cut off and retried, the number of parallel downloads drops when errors appear, and both tabs are kept awake.

```
extension/        the unpacked extension (this is what the zip contains)
  src/engine.js     scan, download and prompt pipeline
  src/higgsfield.js requests made through the signed-in tab
  src/store.js      folder access and streaming writes
  src/naming.js     file names and prompt extraction
docs/             the website (GitHub Pages)
tests/            end-to-end tests: real Chrome, mocked Higgsfield
```

Run the tests with Node and Playwright:

```
node tests/unit.mjs
node tests/e2e.cjs "$PWD/extension" /tmp/shots
node tests/status.cjs "$PWD/extension" /tmp/shots
```

## More free tools from zGenMedia

- [**Phone TV**](https://github.com/zGenMedia/phone-tv): a TV-style home screen that turns an old Android phone into a streaming box. [Website and APK](https://zgenmedia.github.io/phone-tv/)
- [**Portrait Generator v2.0**](https://github.com/zGenMedia/zGenMedia-Portrait-Generator-v2.0): one photo in, a grid of new portraits and scenes out, same person kept recognisable.
- [**Group Photo Fusion**](https://github.com/zGenMedia/zGenMedia-Group-Photo-Fusion): merges two to four separate portraits into one realistic group photo.

Everything is at [github.com/zGenMedia](https://github.com/zGenMedia).

## Support

This is free and will stay free. Higgsfield changes its site often and every change can break a tool like this. If it saved your library, [support zGenMedia on Ko-fi](https://ko-fi.com/zgenmedia/tiers). A star on this repo helps too.

## Licence

[GPL-3.0](LICENSE). "Higgsfield" is a trademark of its owner, used here only to describe what this tool works with. Provided as is, with no warranty.
