'use strict';

/**
 * InstaDesk Autopilot — Auto Target Niche tests.
 *
 * Pure Node, no dependencies. Run from the project root:
 *
 *   node tests/niche.test.js
 *
 * Exit code 0 = all tests pass. Each test prints PASS/FAIL with its name.
 *
 * Covers: niche detection from captions (Trap / R&B / Dancehall / Drill),
 * fallback to the preset on empty / tied / weak captions, manual-hashtag
 * override, preset use when auto is off, niche carried on every planned
 * action, and the safety caps still holding with auto niche on. The
 * original suite (tests/autopilot.test.js) must stay green too.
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
    autoNiche: true,
    nichePreset: 'Trap',
    recentCaptions: [...AP.DEFAULT_CAPTIONS],
    manualHashtags: [],
    hashtags: ['trapbeats', 'typebeats'],
    competitors: [],
    locations: [],
    dailyBudget: 100,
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

function validated(raw) {
  return AP.validateSettings(raw).settings;
}

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

test('detection picks Trap from trap-heavy captions', () => {
  const det = AP.detectNiche(AP.DEFAULT_CAPTIONS);
  assertEq(det.niche, 'Trap', 'expected Trap, got ' + det.niche);
  assertEq(det.matchedCaptions, 4, 'expected 4 trap captions, got ' + det.matchedCaptions);
  assertEq(det.totalCaptions, 6, 'expected 6 captions total');
  assert(det.reason.indexOf('Detected: Trap') === 0, 'reason should start with the detection, got: ' + det.reason);
  assert(det.reason.indexOf('4 of your last 6 captions') >= 0, 'reason should name the count, got: ' + det.reason);
});

test('detection picks R&B from R&B captions', () => {
  const captions = [
    'New R&B slow jam out now 🌙 #rnbbeats #soul',
    'Smooth vocals on this one #rnb #rnbmusic',
    'For the lovers — soulful R&B vibes #rnbsoul',
  ];
  const det = AP.detectNiche(captions);
  assertEq(det.niche, 'R&B', 'expected R&B, got ' + det.niche);
  assertEq(det.matchedCaptions, 3, 'all 3 captions should match R&B');
});

test('detection picks Dancehall from dancehall captions', () => {
  const captions = [
    'Dancehall anthem 🇯🇲 #dancehall #reggae',
    'New riddim for the yard #dancehall #bashment',
    'Jamaica to the world 🌍 #dancehallmusic #jamaica',
  ];
  const det = AP.detectNiche(captions);
  assertEq(det.niche, 'Dancehall', 'expected Dancehall, got ' + det.niche);
  assertEq(det.matchedCaptions, 3, 'all 3 captions should match Dancehall');
});

test('detection picks Drill from drill captions', () => {
  const captions = [
    'New drill beat #drillbeats #ukdrill',
    'Slide on this drill type beat #drill #nydrill',
  ];
  const det = AP.detectNiche(captions);
  assertEq(det.niche, 'Drill', 'expected Drill, got ' + det.niche);
});

/* ------------------------------------------------------------------ */
/* Fallback                                                            */
/* ------------------------------------------------------------------ */

test('falls back to the preset when captions are empty', () => {
  const det = AP.detectNiche([]);
  assertEq(det.niche, null, 'empty captions should detect nothing');
  const resolved = AP.resolveNiche(validated(baseSettings({ recentCaptions: [], nichePreset: 'Dancehall' })));
  assertEq(resolved.niche, 'Dancehall', 'should fall back to the Dancehall preset');
  assertEq(resolved.source, 'preset', 'source should be preset');
  assert(resolved.reason.indexOf('No captions') === 0, 'reason should explain, got: ' + resolved.reason);
});

test('falls back to the preset when captions are tied', () => {
  // One trap caption and one R&B caption, equal scores — genuinely ambiguous.
  // (Note: "#trapbeats" would also match the "trapbeat" keyword, so the
  // tied pair uses "#trapbeat" to keep both sides at 4.)
  const det = AP.detectNiche(['#trapbeat', '#rnbbeats']);
  assertEq(det.niche, null, 'a tie should detect nothing');
  assert(det.reason.indexOf('No clear winner') === 0, 'reason should say tied, got: ' + det.reason);
  const resolved = AP.resolveNiche(validated(baseSettings({ recentCaptions: ['#trapbeat', '#rnbbeats'], nichePreset: 'Club' })));
  assertEq(resolved.niche, 'Club', 'should fall back to the Club preset');
  assertEq(resolved.source, 'preset', 'source should be preset');
});

test('falls back to the preset when captions carry no strong signal', () => {
  const det = AP.detectNiche(['Good morning everyone ☀️', 'Happy Friday y\'all', 'New post — link in bio']);
  assertEq(det.niche, null, 'generic captions should detect nothing');
  const resolved = AP.resolveNiche(validated(baseSettings({
    recentCaptions: ['Good morning everyone ☀️', 'Happy Friday y\'all'],
    nichePreset: 'Hip-Hop',
  })));
  assertEq(resolved.niche, 'Hip-Hop', 'should fall back to the Hip-Hop preset');
});

/* ------------------------------------------------------------------ */
/* Priority: manual > detected > preset                                */
/* ------------------------------------------------------------------ */

test('manual hashtags override auto detection', () => {
  const resolved = AP.resolveNiche(validated(baseSettings({
    recentCaptions: [...AP.DEFAULT_CAPTIONS], // trap-heavy, would detect Trap
    manualHashtags: ['dancehall', 'reggae'],
  })));
  assertEq(resolved.source, 'manual', 'manual should win over detection');
  assertEq(resolved.niche, 'Manual', 'niche label should be Manual');
  assertEq(JSON.stringify(resolved.hashtags), JSON.stringify(['dancehall', 'reggae']),
    'manual hashtags should be the pool');
});

test('preset is used when auto-detect is off', () => {
  const resolved = AP.resolveNiche(validated(baseSettings({
    autoNiche: false,
    nichePreset: 'Drill',
    recentCaptions: [...AP.DEFAULT_CAPTIONS],
  })));
  assertEq(resolved.source, 'preset', 'auto off should use the preset');
  assertEq(resolved.niche, 'Drill', 'should use the Drill preset');
  assertEq(JSON.stringify(resolved.hashtags), JSON.stringify(AP.NICHE_PRESETS.Drill.hashtags),
    'pool should be the Drill preset pool');
});

test('auto-detect wins over the preset when it is confident', () => {
  const resolved = AP.resolveNiche(validated(baseSettings({
    nichePreset: 'Drill', // preset says Drill, captions say Trap
    recentCaptions: [...AP.DEFAULT_CAPTIONS],
  })));
  assertEq(resolved.source, 'detected', 'confident detection should win');
  assertEq(resolved.niche, 'Trap', 'detected Trap should beat the Drill preset');
});

/* ------------------------------------------------------------------ */
/* Preset data                                                         */
/* ------------------------------------------------------------------ */

test('all six genre presets exist with valid hashtag pools', () => {
  const names = Object.keys(AP.NICHE_PRESETS);
  assertEq(names.length, 6, 'expected 6 presets, got ' + names.length);
  for (const name of ['Trap', 'Hip-Hop', 'R&B', 'Dancehall', 'Club', 'Drill']) {
    const p = AP.NICHE_PRESETS[name];
    assert(p, 'missing preset ' + name);
    assert(p.hashtags.length >= 5 && p.hashtags.length <= 10, `${name}: pool should be 5–10 tags, got ${p.hashtags.length}`);
    for (const h of p.hashtags) {
      assert(/^[a-z0-9_]{1,50}$/.test(h), `${name}: bad hashtag ${h}`);
    }
    assert(p.archetypes.length >= 1, `${name}: needs at least one archetype`);
    assert(Object.keys(p.keywords).length >= 5, `${name}: needs keyword terms for detection`);
  }
});

/* ------------------------------------------------------------------ */
/* Plans carry the niche                                               */
/* ------------------------------------------------------------------ */

test('plan carries the detected niche on the plan and every action', () => {
  const plan = AP.generatePlan(baseSettings(), { nowMs: MORNING, seed: 42 });
  assertEq(plan.status, 'planned', 'plan should generate');
  assertEq(plan.niche, 'Trap', 'plan niche should be Trap');
  assertEq(plan.nicheSource, 'detected', 'plan nicheSource should be detected');
  assert(plan.nicheReason && plan.nicheReason.indexOf('Detected: Trap') === 0,
    'plan should carry the reason, got: ' + plan.nicheReason);
  for (const a of plan.actions) {
    assertEq(a.niche, 'Trap', 'action ' + a.seq + ' should carry niche Trap');
    assert(a.source.indexOf('#') === 0 || a.source.indexOf('producer') >= 0 || a.source.indexOf('maker') >= 0,
      'action source should come from the Trap pool, got: ' + a.source);
  }
});

test('manual override plan uses only the manual hashtags', () => {
  const plan = AP.generatePlan(baseSettings({ manualHashtags: ['dancehall', 'reggae'] }), { nowMs: MORNING, seed: 42 });
  assertEq(plan.status, 'planned', 'plan should generate');
  assertEq(plan.niche, 'Manual', 'plan niche should be Manual');
  assertEq(plan.nicheSource, 'manual', 'plan nicheSource should be manual');
  for (const a of plan.actions) {
    assertEq(a.niche, 'Manual', 'action should carry niche Manual');
    assert(a.source === '#dancehall' || a.source === '#reggae',
      'source should be a manual hashtag, got: ' + a.source);
  }
});

test('preset fallback plan uses the preset pool', () => {
  const plan = AP.generatePlan(baseSettings({ recentCaptions: [], nichePreset: 'R&B' }), { nowMs: MORNING, seed: 42 });
  assertEq(plan.status, 'planned', 'plan should generate');
  assertEq(plan.niche, 'R&B', 'plan niche should be the R&B preset');
  assertEq(plan.nicheSource, 'preset', 'plan nicheSource should be preset');
  const poolTags = new Set(AP.NICHE_PRESETS['R&B'].hashtags.map((h) => '#' + h));
  for (const a of plan.actions) {
    assertEq(a.niche, 'R&B', 'action should carry niche R&B');
    assert(poolTags.has(a.source) || a.source.indexOf('producer') >= 0 || a.source.indexOf('singer') >= 0 || a.source.indexOf('vocalist') >= 0,
      'source should come from the R&B pool, got: ' + a.source);
  }
});

/* ------------------------------------------------------------------ */
/* Caps still hold with auto niche on                                  */
/* ------------------------------------------------------------------ */

test('safety caps still hold with auto niche (budgets 50 / 200 / 1000)', () => {
  for (const budget of [50, 200, 1000]) {
    const plan = AP.generatePlan(baseSettings({ dailyBudget: budget }), { nowMs: MORNING, seed: 42 });
    assertEq(plan.status, 'planned', 'budget ' + budget + ' should plan');
    assert(plan.stats.totalActions <= budget, `budget ${budget}: planned ${plan.stats.totalActions}`);
    assertEq(plan.stats.likes, plan.stats.totalActions, 'every action should be a like');
    for (const a of plan.actions) {
      assertEq(a.type, 'like', 'only likes in the visit model');
      assert(a.simulated === true, 'target must stay simulated');
      assert(a.targetRealism >= 0.6, 'target realism below 0.6');
      assertEq(a.targetPrivate, false, 'no private account in the plan');
      assertEq(a.targetFollowedByUser, false, 'no already-followed account in the plan');
    }
    // Visits stay grouped 2–4 likes per account.
    let prevVisit = null;
    let count = 0;
    const flush = () => {
      if (prevVisit !== null) assert(count >= 2 && count <= 4, `visit has ${count} likes, expected 2–4`);
    };
    for (const a of plan.actions) {
      if (a.visit !== prevVisit) { flush(); prevVisit = a.visit; count = 0; }
      count++;
    }
    flush();
  }
});

test('no action in the night window with auto niche on', () => {
  const late = new Date(2026, 10, 30, 22, 30, 0).getTime();
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: late, seed: 9 });
  for (const a of plan.actions) {
    const h = new Date(a.plannedAt).getHours();
    assert(h < 0 || h >= 7, `action at hour ${h} falls in the night window`);
  }
});

test('plans still group likes by visit with auto niche on', () => {
  const plan = AP.generatePlan(baseSettings({ dailyBudget: 200 }), { nowMs: MORNING, seed: 3 });
  const seenTargets = new Set();
  let prevTarget = null;
  for (const a of plan.actions) {
    if (a.target !== prevTarget) {
      assert(!seenTargets.has(a.target), 'account ' + a.target + ' visited twice');
      seenTargets.add(a.target);
      prevTarget = a.target;
    }
    if (a.visit > 1) {
      const prev = plan.actions[plan.actions.indexOf(a) - 1];
      if (a.visit !== prev.visit) assert(a.delayBeforeSec >= 30, 'between-visit pause below 30s');
    }
  }
  assert(plan.stats.visits > 1, 'plan should span several visits');
});

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

console.log('\n' + passed + ' passed, ' + failed + ' failed.');
if (failed > 0) {
  console.log('Failed: ' + failures.join(', '));
  process.exit(1);
}
