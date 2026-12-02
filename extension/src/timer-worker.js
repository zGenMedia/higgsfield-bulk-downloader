/**
 * Timers that keep their pace when the tab is in the background.
 *
 * A hidden tab has its own setTimeout slowed to once a second, and after five
 * minutes to once a minute. Timers inside a worker are not slowed that way,
 * so every wait in the download pipeline goes through here.
 */
self.onmessage = (e) => {
  const { id, ms } = e.data;
  setTimeout(() => self.postMessage(id), ms);
};
