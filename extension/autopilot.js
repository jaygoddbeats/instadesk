'use strict';

/**
 * InstaDesk Autopilot — DRY-RUN SIMULATION ENGINE ONLY.
 *
 * What this file does:
 *   Plans a day of Instagram engagement (follow / like / story view) inside
 *   hard safety caps and returns the plan as data. It NEVER executes anything:
 *   there is no code path in this file (or anywhere in the extension) that
 *   follows, likes, or views a story on a real Instagram account.
 *
 *   Every target in a plan is SIMULATED — a generated placeholder username
 *   with generated realism signals. No real Instagram data is read, and no
 *   network request to Instagram is made.
 *
 * How it works (visit model — matches the original program's autopilot):
 *   0. Resolve the targeting niche — manual hashtags win, otherwise
 *      auto-detect from the user's recent captions, otherwise the chosen
 *      genre preset (Trap / Hip-Hop / R&B / Dancehall / Club / Drill).
 *   1. Build a pool of simulated candidate accounts from the niche's
 *      target hashtags (plus optional competitor usernames / locations).
 *   2. Keep only accounts that are eligible: they look "real" (realism
 *      score >= 0.6), they are NOT private, and the user does NOT already
 *      follow them.
 *   3. Visit one account at a time: like 2–4 of that account's pictures,
 *      then move on to the next account. Likes are grouped per account,
 *      in order — never scattered one-like-per-account across many
 *      accounts. The daily budget (up to 1,000) is the master cap.
 *   4. Space likes 5–15s apart inside a visit, pause 30–120s between
 *      accounts, take rest breaks between sessions, and never plan
 *      anything in the night window (no actions 00:00–07:00 or after
 *      23:00).
 *
 * Deliberately NOT supported, by design:
 *   - No auto-comment, no auto-DM, no mass actions, no unfollow churn.
 *   - No follows or story views in the visit model — likes only, as the
 *     original program's autopilot works.
 *   - No live execution path. A future live version is a separate,
 *     separately reviewed build (see AUTOPILOT.md).
 *
 * WARNING: 1,000 actions a day is far above what Instagram normally
 * tolerates and is the behaviour most likely to trigger an action block
 * or a ban. The budget setting goes that high only because the original
 * program works that way — any future live test starts low, on a
 * throwaway account, never the main @therealjaygoddbeats account.
 *
 * This file has no chrome.* dependencies so it can be unit-tested in Node.
 * In the browser it exposes `window.InstaDeskAutopilot`; in Node it exports
 * via `module.exports`.
 */

const AUTOPILOT_STORAGE_KEYS = {
  settings: 'instaDeskAutopilotSettings',
  plan: 'instaDeskAutopilotPlan',
};

const AUTOPILOT_DEFAULTS = {
  /** Arming switch for the (not yet built) live engine. Dry-runs need it ON. */
  enabled: false,
  /** Target hashtags, without the '#'. */
  hashtags: ['trapbeats', 'typebeats'],
  /** Optional competitor usernames to target followers of (without '@'). */
  competitors: [],
  /** Optional location names to target. */
  locations: [],
  /** Master cap: maximum planned actions per day. Range 50–1000. */
  dailyBudget: 1000,
  /** Delay between likes on the same account, in seconds. */
  likeMinDelaySec: 5,
  likeMaxDelaySec: 15,
  /** Pause between finishing one account and starting the next, in seconds. */
  visitMinPauseSec: 30,
  visitMaxPauseSec: 120,
  /** Max likes in one continuous session before a rest break. */
  maxActionsPerSession: 80,
  /** Rest break between sessions, in minutes. */
  restMinMinutes: 10,
  restMaxMinutes: 20,
  /** Night window: no actions planned between these local hours. */
  nightStartHour: 0,
  nightEndHour: 7,
  /** No actions planned after this local hour. */
  dayEndHour: 23,
  /** Auto target niche: infer the niche from recent captions. Default ON. */
  autoNiche: true,
  /** Niche preset used as fallback (and when auto-detect is off). */
  nichePreset: 'Trap',
  /** Recent captions/hashtags the user pastes in — detection reads these. */
  recentCaptions: [],
  /** Manual hashtags typed by the user — always win over auto niche. */
  manualHashtags: [],
};

/* ------------------------------------------------------------------ */
/* Auto target niche                                                   */
/* ------------------------------------------------------------------ */

/**
 * Genre presets matched to the user's music. Each preset is a full
 * targeting lane: a pool of hashtags the planner draws from, competitor
 * archetypes (descriptive labels, not real accounts — the simulation
 * never touches a real handle), and weighted keywords used to detect
 * the niche from the account's own recent captions.
 *
 * Keyword weights: 2 = a term that basically defines the genre,
 * 1 = a supporting term. Detection matches a term at the start of a
 * word (so "#trapbeats" counts for "trap" and "trapbeats"), which is
 * how people actually write captions.
 */
const NICHE_PRESETS = {
  Trap: {
    hashtags: ['trapbeats', 'trapbeat', 'hardtrapbeat', 'trap', 'darktrap',
      'trapproducer', 'traptypebeat', 'trapbeatsforsale', '808beats', 'trapvibes'],
    archetypes: ['trap producer', 'type beat maker', '808 producer'],
    keywords: { trap: 2, trapbeats: 2, trapbeat: 2, hardtrap: 2, trapmusic: 2, trapproducer: 2, '808': 2, dark: 1, aggressive: 1, typebeat: 1, trapinstrumental: 1 },
  },
  'Hip-Hop': {
    hashtags: ['hiphopbeats', 'hiphop', 'rapbeats', 'typebeat', 'beatsforsale',
      'rap', 'hiphopproducer', 'rapper', 'hiphopmusic', 'newhiphop'],
    archetypes: ['hip-hop producer', 'rap beat maker', 'boom bap producer'],
    keywords: { hiphop: 2, hiphopbeats: 2, hiphopmusic: 2, hiphopproducer: 2, rap: 2, rapbeats: 2, rapper: 1, bars: 1, freestyle: 1, lyrical: 1, boom: 1, typebeat: 1, beatsforsale: 1 },
  },
  'R&B': {
    hashtags: ['rnbbeats', 'rnb', 'rnbmusic', 'rnbsinger', 'rnbsoul',
      'slowjams', 'rnbbeat', 'singersongwriter', 'rnbsongs', 'vocalist'],
    archetypes: ['r&b producer', 'soul singer', 'vocalist'],
    keywords: { rnb: 2, rnbbeats: 2, rnbmusic: 2, soul: 2, slowjam: 2, slowjams: 2, smooth: 1, singer: 1, vocals: 1, vocalist: 1, love: 1 },
  },
  Dancehall: {
    hashtags: ['dancehall', 'dancehallmusic', 'dancehallbeats', 'jamaica',
      'reggae', 'dancehallartist', 'dancehallvibes', 'dancehallriddim',
      'caribbean', 'dancehallqueen'],
    archetypes: ['dancehall artist', 'reggae producer', 'caribbean singer'],
    keywords: { dancehall: 2, dancehallmusic: 2, dancehallbeats: 2, reggae: 2, jamaica: 2, jamaican: 2, riddim: 2, bashment: 1, yard: 1, caribbean: 1, dancehallvibes: 1, soca: 1 },
  },
  Club: {
    hashtags: ['clubbeats', 'clubtrap', 'clubmusic', 'club', 'partymusic',
      'clubbanger', 'clubanthem', 'dj', 'nightlife', 'trapmusic'],
    archetypes: ['club dj', 'party promoter', 'edm producer'],
    keywords: { club: 2, clubmusic: 2, clubbeats: 2, clubtrap: 2, edm: 2, house: 2, dj: 1, nightlife: 1, party: 1, banger: 1, rave: 1 },
  },
  Drill: {
    hashtags: ['drillbeats', 'drill', 'ukdrill', 'nydrill', 'drillmusic',
      'drilltypebeat', 'drillproducer', 'drillrapper', 'drillbeat', 'drillscene'],
    archetypes: ['drill producer', 'drill rapper', 'uk drill artist'],
    keywords: { drill: 2, ukdrill: 2, nydrill: 2, drillbeats: 2, drillmusic: 2, drilltypebeat: 2, drillproducer: 2, drillrapper: 2, slide: 1, opps: 1 },
  },
};

/** Sample captions the popup prefills on first use (editable by the user). */
const DEFAULT_CAPTIONS = [
  'New hard trap beat out now 🔥 #trapbeats #typebeat',
  'Dark 808s on this one — who snapping? #trapbeats #hardtrapbeat',
  'Late night cookup. Aggressive trap vibes only #trapbeats',
  'Trap instrumental for real spitters 🎹 #trapbeats #trapproducer',
  'R&B with a hip hop vibe 🌊 #rnbbeats #soul',
  'Dancehall crossover season 🇯🇲 #dancehall #reggae',
];

/** Normalize a caption for keyword matching. */
function normalizeCaption(caption) {
  return String(caption).toLowerCase()
    .replace(/r&b/g, 'rnb')
    .replace(/hip-hop/g, 'hiphop')
    .replace(/hip hop/g, 'hiphop')
    .replace(/type-beat/g, 'typebeat');
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when a keyword term appears at the start of a word in the text. */
function termMatches(normalizedText, term) {
  return new RegExp('(^|[^a-z0-9])#?' + escapeRegex(term), 'i').test(normalizedText);
}

/**
 * Infer the niche from a list of recent captions/hashtags.
 * Returns { niche, score, runnerUp, reason, scores, matchedCaptions,
 * totalCaptions }. niche is null when there is no usable signal — the
 * caller then falls back to the user's preset.
 *
 * Rules: no captions at all → no niche. Top score below 3 → no niche
 * (too weak to trust). Top two tied → no niche (genuinely ambiguous).
 * Otherwise the winner is the niche, with the reason naming how many
 * of the captions mentioned it.
 */
function detectNiche(captions) {
  const list = (Array.isArray(captions) ? captions : [])
    .map((c) => String(c).trim())
    .filter((c) => c.length > 0);
  if (list.length === 0) {
    return { niche: null, score: 0, runnerUp: null, reason: 'No captions to read — using your preset.', scores: {}, matchedCaptions: 0, totalCaptions: 0 };
  }
  const scores = {};
  const matched = {};
  for (const name of Object.keys(NICHE_PRESETS)) {
    scores[name] = 0;
    matched[name] = 0;
  }
  for (const caption of list) {
    const norm = normalizeCaption(caption);
    for (const [name, preset] of Object.entries(NICHE_PRESETS)) {
      let captionScore = 0;
      for (const [term, weight] of Object.entries(preset.keywords)) {
        if (termMatches(norm, term)) captionScore += weight;
      }
      if (captionScore > 0) {
        scores[name] += captionScore;
        matched[name]++;
      }
    }
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const topName = ranked[0][0];
  const topScore = ranked[0][1];
  const secondName = ranked[1][0];
  const secondScore = ranked[1][1];
  if (topScore < 3) {
    return { niche: null, score: topScore, runnerUp: secondName, reason: `No strong signal (top score ${topScore}) — using your preset.`, scores, matchedCaptions: matched[topName], totalCaptions: list.length };
  }
  if (topScore === secondScore) {
    return { niche: null, score: topScore, runnerUp: secondName, reason: `No clear winner (${topName} and ${secondName} tied at ${topScore}) — using your preset.`, scores, matchedCaptions: matched[topName], totalCaptions: list.length };
  }
  return {
    niche: topName,
    score: topScore,
    runnerUp: secondName,
    reason: `Detected: ${topName} — ${matched[topName]} of your last ${list.length} captions`,
    scores,
    matchedCaptions: matched[topName],
    totalCaptions: list.length,
  };
}

/**
 * Resolve the active targeting niche, in priority order:
 *   1. Manual hashtags typed by the user — always win.
 *   2. Auto-detect from recent captions (when autoNiche is on).
 *   3. The user's chosen preset (fallback, and when auto is off).
 * Returns { niche, source: 'manual'|'detected'|'preset',
 * hashtags, competitors, locations, reason }.
 */
function resolveNiche(settings) {
  const presetName = NICHE_PRESETS[settings.nichePreset] ? settings.nichePreset : 'Trap';
  const preset = NICHE_PRESETS[presetName];
  if (settings.manualHashtags && settings.manualHashtags.length > 0) {
    return {
      niche: 'Manual',
      source: 'manual',
      hashtags: [...settings.manualHashtags],
      competitors: [...(settings.competitors || [])],
      locations: [...(settings.locations || [])],
      reason: 'Manual hashtags — auto niche skipped.',
    };
  }
  if (settings.autoNiche) {
    const det = detectNiche(settings.recentCaptions || []);
    if (det.niche) {
      const p = NICHE_PRESETS[det.niche];
      return {
        niche: det.niche,
        source: 'detected',
        hashtags: [...p.hashtags],
        competitors: [...p.archetypes],
        locations: [],
        reason: det.reason,
      };
    }
    return {
      niche: presetName,
      source: 'preset',
      hashtags: [...preset.hashtags],
      competitors: [...preset.archetypes],
      locations: [],
      reason: det.reason,
    };
  }
  return {
    niche: presetName,
    source: 'preset',
    hashtags: [...preset.hashtags],
    competitors: [...preset.archetypes],
    locations: [],
    reason: `Using your ${presetName} preset — auto-detect is off.`,
  };
}

/** Minimum realism score (0–1) for an account to be engaged. */
const MIN_REALISM = 0.6;

/** Likes per account visit — the original program likes 2–4 pictures per account. */
const MIN_LIKES_PER_VISIT = 2;
const MAX_LIKES_PER_VISIT = 4;

/** Action types the planner may ever emit. The visit model likes only. */
const ACTION_TYPES = ['like'];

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
  const settings = { ...AUTOPILOT_DEFAULTS };

  settings.enabled = src.enabled === true;

  const cleanTags = (arr) => (Array.isArray(arr) ? arr : [])
    .map((t) => String(t).trim().replace(/^#/, '').toLowerCase())
    .filter((t) => /^[a-z0-9_]{1,50}$/.test(t))
    .slice(0, 10);
  settings.hashtags = cleanTags(src.hashtags);
  if (settings.hashtags.length === 0) {
    settings.hashtags = [...AUTOPILOT_DEFAULTS.hashtags];
    warnings.push('No valid hashtags — fell back to the defaults.');
  }
  settings.competitors = (Array.isArray(src.competitors) ? src.competitors : [])
    .map((c) => String(c).trim().replace(/^@/, '').toLowerCase())
    .filter((c) => /^[a-z0-9_.]{1,50}$/.test(c))
    .slice(0, 10);
  settings.locations = (Array.isArray(src.locations) ? src.locations : [])
    .map((l) => String(l).trim())
    .filter((l) => l.length > 0 && l.length <= 80)
    .slice(0, 10);

  // --- Auto target niche ---
  settings.autoNiche = src.autoNiche !== false;
  const presetNames = Object.keys(NICHE_PRESETS);
  const presetPick = String(src.nichePreset || '');
  settings.nichePreset = presetNames.find((n) => n.toLowerCase() === presetPick.toLowerCase()) || 'Trap';
  settings.recentCaptions = (Array.isArray(src.recentCaptions) ? src.recentCaptions : [])
    .map((c) => String(c).trim())
    .filter((c) => c.length > 0 && c.length <= 500)
    .slice(0, 20);
  // Manual hashtags override auto niche. Unlike `hashtags` there is no
  // default fallback here — an empty list means "no manual override".
  settings.manualHashtags = cleanTags(src.manualHashtags);

  const num = (key, min, max, fallback) => {
    const v = Number(src[key]);
    if (!Number.isFinite(v)) {
      warnings.push(`${key} was not a number — using ${fallback}.`);
      return fallback;
    }
    const clamped = clamp(Math.round(v), min, max);
    if (clamped !== v) warnings.push(`${key} clamped to ${clamped}.`);
    return clamped;
  };

  settings.dailyBudget = num('dailyBudget', 50, 1000, AUTOPILOT_DEFAULTS.dailyBudget);
  settings.likeMinDelaySec = num('likeMinDelaySec', 3, 30, AUTOPILOT_DEFAULTS.likeMinDelaySec);
  settings.likeMaxDelaySec = num('likeMaxDelaySec', 5, 60, AUTOPILOT_DEFAULTS.likeMaxDelaySec);
  if (settings.likeMaxDelaySec < settings.likeMinDelaySec) {
    settings.likeMaxDelaySec = settings.likeMinDelaySec;
    warnings.push('likeMaxDelaySec was below likeMinDelaySec — set equal.');
  }
  settings.visitMinPauseSec = num('visitMinPauseSec', 10, 300, AUTOPILOT_DEFAULTS.visitMinPauseSec);
  settings.visitMaxPauseSec = num('visitMaxPauseSec', 30, 600, AUTOPILOT_DEFAULTS.visitMaxPauseSec);
  if (settings.visitMaxPauseSec < settings.visitMinPauseSec) {
    settings.visitMaxPauseSec = settings.visitMinPauseSec;
    warnings.push('visitMaxPauseSec was below visitMinPauseSec — set equal.');
  }
  settings.maxActionsPerSession = num('maxActionsPerSession', 10, 200, AUTOPILOT_DEFAULTS.maxActionsPerSession);
  settings.restMinMinutes = num('restMinMinutes', 5, 120, AUTOPILOT_DEFAULTS.restMinMinutes);
  settings.restMaxMinutes = num('restMaxMinutes', 10, 240, AUTOPILOT_DEFAULTS.restMaxMinutes);
  if (settings.restMaxMinutes < settings.restMinMinutes) {
    settings.restMaxMinutes = settings.restMinMinutes;
    warnings.push('restMaxMinutes was below restMinMinutes — set equal.');
  }

  return { settings, warnings };
}

/* ------------------------------------------------------------------ */
/* Simulated candidate accounts                                        */
/* ------------------------------------------------------------------ */

const USERNAME_PARTS = {
  prefix: ['beat', 'prod', 'trap', 'typebeat', 'lil', 'young', 'jay', 'drip',
    'wave', 'sound', 'sauce', 'melody', '808', 'plug', 'slatt', 'godd'],
  middle: ['maker', 'boy', 'godd', '_', 'x', '.', 'official', 'music', 'beats',
    'frm', 'da', 'the'],
  suffix: ['23', '416', 'xo', '2', '7', '99', 'to', 'ca', '19', '06', 'tv'],
};

/**
 * Generate one simulated candidate account. The realism signals are
 * generated too — the point is to exercise the realism filter, not to
 * model any real person.
 */
function generateCandidate(rng, source) {
  const username = pick(rng, USERNAME_PARTS.prefix) +
    pick(rng, USERNAME_PARTS.middle) +
    pick(rng, USERNAME_PARTS.prefix) +
    pick(rng, USERNAME_PARTS.suffix);
  const hasProfilePic = rng() < 0.85;
  const postCount = Math.floor(rng() * rng() * 600); // skews low, like real life
  const following = 50 + Math.floor(rng() * 1500);
  const followers = Math.floor(rng() * rng() * 8000);
  return {
    username,
    simulated: true,
    source, // e.g. '#trapbeats' or '@competitor' or 'Toronto'
    hasProfilePic,
    postCount,
    followers,
    following,
    // Visit-model signals: private accounts are never targeted, and
    // neither are accounts the user already follows.
    isPrivate: rng() < 0.15,
    followedByUser: rng() < 0.25,
  };
}

/** Realism score 0–1 from the generated signals. */
function realismScore(acct) {
  let score = 0;
  if (acct.hasProfilePic) score += 0.35;
  if (acct.postCount >= 10) score += 0.35;
  const ratio = acct.followers / Math.max(1, acct.following);
  if (ratio >= 0.2 && ratio <= 5) score += 0.3;
  return Math.round(score * 100) / 100;
}

/**
 * Eligibility for a visit. An account is targeted only when ALL hold:
 * looks real (realism >= 0.6), is NOT private, the user does NOT already
 * follow it, and it has at least 2 pictures to like.
 */
function isEligibleCandidate(acct) {
  if (!acct || typeof acct !== 'object') return false;
  if (acct.isPrivate) return false;
  if (acct.followedByUser) return false;
  if (typeof acct.postCount !== 'number' || acct.postCount < MIN_LIKES_PER_VISIT) return false;
  return realismScore(acct) >= MIN_REALISM;
}

/** Build the targeting sources list from settings. */
function targetingSources(settings) {
  const sources = settings.hashtags.map((h) => '#' + h);
  for (const c of settings.competitors) {
    // Archetype labels (e.g. 'trap producer') contain a space and are
    // pushed as-is; real competitor handles get the '@' prefix.
    sources.push(c.indexOf(' ') >= 0 ? c : '@' + c);
  }
  for (const l of settings.locations) sources.push(l);
  return sources;
}

/* ------------------------------------------------------------------ */
/* Plan generation                                                     */
/* ------------------------------------------------------------------ */

/**
 * Earliest time a session may start, given "now": never inside the night
 * window, never after dayEndHour (then it rolls to tomorrow 07:00), and
 * never immediately — the first action is 60–300s out, like a human
 * opening the app and browsing first.
 */
function nextSessionStart(nowMs, settings, rng) {
  const d = new Date(nowMs);
  const atHour = (date, h) => {
    const c = new Date(date);
    c.setHours(h, randInt(rng, 0, 59), randInt(rng, 0, 59), 0);
    return c;
  };
  if (d.getHours() >= settings.nightStartHour && d.getHours() < settings.nightEndHour) {
    return atHour(d, settings.nightEndHour).getTime();
  }
  if (d.getHours() >= settings.dayEndHour) {
    const tomorrow = new Date(d);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return atHour(tomorrow, settings.nightEndHour).getTime();
  }
  return d.getTime() + randInt(rng, 60, 300) * 1000;
}

/** Jump a timestamp out of the night window to the next morning. */
function skipNight(tMs, settings, rng) {
  const d = new Date(tMs);
  if (d.getHours() >= settings.nightStartHour && d.getHours() < settings.nightEndHour) {
    const morning = new Date(d);
    morning.setHours(settings.nightEndHour, randInt(rng, 0, 59), randInt(rng, 0, 59), 0);
    return morning.getTime();
  }
  return tMs;
}

/**
 * Generate a dry-run plan — visit model.
 *
 * A plan is a sequence of account visits. Each visit likes 2–4 pictures
 * on ONE account, then the planner moves on to the next account. All
 * likes of one account are consecutive; an account is never revisited
 * inside one plan.
 *
 * @param {object} rawSettings — user settings (validated + clamped first)
 * @param {object} [opts] — { nowMs, seed } (seed makes runs reproducible)
 * @returns {object} plan — { id, generatedAt, mode:'dry-run',
 *   status:'planned'|'empty', reason?, settings, niche, nicheSource,
 *   nicheReason, warnings, stats, actions[] }
 *
 * A plan is refused (status 'empty') when autopilot is toggled OFF.
 * No plan ever contains a comment, DM, follow, or story view — likes
 * only — and no target is a real account.
 *
 * When a limit would bind (day window runs out, pool runs out, a visit
 * would not fit inside the remaining budget), the planner stops and the
 * plan comes out smaller — it never bends a rule to reach the budget.
 */
function generatePlan(rawSettings, opts) {
  const { settings, warnings } = validateSettings(rawSettings);
  const options = opts || {};
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const rng = typeof options.seed === 'number'
    ? createRng(options.seed)
    : (typeof options.rng === 'function' ? options.rng : Math.random);

  // Resolve the active targeting niche (manual > detected > preset) and
  // build the candidate pool from that niche's hashtag pool.
  const niche = resolveNiche(settings);
  const effective = {
    ...settings,
    hashtags: niche.hashtags,
    competitors: niche.competitors,
    locations: niche.locations,
  };

  const base = {
    id: 'ap_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    generatedAt: new Date(nowMs).toISOString(),
    mode: 'dry-run',
    settings: { ...settings },
    niche: niche.niche,
    nicheSource: niche.source,
    nicheReason: niche.reason,
    warnings,
    stats: { totalActions: 0, likes: 0, visits: 0, sessions: 0 },
    actions: [],
  };

  if (!settings.enabled) {
    return { ...base, status: 'empty', reason: 'Autopilot is OFF — turn it on to run a dry-run.' };
  }

  // --- candidate pool -------------------------------------------------
  // One visit per account, so the pool needs roughly one account per
  // 2–4 likes: aim for ceil(budget / 2) eligible accounts plus a margin.
  // The eligibility filter drops private accounts, accounts the user
  // already follows, accounts with too few pictures, and unrealistic
  // accounts — counted separately so the plan shows the filter working.
  const sources = targetingSources(effective);
  const seen = new Set();
  const pool = [];
  const excluded = { private: 0, followedByUser: 0, tooFewPosts: 0, lowRealism: 0 };
  const targetPoolSize = Math.min(600, Math.ceil(settings.dailyBudget / MIN_LIKES_PER_VISIT) + 50);
  for (let round = 0; round < 30 && pool.length < targetPoolSize; round++) {
    for (const source of sources) {
      for (let k = 0; k < 10; k++) {
        const acct = generateCandidate(rng, source);
        if (seen.has(acct.username)) continue;
        seen.add(acct.username);
        if (acct.isPrivate) { excluded.private++; continue; }
        if (acct.followedByUser) { excluded.followedByUser++; continue; }
        if (acct.postCount < MIN_LIKES_PER_VISIT) { excluded.tooFewPosts++; continue; }
        if (realismScore(acct) < MIN_REALISM) { excluded.lowRealism++; continue; }
        pool.push(acct);
      }
    }
  }
  if (pool.length === 0) {
    return { ...base, status: 'empty', reason: 'No eligible simulated accounts found — try different hashtags.' };
  }

  // --- schedule visits --------------------------------------------------
  // Visit loop: pick the next account, like 2–4 of its pictures (never
  // more than it has), then move on. A visit is only started when it
  // fits entirely inside the remaining budget, so every visit in the
  // plan has 2–4 likes. Session breaks happen at visit boundaries so a
  // visit is never split across a rest.
  const actions = [];
  let t = nextSessionStart(nowMs, settings, rng);
  let sessionCount = 1;
  let sessionActions = 0;
  let visitNumber = 0;
  const dayEnd = new Date(t);
  dayEnd.setHours(settings.dayEndHour, 0, 0, 0);

  for (let poolIndex = 0; poolIndex < pool.length; poolIndex++) {
    const target = pool[poolIndex];
    const visitSize = Math.min(
      randInt(rng, MIN_LIKES_PER_VISIT, MAX_LIKES_PER_VISIT),
      target.postCount,
    );
    // Stop rather than bend: a visit that would push past the budget is
    // not started at all.
    if (actions.length + visitSize > settings.dailyBudget) break;

    // Session break at the visit boundary.
    if (sessionActions > 0 && sessionActions + visitSize > settings.maxActionsPerSession) {
      t += randInt(rng, settings.restMinMinutes, settings.restMaxMinutes) * 60 * 1000;
      t = skipNight(t, settings, rng);
      sessionCount++;
      sessionActions = 0;
    }

    visitNumber++;
    for (let k = 0; k < visitSize; k++) {
      if (k === 0) {
        // First like of a visit: pause after the previous account.
        if (actions.length > 0) {
          t += randInt(rng, settings.visitMinPauseSec, settings.visitMaxPauseSec) * 1000;
        }
      } else {
        // Likes on the same account come quick: 5–15s apart.
        t += randInt(rng, settings.likeMinDelaySec, settings.likeMaxDelaySec) * 1000;
      }
      t = skipNight(t, settings, rng);

      // Day end: stop planning rather than spilling past the allowed day.
      if (t > dayEnd.getTime()) break;

      actions.push({
        id: 'a_' + actions.length,
        seq: actions.length + 1,
        session: sessionCount,
        visit: visitNumber,
        visitSize,
        likeIndex: k + 1,
        plannedAt: new Date(t).toISOString(),
        type: 'like',
        target: '@' + target.username,
        targetRealism: realismScore(target),
        targetPrivate: false,
        targetFollowedByUser: false,
        source: target.source,
        niche: niche.niche,
        delayBeforeSec: actions.length === 0 ? 0 : null, // filled below
        status: 'planned',
        simulated: true,
      });
      sessionActions++;
    }
    // The day-end break above can leave a visit half-planned; that only
    // happens when the window runs out mid-visit, and the partial visit
    // is kept only if it still has 2+ likes — otherwise drop it so no
    // visit in the plan has fewer than 2 likes.
    const thisVisit = actions.filter((a) => a.visit === visitNumber);
    if (t > dayEnd.getTime()) {
      if (thisVisit.length > 0 && thisVisit.length < MIN_LIKES_PER_VISIT) {
        for (let i = 0; i < thisVisit.length; i++) actions.pop();
      }
      break;
    }
  }

  // Fill in each action's delay since the previous action.
  for (let i = 1; i < actions.length; i++) {
    actions[i].delayBeforeSec = Math.round(
      (new Date(actions[i].plannedAt) - new Date(actions[i - 1].plannedAt)) / 1000,
    );
  }

  const stats = {
    totalActions: actions.length,
    likes: actions.filter((a) => a.type === 'like').length,
    // Derived from the actions, so a visit cut short by the day end
    // (and dropped for having fewer than 2 likes) is never counted.
    visits: new Set(actions.map((a) => a.visit)).size,
    sessions: sessionCount,
    poolSize: pool.length,
    excludedPrivate: excluded.private,
    excludedFollowedByUser: excluded.followedByUser,
    excludedTooFewPosts: excluded.tooFewPosts,
    excludedLowRealism: excluded.lowRealism,
    firstActionAt: actions.length ? actions[0].plannedAt : null,
    lastActionAt: actions.length ? actions[actions.length - 1].plannedAt : null,
  };

  return { ...base, status: 'planned', stats, actions };
}

/**
 * Kill switch. Returns a cancelled plan: actions cleared, status set,
 * toggle forced off in the returned settings snapshot. Callers must also
 * persist the cleared plan and the OFF toggle in storage.
 */
function applyKillSwitch(plan) {
  const now = new Date().toISOString();
  return {
    ...(plan || {}),
    status: 'cancelled',
    cancelledAt: now,
    actions: [],
    stats: { totalActions: 0, likes: 0, visits: 0, sessions: 0 },
    settings: { ...(plan && plan.settings ? plan.settings : AUTOPILOT_DEFAULTS), enabled: false },
  };
}

/* ------------------------------------------------------------------ */
/* Exports                                                             */
/* ------------------------------------------------------------------ */

const InstaDeskAutopilot = {
  AUTOPILOT_DEFAULTS,
  AUTOPILOT_STORAGE_KEYS,
  ACTION_TYPES,
  MIN_REALISM,
  MIN_LIKES_PER_VISIT,
  MAX_LIKES_PER_VISIT,
  NICHE_PRESETS,
  DEFAULT_CAPTIONS,
  validateSettings,
  detectNiche,
  resolveNiche,
  generateCandidate,
  realismScore,
  isEligibleCandidate,
  generatePlan,
  applyKillSwitch,
  createRng,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = InstaDeskAutopilot;
}
if (typeof window !== 'undefined') {
  window.InstaDeskAutopilot = InstaDeskAutopilot;
}
