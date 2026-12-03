(function () {
'use strict';

/**
 * InstaDesk Unfollow non-followers — DRY-RUN SIMULATION ONLY.
 *
 * What this file does:
 *   Compares a SIMULATED following list against simulated followers and
 *   flags accounts the user follows who do not follow back, then plans
 *   an approved unfollow batch inside hard safety caps. It returns the
 *   scan and the plan as data. It NEVER executes an unfollow: there is
 *   no code path in this file (or anywhere in the extension) that
 *   unfollows anyone on a real Instagram account, and there is no live
 *   execution path for this feature yet.
 *
 *   Every account in a scan is SIMULATED — a generated placeholder
 *   username with generated signals. No real Instagram data is read,
 *   and no network request to Instagram is made.
 *
 * How it works:
 *   0. Build a simulated following list (each account carries:
 *      followsYouBack, followedDaysAgo, hasRecentDM, isVerified).
 *   1. Scan: exclude mutuals, keep-list accounts, anyone followed
 *      less than GRACE_PERIOD_DAYS ago, anyone with a recent DM, and
 *      (by default) verified accounts. What remains is flagged.
 *   2. The user reviews the flagged list and ticks the accounts they
 *      approve. Nothing is queued until they approve it.
 *   3. Plan: approved accounts are scheduled inside the caps — daily
 *      cap, 3–10 minute spacing, only 08:00–22:00, max 1 batch per day.
 *      The planner stops rather than bending a rule: a batch can come
 *      out smaller than the approved list, with the rest deferred.
 *
 * Deliberately NOT supported, by design:
 *   - No live unfollow execution. A future live version is a separate,
 *     separately reviewed build (see AUTOPILOT.md §8).
 *   - No automatic approval. Every unfollow needs an explicit tick.
 *   - No unfollow churn. This is a one-way cleanup, not a
 *     follow/unfollow cycle — autopilot itself never unfollows anyone.
 *
 * This file has no chrome.* dependencies so it can be unit-tested in Node.
 * In the browser it exposes `window.InstaDeskUnfollow`; in Node it exports
 * via `module.exports`.
 */

const UNFOLLOW_STORAGE_KEYS = {
  settings: 'instaDeskUnfollowSettings',
  scan: 'instaDeskUnfollowScan',
  queue: 'instaDeskUnfollowQueue',
};

/** Never flag anyone followed less than this many days ago. */
const GRACE_PERIOD_DAYS = 14;
/** Only plan unfollows between these local hours. */
const WINDOW_START_HOUR = 8;
const WINDOW_END_HOUR = 22;
/** Spacing between consecutive planned unfollows, in seconds. */
const MIN_DELAY_SEC = 180; // 3 minutes
const MAX_DELAY_SEC = 600; // 10 minutes
/** Max approved batches per calendar day. */
const MAX_BATCHES_PER_DAY = 1;
/** How many accounts the simulated scan looks at. */
const SIMULATED_FOLLOWING_COUNT = 120;

const UNFOLLOW_DEFAULTS = {
  /** Max unfollows planned per day. Range 5–30. */
  dailyCap: 20,
  /** Default: verified accounts are never flagged. */
  keepVerified: true,
  /** Usernames (no '@') that are never flagged. Empty by default — add
   *  collaborators, friends, and anyone you want to keep, in the popup. */
  keepList: [],
};

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

/** Mulberry32 — tiny deterministic PRNG, used when a seed is supplied. */
function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** Local 'YYYY-MM-DD' key for a Date — used for the one-batch-per-day rule. */
function dateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

/**
 * Normalize a username for comparison/storage: lowercase, strip a leading
 * '@', trim. Returns '' when the input is not a plausible handle.
 */
function normalizeUsername(name) {
  if (name === undefined || name === null) return '';
  const cleaned = String(name).trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_.]{1,50}$/.test(cleaned) ? cleaned : '';
}

/* ------------------------------------------------------------------ */
/* Settings validation                                                 */
/* ------------------------------------------------------------------ */

/**
 * Validate and clamp raw settings. Returns { settings, warnings[] }.
 * Never throws on bad input — it clamps to the safe range instead.
 */
function validateSettings(raw) {
  const warnings = [];
  const src = raw && typeof raw === 'object' ? raw : {};
  const settings = { ...UNFOLLOW_DEFAULTS };

  const cap = Number(src.dailyCap);
  if (!Number.isFinite(cap)) {
    warnings.push('dailyCap was not a number — using 20.');
    settings.dailyCap = 20;
  } else {
    const clamped = clamp(Math.round(cap), 5, 30);
    if (clamped !== cap) warnings.push(`dailyCap clamped to ${clamped}.`);
    settings.dailyCap = clamped;
  }

  settings.keepVerified = src.keepVerified !== false;

  const seen = new Set();
  settings.keepList = (Array.isArray(src.keepList) ? src.keepList : [])
    .map((n) => normalizeUsername(n))
    .filter((n) => n.length > 0 && !seen.has(n) && (seen.add(n), true))
    .slice(0, 100);
  if (settings.keepList.length === 0 && Array.isArray(src.keepList) && src.keepList.length > 0) {
    warnings.push('Keep list had no valid usernames — nothing kept.');
  }

  return { settings, warnings };
}

/* ------------------------------------------------------------------ */
/* Simulated following list                                            */
/* ------------------------------------------------------------------ */

const USERNAME_PARTS = {
  prefix: ['beat', 'prod', 'trap', 'lil', 'young', 'jay', 'drip', 'wave',
    'sound', 'sauce', 'melody', '808', 'plug', 'slatt', 'vibe', 'kash'],
  middle: ['maker', 'boy', '_', 'x', '.', 'official', 'music', 'beats',
    'frm', 'da', 'the', 'godd'],
  suffix: ['23', '416', 'xo', '2', '7', '99', 'to', 'ca', '19', '06', 'tv', '1'],
};

/**
 * Generate one simulated account the user follows. The signals are
 * generated too — the point is to exercise the safety filters, not to
 * model any real person.
 *
 * Mix (roughly, like a real following list): ~55% follow back, ~8%
 * verified, ~15% with a recent DM, ~20% followed in the last 14 days.
 */
function generateFollowedAccount(rng) {
  const username = pick(rng, USERNAME_PARTS.prefix) +
    pick(rng, USERNAME_PARTS.middle) +
    pick(rng, USERNAME_PARTS.prefix) +
    pick(rng, USERNAME_PARTS.suffix);
  // Followed-days: 20% recent (1–13 days, inside the grace period),
  // the rest spread across 14–400 days.
  const followedDaysAgo = rng() < 0.2
    ? 1 + Math.floor(rng() * 13)
    : 14 + Math.floor(rng() * 387);
  return {
    username,
    simulated: true,
    followsYouBack: rng() < 0.55,
    followedDaysAgo,
    hasRecentDM: rng() < 0.15,
    isVerified: rng() < 0.08,
  };
}

/**
 * Generate a simulated following list of `count` unique accounts.
 * @param {function} rng — random source (seeded in tests, Math.random live)
 * @param {number} [count] — defaults to SIMULATED_FOLLOWING_COUNT
 */
function generateFollowing(rng, count) {
  const n = typeof count === 'number' && count > 0 ? Math.floor(count) : SIMULATED_FOLLOWING_COUNT;
  const random = typeof rng === 'function' ? rng : Math.random;
  const seen = new Set();
  const list = [];
  let guard = 0;
  while (list.length < n && guard < n * 20) {
    guard++;
    const acct = generateFollowedAccount(random);
    if (seen.has(acct.username)) continue;
    seen.add(acct.username);
    list.push(acct);
  }
  return list;
}

/* ------------------------------------------------------------------ */
/* Scan — who is safe to flag                                          */
/* ------------------------------------------------------------------ */

/**
 * Scan a following list and flag the accounts that are safe to consider
 * unfollowing. An account is flagged only when ALL of these hold:
 *   - does NOT follow you back
 *   - is NOT on the keep list
 *   - was followed at least GRACE_PERIOD_DAYS ago
 *   - has NO recent DM conversation
 *   - is NOT verified, or keepVerified is off
 *
 * @param {Array} following — simulated following list
 * @param {object} rawSettings — user settings (validated + clamped first)
 * @returns {object} scan — { scannedAt, mode:'dry-run', totalFollowing,
 *   mutuals, excluded, flagged[], settings, warnings }
 *
 * flagged[] is sorted oldest-followed first (the safest to review first).
 * Each flagged entry carries its reason in plain words, e.g.
 * "doesn't follow you back · followed 60 days ago".
 */
function scanForUnfollows(following, rawSettings) {
  const { settings, warnings } = validateSettings(rawSettings);
  const list = Array.isArray(following) ? following : [];
  const keep = new Set(settings.keepList);
  const excluded = { mutual: 0, keepList: 0, gracePeriod: 0, recentDM: 0, verified: 0 };
  const flagged = [];

  for (const acct of list) {
    const username = normalizeUsername(acct && acct.username ? acct.username : '');
    if (!username) continue;
    if (acct.followsYouBack) { excluded.mutual++; continue; }
    if (keep.has(username)) { excluded.keepList++; continue; }
    const days = Number(acct.followedDaysAgo);
    if (!Number.isFinite(days) || days < GRACE_PERIOD_DAYS) { excluded.gracePeriod++; continue; }
    if (acct.hasRecentDM) { excluded.recentDM++; continue; }
    if (acct.isVerified && settings.keepVerified) { excluded.verified++; continue; }
    const reasons = ["doesn't follow you back", 'followed ' + days + ' days ago'];
    if (acct.isVerified) reasons.push('verified account');
    flagged.push({
      username,
      followedDaysAgo: days,
      isVerified: !!acct.isVerified,
      hasRecentDM: false,
      reasons,
      reasonText: reasons.join(' · '),
      simulated: true,
    });
  }

  flagged.sort((a, b) => b.followedDaysAgo - a.followedDaysAgo);

  return {
    scannedAt: new Date().toISOString(),
    mode: 'dry-run',
    totalFollowing: list.length,
    mutuals: excluded.mutual,
    excluded,
    flagged,
    settings: { ...settings },
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* Batch planner — approved unfollows, inside the caps                  */
/* ------------------------------------------------------------------ */

/** First plannable moment on or after nowMs: today 08:00 if now is
 *  earlier, now itself inside the window, or tomorrow 08:00 if the
 *  window has already closed today. */
function windowStart(nowMs) {
  const d = new Date(nowMs);
  const open = new Date(d);
  open.setHours(WINDOW_START_HOUR, 0, 0, 0);
  if (d.getTime() < open.getTime()) return open.getTime();
  const close = new Date(d);
  close.setHours(WINDOW_END_HOUR, 0, 0, 0);
  if (d.getTime() >= close.getTime()) {
    const tomorrow = new Date(d);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(WINDOW_START_HOUR, 0, 0, 0);
    return tomorrow.getTime();
  }
  return d.getTime();
}

/** 22:00 on the same calendar day as the given timestamp. */
function windowEndMs(tMs) {
  const d = new Date(tMs);
  d.setHours(WINDOW_END_HOUR, 0, 0, 0);
  return d.getTime();
}

/**
 * Plan an approved unfollow batch.
 *
 * @param {object} scan — the scan the approvals came from (flagged list
 *   is re-checked: only accounts still flagged can be queued)
 * @param {Array<string>} approvedUsernames — usernames the user ticked
 * @param {object} rawSettings — user settings (validated + clamped first)
 * @param {object} [opts] — { nowMs, seed, existingBatchDate }
 *   existingBatchDate is the local 'YYYY-MM-DD' of an already-planned
 *   batch; a second batch on the same day is refused.
 * @returns {object} plan — { id, generatedAt, mode:'dry-run',
 *   status:'planned'|'empty', reason?, settings, stats, actions[],
 *   deferredUsernames[] }
 *
 * Caps enforced by the planner: at most dailyCap actions, spaced
 * MIN_DELAY_SEC–MAX_DELAY_SEC apart, only inside 08:00–22:00, one batch
 * per day. Anything that does not fit is deferred, never squeezed in.
 */
function planUnfollowBatch(scan, approvedUsernames, rawSettings, opts) {
  const { settings, warnings } = validateSettings(rawSettings);
  const options = opts || {};
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const rng = typeof options.seed === 'number'
    ? createRng(options.seed)
    : (typeof options.rng === 'function' ? options.rng : Math.random);

  const base = {
    id: 'uf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    generatedAt: new Date(nowMs).toISOString(),
    mode: 'dry-run',
    settings: { ...settings },
    warnings,
    stats: { totalActions: 0, deferred: 0, firstActionAt: null, lastActionAt: null },
    actions: [],
    deferredUsernames: [],
  };

  if (options.existingBatchDate && options.existingBatchDate === dateKey(new Date(nowMs))) {
    return { ...base, status: 'empty', reason: 'A batch is already planned for today — one batch per day.' };
  }

  // Only accounts still flagged in the scan can be queued. Anything the
  // user ticked that is no longer flagged (e.g. keep list changed) is
  // dropped silently — it was never approved for unfollowing.
  const flaggedByName = new Map();
  for (const f of (scan && scan.flagged) || []) flaggedByName.set(f.username, f);
  const seen = new Set();
  const approved = (Array.isArray(approvedUsernames) ? approvedUsernames : [])
    .map((u) => normalizeUsername(u))
    .filter((u) => u && flaggedByName.has(u) && !seen.has(u) && (seen.add(u), true));
  if (approved.length === 0) {
    return { ...base, status: 'empty', reason: 'No approved accounts to plan — tick the checkboxes first.' };
  }

  const toPlan = approved.slice(0, settings.dailyCap);
  const deferredUsernames = approved.slice(settings.dailyCap);

  let t = windowStart(nowMs);
  const end = windowEndMs(t);
  const actions = [];
  for (let i = 0; i < toPlan.length; i++) {
    if (i > 0) t += randInt(rng, MIN_DELAY_SEC, MAX_DELAY_SEC) * 1000;
    // Window closed: stop planning, defer the rest. Never squeeze an
    // action in past 22:00.
    if (t > end) {
      deferredUsernames.push(...toPlan.slice(i));
      break;
    }
    actions.push({
      id: 'u_' + i,
      seq: i + 1,
      plannedAt: new Date(t).toISOString(),
      username: toPlan[i],
      delayBeforeSec: i === 0 ? 0 : null, // filled below
      status: 'approved',
      simulated: true,
    });
  }
  for (let i = 1; i < actions.length; i++) {
    actions[i].delayBeforeSec = Math.round(
      (new Date(actions[i].plannedAt) - new Date(actions[i - 1].plannedAt)) / 1000,
    );
  }

  const stats = {
    totalActions: actions.length,
    deferred: deferredUsernames.length,
    firstActionAt: actions.length ? actions[0].plannedAt : null,
    lastActionAt: actions.length ? actions[actions.length - 1].plannedAt : null,
  };

  return {
    ...base,
    status: actions.length ? 'planned' : 'empty',
    reason: actions.length ? undefined : 'No actions fit inside the 08:00–22:00 window today.',
    stats,
    actions,
    deferredUsernames,
  };
}

/**
 * Kill switch for the unfollow queue. Returns a cancelled plan: actions
 * cleared, status set, deferred list emptied. Callers must also persist
 * the cleared queue in storage. (The popup's autopilot kill switch calls
 * this too, so one click clears both queues.)
 */
function applyKillSwitchToUnfollow(queue) {
  const now = new Date().toISOString();
  return {
    ...(queue || {}),
    status: 'cancelled',
    cancelledAt: now,
    actions: [],
    deferredUsernames: [],
    stats: { totalActions: 0, deferred: 0, firstActionAt: null, lastActionAt: null },
    settings: { ...(queue && queue.settings ? queue.settings : UNFOLLOW_DEFAULTS) },
  };
}

/* ------------------------------------------------------------------ */
/* Exports                                                             */
/* ------------------------------------------------------------------ */

const InstaDeskUnfollow = {
  UNFOLLOW_DEFAULTS,
  UNFOLLOW_STORAGE_KEYS,
  GRACE_PERIOD_DAYS,
  WINDOW_START_HOUR,
  WINDOW_END_HOUR,
  MIN_DELAY_SEC,
  MAX_DELAY_SEC,
  MAX_BATCHES_PER_DAY,
  SIMULATED_FOLLOWING_COUNT,
  validateSettings,
  normalizeUsername,
  generateFollowing,
  generateFollowedAccount,
  scanForUnfollows,
  planUnfollowBatch,
  applyKillSwitchToUnfollow,
  dateKey,
  createRng,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = InstaDeskUnfollow;
}
if (typeof window !== 'undefined') {
  window.InstaDeskUnfollow = InstaDeskUnfollow;
}

})();
