/**
 * Higgsfield Bulk Downloader by zGenMedia: background service worker.
 *
 * 1. Clicking the toolbar icon opens (or focuses) the downloader tab. All real
 *    work happens in that tab, because a service worker is shut down after
 *    about 30 seconds of inactivity and a long download would die with it.
 * 2. A few times a day it reads zGenMedia's public status file and marks the
 *    toolbar icon when there is an update or a warning.
 */
import { checkStatus } from './src/status.js';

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

async function refreshBadge() {
  const st = await checkStatus();
  if (!st.ok) return; // offline or GitHub unreachable: leave the badge as it was
  let text = '', color = '#d1fe17', title = 'Open the Higgsfield Bulk Downloader';
  if (st.level === 'stop') { text = '!'; color = '#ff5a4e'; title = 'Higgsfield Bulk Downloader: zGenMedia advises not running it right now'; }
  else if (st.mustUpdate || st.updateAvailable) { text = 'NEW'; title = `Higgsfield Bulk Downloader: version ${st.latest} is available`; }
  else if (st.level === 'caution') { text = '!'; color = '#f0b429'; title = 'Higgsfield Bulk Downloader: read the notice before running'; }
  await chrome.action.setBadgeText({ text });
  if (text) await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('status', { periodInMinutes: 360 });
  refreshBadge();
});
chrome.runtime.onStartup.addListener(refreshBadge);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'status') refreshBadge(); });
chrome.runtime.onMessage.addListener((msg) => { if (msg === 'refresh-badge') refreshBadge(); });
