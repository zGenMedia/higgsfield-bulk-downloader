# Changelog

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
