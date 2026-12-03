'use strict';

/**
 * InstaDesk Autopilot — test harness (visit model, v0.5.0).
 *
 * Pure Node, no dependencies. Run from the project root:
 *
 *   node tests/autopilot.test.js
 *
 * Exit code 0 = all tests pass. Each test prints PASS/FAIL with its name.
 *
 * The harness loads extension/autopilot.js via require() — the engine is
 * written to work both in the browser (window.InstaDeskAutopilot) and in
 * Node (module.exports), and has no chrome.* dependencies.
 *
 * Visit model: a plan is a sequence of account visits. Each visit likes
 * 2–4 pictures on ONE account, then the planner moves on. Private
 * accounts and accounts the user already follows are never targeted.
 * The daily budget (50–1000, default 1000) is the master cap.
 */

const path = require('path');
const AP = require(path.join(__dirname, '..', 'extension', 'autopilot.js'));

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

/** Mid-morning on a weekday — safely inside allowed hours. */
const MORNING = new Date(2026, 10, 30, 9, 0, 0).getTime(); // Mon Nov 30 2026, 09:00 local

function baseSettings(overrides) {
  return {
    enabled: true,
    hashtags: ['trapbeats', 'typebeats'],
    competitors: [],
    locations: [],
    dailyBudget: 1000,
    likeMinDelaySec: 5,
    likeMaxDelaySec: 15,
    visitMinPauseSec: 30,
    visitMaxPauseSec: 120,
    maxActionsPerSession: 80,
    restMinMinutes: 10,
    restMaxMinutes: 20,
    nightStartHour: 0,
    nightEndHour: 7,
    dayEndHour: 23,
    ...(overrides || {}),
  };
}

/** Group a plan's actions by visit number, in order. */
function visitsOf(plan) {
  const groups = [];
  for (const a of plan.actions) {
    let v = groups[groups.length - 1];
    if (!v || v.visit !== a.visit) {
      v = { visit: a.visit, target: a.target, actions: [] };
      groups.push(v);
    }
    v.actions.push(a);
  }
  return groups;
}

/* ------------------------------------------------------------------ */
/* Budget cap                                                          */
/* ------------------------------------------------------------------ */

test('total planned actions never exceed the daily budget (50 / 200 / 1000)', () => {
  for (const budget of [50, 200, 1000]) {
    const plan = AP.generatePlan(baseSettings({ dailyBudget: budget }), { nowMs: MORNING, seed: 42 });
    assertEq(plan.status, 'planned', 'budget ' + budget + ' should plan');
    assert(plan.stats.totalActions <= budget,
      `budget ${budget}: planned ${plan.stats.totalActions}`);
    assertEq(plan.actions.length, plan.stats.totalActions, 'actions array matches stats');
    assertEq(plan.stats.likes, plan.stats.totalActions, 'every action is a like');
  }
});

test('a 1000-action budget actually plans close to 1000 likes inside the day', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000 }), { nowMs: MORNING, seed: 42 });
  assert(plan.stats.totalActions >= 900,
    `budget 1000 from 09:00 should plan 900+, got ${plan.stats.totalActions}`);
});

/* ------------------------------------------------------------------ */
/* Visit model                                                         */
/* ------------------------------------------------------------------ */

test('every visit likes 2–4 pictures', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 42 });
  const visits = visitsOf(plan);
  assert(visits.length > 0, 'plan should have visits');
  for (const v of visits) {
    assert(v.actions.length >= 2 && v.actions.length <= 4,
      `visit ${v.visit} has ${v.actions.length} likes, expected 2–4`);
    assertEq(v.actions[0].visitSize, v.actions.length, 'visitSize should match the group');
    v.actions.forEach((a, i) => assertEq(a.likeIndex, i + 1, 'likeIndex should count 1..n in the visit'));
  }
});

test('all likes of one account are consecutive before moving on', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 42 });
  const seen = new Set();
  let prevTarget = null;
  for (const a of plan.actions) {
    if (a.target !== prevTarget) {
      assert(!seen.has(a.target), 'account ' + a.target + ' appears in two separate visits');
      seen.add(a.target);
      prevTarget = a.target;
    }
  }
  // Visit numbers increase by exactly 1 per group, in order.
  const visits = visitsOf(plan);
  visits.forEach((v, i) => assertEq(v.visit, i + 1, 'visit numbers should run 1..n in order'));
  assertEq(plan.stats.visits, visits.length, 'stats.visits should match the groups');
});

test('no target account is visited twice inside one plan', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 37 });
  const visits = visitsOf(plan);
  const seen = new Set();
  for (const v of visits) {
    assert(!seen.has(v.target), 'account ' + v.target + ' visited in two separate visits');
    seen.add(v.target);
  }
});

/* ------------------------------------------------------------------ */
/* Skip rules: private + already followed                              */
/* ------------------------------------------------------------------ */

test('no private account ever appears in a plan', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000 }), { nowMs: MORNING, seed: 42 });
  assert(plan.stats.excludedPrivate > 0, 'the pool should have seen private accounts to skip');
  for (const a of plan.actions) {
    assertEq(a.targetPrivate, false, 'action ' + a.seq + ' targets a private account');
  }
});

test('no already-followed account ever appears in a plan', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000 }), { nowMs: MORNING, seed: 42 });
  assert(plan.stats.excludedFollowedByUser > 0, 'the pool should have seen already-followed accounts to skip');
  for (const a of plan.actions) {
    assertEq(a.targetFollowedByUser, false, 'action ' + a.seq + ' targets an account the user already follows');
  }
});

test('isEligibleCandidate drops private, followed, low-realism, and few-post accounts', () => {
  const good = { hasProfilePic: true, postCount: 50, followers: 500, following: 400, isPrivate: false, followedByUser: false };
  assert(AP.isEligibleCandidate(good) === true, 'a good account should be eligible');
  assert(AP.isEligibleCandidate({ ...good, isPrivate: true }) === false, 'private should be ineligible');
  assert(AP.isEligibleCandidate({ ...good, followedByUser: true }) === false, 'already-followed should be ineligible');
  assert(AP.isEligibleCandidate({ ...good, postCount: 1 }) === false, 'under 2 posts should be ineligible');
  assert(AP.isEligibleCandidate({ ...good, hasProfilePic: false, postCount: 5 }) === false, 'low realism should be ineligible');
  assert(AP.isEligibleCandidate(null) === false, 'null should be ineligible');
});

test('generated candidates carry the new private / followed signals', () => {
  const rng = AP.createRng(123);
  let sawPrivate = false;
  let sawFollowed = false;
  for (let i = 0; i < 200; i++) {
    const c = AP.generateCandidate(rng, '#trapbeats');
    assert(typeof c.isPrivate === 'boolean', 'candidate needs isPrivate');
    assert(typeof c.followedByUser === 'boolean', 'candidate needs followedByUser');
    if (c.isPrivate) sawPrivate = true;
    if (c.followedByUser) sawFollowed = true;
  }
  assert(sawPrivate, '200 candidates should include some private ones');
  assert(sawFollowed, '200 candidates should include some already-followed ones');
});

/* ------------------------------------------------------------------ */
/* Timing                                                              */
/* ------------------------------------------------------------------ */

test('delays are 5–15s inside a visit and 30–120s between accounts', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 21 });
  let inVisit = 0;
  let between = 0;
  let betweenInRange = 0;
  for (let i = 1; i < plan.actions.length; i++) {
    const a = plan.actions[i];
    const prev = plan.actions[i - 1];
    if (a.visit === prev.visit) {
      inVisit++;
      assert(a.delayBeforeSec >= 5 && a.delayBeforeSec <= 15,
        `within-visit delay ${a.delayBeforeSec}s outside 5–15s`);
    } else {
      between++;
      assert(a.delayBeforeSec >= 30,
        `between-visit delay ${a.delayBeforeSec}s below 30s`);
      // A session change means a rest break happened (10–20 min), so the
      // gap is longer than the plain 30–120s between-visit pause.
      if (a.session === prev.session) {
        assert(a.delayBeforeSec <= 120,
          `between-visit delay ${a.delayBeforeSec}s above 120s without a rest`);
        betweenInRange++;
      }
    }
  }
  assert(inVisit > 0, 'plan should have within-visit delays to check');
  assert(between > 0, 'plan should have between-visit delays to check');
  assert(betweenInRange > 0, 'expected some plain 30–120s pauses between accounts');
  const unique = new Set(plan.actions.slice(1).map((a) => a.delayBeforeSec));
  assert(unique.size > 5, 'delays should vary, got only ' + unique.size + ' distinct values');
});

test('no session exceeds maxActionsPerSession; a 1000-like day spans sessions', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000, maxActionsPerSession: 80 }), { nowMs: MORNING, seed: 5 });
  const perSession = {};
  for (const a of plan.actions) perSession[a.session] = (perSession[a.session] || 0) + 1;
  for (const [s, count] of Object.entries(perSession)) {
    assert(count <= 80, `session ${s} has ${count} actions, cap is 80`);
  }
  assert(plan.stats.sessions > 1, 'a 1000-action day should span multiple sessions');
});

test('no action is planned inside the night window (00:00–07:00)', () => {
  // Start late evening so the planner has to roll past midnight.
  const late = new Date(2026, 10, 30, 22, 30, 0).getTime();
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000 }), { nowMs: late, seed: 9 });
  for (const a of plan.actions) {
    const h = new Date(a.plannedAt).getHours();
    assert(h < 0 || h >= 7, `action at hour ${h} falls in the night window`);
  }
});

test('no action is planned after dayEndHour (23:00)', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 1000 }), { nowMs: MORNING, seed: 13 });
  for (const a of plan.actions) {
    const d = new Date(a.plannedAt);
    assert(d.getHours() < 23, `action at ${a.plannedAt} is past 23:00`);
  }
});

test('actions are in chronological order', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 17 });
  for (let i = 1; i < plan.actions.length; i++) {
    assert(new Date(plan.actions[i].plannedAt) >= new Date(plan.actions[i - 1].plannedAt),
      'action ' + i + ' is out of order');
  }
});

/* ------------------------------------------------------------------ */
/* Safety / scope                                                       */
/* ------------------------------------------------------------------ */

test('toggle OFF refuses to generate a plan', () => {
  const plan = AP.generatePlan(baseSettings({ enabled: false }), { nowMs: MORNING, seed: 1 });
  assertEq(plan.status, 'empty', 'status should be empty when off');
  assertEq(plan.actions.length, 0, 'no actions when off');
  assert(plan.reason && plan.reason.length > 0, 'should explain why');
});

test('kill switch clears the queue and forces the toggle off', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 23 });
  assert(plan.actions.length > 0, 'setup: plan should have actions');
  const killed = AP.applyKillSwitch(plan);
  assertEq(killed.status, 'cancelled', 'status should be cancelled');
  assertEq(killed.actions.length, 0, 'actions should be cleared');
  assertEq(killed.settings.enabled, false, 'toggle should be forced off');
  assertEq(killed.stats.totalActions, 0, 'stats should be zeroed');
  assertEq(killed.stats.visits, 0, 'visit count should be zeroed');
  assert(killed.cancelledAt, 'cancelledAt should be set');
});

test('only like actions are ever generated', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 29 });
  for (const a of plan.actions) {
    assertEq(a.type, 'like', 'unexpected action type: ' + a.type);
    assert(a.type !== 'follow' && a.type !== 'comment' && a.type !== 'dm' && a.type !== 'story_view',
      'only likes in the visit model, got: ' + a.type);
  }
  assertEq(JSON.stringify(AP.ACTION_TYPES), JSON.stringify(['like']), 'ACTION_TYPES should be likes only');
});

test('every target is a simulated account with realism >= 0.6', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 31 });
  for (const a of plan.actions) {
    assert(a.simulated === true, 'target ' + a.target + ' is not marked simulated');
    assert(a.targetRealism >= 0.6, `target ${a.target} realism ${a.targetRealism} < 0.6`);
  }
});

test('every planned action carries its account, visit number, and niche', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 33 });
  assertEq(plan.niche, 'Trap', 'plan niche should be Trap');
  for (const a of plan.actions) {
    assert(a.target && a.target.indexOf('@') === 0, 'action needs a target account');
    assert(typeof a.visit === 'number' && a.visit >= 1, 'action needs a visit number');
    assertEq(a.niche, 'Trap', 'action ' + a.seq + ' should carry niche Trap');
  }
});

test('validateSettings clamps out-of-range values instead of throwing', () => {
  const { settings, warnings } = AP.validateSettings({
    enabled: true,
    hashtags: ['trapbeats'],
    dailyBudget: 5000,
    likeMinDelaySec: 300,
    likeMaxDelaySec: 2,
  });
  assertEq(settings.dailyBudget, 1000, 'budget should clamp to 1000');
  assertEq(settings.likeMinDelaySec, 30, 'likeMinDelaySec should clamp to 30');
  assertEq(settings.likeMaxDelaySec, settings.likeMinDelaySec, 'likeMaxDelay should be raised to likeMinDelay');
  assert(warnings.length >= 3, 'should report the clamps, got ' + warnings.length);

  const low = AP.validateSettings({ enabled: true, dailyBudget: 10 }).settings;
  assertEq(low.dailyBudget, 50, 'budget should clamp up to 50');
});

/* ------------------------------------------------------------------ */
/* Determinism                                                         */
/* ------------------------------------------------------------------ */

test('same seed produces the same plan; different seed changes it', () => {
  const a = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 99 });
  const b = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 99 });
  const c = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 100 });
  assertEq(JSON.stringify(a.actions), JSON.stringify(b.actions), 'same seed must be identical');
  assert(JSON.stringify(a.actions) !== JSON.stringify(c.actions), 'different seed must differ');
});

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

console.log('\n' + passed + ' passed, ' + failed + ' failed.');
if (failed > 0) {
  console.log('Failed: ' + failures.join(', '));
  process.exit(1);
}
