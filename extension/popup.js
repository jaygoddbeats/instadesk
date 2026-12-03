'use strict';

/**
 * InstaDesk popup — compose posts and manage the scheduled queue.
 * Queue items live in chrome.storage.local under QUEUE_KEY.
 *
 * Item shape:
 *   { id, type: 'post'|'reel'|'story'|'carousel',
 *     caption, media: [{name, size, mime, dataUrl|null, stored: 'inline'|'reference'}],
 *     scheduledAt: ISO string | null, status: 'scheduled'|'draft'|'due',
 *     createdAt: ISO string }
 */

const QUEUE_KEY = 'instaDeskQueue';
const INLINE_LIMIT_BYTES = 1024 * 1024; // 1 MB per file for inline storage

const $ = (id) => document.getElementById(id);

const typeEl = $('post-type');
const captionEl = $('caption');
const charCountEl = $('char-count');
const mediaEl = $('media');
const mediaListEl = $('media-list');
const scheduleEl = $('schedule-at');
const saveBtn = $('save-btn');
const formMsgEl = $('form-msg');
const queueListEl = $('queue-list');
const queueEmptyEl = $('queue-empty');
const queueCountEl = $('queue-count');

/** Files the user picked in this session (File objects). */
let pickedFiles = [];

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function showMsg(text, kind) {
  formMsgEl.textContent = text;
  formMsgEl.className = 'form-msg ' + (kind || '');
}

function newId() {
  return 'q_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

async function loadQueue() {
  const data = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(data[QUEUE_KEY]) ? data[QUEUE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.local.set({ [QUEUE_KEY]: queue });
  // Tell the background worker to re-check due items right away.
  chrome.runtime.sendMessage({ type: 'queueUpdated' }).catch(() => {});
}

/** Read one File as a data URL, or null if it is over the inline limit. */
function readFileInline(file) {
  if (file.size > INLINE_LIMIT_BYTES) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function renderMediaList() {
  mediaListEl.innerHTML = '';
  for (const file of pickedFiles) {
    const li = document.createElement('li');
    const inline = file.size <= INLINE_LIMIT_BYTES ? 'kept with item' : 'name only (over 1 MB)';
    li.textContent = `${file.name} — ${(file.size / 1024).toFixed(0)} KB (${inline})`;
    mediaListEl.appendChild(li);
  }
}

function displayStatus(item) {
  if (item.status === 'due') return 'due';
  if (!item.scheduledAt) return 'draft';
  if (new Date(item.scheduledAt).getTime() <= Date.now()) return 'due';
  return 'scheduled';
}

function formatWhen(item) {
  if (!item.scheduledAt) return 'Draft — no date set';
  const d = new Date(item.scheduledAt);
  return 'Scheduled: ' + d.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function sortQueue(queue) {
  return [...queue].sort((a, b) => {
    if (!a.scheduledAt && !b.scheduledAt) return 0;
    if (!a.scheduledAt) return 1; // drafts last
    if (!b.scheduledAt) return -1;
    return new Date(a.scheduledAt) - new Date(b.scheduledAt);
  });
}

async function renderQueue() {
  const queue = sortQueue(await loadQueue());
  queueCountEl.textContent = queue.length ? `(${queue.length})` : '';
  queueEmptyEl.style.display = queue.length ? 'none' : '';
  queueListEl.innerHTML = '';

  for (const item of queue) {
    const status = displayStatus(item);
    const li = document.createElement('li');
    if (status === 'due') li.classList.add('due');

    const mediaNote = item.media && item.media.length
      ? `${item.media.length} file${item.media.length > 1 ? 's' : ''}: ` +
        item.media.map((m) => m.name).join(', ')
      : 'No media attached';

    li.innerHTML =
      '<div class="queue-top">' +
        `<strong>${escapeHtml(item.type)}</strong>` +
        `<span class="badge ${status}">${escapeHtml(status)}</span>` +
      '</div>' +
      `<p class="queue-when">${escapeHtml(formatWhen(item))}</p>` +
      `<p class="queue-caption">${escapeHtml(item.caption || '(no caption)')}</p>` +
      `<p class="queue-media">${escapeHtml(mediaNote)}</p>` +
      '<div class="queue-actions">' +
        `<button type="button" data-delete="${escapeHtml(item.id)}">Delete</button>` +
      '</div>';

    queueListEl.appendChild(li);
  }
}

async function handleSave() {
  const caption = captionEl.value.trim();
  const type = typeEl.value;
  const scheduleValue = scheduleEl.value; // '' or 'YYYY-MM-DDTHH:MM' (local time)

  if (!caption && pickedFiles.length === 0) {
    showMsg('Add a caption or pick some media first.', 'err');
    return;
  }

  let scheduledAt = null;
  if (scheduleValue) {
    const when = new Date(scheduleValue);
    if (Number.isNaN(when.getTime())) {
      showMsg('That date/time is not valid.', 'err');
      return;
    }
    if (when.getTime() <= Date.now()) {
      showMsg('Schedule a time in the future, or leave it empty for a draft.', 'err');
      return;
    }
    scheduledAt = when.toISOString();
  }

  saveBtn.disabled = true;
  showMsg('Saving…', '');

  const media = [];
  for (const file of pickedFiles) {
    const dataUrl = await readFileInline(file);
    media.push({
      name: file.name,
      size: file.size,
      mime: file.type,
      dataUrl,
      stored: dataUrl ? 'inline' : 'reference',
    });
  }

  const item = {
    id: newId(),
    type,
    caption,
    media,
    scheduledAt,
    status: scheduledAt ? 'scheduled' : 'draft',
    createdAt: new Date().toISOString(),
  };

  const queue = await loadQueue();
  queue.push(item);
  await saveQueue(queue);

  // Reset the form.
  captionEl.value = '';
  charCountEl.textContent = '0';
  mediaEl.value = '';
  pickedFiles = [];
  renderMediaList();
  scheduleEl.value = '';

  showMsg(
    scheduledAt ? 'Saved to your queue.' : 'Saved as a draft — set a date later.',
    'ok',
  );
  saveBtn.disabled = false;
  await renderQueue();
}

async function handleQueueClick(event) {
  const deleteId = event.target.getAttribute && event.target.getAttribute('data-delete');
  if (!deleteId) return;
  const queue = (await loadQueue()).filter((item) => item.id !== deleteId);
  await saveQueue(queue);
  await renderQueue();
}

// --- wire up ---
captionEl.addEventListener('input', () => {
  charCountEl.textContent = String(captionEl.value.length);
});

mediaEl.addEventListener('change', () => {
  pickedFiles = [...mediaEl.files];
  renderMediaList();
});

saveBtn.addEventListener('click', handleSave);
queueListEl.addEventListener('click', handleQueueClick);

// Refresh the queue view whenever storage changes (e.g. background flags an item due).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[QUEUE_KEY]) renderQueue();
});

renderQueue();

/* ------------------------------------------------------------------ */
/* Autopilot — dry-run UI (simulation only, no live execution)         */
/* ------------------------------------------------------------------ */

const AP = window.InstaDeskAutopilot || null;
const AP_SETTINGS_KEY = AP ? AP.AUTOPILOT_STORAGE_KEYS.settings : 'instaDeskAutopilotSettings';
const AP_PLAN_KEY = AP ? AP.AUTOPILOT_STORAGE_KEYS.plan : 'instaDeskAutopilotPlan';

const apEnabledEl = $('ap-enabled');
const apAutoNicheEl = $('ap-auto-niche');
const apNicheDisplayEl = $('ap-niche-display');
const apPresetEl = $('ap-preset');
const apCaptionsEl = $('ap-captions');
const apHashtagsEl = $('ap-hashtags');
const apBudgetEl = $('ap-budget');
const apDryRunBtn = $('ap-dryrun-btn');
const apKillBtn = $('ap-kill-btn');
const apStatusEl = $('ap-status');
const apPlanEl = $('ap-plan');
const apSummaryEl = $('ap-summary');
const apLogEl = $('ap-log');

function apShowStatus(text, kind) {
  apStatusEl.textContent = text;
  apStatusEl.className = 'form-msg ' + (kind || '');
}

function apSettingsFromForm() {
  return {
    enabled: apEnabledEl.checked,
    autoNiche: apAutoNicheEl.checked,
    nichePreset: apPresetEl.value,
    recentCaptions: apCaptionsEl.value.split('\n').map((c) => c.trim()).filter(Boolean),
    manualHashtags: apHashtagsEl.value.split(',').map((t) => t.trim()).filter(Boolean),
    // Kept for backward compatibility with pre-v0.3.0 saved settings.
    hashtags: apHashtagsEl.value.split(',').map((t) => t.trim()).filter(Boolean),
    dailyBudget: Number(apBudgetEl.value),
  };
}

async function apLoadSettings() {
  const data = await chrome.storage.local.get(AP_SETTINGS_KEY);
  const saved = data[AP_SETTINGS_KEY] || {};
  const defaults = AP ? AP.AUTOPILOT_DEFAULTS : { enabled: false, hashtags: ['trapbeats', 'typebeats'], dailyBudget: 40 };
  const merged = { ...defaults, ...saved };
  // Migrate pre-v0.3.0 settings: typed hashtags become the manual override.
  if (saved.manualHashtags === undefined && Array.isArray(saved.hashtags) && saved.hashtags.length) {
    const isDefault = saved.hashtags.length === 2 &&
      saved.hashtags.includes('trapbeats') && saved.hashtags.includes('typebeats');
    merged.manualHashtags = isDefault ? [] : [...saved.hashtags];
  }
  apEnabledEl.checked = merged.enabled === true;
  apAutoNicheEl.checked = merged.autoNiche !== false;
  apPresetEl.value = merged.nichePreset || 'Trap';
  apCaptionsEl.value = (merged.recentCaptions && merged.recentCaptions.length
    ? merged.recentCaptions
    : (AP ? AP.DEFAULT_CAPTIONS : [])).join('\n');
  apHashtagsEl.value = (merged.manualHashtags || []).join(', ');
  apBudgetEl.value = String(merged.dailyBudget || 1000);
  apUpdateNicheDisplay();
  return merged;
}

async function apSaveSettings() {
  const settings = apSettingsFromForm();
  await chrome.storage.local.set({ [AP_SETTINGS_KEY]: settings });
  return settings;
}

function apFormatTime(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** Show the currently resolved niche and why it was chosen. */
function apUpdateNicheDisplay() {
  if (!AP) {
    apNicheDisplayEl.textContent = '';
    return;
  }
  const form = apSettingsFromForm();
  const { settings } = AP.validateSettings(form);
  const resolved = AP.resolveNiche(settings);
  const sourceLabel = { manual: 'manual override', detected: 'auto-detected', preset: 'preset' }[resolved.source] || resolved.source;
  apNicheDisplayEl.innerHTML =
    `<strong>Niche: ${escapeHtml(resolved.niche)}</strong> ` +
    `<span class="niche-source">(${escapeHtml(sourceLabel)})</span><br>` +
    `<span class="niche-reason">${escapeHtml(resolved.reason)}</span>`;
}

/** If a dry-run plan is on screen, regenerate it for the new niche. */
async function apReplanIfPlanned() {
  if (!AP) return;
  const data = await chrome.storage.local.get(AP_PLAN_KEY);
  const existing = data[AP_PLAN_KEY];
  if (!existing || existing.status !== 'planned') return;
  const settings = await apSaveSettings();
  const plan = AP.generatePlan(settings, { nowMs: Date.now() });
  await chrome.storage.local.set({ [AP_PLAN_KEY]: plan });
  if (plan.status === 'planned') {
    apRenderPlan(plan);
    apShowStatus(`Niche changed — dry-run re-planned for ${plan.niche}. Nothing was executed.`, 'ok');
  } else {
    apRenderPlan(null);
    apShowStatus(plan.reason || 'No plan generated.', 'err');
  }
}

/** Render a visit-model plan: one log line per account visit. */
function apRenderPlan(plan) {
  if (!plan || plan.status !== 'planned' || !plan.actions.length) {
    apPlanEl.hidden = true;
    apSummaryEl.textContent = '';
    apLogEl.innerHTML = '';
    return;
  }
  const s = plan.stats;
  const first = s.firstActionAt ? apFormatTime(s.firstActionAt) : '?';
  const last = s.lastActionAt ? apFormatTime(s.lastActionAt) : '?';
  apSummaryEl.textContent =
    `Dry-run plan · Niche: ${plan.niche} (${plan.nicheSource}) — ${s.totalActions} likes ` +
    `across ${s.visits} account visit${s.visits === 1 ? '' : 's'} in ` +
    `${s.sessions} session${s.sessions === 1 ? '' : 's'}, ${first}–${last}. ` +
    `Skipped ${s.excludedPrivate || 0} private and ${s.excludedFollowedByUser || 0} already-followed accounts. Nothing was executed.`;
  apPlanEl.hidden = false;
  apLogEl.innerHTML = '';
  // Group the plan's likes by visit, in order.
  const visits = [];
  for (const a of plan.actions) {
    let v = visits[visits.length - 1];
    if (!v || v.visit !== a.visit) {
      v = { visit: a.visit, target: a.target, source: a.source, niche: a.niche, likes: [], firstAt: a.plannedAt, lastAt: a.plannedAt };
      visits.push(v);
    }
    v.likes.push(a);
    v.lastAt = a.plannedAt;
  }
  for (const v of visits) {
    const li = document.createElement('li');
    const timeRange = v.firstAt === v.lastAt
      ? apFormatTime(v.firstAt)
      : apFormatTime(v.firstAt) + '–' + apFormatTime(v.lastAt);
    li.innerHTML =
      `<span class="ap-time">${escapeHtml(timeRange)}</span> — ` +
      `<span class="ap-visit">Visit ${v.visit} — Would like ${v.likes.length} picture${v.likes.length === 1 ? '' : 's'} on</span> ` +
      `<span class="ap-target">${escapeHtml(v.target)}</span> ` +
      `<span class="ap-meta">(via ${escapeHtml(v.source)} · niche: ${escapeHtml(v.niche || '?')})</span>`;
    apLogEl.appendChild(li);
  }
}

async function apHandleDryRun() {
  if (!AP) {
    apShowStatus('Autopilot engine failed to load — reload the extension.', 'err');
    return;
  }
  apDryRunBtn.disabled = true;
  apShowStatus('Planning dry-run…', '');
  const settings = await apSaveSettings();
  apUpdateNicheDisplay();
  const plan = AP.generatePlan(settings, { nowMs: Date.now() });
  await chrome.storage.local.set({ [AP_PLAN_KEY]: plan });
  if (plan.status === 'empty') {
    apRenderPlan(null);
    apShowStatus(plan.reason || 'No plan generated.', 'err');
  } else {
    apRenderPlan(plan);
    const warns = plan.warnings && plan.warnings.length ? ' (' + plan.warnings.join(' ') + ')' : '';
    apShowStatus(`Dry-run ready — ${plan.stats.totalActions} actions planned. Nothing was executed.${warns}`, 'ok');
  }
  apDryRunBtn.disabled = false;
}

async function apHandleKill() {
  if (!AP) {
    apShowStatus('Autopilot engine failed to load — reload the extension.', 'err');
    return;
  }
  const data = await chrome.storage.local.get(AP_PLAN_KEY);
  const killed = AP.applyKillSwitch(data[AP_PLAN_KEY] || null);
  await chrome.storage.local.set({ [AP_PLAN_KEY]: killed });
  // Force the toggle off and persist it.
  apEnabledEl.checked = false;
  await apSaveSettings();
  apRenderPlan(null);
  // The kill switch also clears any approved unfollow queue.
  const ufCleared = await ufKillClear();
  apShowStatus(
    'Kill switch hit — plan cancelled, autopilot off.' +
    (ufCleared ? ' Unfollow queue cleared too.' : ''),
    'ok',
  );
}

async function apInit() {
  await apLoadSettings();
  const data = await chrome.storage.local.get(AP_PLAN_KEY);
  apRenderPlan(data[AP_PLAN_KEY] || null);
}

apEnabledEl.addEventListener('change', apSaveSettings);
apHashtagsEl.addEventListener('change', async () => { await apSaveSettings(); apUpdateNicheDisplay(); apReplanIfPlanned(); });
apBudgetEl.addEventListener('change', apSaveSettings);
apAutoNicheEl.addEventListener('change', async () => { await apSaveSettings(); apUpdateNicheDisplay(); apReplanIfPlanned(); });
apPresetEl.addEventListener('change', async () => { await apSaveSettings(); apUpdateNicheDisplay(); apReplanIfPlanned(); });
apCaptionsEl.addEventListener('input', apUpdateNicheDisplay);
apCaptionsEl.addEventListener('change', async () => { await apSaveSettings(); apUpdateNicheDisplay(); apReplanIfPlanned(); });
apDryRunBtn.addEventListener('click', apHandleDryRun);
apKillBtn.addEventListener('click', apHandleKill);

apInit();

/* ------------------------------------------------------------------ */
/* Unfollow non-followers — dry-run UI (simulation only)               */
/*                                                                     */
/* The scan runs against a SIMULATED following list. Nothing here     */
/* reads real Instagram data and nothing is ever unfollowed — the     */
/* approved batch is only a plan, stored for a future live version.    */
/* The autopilot kill switch (above) also clears this queue.           */
/* ------------------------------------------------------------------ */

const UF = window.InstaDeskUnfollow || null;
const UF_SETTINGS_KEY = UF ? UF.UNFOLLOW_STORAGE_KEYS.settings : 'instaDeskUnfollowSettings';
const UF_SCAN_KEY = UF ? UF.UNFOLLOW_STORAGE_KEYS.scan : 'instaDeskUnfollowScan';
const UF_QUEUE_KEY = UF ? UF.UNFOLLOW_STORAGE_KEYS.queue : 'instaDeskUnfollowQueue';

const ufCapEl = $('uf-cap');
const ufKeepVerifiedEl = $('uf-keep-verified');
const ufKeepInputEl = $('uf-keeplist-input');
const ufKeepAddBtn = $('uf-keeplist-add-btn');
const ufKeepListEl = $('uf-keeplist');
const ufScanBtn = $('uf-scan-btn');
const ufStatusEl = $('uf-status');
const ufResultsEl = $('uf-results');
const ufSummaryEl = $('uf-summary');
const ufListEl = $('uf-list');
const ufSelectAllBtn = $('uf-select-all');
const ufClearAllBtn = $('uf-clear-all');
const ufApproveBtn = $('uf-approve-btn');
const ufQueueEl = $('uf-queue');
const ufQueueSummaryEl = $('uf-queue-summary');
const ufQueueListEl = $('uf-queue-list');

/** In-memory copy of the last scan (also persisted in storage). */
let ufScan = null;

function ufShowStatus(text, kind) {
  ufStatusEl.textContent = text;
  ufStatusEl.className = 'form-msg ' + (kind || '');
}

function ufSettingsFromForm() {
  return {
    dailyCap: Number(ufCapEl.value),
    keepVerified: ufKeepVerifiedEl.checked,
    keepList: ufKeepList,
  };
}

/** Keep list, kept in memory and persisted with the settings. */
let ufKeepList = [];

async function ufLoadSettings() {
  const data = await chrome.storage.local.get(UF_SETTINGS_KEY);
  const saved = data[UF_SETTINGS_KEY] || {};
  const defaults = UF ? UF.UNFOLLOW_DEFAULTS : { dailyCap: 20, keepVerified: true, keepList: [] };
  const merged = { ...defaults, ...saved };
  ufCapEl.value = String(merged.dailyCap || 20);
  ufKeepVerifiedEl.checked = merged.keepVerified !== false;
  ufKeepList = Array.isArray(merged.keepList) ? [...merged.keepList] : [];
  ufRenderKeepList();
  return merged;
}

async function ufSaveSettings() {
  const settings = ufSettingsFromForm();
  await chrome.storage.local.set({ [UF_SETTINGS_KEY]: settings });
  return settings;
}

function ufRenderKeepList() {
  ufKeepListEl.innerHTML = '';
  if (ufKeepList.length === 0) {
    const li = document.createElement('li');
    li.className = 'uf-keeplist-empty';
    li.textContent = 'Keep list is empty — collaborators and friends belong here.';
    ufKeepListEl.appendChild(li);
    return;
  }
  for (const name of ufKeepList) {
    const li = document.createElement('li');
    li.innerHTML =
      `<span>@${escapeHtml(name)}</span>` +
      `<button type="button" data-remove-keep="${escapeHtml(name)}">Remove</button>`;
    ufKeepListEl.appendChild(li);
  }
}

async function ufHandleAddKeep() {
  if (!UF) {
    ufShowStatus('Unfollow engine failed to load — reload the extension.', 'err');
    return;
  }
  const name = UF.normalizeUsername(ufKeepInputEl.value);
  if (!name) {
    ufShowStatus('That is not a valid username.', 'err');
    return;
  }
  if (ufKeepList.includes(name)) {
    ufShowStatus(`@${name} is already on the keep list.`, '');
    ufKeepInputEl.value = '';
    return;
  }
  ufKeepList.push(name);
  ufKeepInputEl.value = '';
  await ufSaveSettings();
  ufRenderKeepList();
  ufShowStatus(`@${name} added to the keep list — re-run the scan to apply it.`, 'ok');
}

async function ufHandleKeepListClick(event) {
  const removeName = event.target.getAttribute && event.target.getAttribute('data-remove-keep');
  if (!removeName) return;
  ufKeepList = ufKeepList.filter((n) => n !== removeName);
  await ufSaveSettings();
  ufRenderKeepList();
  ufShowStatus(`@${removeName} removed from the keep list — re-run the scan to apply it.`, 'ok');
}

function ufRenderResults(scan) {
  if (!scan || !scan.flagged || scan.flagged.length === 0) {
    ufResultsEl.hidden = true;
    ufSummaryEl.textContent = '';
    ufListEl.innerHTML = '';
    return;
  }
  const e = scan.excluded || {};
  ufSummaryEl.textContent =
    `Scanned ${scan.totalFollowing} accounts you follow · ${scan.mutuals} follow you back · ` +
    `${scan.flagged.length} flagged for review. ` +
    `Excluded: ${e.keepList || 0} on keep list · ${e.gracePeriod || 0} followed under 14 days ago · ` +
    `${e.recentDM || 0} with recent DMs · ${e.verified || 0} verified kept. ` +
    `Tick the ones you approve — nothing is queued until you do.`;
  ufResultsEl.hidden = false;
  ufListEl.innerHTML = '';
  for (const f of scan.flagged) {
    const li = document.createElement('li');
    li.innerHTML =
      `<label class="uf-row">` +
        `<input type="checkbox" data-username="${escapeHtml(f.username)}">` +
        `<span><span class="uf-user">@${escapeHtml(f.username)}</span>` +
        `<span class="uf-reason">${escapeHtml(f.reasonText)}</span></span>` +
      `</label>`;
    ufListEl.appendChild(li);
  }
}

async function ufHandleScan() {
  if (!UF) {
    ufShowStatus('Unfollow engine failed to load — reload the extension.', 'err');
    return;
  }
  ufScanBtn.disabled = true;
  ufShowStatus('Scanning simulated following list…', '');
  const settings = await ufSaveSettings();
  const following = UF.generateFollowing(Math.random, UF.SIMULATED_FOLLOWING_COUNT);
  const scan = UF.scanForUnfollows(following, settings);
  scan.following = following; // kept so a re-render can re-apply filters
  ufScan = scan;
  await chrome.storage.local.set({ [UF_SCAN_KEY]: scan });
  ufRenderResults(scan);
  if (scan.flagged.length === 0) {
    ufShowStatus('Scan done — nobody to flag. Everyone either follows you back or is protected.', 'ok');
  } else {
    const warns = scan.warnings && scan.warnings.length ? ' (' + scan.warnings.join(' ') + ')' : '';
    ufShowStatus(`Scan done — ${scan.flagged.length} accounts flagged for review. Nothing was unfollowed.${warns}`, 'ok');
  }
  ufScanBtn.disabled = false;
}

function ufCheckedUsernames() {
  return [...ufListEl.querySelectorAll('input[type="checkbox"]:checked')]
    .map((box) => box.getAttribute('data-username'))
    .filter(Boolean);
}

function ufFormatTime(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function ufRenderQueue(queue) {
  if (!queue || queue.status !== 'planned' || !queue.actions.length) {
    ufQueueEl.hidden = true;
    ufQueueSummaryEl.textContent = '';
    ufQueueListEl.innerHTML = '';
    return;
  }
  const s = queue.stats;
  const first = s.firstActionAt ? ufFormatTime(s.firstActionAt) : '?';
  const last = s.lastActionAt ? ufFormatTime(s.lastActionAt) : '?';
  const deferred = queue.deferredUsernames && queue.deferredUsernames.length
    ? ` ${queue.deferredUsernames.length} approved ${queue.deferredUsernames.length === 1 ? 'account is' : 'accounts are'} deferred (daily cap / window full) — approve again tomorrow.`
    : '';
  ufQueueSummaryEl.textContent =
    `Approved batch: ${s.totalActions} unfollows planned, ${first}–${last}. ` +
    `Nothing was executed — this is a dry-run plan.` + deferred;
  ufQueueEl.hidden = false;
  ufQueueListEl.innerHTML = '';
  for (const a of queue.actions) {
    const li = document.createElement('li');
    const delay = a.delayBeforeSec ? ` · +${Math.round(a.delayBeforeSec / 60)} min` : '';
    li.innerHTML =
      `<span class="uf-time">${escapeHtml(ufFormatTime(a.plannedAt))}</span> — ` +
      `Would unfollow <span class="uf-user">@${escapeHtml(a.username)}</span>` +
      `<span class="uf-reason">${escapeHtml(delay)}</span>`;
    ufQueueListEl.appendChild(li);
  }
}

async function ufHandleApprove() {
  if (!UF) {
    ufShowStatus('Unfollow engine failed to load — reload the extension.', 'err');
    return;
  }
  if (!ufScan) {
    ufShowStatus('Run a scan first, then tick the accounts you approve.', 'err');
    return;
  }
  const approved = ufCheckedUsernames();
  if (approved.length === 0) {
    ufShowStatus('Tick at least one account to approve it.', 'err');
    return;
  }
  ufApproveBtn.disabled = true;
  const settings = await ufSaveSettings();
  const stored = await chrome.storage.local.get(UF_QUEUE_KEY);
  const existing = stored[UF_QUEUE_KEY];
  const existingBatchDate = existing && existing.status === 'planned' && existing.generatedAt
    ? UF.dateKey(new Date(existing.generatedAt))
    : null;
  const plan = UF.planUnfollowBatch(ufScan, approved, settings, {
    nowMs: Date.now(),
    existingBatchDate,
  });
  if (plan.status === 'empty') {
    ufRenderQueue(null);
    ufShowStatus(plan.reason || 'No batch planned.', 'err');
  } else {
    await chrome.storage.local.set({ [UF_QUEUE_KEY]: plan });
    ufRenderQueue(plan);
    const warns = plan.warnings && plan.warnings.length ? ' (' + plan.warnings.join(' ') + ')' : '';
    ufShowStatus(`Batch approved — ${plan.stats.totalActions} unfollows planned. Nothing was executed.${warns}`, 'ok');
  }
  ufApproveBtn.disabled = false;
}

/**
 * Kill-switch helper for the unfollow queue. Returns true when a planned
 * batch was actually cleared, so the kill-switch message can say so.
 * Called from apHandleKill (above) — function declarations hoist, so the
 * call works even though this section comes later in the file.
 */
async function ufKillClear() {
  if (!UF) return false;
  const data = await chrome.storage.local.get(UF_QUEUE_KEY);
  const existing = data[UF_QUEUE_KEY];
  if (!existing || existing.status !== 'planned' || !existing.actions.length) return false;
  const killed = UF.applyKillSwitchToUnfollow(existing);
  await chrome.storage.local.set({ [UF_QUEUE_KEY]: killed });
  ufRenderQueue(null);
  return true;
}

async function ufInit() {
  await ufLoadSettings();
  const data = await chrome.storage.local.get([UF_SCAN_KEY, UF_QUEUE_KEY]);
  ufScan = data[UF_SCAN_KEY] || null;
  if (ufScan) ufRenderResults(ufScan);
  ufRenderQueue(data[UF_QUEUE_KEY] || null);
}

ufCapEl.addEventListener('change', ufSaveSettings);
ufKeepVerifiedEl.addEventListener('change', ufSaveSettings);
ufKeepAddBtn.addEventListener('click', ufHandleAddKeep);
ufKeepListEl.addEventListener('click', ufHandleKeepListClick);
ufScanBtn.addEventListener('click', ufHandleScan);
ufSelectAllBtn.addEventListener('click', () => {
  ufListEl.querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = true; });
});
ufClearAllBtn.addEventListener('click', () => {
  ufListEl.querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = false; });
});
ufApproveBtn.addEventListener('click', ufHandleApprove);

ufInit();
