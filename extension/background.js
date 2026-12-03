'use strict';

/**
 * InstaDesk background service worker (Manifest V3).
 *
 * Job: wake on a repeating alarm, check the scheduled queue in
 * chrome.storage.local, flag items whose time has come, and notify the user.
 * It does NOT publish anything yet — Phase 1b will add the content-script
 * publish flow. The worker only tracks due items and reminds.
 */

const QUEUE_KEY = 'instaDeskQueue';
const ALARM_NAME = 'instadesk-check-due';
const CHECK_INTERVAL_MINUTES = 1;

async function loadQueue() {
  const data = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.local.set({ [QUEUE_KEY]: queue });
}

/** Flag newly-due items and notify. Returns the items that just became due. */
async function checkDueItems() {
  const queue = await loadQueue();
  const now = Date.now();
  let changed = false;
  const newlyDue = [];

  for (const item of queue) {
    if (
      item.status === 'scheduled' &&
      item.scheduledAt &&
      new Date(item.scheduledAt).getTime() <= now
    ) {
      item.status = 'due';
      changed = true;
      newlyDue.push(item);
    }
  }

  if (changed) await saveQueue(queue);

  for (const item of newlyDue) {
    const preview = item.caption ? item.caption.slice(0, 80) : '(no caption)';
    await chrome.notifications.create('due-' + item.id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'InstaDesk — scheduled post is due',
      message: `${item.type} is due now: ${preview}`,
      priority: 1,
    }).catch((err) => console.warn('InstaDesk: notification failed', err));
  }

  return newlyDue;
}

function ensureAlarm() {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: CHECK_INTERVAL_MINUTES });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  checkDueItems();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  checkDueItems();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) checkDueItems();
});

// The popup asks for an immediate re-check whenever the queue changes.
chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === 'queueUpdated') checkDueItems();
  return false; // no async response
});
