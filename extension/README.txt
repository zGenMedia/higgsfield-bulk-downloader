Higgsfield Bulk Downloader by zGenMedia  v2.2.0
================================================

Backs up your Higgsfield library to a folder you choose:
  - every generated image and video
  - the prompt for each one, in a .txt file with the same name
  - the images, videos and audio you uploaded
  - your Soul IDs (cover image and a list)

Website and updates:  https://zgenmedia.github.io/higgsfield-bulk-downloader/
Source code:          https://github.com/zGenMedia/higgsfield-bulk-downloader


INSTALL (Microsoft Edge or Google Chrome, on a computer)
--------------------------------------------------------
1. Remove any older "BulkGen" / "zGenMedia Higgsfield" extension first.
2. Unzip this folder somewhere it can stay.
3. Open  edge://extensions  (or chrome://extensions) and turn on Developer mode.
4. Click "Load unpacked" and pick the unzipped folder.
5. If you use Higgsfield in an InPrivate / Incognito window: open the
   extension's Details and turn on "Allow in InPrivate".


USE
---
1. Sign in at higgsfield.ai.
2. Click the extension's toolbar icon. The downloader opens in its own tab.
3. Choose a folder on any drive. Files go into a "Higgsfield" folder inside it.
4. Press "Start download".

You can switch to other tabs and keep working. Leave the downloader tab and
the Higgsfield tab open until it finishes.


WHAT YOU GET
------------
  Higgsfield/
    2026-11/
      2026-11-30_142210_seedream-v4-5_3ee05630.png
      2026-11-30_142210_seedream-v4-5_3ee05630.txt   <- the prompt
    Uploads/
      2026-11/
        2026-11-28_091455_upload-reference-shot_aa41c2d0.jpg
    Soul IDs/
      2026-05-28_202640_soul-star-cover_dd000001.webp
      Soul IDs.txt
    _zGenMedia-report.txt    <- what was saved, skipped and failed, and why

File names are the creation date and time (UTC), the model or original file
name, and the start of the item's id. They never change, which is what makes
resuming work.


STOPPING AND RESUMING
---------------------
Anything already in the folder is skipped. So:
  - Stop, close the tab or restart the PC at any time, then press Start again.
  - Run it again next month to fetch only what is new.
  - "Retry failed" at the end retries only the items that failed.

If you are signed out, go offline, the drive fills up or the Higgsfield tab
is closed, the run pauses and tells you what to do. Nothing is lost.


GOOD TO KNOW
------------
- Not affiliated with Higgsfield. Higgsfield's Terms restrict automated
  downloading; use this on your own account and at your own risk.
- Soul IDs: Higgsfield reports how many photos a Soul was trained on but does
  not give the photos back. The cover image and a list are saved. Photos you
  uploaded yourself are in the Uploads folder.
- Edge puts background tabs to sleep. The downloader wakes the Higgsfield tab
  by reloading it when needed. To stop Edge sleeping it at all, add
  higgsfield.ai under  edge://settings/system  >  "Never put these sites to
  sleep".
- "Failed: the file is no longer on Higgsfield's servers (HTTP 403)" means
  Higgsfield itself no longer has that file. If a smaller preview copy still
  exists it is saved with "_preview" in the name and listed in the report.
- Items with no prompt (uploads, upscales, some tools) get no .txt file.
- Nothing about you is sent anywhere. The extension talks to higgsfield.ai
  and Higgsfield's file servers, and reads a small public status file on
  the zGenMedia website to hear about updates and warnings.
- UPDATES: when a new version is out, the toolbar icon shows NEW and the
  downloader shows a download button. To update: unzip the new version,
  replace the files in this folder with it, then click the reload arrow on
  the extension at edge://extensions.
- BIG LIBRARIES: Speed "Careful" plus a "Files per run" limit downloads a
  little at a time with breaks. It lowers the load on Higgsfield; it does
  not hide anything from Higgsfield.

Free and open source (GPL-3.0).
Support the work:  https://ko-fi.com/zgenmedia/tiers
zgenmedia.com
