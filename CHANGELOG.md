# Changelog

## 2.2.0 (2026-12-03)
- Update and safety notices: checks zGenMedia's status file, shows NEW on the toolbar icon when an update is out, and can warn, block outdated versions, or pause runs if Higgsfield starts acting against bulk downloads.
- Careful mode: two downloads at a time, waits between pages, two-minute break every 400 files.
- Files-per-run limit (500 to 5,000) to spread a big library over several days.
- Pauses when Higgsfield asks it to slow down (on by default).
- Stops with a clear message if Higgsfield changes its library format.
- Colours match Higgsfield's charcoal and lime.

## 2.1.0 (2026-12-02)
- Downloads the files you uploaded: images, videos and audio, into an `Uploads` folder.
- Saves each Soul ID's cover image and a list of your Soul IDs.
- Falls back to Higgsfield's second API address if the first is unreachable.
- Renamed to "Higgsfield Bulk Downloader by zGenMedia".

## 2.0.3
- Wakes a sleeping Higgsfield tab (Edge) by reloading it.

## 2.0.2
- Opens Higgsfield itself when no tab is found and names the exact reason when not ready.

## 2.0.1
- Uses Higgsfield's rewritten prompt when an item has no typed prompt.
- Keeps unusual file extensions.

## 2.0.0
- Rebuilt. Saves the prompt for every item as a matching `.txt` file.
- Streams files straight to a folder on any drive; no ZIP step.
- Resumes by skipping what is already on disk. Pauses on sign-out, offline or a full drive.
