'use strict';

/**
 * InstaDesk Unfollow non-followers — test harness.
 *
 * Pure Node, no dependencies. Run from the project root:
 *
 *   node tests/unfollow.test.js
 *
 * Exit code 0 = all tests pass. Each test prints PASS/FAIL with its name.
 *
 * The harness loads extension/unfollow.js via require() — the engine is
 * written to work both in the browser (window.InstaDeskUnfollow) and in
 * Node (module.exports), and has no chrome.* dependencies.
 *
 * Also run the autopilot suite alongside this one to keep it green:
 *
 *   node tests/autopilot.test.js
 */

const path = require('path');
const UF = require(path.join(__dirname, '..', 'extension', 'unfollow.js'));

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS  ' + name);
  } catch (err) {
    failed++;
    failures.push(name);
    console.log('FAIL  ' + name + ' — ' + err.message);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || 'not equal') + ` (got ${actual}, expected ${expected})`);
  }
}

/** Mid-morning on a weekday — safely inside the 08:00–22:00 window. */
const MORNING = new Date(2026, 10, 30, 9, 0, 0).getTime(); // Mon Nov 30 2026, 09:00 local

function baseSettings(overrides) {
  return {
    dailyCap: 20,
    keepVerified: true,
    keepList: [],
    ...(overrides || {}),
  };
}

/** One simulated followed account; override any signal. */
function acct(username, overrides) {
  return {
    username,
    simulated: true,
    followsYouBack: false,
    followedDaysAgo: 60,
    hasRecentDM: false,
    isVerified: false,
    ...(overrides || {}),
  };
}

function flaggedNames(scan) {
  return scan.flagged.map((f) => f.username);
}

/** A small mixed list used by several scan tests. */
function mixedList() {
  return [
    acct('mutual_mike', { followsYouBack: true }),
    acct('mutual_sara', { followsYouBack: true, followedDaysAgo: 200 }),
    acct('kept_collab', { followedDaysAgo: 90 }),
    acct('fresh_face', { followedDaysAgo: 5 }),
    acct('just_followed', { followedDaysAgo: 13 }),
    acct('two_weeks', { followedDaysAgo: 14 }),
    acct('dm_friend', { followedDaysAgo: 45, hasRecentDM: true }),
    acct('verified_star', { followedDaysAgo: 120, isVerified: true }),
    acct('plain_ghost', { followedDaysAgo: 60 }),
    acct('old_ghost', { followedDaysAgo: 300 }),
  ];
}

/* ------------------------------------------------------------------ */
/* Scan filters                                                        */
/* ------------------------------------------------------------------ */

test('mutuals (follow you back) are never listed', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  const names = flaggedNames(scan);
  assert(!names.includes('mutual_mike'), 'mutual_mike flagged');
  assert(!names.includes('mutual_sara'), 'mutual_sara flagged');
  assertEq(scan.mutuals, 2, 'mutuals count');
});

test('keep-list accounts are never listed (case and @ tolerated)', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings({ keepList: ['@Kept_Collab', 'someone_else'] }));
  const names = flaggedNames(scan);
  assert(!names.includes('kept_collab'), 'kept_collab flagged despite keep list');
  assertEq(scan.excluded.keepList, 1, 'keep-list exclusion count');
});

test('accounts followed under 14 days ago are never listed; exactly 14 days is flaggable', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  const names = flaggedNames(scan);
  assert(!names.includes('fresh_face'), '5-day follow flagged');
  assert(!names.includes('just_followed'), '13-day follow flagged');
  assert(names.includes('two_weeks'), '14-day follow should be flaggable');
  assertEq(scan.excluded.gracePeriod, 2, 'grace-period exclusion count');
});

test('accounts with a recent DM are never listed', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  const names = flaggedNames(scan);
  assert(!names.includes('dm_friend'), 'dm_friend flagged despite recent DM');
  assertEq(scan.excluded.recentDM, 1, 'recent-DM exclusion count');
});

test('verified accounts are kept by default', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  const names = flaggedNames(scan);
  assert(!names.includes('verified_star'), 'verified_star flagged with keepVerified on');
  assertEq(scan.excluded.verified, 1, 'verified exclusion count');
});

test('verified accounts ARE flagged when keepVerified is off (and labelled)', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings({ keepVerified: false }));
  const names = flaggedNames(scan);
  assert(names.includes('verified_star'), 'verified_star should be flaggable with keepVerified off');
  const entry = scan.flagged.find((f) => f.username === 'verified_star');
  assert(entry.reasonText.indexOf('verified account') >= 0, 'reason should mention verified');
});

test('flagged entries carry a plain-words reason', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  const entry = scan.flagged.find((f) => f.username === 'old_ghost');
  assert(entry, 'old_ghost should be flagged');
  assertEq(entry.reasonText, "doesn't follow you back · followed 300 days ago", 'reason text');
  assert(entry.simulated === true, 'flagged entry must be marked simulated');
});

test('scan counts add up: every account is mutual, excluded, or flagged', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings({ keepList: ['kept_collab'] }));
  const e = scan.excluded;
  const accounted = scan.mutuals + e.keepList + e.gracePeriod + e.recentDM + e.verified + scan.flagged.length;
  assertEq(accounted, scan.totalFollowing, 'counts should cover every scanned account');
  assertEq(scan.flagged.length, 3, 'plain_ghost, old_ghost, two_weeks expected');
});

test('flagged list is sorted oldest-followed first', () => {
  const scan = UF.scanForUnfollows(mixedList(), baseSettings());
  assertEq(scan.flagged[0].username, 'old_ghost', 'oldest first');
});

/* ------------------------------------------------------------------ */
/* Simulated following list                                            */
/* ------------------------------------------------------------------ */

test('generated following list is all simulated, unique, and mixed', () => {
  const list = UF.generateFollowing(UF.createRng(7), 120);
  assertEq(list.length, 120, 'should generate 120 accounts');
  const names = new Set();
  let mutuals = 0;
  let ghosts = 0;
  for (const a of list) {
    assert(a.simulated === true, 'generated account must be marked simulated');
    assert(!names.has(a.username), 'duplicate username ' + a.username);
    names.add(a.username);
    if (a.followsYouBack) mutuals++;
    else ghosts++;
  }
  assert(mutuals > 20, 'expected a solid share of mutuals, got ' + mutuals);
  assert(ghosts > 20, 'expected a solid share of non-followers, got ' + ghosts);
});

/* ------------------------------------------------------------------ */
/* Batch planner — caps and window                                     */
/* ------------------------------------------------------------------ */

function scanOfGhosts(count, daysAgo) {
  const list = [];
  for (let i = 0; i < count; i++) list.push(acct('ghost_' + i, { followedDaysAgo: daysAgo || 90 }));
  return UF.scanForUnfollows(list, baseSettings());
}

test('daily cap is never exceeded; the rest is deferred', () => {
  const scan = scanOfGhosts(30, 90);
  const approved = scan.flagged.map((f) => f.username);
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings({ dailyCap: 20 }), { nowMs: MORNING, seed: 5 });
  assertEq(plan.status, 'planned', 'plan should be planned');
  assertEq(plan.actions.length, 20, 'cap 20 should bind, got ' + plan.actions.length);
  assertEq(plan.stats.totalActions, 20, 'stats should match');
  assertEq(plan.deferredUsernames.length, 10, '10 should be deferred');
  assertEq(plan.stats.deferred, 10, 'deferred stat should match');
});

test('no action is planned outside 08:00–22:00', () => {
  const scan = scanOfGhosts(25, 90);
  const approved = scan.flagged.map((f) => f.username);
  // Start late in the window: only what fits before 22:00 may be planned.
  const late = new Date(2026, 10, 30, 21, 30, 0).getTime();
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings({ dailyCap: 25 }), { nowMs: late, seed: 11 });
  const windowEnd = new Date(2026, 10, 30, 22, 0, 0).getTime();
  for (const a of plan.actions) {
    assert(new Date(a.plannedAt).getTime() <= windowEnd, 'action planned past 22:00: ' + a.plannedAt);
  }
  assert(plan.actions.length < 25, 'some actions should have been deferred past the window');
  assert(plan.deferredUsernames.length > 0, 'deferred list should hold the rest');
});

test('a plan starting after 22:00 rolls to tomorrow 08:00', () => {
  const scan = scanOfGhosts(5, 90);
  const approved = scan.flagged.map((f) => f.username);
  const night = new Date(2026, 10, 30, 23, 30, 0).getTime();
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: night, seed: 3 });
  assertEq(plan.status, 'planned', 'plan should roll to tomorrow');
  const first = new Date(plan.actions[0].plannedAt);
  assertEq(first.getDate(), 1, 'first action should be Dec 1');
  assertEq(first.getHours(), 8, 'first action should be at 08:00');
});

test('a plan starting before 08:00 waits until 08:00', () => {
  const scan = scanOfGhosts(5, 90);
  const approved = scan.flagged.map((f) => f.username);
  const early = new Date(2026, 10, 30, 6, 15, 0).getTime();
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: early, seed: 3 });
  const first = new Date(plan.actions[0].plannedAt);
  assertEq(first.getHours(), 8, 'first action should be at 08:00');
  assertEq(first.getMinutes(), 0, 'first action should be at 08:00 sharp');
});

test('delays between actions are 3–10 minutes and vary', () => {
  const scan = scanOfGhosts(10, 90);
  const approved = scan.flagged.map((f) => f.username);
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 17 });
  const delays = plan.actions.slice(1).map((a) => a.delayBeforeSec);
  assert(delays.length > 0, 'plan should have delays to check');
  for (const d of delays) {
    assert(d >= 180 && d <= 600, `delay ${d}s outside 180–600s`);
  }
  assert(new Set(delays).size > 1, 'delays should vary');
});

test('only approved accounts are queued; unapproved and unflagged names are dropped', () => {
  const scan = scanOfGhosts(5, 90);
  const plan = UF.planUnfollowBatch(scan, ['ghost_0', 'ghost_2', 'not_flagged', 'ghost_0'], baseSettings(), { nowMs: MORNING, seed: 21 });
  assertEq(plan.actions.length, 2, 'only ghost_0 and ghost_2 should be queued');
  const names = plan.actions.map((a) => a.username);
  assert(names.includes('ghost_0') && names.includes('ghost_2'), 'approved names missing');
  assert(!names.includes('not_flagged'), 'unflagged name was queued');
});

test('a second batch on the same day is refused', () => {
  const scan = scanOfGhosts(5, 90);
  const approved = scan.flagged.map((f) => f.username);
  const todayKey = UF.dateKey(new Date(MORNING));
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 23, existingBatchDate: todayKey });
  assertEq(plan.status, 'empty', 'second batch same day should be refused');
  assertEq(plan.actions.length, 0, 'no actions on a refused batch');
  assert(plan.reason && plan.reason.indexOf('one batch per day') >= 0, 'reason should mention the rule');
});

test('an empty approval list plans nothing', () => {
  const scan = scanOfGhosts(5, 90);
  const plan = UF.planUnfollowBatch(scan, [], baseSettings(), { nowMs: MORNING, seed: 29 });
  assertEq(plan.status, 'empty', 'empty approval should plan nothing');
  assertEq(plan.actions.length, 0, 'no actions');
});

test('every planned action is marked simulated', () => {
  const scan = scanOfGhosts(5, 90);
  const approved = scan.flagged.map((f) => f.username);
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 31 });
  for (const a of plan.actions) {
    assert(a.simulated === true, 'planned action must be marked simulated');
    assertEq(a.status, 'approved', 'action status should be approved');
  }
});

test('same seed produces the same plan; different seed changes it', () => {
  const scan = scanOfGhosts(8, 90);
  const approved = scan.flagged.map((f) => f.username);
  const a = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 99 });
  const b = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 99 });
  const c = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 100 });
  assertEq(JSON.stringify(a.actions.map((x) => x.plannedAt)), JSON.stringify(b.actions.map((x) => x.plannedAt)), 'same seed must be identical');
  assert(JSON.stringify(a.actions.map((x) => x.plannedAt)) !== JSON.stringify(c.actions.map((x) => x.plannedAt)), 'different seed must differ');
});

/* ------------------------------------------------------------------ */
/* Kill switch                                                         */
/* ------------------------------------------------------------------ */

test('kill switch clears the queue', () => {
  const scan = scanOfGhosts(5, 90);
  const approved = scan.flagged.map((f) => f.username);
  const plan = UF.planUnfollowBatch(scan, approved, baseSettings(), { nowMs: MORNING, seed: 37 });
  assert(plan.actions.length > 0, 'setup: plan should have actions');
  const killed = UF.applyKillSwitchToUnfollow(plan);
  assertEq(killed.status, 'cancelled', 'status should be cancelled');
  assertEq(killed.actions.length, 0, 'actions should be cleared');
  assertEq(killed.deferredUsernames.length, 0, 'deferred list should be cleared');
  assertEq(killed.stats.totalActions, 0, 'stats should be zeroed');
  assert(killed.cancelledAt, 'cancelledAt should be set');
});

test('kill switch on an empty queue still returns a cancelled queue', () => {
  const killed = UF.applyKillSwitchToUnfollow(null);
  assertEq(killed.status, 'cancelled', 'status should be cancelled');
  assertEq(killed.actions.length, 0, 'actions should be empty');
});

/* ------------------------------------------------------------------ */
/* Settings validation                                                 */
/* ------------------------------------------------------------------ */

test('validateSettings clamps dailyCap to 5–30 and cleans the keep list', () => {
  const { settings, warnings } = UF.validateSettings({
    dailyCap: 500,
    keepVerified: false,
    keepList: ['@Friend_One', 'friend_one', 'bad name!', '', 'ok_user'],
  });
  assertEq(settings.dailyCap, 30, 'cap should clamp to 30');
  assertEq(settings.keepVerified, false, 'keepVerified should stay false');
  assertEq(JSON.stringify(settings.keepList), JSON.stringify(['friend_one', 'ok_user']), 'keep list should be normalized and deduped');
  assert(warnings.length >= 1, 'should report the clamp');
  const low = UF.validateSettings({ dailyCap: 1 });
  assertEq(low.settings.dailyCap, 5, 'cap should clamp up to 5');
});

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

console.log('\n' + passed + ' passed, ' + failed + ' failed.');
if (failed > 0) {
  console.log('Failed: ' + failures.join(', '));
  process.exit(1);
}
