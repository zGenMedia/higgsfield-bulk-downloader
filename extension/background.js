/**
 * Higgsfield Bulk Downloader by zGenMedia: background service worker.
 *
 * Only job: clicking the toolbar icon opens (or focuses) the downloader tab.
 * All real work happens in that tab, because a service worker is shut down
 * after about 30 seconds of inactivity and a long download would die with it.
 */

const PAGE = chrome.runtime.getURL('downloader.html');

chrome.action.onClicked.addListener(async () => {
  const open = await chrome.tabs.query({ url: PAGE });
  if (open.length) {
    await chrome.tabs.update(open[0].id, { active: true });
    await chrome.windows.update(open[0].windowId, { focused: true });
    return;
  }
  try {
    await chrome.tabs.create({ url: PAGE });
  } catch {
    // A private window cannot host an extension page: use a normal window.
    await chrome.windows.create({ url: PAGE });
  }
});
