import {
  EVENT_TYPE_LABELS,
  VALID_EVENT_TYPES,
  VALID_ROLES,
  buildCaseSummaryMarkdown,
  buildCaseSummaryPdfBytes,
  buildDecayCurvePoints,
  calculateCaseEventDurations,
  calculateProdose,
  detectDoseDateChoice,
  formatDateTimeLocal,
  formatPumpRemark,
  formatTimeHm,
  getCaseBaselineActSec,
  getDoseTypeLabel,
  getFiscalYearPrefix,
  parseDateTimeLocal,
  parseDoseDateAndTime,
  resolveDoseDateYmd,
  validatePumpNumber,
} from '/prodose.js';

// Update this constant and redeploy the app to change the department entry password.
const APP_ACCESS_PASSWORD = 'pwhcardiac';
const DEFAULT_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbytF4YMWZrBGHkC1Avh6nWP-M3OO_Sdr7HkAn67ytbekuMX-TGblqNBb4978YMgo4qoKw/exec';
const DEFAULT_TEAM_PASSCODE = APP_ACCESS_PASSWORD;
const CUSTOM_URLS_KEY = 'prodose_custom_sync_urls_v1';
const LOGIN_KEY = 'prodose_local_login_v2';
const ACK_ALERTS_KEY = 'prodose_ack_alerts_v1';
const UI_MODE_KEY = 'prodose_ui_mode_v1';
const BYPASS_ON_AUTO_PRIME_IU = 5000;

function computeAccessToken(secret) {
  let h = 2166136261;
  const s = String(secret ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `v1-${(h >>> 0).toString(16)}`;
}

const EXPECTED_ACCESS_TOKEN = computeAccessToken(APP_ACCESS_PASSWORD);
const savedInitialUser = loadSavedUser();

function loadSavedUiMode(user) {
  try {
    const saved = localStorage.getItem(UI_MODE_KEY);
    if (saved === 'view' || saved === 'edit') return saved;
  } catch {
    // ignore storage failures
  }
  return user && user.role === 'Anaesthetist' ? 'view' : 'edit';
}

const state = {
  cases: [],
  activeTab: 'active',
  searchQuery: '',
  currentCaseId: null,
  editingDoseId: null,
  editingEventId: null,
  doseDateChoice: 'today',
  actPromptDoseId: null,
  dismissedActPromptDoseIds: new Set(),
  lastSelectedSyncUrl: DEFAULT_SCRIPT_URL,
  selectedPumpPrefix: getFiscalYearPrefix(),
  altPumpPrefix: '',
  pendingPumpNumber: null,
  pendingMatches: [],
  syncStatus: 'connecting',
  syncConfig: {
    enabled: false,
    scriptUrl: '',
    hasPasscode: false,
    autoSyncSec: 10,
    lastSyncedAt: null,
    lastError: null,
  },
  selectedLoginRole: '',
  user: savedInitialUser,
  uiMode: loadSavedUiMode(savedInitialUser),
  isReloading: false,
  lastSyncError: '',
};

function setUiMode(mode, { persist = true, rerender = true } = {}) {
  const next = mode === 'view' ? 'view' : 'edit';
  state.uiMode = next;
  if (persist) {
    try {
      localStorage.setItem(UI_MODE_KEY, next);
    } catch {
      // ignore storage failures
    }
  }
  if (rerender) {
    render();
  }
}

function renderDoseDateButton() {
  const btn = $('doseDateBtn');
  if (!btn) return;
  const choice = state.doseDateChoice || 'today';
  if (choice === 'today') {
    btn.textContent = 'Today';
    btn.classList.remove('dose-date-alt');
    btn.title = `Today (${resolveDoseDateYmd('today')}) — tap to choose Today or Yesterday`;
  } else if (choice === 'yesterday') {
    btn.textContent = 'Yesterday';
    btn.classList.add('dose-date-alt');
    btn.title = `Yesterday (${resolveDoseDateYmd('yesterday')}) — tap to change`;
  } else {
    const shortDate = /^\d{4}-\d{2}-\d{2}$/.test(choice) ? choice.slice(5) : choice;
    btn.textContent = shortDate;
    btn.classList.add('dose-date-alt');
    btn.title = `Date (${choice}) — tap to change to Today or Yesterday`;
  }
}

function setDoseTimeFieldsFromTimestamp(ts) {
  state.doseDateChoice = detectDoseDateChoice(ts);
  renderDoseDateButton();
  $('doseTimeInput').value = formatTimeHm(ts);
}

function openDoseDateModal() {
  const todayYmd = resolveDoseDateYmd('today');
  const yestYmd = resolveDoseDateYmd('yesterday');
  $('doseDateTodaySub').textContent = todayYmd;
  $('doseDateYesterdaySub').textContent = yestYmd;
  const isToday = (state.doseDateChoice || 'today') === 'today';
  const isYest = state.doseDateChoice === 'yesterday';
  $('doseDateTodayBtn').classList.toggle('selected', isToday);
  $('doseDateTodayBtn').setAttribute('aria-pressed', String(isToday));
  $('doseDateYesterdayBtn').classList.toggle('selected', isYest);
  $('doseDateYesterdayBtn').setAttribute('aria-pressed', String(isYest));
  $('doseDateModal').classList.remove('hidden');
}

function closeDoseDateModal() {
  $('doseDateModal').classList.add('hidden');
}

let eventSource = null;
let autoRefreshTimer = null;
let paramSaveTimer = null;
let toastTimer = null;

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function loadSavedUser() {
  try {
    const raw = localStorage.getItem(LOGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.name === 'string' &&
      parsed.name.trim() &&
      VALID_ROLES.includes(parsed.role) &&
      parsed.accessToken === EXPECTED_ACCESS_TOKEN
    ) {
      return {
        name: parsed.name.trim(),
        role: parsed.role,
        accessToken: parsed.accessToken,
      };
    }
  } catch {
    // ignore storage failures
  }
  return null;
}

function saveUser(user) {
  state.user = user;
  try {
    if (user) {
      localStorage.setItem(LOGIN_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(LOGIN_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}

function formatNum(n, decimals = 0) {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatClock(ms) {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatShortDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatElapsed(startIso, endMs = Date.now()) {
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) return '—';
  const diffMin = Math.max(0, Math.floor((endMs - startMs) / 60000));
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function doseTypeLabel(type) {
  return getDoseTypeLabel(type);
}

function formatAuthor(name, role) {
  if (!name && !role) return '—';
  if (name && role) return `${name} (${role})`;
  return name || role;
}

function loadAckedAlertsMap() {
  try {
    const raw = localStorage.getItem(ACK_ALERTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveAckedAlertsMap(map) {
  try {
    localStorage.setItem(ACK_ALERTS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage failures
  }
}

function getAckedAlertIds(caseId) {
  const map = loadAckedAlertsMap();
  return new Set(Array.isArray(map[caseId]) ? map[caseId] : []);
}

function formatAlertClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function buildCaseAlertItems(caseObj) {
  if (!caseObj) return { items: [], unreadCount: 0 };
  const ackSet = getAckedAlertIds(caseObj.id);
  const raw = [];

  for (const d of caseObj.doses || []) {
    const id = `dose:${d.id || `${d.doseType}:${d.doseIu}:${d.administeredAt}`}`;
    const actParts = [];
    if (Number.isFinite(Number(d.preActSec)) && Number(d.preActSec) > 0) {
      actParts.push(`Pre ACT ${Math.round(Number(d.preActSec))}s`);
    }
    if (Number.isFinite(Number(d.postActSec)) && Number(d.postActSec) > 0) {
      actParts.push(`3m ACT ${Math.round(Number(d.postActSec))}s`);
    }
    const extraNote = [actParts.join(' · '), d.note || ''].filter(Boolean).join(' — ');
    raw.push({
      id,
      kind: 'dose',
      badgeLabel: 'Heparin',
      timestampMs: Date.parse(d.administeredAt) || 0,
      timestampIso: d.administeredAt,
      message: `New ${doseTypeLabel(d.doseType)} (${formatNum(Math.round(d.doseIu))} IU) by ${formatAuthor(d.recordedByName, d.recordedByRole)} at ${formatAlertClock(d.administeredAt)}`,
      note: extraNote,
    });
  }

  if (caseObj.protamineStartedAt) {
    raw.push({
      id: `protamine:${caseObj.protamineStartedAt}`,
      kind: 'protamine',
      badgeLabel: 'Protamine',
      timestampMs: Date.parse(caseObj.protamineStartedAt) || 0,
      timestampIso: caseObj.protamineStartedAt,
      message: `Protamine started (${formatNum(Number(caseObj.protamineSnapshotMg) || 0, 1)} mg for ${formatNum(Math.round(Number(caseObj.protamineSnapshotHeparinIu) || 0))} IU) by ${formatAuthor(caseObj.protamineStartedByName, caseObj.protamineStartedByRole)} at ${formatAlertClock(caseObj.protamineStartedAt)}`,
      note: caseObj.protamineSnapshotRounded10Mg ? `Rounded up 10 mg: ${caseObj.protamineSnapshotRounded10Mg} mg` : '',
    });
  }

  if (Number.isFinite(Number(caseObj.postProtamineActSec)) && Number(caseObj.postProtamineActSec) > 0) {
    const baseAct = getCaseBaselineActSec(caseObj);
    const ts = caseObj.postProtamineActAt || caseObj.protamineStartedAt || caseObj.updatedAt || caseObj.caseStartTime;
    raw.push({
      id: `post_act:${Math.round(Number(caseObj.postProtamineActSec))}:${ts}`,
      kind: 'protamine',
      badgeLabel: 'ACT Check',
      timestampMs: Date.parse(ts) || 0,
      timestampIso: ts,
      message: `Post-protamine ACT recorded: ${Math.round(Number(caseObj.postProtamineActSec))} s at ${formatAlertClock(ts)}`,
      note: baseAct !== null ? `Pre-heparin baseline ACT: ${baseAct} s` : '',
    });
  }

  for (const ev of caseObj.events || []) {
    const id = `event:${ev.id || `${ev.eventType}:${ev.timestamp}`}`;
    raw.push({
      id,
      kind: 'event',
      badgeLabel: 'CPB Event',
      timestampMs: Date.parse(ev.timestamp) || 0,
      timestampIso: ev.timestamp,
      message: `${EVENT_TYPE_LABELS[ev.eventType] || ev.eventType} by ${formatAuthor(ev.recordedByName, ev.recordedByRole)} at ${formatAlertClock(ev.timestamp)}`,
      note: '',
    });
  }

  const items = raw
    .map((item) => ({ ...item, isNew: !ackSet.has(item.id) }))
    .sort((a, b) => {
      if (a.isNew !== b.isNew) return (b.isNew ? 1 : 0) - (a.isNew ? 1 : 0);
      if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
      return b.id.localeCompare(a.id);
    });

  const unreadCount = items.reduce((acc, it) => acc + (it.isNew ? 1 : 0), 0);
  return { items, unreadCount };
}

function acknowledgeAllCaseAlerts(caseObj) {
  if (!caseObj) return;
  const { items } = buildCaseAlertItems(caseObj);
  const map = loadAckedAlertsMap();
  map[caseObj.id] = items.map((it) => it.id);
  saveAckedAlertsMap(map);
}

function clearAckedAlertsForCase(caseId) {
  if (!caseId) return;
  const map = loadAckedAlertsMap();
  if (Object.prototype.hasOwnProperty.call(map, caseId)) {
    delete map[caseId];
    saveAckedAlertsMap(map);
  }
}

function getCurrentCase() {
  return state.cases.find((c) => c.id === state.currentCaseId) || null;
}

function getEvalTimeMs(caseObj) {
  if (!caseObj) return Date.now();
  if (caseObj.timeMode === 'manual' && caseObj.manualEndTime) {
    const parsed = Date.parse(caseObj.manualEndTime);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function getRemark(caseObj) {
  return caseObj.pumpRemark || formatPumpRemark(caseObj.pumpNumber, caseObj.caseStartTime);
}

// --- API Helpers ---
async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

// --- Sync Status & Auto-Refresh ---
function updateSyncBadge() {
  const badge = $('syncBadge');
  const text = $('syncText');
  badge.className = 'sync-badge';

  if (state.isReloading) {
    badge.classList.add('sync-connecting');
    text.textContent = 'Syncing…';
  } else if (state.lastSyncError) {
    badge.classList.add('sync-offline');
    text.textContent = 'Sync Error';
  } else if (state.syncConfig.enabled) {
    badge.classList.add('sync-sheet');
    text.textContent = 'Sheet Synced';
  } else if (state.syncStatus === 'live') {
    badge.classList.add('sync-live');
    text.textContent = 'LAN Live';
  } else if (state.syncStatus === 'offline') {
    badge.classList.add('sync-offline');
    text.textContent = 'Reconnecting…';
  } else {
    badge.classList.add('sync-connecting');
    text.textContent = 'Connecting…';
  }

  const lastMeta = $('lastSyncMeta');
  if (lastMeta) {
    if (state.syncConfig.lastSyncedAt) {
      const origin = state.syncConfig.enabled ? 'Google Sheet' : 'Local';
      lastMeta.textContent = `Last updated (${origin}): ${formatClock(
        Date.parse(state.syncConfig.lastSyncedAt)
      )}`;
    } else {
      lastMeta.textContent = state.syncConfig.enabled
        ? 'Google Sheet connected'
        : 'Local mode (click Sheet Sync to link Google Drive)';
    }
  }

  const errText = state.lastSyncError;
  $('syncErrorBanner').classList.toggle('hidden', !errText);
  $('syncErrorBanner').textContent = errText;
  $('caseSyncErrorBanner').classList.toggle('hidden', !errText);
  $('caseSyncErrorBanner').textContent = errText;
}

function scheduleAutoRefresh() {
  clearInterval(autoRefreshTimer);
  const sec = Number(state.syncConfig.autoSyncSec) || 0;
  if (!state.syncConfig.enabled || sec <= 0) return;
  autoRefreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.user && !state.isReloading) {
      reloadData({ silent: true });
    }
  }, sec * 1000);
}

async function fetchSyncConfig() {
  try {
    const cfg = await apiFetch('/api/sync/config');
    state.syncConfig = cfg;
    scheduleAutoRefresh();
    updateSyncBadge();
  } catch {
    // ignore on startup
  }
}

async function reloadData({ silent = false, useRefreshQuery = false } = {}) {
  state.isReloading = true;
  $('reloadIcon').classList.add('spin');
  updateSyncBadge();

  try {
    const data = useRefreshQuery
      ? await apiFetch('/api/cases?refresh=1')
      : await apiFetch('/api/sync/reload', { method: 'POST' });

    if (Array.isArray(data.cases)) {
      state.cases = data.cases;
    }
    if (data.syncedAt) {
      state.syncConfig.lastSyncedAt = data.syncedAt;
    }
    state.lastSyncError = '';
    render();
    if (!silent) {
      showToast(
        data.source === 'google_sheets'
          ? 'Reloaded from Google Spreadsheet'
          : 'Reloaded latest cases'
      );
    }
  } catch (err) {
    if (err.data && Array.isArray(err.data.cases)) {
      state.cases = err.data.cases;
    }
    state.lastSyncError = err.message;
    render();
    if (!silent) {
      showToast(err.message);
    }
  } finally {
    state.isReloading = false;
    $('reloadIcon').classList.remove('spin');
    updateSyncBadge();
  }
}

function connectEvents() {
  if (eventSource) eventSource.close();
  state.syncStatus = 'connecting';
  updateSyncBadge();
  eventSource = new EventSource('/api/events');

  const handlePayload = (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (Array.isArray(payload.cases)) {
        state.cases = payload.cases;
      }
      if (payload.syncedAt) {
        state.syncConfig.lastSyncedAt = payload.syncedAt;
      }
      state.syncStatus = 'live';
      render();
    } catch {
      // ignore malformed event
    }
  };

  eventSource.addEventListener('snapshot', handlePayload);
  eventSource.addEventListener('cases_updated', handlePayload);
  eventSource.onopen = () => {
    state.syncStatus = 'live';
    updateSyncBadge();
  };
  eventSource.onerror = () => {
    state.syncStatus = 'offline';
    updateSyncBadge();
  };
}

// --- Routing ---
function readRouteCaseId() {
  const match = window.location.pathname.match(/^\/case\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function navigateToLobby() {
  state.currentCaseId = null;
  state.editingDoseId = null;
  state.editingEventId = null;
  $('alertsModal').classList.add('hidden');
  $('actPromptModal').classList.add('hidden');
  $('summaryModal').classList.add('hidden');
  $('doseDateModal').classList.add('hidden');
  window.history.pushState({}, '', '/');
  render();
}

function navigateToCase(caseId) {
  const altModal = $('altPrefixModal');
  if (altModal) altModal.classList.add('hidden');
  state.currentCaseId = caseId;
  state.editingDoseId = null;
  state.editingEventId = null;
  state.pendingPumpNumber = null;
  window.history.pushState({}, '', `/case/${encodeURIComponent(caseId)}`);
  syncFormInputsFromCase();
  render();
}

// --- Renderers ---
function renderHeaderControls() {
  const loggedIn = Boolean(state.user);
  const inCase = loggedIn && Boolean(state.currentCaseId);
  $('reloadBtn').classList.toggle('hidden', !loggedIn);
  $('sheetSyncBtn').classList.toggle('hidden', !loggedIn);
  $('switchUserBtn').classList.toggle('hidden', !loggedIn);
  $('backBtn').classList.toggle('hidden', !inCase);
  $('uiModeSwitch').classList.toggle('hidden', !inCase);
  $('uiModeViewBtn').classList.toggle('active-view', state.uiMode === 'view');
  $('uiModeViewBtn').setAttribute('aria-pressed', String(state.uiMode === 'view'));
  $('uiModeEditBtn').classList.toggle('active-edit', state.uiMode === 'edit');
  $('uiModeEditBtn').setAttribute('aria-pressed', String(state.uiMode === 'edit'));
  document.body.classList.toggle('in-case-view', inCase);
  document.body.classList.toggle('mode-view', inCase && state.uiMode === 'view');
  document.body.classList.toggle('mode-edit', inCase && state.uiMode === 'edit');
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', inCase && state.uiMode === 'view' ? '#1d5fa7' : '#0b7a75');
  }
  if (loggedIn) {
    $('userLabel').textContent = `${state.user.name} · ${state.user.role} (Switch)`;
  }
  updateSyncBadge();
}

function renderLoginView() {
  $('loginView').classList.remove('hidden');
  $('lobbyView').classList.add('hidden');
  $('caseView').classList.add('hidden');
  $('mobileStickyBar').classList.add('hidden');
  document.querySelectorAll('.role-card').forEach((card) => {
    const isSel = card.getAttribute('data-role') === state.selectedLoginRole;
    card.classList.toggle('selected', isSel);
    card.setAttribute('aria-pressed', String(isSel));
  });
}

function renderPumpPrompt() {
  const panel = $('pumpPromptPanel');
  if (state.pendingPumpNumber === null) {
    panel.classList.add('hidden');
    panel.classList.remove('prompt-duplicate');
    panel.innerHTML = '';
    return;
  }

  panel.classList.remove('hidden');
  const isDuplicate = state.pendingMatches.length > 0;
  panel.classList.toggle('prompt-duplicate', isDuplicate);

  if (!isDuplicate) {
    const nowIso = new Date().toISOString();
    const remark = formatPumpRemark(state.pendingPumpNumber, nowIso);
    panel.innerHTML = `
      <p class="prompt-title">New Pump Case: <span class="mono">Pump #${state.pendingPumpNumber}</span></p>
      <div class="remark-preview">
        Remark preview: <strong class="mono" id="promptRemarkNow">${escapeHtml(remark)}</strong>
      </div>
      <p class="muted small" style="margin:0">No prior case found for Pump #${state.pendingPumpNumber}. Start now using device clock.</p>
      <div class="field">
        <label for="newCaseModeSelect">Calculation Mode</label>
        <select id="newCaseModeSelect">
          <option value="realtime">Real-Time Mode (live device clock)</option>
          <option value="manual">Artificial Time Mode (manual times)</option>
        </select>
      </div>
      <div class="input-row">
        <button id="confirmStartNowBtn" class="btn btn-primary" type="button">Start Case Now</button>
        <button id="cancelPromptBtn" class="btn btn-secondary" type="button">Cancel</button>
      </div>
    `;
    $('confirmStartNowBtn').onclick = () =>
      handleCreateCase({
        pumpNumber: state.pendingPumpNumber,
        caseStartTime: new Date().toISOString(),
        timeMode: $('newCaseModeSelect').value,
      });
    $('cancelPromptBtn').onclick = () => {
      state.pendingPumpNumber = null;
      renderPumpPrompt();
    };
  } else {
    const defaultStart = formatDateTimeLocal(Date.now());
    const initRemark = formatPumpRemark(state.pendingPumpNumber, parseDateTimeLocal(defaultStart));
    const matchesHtml = state.pendingMatches
      .map(
        (m) => `
          <div class="prior-case-item">
            <div>
              <strong class="mono">${escapeHtml(getRemark(m))}</strong>
              <span class="status-badge ${m.status === 'active' ? 'status-active' : 'status-completed'}">${escapeHtml(m.status)}</span>
              <div class="muted">${(m.doses || []).length} dose(s) &middot; ${escapeHtml(formatAuthor(m.createdByName, m.createdByRole))}</div>
            </div>
            <button class="btn btn-secondary btn-sm" type="button" data-open-id="${escapeHtml(m.id)}">Open Case</button>
          </div>
        `
      )
      .join('');

    panel.innerHTML = `
      <p class="prompt-title">Existing Case Found for <span class="mono">Pump #${state.pendingPumpNumber}</span></p>
      <p class="small" style="margin:0">Open the existing case below, or enter a <strong>case start date and time</strong> to start a separate case.</p>
      <div class="prior-case-list">${matchesHtml}</div>
      <div class="field">
        <label for="dupStartTimeInput">New Case Start Date &amp; Time</label>
        <input id="dupStartTimeInput" type="datetime-local" value="${escapeHtml(defaultStart)}" required />
      </div>
      <div class="remark-preview">
        New remark: <strong class="mono" id="dupRemarkPreview">${escapeHtml(initRemark)}</strong>
      </div>
      <div class="field">
        <label for="dupCaseModeSelect">Calculation Mode</label>
        <select id="dupCaseModeSelect">
          <option value="realtime">Real-Time Mode (live device clock)</option>
          <option value="manual">Artificial Time Mode (manual times)</option>
        </select>
      </div>
      <div class="input-row">
        <button id="confirmStartDupBtn" class="btn btn-primary" type="button">Start New Case</button>
        <button id="cancelPromptBtn" class="btn btn-secondary" type="button">Cancel</button>
      </div>
    `;
    $('dupStartTimeInput').addEventListener('input', (e) => {
      const iso = parseDateTimeLocal(e.target.value);
      if (iso) {
        $('dupRemarkPreview').textContent = formatPumpRemark(state.pendingPumpNumber, iso);
      }
    });
    panel.querySelectorAll('[data-open-id]').forEach((btn) => {
      btn.onclick = () => navigateToCase(btn.getAttribute('data-open-id'));
    });
    $('confirmStartDupBtn').onclick = () => {
      const iso = parseDateTimeLocal($('dupStartTimeInput').value);
      if (!iso) {
        showToast('Please enter a valid case start date and time.');
        return;
      }
      handleCreateCase({
        pumpNumber: state.pendingPumpNumber,
        caseStartTime: iso,
        timeMode: $('dupCaseModeSelect').value,
      });
    };
    $('cancelPromptBtn').onclick = () => {
      state.pendingPumpNumber = null;
      renderPumpPrompt();
    };
  }
}

function renderPumpPrefixOptions(selectedPrefix = null) {
  const sel = $('pumpPrefixSelect');
  if (!sel) return;
  const autoPrefix = getFiscalYearPrefix();
  const target = selectedPrefix || state.selectedPumpPrefix || autoPrefix;
  if (target && target !== autoPrefix && /^\d{4}$/.test(target)) {
    state.altPumpPrefix = target;
  }
  const opts = [`<option value="${autoPrefix}">${autoPrefix}</option>`];
  if (state.altPumpPrefix && state.altPumpPrefix !== autoPrefix) {
    opts.push(`<option value="${escapeHtml(state.altPumpPrefix)}">${escapeHtml(state.altPumpPrefix)} (Alt)</option>`);
  }
  opts.push('<option value="__enter_alt__">Enter alternative…</option>');
  sel.innerHTML = opts.join('');
  sel.value = target && (target === autoPrefix || target === state.altPumpPrefix) ? target : autoPrefix;
  state.selectedPumpPrefix = sel.value;
}

function renderLobby() {
  $('loginView').classList.add('hidden');
  $('lobbyView').classList.remove('hidden');
  $('caseView').classList.add('hidden');
  $('mobileStickyBar').classList.add('hidden');

  const activeCases = state.cases.filter((c) => c.status === 'active');
  const completedCases = state.cases.filter((c) => c.status === 'completed');

  $('activeCount').textContent = String(activeCases.length);
  $('completedCount').textContent = String(completedCases.length);
  $('tabActive').classList.toggle('active', state.activeTab === 'active');
  $('tabActive').setAttribute('aria-selected', String(state.activeTab === 'active'));
  $('tabCompleted').classList.toggle('active', state.activeTab === 'completed');
  $('tabCompleted').setAttribute('aria-selected', String(state.activeTab === 'completed'));

  renderPumpPrefixOptions();
  renderPumpPrompt();

  const pool = state.activeTab === 'active' ? activeCases : completedCases;
  const q = state.searchQuery.trim().toLowerCase().replace(/^#/, '');
  const filtered = q
    ? pool.filter(
        (c) =>
          String(c.pumpNumber).includes(q) || getRemark(c).toLowerCase().includes(q)
      )
    : pool;

  const listEl = $('casesList');
  if (filtered.length === 0) {
    const emptyMsg =
      state.activeTab === 'active'
        ? q
          ? 'No active cases match that pump number.'
          : 'No active cases running right now.'
        : 'No completed cases archived yet.';
    const sampleBtn =
      state.activeTab === 'active' && !q
        ? `<button id="loadSampleBtn" class="btn btn-secondary btn-sm" type="button">Load Worked Example (Pump #${escapeHtml(getFiscalYearPrefix())}-42)</button>`
        : '';
    listEl.innerHTML = `<div class="empty-state"><p>${escapeHtml(emptyMsg)}</p>${sampleBtn}</div>`;
    const sb = $('loadSampleBtn');
    if (sb) sb.onclick = handleLoadSampleCase;
    return;
  }

  listEl.innerHTML = filtered
    .map((c) => {
      const evalMs = getEvalTimeMs(c);
      const calc = calculateProdose({
        sex: c.sex,
        heightCm: c.heightCm,
        tbwKg: c.tbwKg,
        doses: c.doses || [],
        evalTimeMs: evalMs,
      });
      return `
        <article class="case-row">
          <div class="case-row-main">
            <div class="case-row-top">
              <span class="case-row-pump mono">${escapeHtml(getRemark(c))}</span>
              <span class="status-badge ${c.status === 'active' ? 'status-active' : 'status-completed'}">${escapeHtml(c.status === 'active' ? 'Active' : 'Completed')}</span>
              <span class="chip">${c.timeMode === 'manual' ? 'Artificial Time' : 'Real-Time'}</span>
            </div>
            <div class="case-row-meta">
              <span>Elapsed <strong class="mono">${escapeHtml(formatElapsed(c.caseStartTime, evalMs))}</strong></span>
              <span>&middot;</span>
              <span>${(c.doses || []).length} dose(s)</span>
              <span>&middot;</span>
              <span>By ${escapeHtml(formatAuthor(c.createdByName, c.createdByRole))}</span>
            </div>
          </div>
          <div class="case-row-stats">
            <div class="row-metric">
              <span class="row-metric-label">Heparin</span>
              <span class="row-metric-val mono text-teal">${formatNum(Math.round(calc.residualHeparinIu))} IU</span>
            </div>
            <div class="row-metric">
              <span class="row-metric-label">Protamine (1:1)</span>
              <span class="row-metric-val mono text-cobalt">${formatNum(calc.protamineMg, 1)} mg</span>
            </div>
            <button class="btn btn-primary btn-sm" type="button" data-open-case="${escapeHtml(c.id)}">Open</button>
          </div>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-open-case]').forEach((btn) => {
    btn.onclick = () => navigateToCase(btn.getAttribute('data-open-case'));
  });
}

function syncFormInputsFromCase() {
  const c = getCurrentCase();
  if (!c) return;
  if (document.activeElement !== $('sexSelect')) $('sexSelect').value = c.sex;
  if (document.activeElement !== $('heightInput')) $('heightInput').value = String(c.heightCm);
  if (document.activeElement !== $('weightInput')) $('weightInput').value = String(c.tbwKg);
  if (document.activeElement !== $('caseStartEditInput')) {
    $('caseStartEditInput').value = formatDateTimeLocal(c.caseStartTime);
  }
  if (document.activeElement !== $('manualEndInput')) {
    $('manualEndInput').value = formatDateTimeLocal(
      c.manualEndTime || new Date(Date.parse(c.caseStartTime) + 105 * 60000).toISOString()
    );
  }
  if (
    !state.editingDoseId &&
    document.activeElement !== $('doseTimeInput') &&
    !$('doseTimeInput').value
  ) {
    setDoseTimeFieldsFromTimestamp(
      c.timeMode === 'manual' ? c.caseStartTime : Date.now()
    );
  } else {
    renderDoseDateButton();
  }
}

function renderDecayChart(caseObj, evalMs, isFrozen = false) {
  const container = $('decayChartContainer');
  const points = buildDecayCurvePoints({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: evalMs,
    samplesPerInterval: 20,
  });

  if (points.length === 0) {
    container.innerHTML =
      '<div class="empty-state" style="width:100%"><p style="margin:0">Add an initial heparin dose to visualize the decay curve.</p></div>';
    $('chartSubtitle').textContent = isFrozen ? `Frozen at ${formatClock(evalMs)}` : 'C(t) in IU';
    return;
  }

  const width = 560;
  const height = 220;
  const pad = { top: 20, right: 20, bottom: 34, left: 60 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const minT = points[0].tMs;
  const maxT = Math.max(minT + 60000, points[points.length - 1].tMs);
  const rawMaxY = Math.max(...points.map((p) => p.heparinIu), 5000);
  const maxY = Math.ceil(rawMaxY / 5000) * 5000;

  const xScale = (t) => pad.left + ((t - minT) / (maxT - minT)) * innerW;
  const yScale = (y) => pad.top + innerH - (y / maxY) * innerH;

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(p.tMs).toFixed(1)},${yScale(p.heparinIu).toFixed(1)}`)
    .join(' ');
  const evalPt = points[points.length - 1];
  const areaPath = `${linePath} L${xScale(evalPt.tMs).toFixed(1)},${(pad.top + innerH).toFixed(
    1
  )} L${xScale(points[0].tMs).toFixed(1)},${(pad.top + innerH).toFixed(1)} Z`;

  let gridHtml = '';
  for (let i = 0; i <= 4; i += 1) {
    const val = (maxY / 4) * i;
    const y = yScale(val);
    gridHtml += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="#e2e9ef" stroke-width="1" />`;
    gridHtml += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#526577" font-size="12" font-family="ui-monospace, monospace">${Math.round(val / 1000)}k</text>`;
  }

  for (let i = 0; i <= 4; i += 1) {
    const t = minT + ((maxT - minT) * i) / 4;
    const x = xScale(t);
    const label = new Date(t).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    gridHtml += `<text x="${x}" y="${height - 10}" text-anchor="middle" fill="#526577" font-size="12" font-family="ui-monospace, monospace">${label}</text>`;
  }

  const bolusDots = points
    .filter((p) => p.kind === 'bolus_post')
    .map(
      (p) =>
        `<circle cx="${xScale(p.tMs).toFixed(1)}" cy="${yScale(p.heparinIu).toFixed(
          1
        )}" r="4" fill="#ffffff" stroke="#0b7a75" stroke-width="2" />`
    )
    .join('');

  const ex = xScale(evalPt.tMs);
  const ey = yScale(evalPt.heparinIu);
  const windowMin = Math.round((maxT - minT) / 60000);
  $('chartSubtitle').textContent = isFrozen
    ? `Frozen at ${formatClock(evalMs)} · ${windowMin} min window`
    : `${windowMin} min window`;

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Heparin decay curve over time">
      <defs>
        <linearGradient id="decayArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0b7a75" stop-opacity="0.22" />
          <stop offset="100%" stop-color="#0b7a75" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      ${gridHtml}
      <path d="${areaPath}" fill="url(#decayArea)" />
      <path d="${linePath}" fill="none" stroke="#0b7a75" stroke-width="2.5" stroke-linejoin="round" />
      ${bolusDots}
      <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="5.5" fill="${isFrozen ? '#b91c1c' : '#1d5fa7'}" stroke="#ffffff" stroke-width="2" />
    </svg>
  `;
}

function renderDoseTables(caseObj, calc) {
  const stepById = new Map(calc.steps.map((s) => [s.dose.id, s]));
  const futureIds = new Set(calc.futureDoses.map((d) => d.id));
  const doses = caseObj.doses || [];

  const wrap = $('doseTableWrap');
  if (doses.length === 0) {
    wrap.innerHTML =
      '<div class="empty-state"><p style="margin:0">No heparin doses logged yet. Use the quick-add buttons or enter a dose above.</p></div>';
  } else {
    const rows = doses
      .map((d) => {
        const step = stepById.get(d.id);
        const isFuture = futureIds.has(d.id);
        const dtText = step ? `${formatNum(step.dtMin, 1)} min` : 'After eval';
        const c0Text = step ? `${formatNum(Math.round(step.c0))} IU` : '—';
        const thText = step ? `${formatNum(step.tHalfMin, 1)} min` : '—';
        const remText = step ? `${formatNum(Math.round(step.cEnd))} IU` : 'Excluded';
        const actHtml = buildDoseActPillsHtml(d);

        return `
          <tr class="${isFuture ? 'future-row' : ''}">
            <td class="mono">${escapeHtml(formatShortDateTime(d.administeredAt))}</td>
            <td><span class="dose-type-tag tag-${escapeHtml(d.doseType)}">${escapeHtml(doseTypeLabel(d.doseType))}</span></td>
            <td class="num-col mono"><strong>${formatNum(Math.round(d.doseIu))}</strong> IU</td>
            <td>${actHtml || '<span class="muted small">—</span>'}</td>
            <td class="num-col mono">${dtText}</td>
            <td class="num-col mono">${c0Text}</td>
            <td class="num-col mono">${thText}</td>
            <td class="num-col mono">${remText}</td>
            <td class="small muted">${escapeHtml(formatAuthor(d.recordedByName, d.recordedByRole))}${d.note ? `<br/><span>${escapeHtml(d.note)}</span>` : ''}</td>
            <td class="num-col">
              <div class="row-actions">
                <button class="btn btn-ghost btn-sm" type="button" data-edit-dose="${escapeHtml(d.id)}">Edit</button>
                <button class="btn btn-danger-outline btn-sm" type="button" data-del-dose="${escapeHtml(d.id)}">Delete</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    const cards = doses
      .map((d) => {
        const step = stepById.get(d.id);
        const isFuture = futureIds.has(d.id);
        const dtText = step ? `${formatNum(step.dtMin, 1)}m` : 'After';
        const thText = step ? `${formatNum(step.tHalfMin, 1)}m` : '—';
        const remText = step ? `${formatNum(Math.round(step.cEnd))} IU` : 'Excluded';
        const actHtml = buildDoseActPillsHtml(d);

        return `
          <article class="dose-card ${isFuture ? 'future-row' : ''}">
            <div class="dose-card-top">
              <div>
                <span class="dose-type-tag tag-${escapeHtml(d.doseType)}">${escapeHtml(doseTypeLabel(d.doseType))}</span>
                <strong class="mono" style="margin-left:6px">${formatNum(Math.round(d.doseIu))} IU</strong>
              </div>
              <span class="mono small muted">${escapeHtml(formatShortDateTime(d.administeredAt))}</span>
            </div>
            ${actHtml ? `<div class="dose-card-act-row">${actHtml}</div>` : ''}
            <div class="dose-card-metrics mono">
              <div><span class="dose-card-metric-label">&Delta;t</span><strong>${dtText}</strong></div>
              <div><span class="dose-card-metric-label">t<sub>&frac12;</sub></span><strong>${thText}</strong></div>
              <div><span class="dose-card-metric-label">End</span><strong>${remText}</strong></div>
            </div>
            <div class="dose-card-foot">
              <div class="small muted">${escapeHtml(formatAuthor(d.recordedByName, d.recordedByRole))}${d.note ? ` &middot; <span>${escapeHtml(d.note)}</span>` : ''}</div>
              <div class="row-actions">
                <button class="btn btn-ghost btn-sm" type="button" data-edit-dose="${escapeHtml(d.id)}">Edit</button>
                <button class="btn btn-danger-outline btn-sm" type="button" data-del-dose="${escapeHtml(d.id)}">Delete</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    wrap.innerHTML = `
      <div class="dose-table-desktop">
        <table>
          <thead>
            <tr>
              <th>Time Given</th>
              <th>Type</th>
              <th class="num-col">Dose</th>
              <th>ACT Values</th>
              <th class="num-col">Interval (&Delta;t)</th>
              <th class="num-col">C<sub>0</sub> After</th>
              <th class="num-col">t<sub>&frac12;</sub></th>
              <th class="num-col">End Heparin</th>
              <th>Recorded By / Note</th>
              <th class="num-col">Actions</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="dose-cards-mobile">${cards}</div>
    `;

    wrap.querySelectorAll('[data-edit-dose]').forEach((btn) => {
      btn.onclick = () => startEditDose(btn.getAttribute('data-edit-dose'));
    });
    wrap.querySelectorAll('[data-del-dose]').forEach((btn) => {
      btn.onclick = () => handleDeleteDose(btn.getAttribute('data-del-dose'));
    });
    wrap.querySelectorAll('[data-enter-act]').forEach((btn) => {
      btn.onclick = () => {
        const doseId = btn.getAttribute('data-enter-act');
        const target = (caseObj.doses || []).find((x) => x.id === doseId);
        if (target) openActPromptModal(caseObj, target);
      };
    });
  }

  const traceWrap = $('traceTableWrap');
  if (calc.steps.length === 0) {
    traceWrap.innerHTML = '<p class="muted small">No intervals computed yet.</p>';
  } else {
    const tRows = calc.steps
      .map(
        (s, i) => `
          <tr>
            <td class="mono">${i + 1}</td>
            <td class="mono">${formatNum(Math.round(s.cPrev))} + ${formatNum(Math.round(s.dose.doseIu))} = <strong>${formatNum(Math.round(s.c0))}</strong></td>
            <td class="num-col mono">${formatNum(s.dtMin, 2)} min</td>
            <td class="num-col mono">${formatNum(s.tHalfMin, 2)} min</td>
            <td class="num-col mono">${formatNum(s.fastDecay, 4)}</td>
            <td class="num-col mono">${formatNum(s.slowDecay, 4)}</td>
            <td class="num-col mono"><strong>${formatNum(Math.round(s.cEnd))} IU</strong></td>
          </tr>
        `
      )
      .join('');
    traceWrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>C<sub>0</sub> = C<sub>prev</sub> + Dose</th>
            <th class="num-col">&Delta;t</th>
            <th class="num-col">t<sub>&frac12;</sub></th>
            <th class="num-col">0.5<sup>&Delta;t/10</sup></th>
            <th class="num-col">0.5<sup>&Delta;t/t&#189;</sup></th>
            <th class="num-col">C<sub>t</sub></th>
          </tr>
        </thead>
        <tbody>${tRows}</tbody>
      </table>
    `;
  }
}

function formatEventDuration(totalMs) {
  if (!Number.isFinite(totalMs) || totalMs < 0) return '--';
  const totalSec = Math.floor(totalMs / 1000);
  const totalMin = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${totalMin}m ${String(secs).padStart(2, '0')}s`;
}

function eventTagClass(eventType) {
  if (eventType === 'heparin_loading' || eventType === 'rewarm') return 'ev-tag-heparin';
  if (String(eventType).endsWith('_on')) return 'ev-tag-on';
  return 'ev-tag-off';
}

function renderEventTimersLive(caseObj, evalMs) {
  const summary = calculateCaseEventDurations(caseObj.events || [], evalMs);
  const count = summary.sortedEvents.length;
  const activeCount = ['bypass', 'crossClamp', 'circArrest', 'acp'].filter(
    (k) => summary[k].isActive
  ).length;
  $('eventsActiveSummary').textContent =
    `${count} event${count === 1 ? '' : 's'}${activeCount > 0 ? ` · ${activeCount} ON` : ''}`;

  $('evHeparinLoadingTime').textContent =
    summary.heparinLoadingMs !== null
      ? formatShortDateTime(summary.heparinLoadingMs)
      : 'Not recorded';

  $('evRewarmTime').textContent =
    summary.rewarmMs !== null
      ? formatShortDateTime(summary.rewarmMs)
      : 'Not recorded';

  const mapping = [
    { key: 'bypass', card: 'timerBypassCard', badge: 'timerBypassBadge', val: 'timerBypassVal', onBtn: 'btnEvBypassOn', offBtn: 'btnEvBypassOff' },
    { key: 'crossClamp', card: 'timerXclampCard', badge: 'timerXclampBadge', val: 'timerXclampVal', onBtn: 'btnEvXclampOn', offBtn: 'btnEvXclampOff' },
    { key: 'circArrest', card: 'timerCircArrestCard', badge: 'timerCircArrestBadge', val: 'timerCircArrestVal', onBtn: 'btnEvCircArrestOn', offBtn: 'btnEvCircArrestOff' },
    { key: 'acp', card: 'timerAcpCard', badge: 'timerAcpBadge', val: 'timerAcpVal', onBtn: 'btnEvAcpOn', offBtn: 'btnEvAcpOff' },
  ];

  for (const m of mapping) {
    const tr = summary[m.key];
    $(m.card).classList.toggle('event-timer-live', tr.isActive);
    $(m.badge).classList.toggle('hidden', !tr.isActive);
    $(m.val).textContent = tr.hasEvents ? formatEventDuration(tr.totalMs) : '--';
    $(m.onBtn).classList.toggle('event-btn-active', tr.isActive);
    $(m.offBtn).classList.toggle('event-btn-suggested', tr.isActive);
  }
}

function renderEventsLog(caseObj) {
  const wrap = $('eventsLogWrap');
  const summary = calculateCaseEventDurations(caseObj.events || [], getEvalTimeMs(caseObj));
  const events = summary.sortedEvents;
  if (events.length === 0) {
    wrap.innerHTML =
      '<p class="muted small" style="margin:0">No key events logged yet. Tap any button above to record a timestamp.</p>';
    return;
  }

  wrap.innerHTML = events
    .map((ev) => {
      const label = EVENT_TYPE_LABELS[ev.eventType] || ev.eventType;
      if (state.editingEventId === ev.id) {
        return `
          <div class="event-log-row">
            <div class="event-edit-row">
              <span class="ev-tag ${eventTagClass(ev.eventType)}">${escapeHtml(label)}</span>
              <input id="editEventTimeInput" type="datetime-local" value="${escapeHtml(formatDateTimeLocal(ev.timestamp))}" />
              <button class="btn btn-primary btn-sm" type="button" data-save-ev="${escapeHtml(ev.id)}">Save</button>
              <button class="btn btn-ghost btn-sm" type="button" data-cancel-ev="1">Cancel</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="event-log-row">
          <div class="event-log-main">
            <span class="ev-tag ${eventTagClass(ev.eventType)}">${escapeHtml(label)}</span>
            <strong class="mono small">${escapeHtml(formatShortDateTime(ev.timestamp))}</strong>
            <span class="small muted">${escapeHtml(formatAuthor(ev.recordedByName, ev.recordedByRole))}</span>
          </div>
          <div class="row-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-edit-ev="${escapeHtml(ev.id)}">Edit</button>
            <button class="btn btn-danger-outline btn-sm" type="button" data-del-ev="${escapeHtml(ev.id)}">Delete</button>
          </div>
        </div>
      `;
    })
    .join('');

  wrap.querySelectorAll('[data-edit-ev]').forEach((btn) => {
    btn.onclick = () => {
      state.editingEventId = btn.getAttribute('data-edit-ev');
      renderEventsLog(caseObj);
      const inp = $('editEventTimeInput');
      if (inp) inp.focus();
    };
  });
  wrap.querySelectorAll('[data-cancel-ev]').forEach((btn) => {
    btn.onclick = () => {
      state.editingEventId = null;
      renderEventsLog(caseObj);
    };
  });
  wrap.querySelectorAll('[data-save-ev]').forEach((btn) => {
    btn.onclick = async () => {
      const evId = btn.getAttribute('data-save-ev');
      const inp = $('editEventTimeInput');
      const iso = inp ? parseDateTimeLocal(inp.value) : null;
      if (!iso) {
        showToast('Enter a valid event date and time.');
        return;
      }
      const nextEvents = (caseObj.events || []).map((ev) =>
        ev.id === evId ? { ...ev, timestamp: iso } : ev
      );
      state.editingEventId = null;
      await patchCurrentCase({ events: nextEvents });
      showToast('Event time updated');
    };
  });
  wrap.querySelectorAll('[data-del-ev]').forEach((btn) => {
    btn.onclick = async () => {
      const evId = btn.getAttribute('data-del-ev');
      const nextEvents = (caseObj.events || []).filter((ev) => ev.id !== evId);
      if (state.editingEventId === evId) state.editingEventId = null;
      await patchCurrentCase({ events: nextEvents });
      showToast('Event removed');
    };
  });
}

function buildDoseActPillsHtml(d) {
  const parts = [];
  const hasPre = Number.isFinite(Number(d.preActSec)) && Number(d.preActSec) > 0;
  const hasPost = Number.isFinite(Number(d.postActSec)) && Number(d.postActSec) > 0;
  if (hasPre) {
    const preLabel = d.doseType === 'initial' ? 'Base' : 'Pre';
    parts.push(`<span class="act-pill act-pill-neutral mono">${preLabel}: ${Math.round(Number(d.preActSec))}s</span>`);
  }
  if (hasPost) {
    const val = Math.round(Number(d.postActSec));
    const cls = val < 400 ? 'act-pill-low' : 'act-pill-ok';
    parts.push(`<span class="act-pill ${cls} mono">3m: ${val}s${val < 400 ? ' &lt;400' : ''}</span>`);
  } else if (d.doseType === 'initial' || d.doseType === 'supplemental') {
    parts.push(`<button type="button" class="act-pill act-pill-pending mono" data-enter-act="${escapeHtml(d.id)}">+ 3m ACT</button>`);
  }
  return parts.join('');
}

function updateDoseFormActFields() {
  const t = $('doseTypeInput').value;
  const preField = $('dosePreActField');
  const postField = $('dosePostActField');
  const preLabel = $('dosePreActLabel');
  const postLabel = $('dosePostActLabel');
  const preInput = $('dosePreActInput');
  if (t === 'initial') {
    preField.classList.remove('hidden');
    postField.classList.remove('hidden');
    postLabel.textContent = '3-Min Post-Loading ACT (s)';
    const existingBase = getCaseBaselineActSec(getCurrentCase());
    if (!state.editingDoseId && existingBase !== null) {
      preInput.value = String(existingBase);
      preInput.readOnly = true;
      preInput.classList.add('input-locked');
      preLabel.textContent = 'Pre-Heparin Baseline ACT (s) · Auto-fetched';
    } else {
      preInput.readOnly = false;
      preInput.classList.remove('input-locked');
      preLabel.textContent = 'Pre-Heparin Baseline ACT (s)';
      preInput.placeholder = 'e.g. 125';
    }
  } else if (t === 'supplemental') {
    preInput.readOnly = false;
    preInput.classList.remove('input-locked');
    preField.classList.remove('hidden');
    postField.classList.remove('hidden');
    preLabel.textContent = 'Pre-Supplemental ACT (s)';
    postLabel.textContent = '3-Min Post-Supp. ACT (s)';
    preInput.placeholder = 'e.g. 340';
  } else if (t === 'bolus') {
    preInput.readOnly = false;
    preInput.classList.remove('input-locked');
    preField.classList.remove('hidden');
    postField.classList.add('hidden');
    preLabel.textContent = 'Pre-Bolus ACT (s)';
    preInput.placeholder = 'e.g. 385';
    $('dosePostActInput').value = '';
  } else {
    preInput.readOnly = false;
    preInput.classList.remove('input-locked');
    preField.classList.add('hidden');
    postField.classList.add('hidden');
    preInput.value = '';
    $('dosePostActInput').value = '';
  }
}

function findPending3MinActDose(caseObj) {
  if (!caseObj) return null;
  const list = [...(caseObj.doses || [])]
    .filter(
      (d) =>
        (d.doseType === 'initial' || d.doseType === 'supplemental') &&
        !(Number.isFinite(Number(d.postActSec)) && Number(d.postActSec) > 0)
    )
    .sort((a, b) => Date.parse(b.administeredAt) - Date.parse(a.administeredAt));
  return list[0] || null;
}

function updateActPromptThresholdUi() {
  const val = Number($('actPromptValueInput').value);
  const valid = Number.isFinite(val) && val > 0;
  const isLow = valid && val < 400;
  $('actLowSupplementalBox').classList.toggle('hidden', !isLow);
  $('actPromptSaveAndSuppBtn').classList.toggle('hidden', !isLow);
  $('actPromptOkBox').classList.toggle('hidden', !(valid && !isLow));
}

function openActPromptModal(caseObj, dose) {
  if (!caseObj || !dose) return;
  state.actPromptDoseId = dose.id;
  $('actPromptModalTitle').textContent = `3-Min ACT Check · ${doseTypeLabel(dose.doseType)}`;
  $('actPromptSummary').textContent = `${formatNum(Math.round(dose.doseIu))} IU given at ${formatShortDateTime(dose.administeredAt)}. Enter the 3-minute post-heparin ACT value (if < 400 s, you can immediately add a supplemental dose).`;
  $('actPromptValueInput').value =
    Number.isFinite(Number(dose.postActSec)) && Number(dose.postActSec) > 0
      ? String(Math.round(Number(dose.postActSec)))
      : '';
  $('actSuppDoseIuInput').value = '5000';
  $('actSuppTimeInput').value = formatDateTimeLocal(Date.now());
  updateActPromptThresholdUi();
  $('actPromptModal').classList.remove('hidden');
  setTimeout(() => $('actPromptValueInput').focus(), 100);
}

function renderActTimerBanner(caseObj) {
  const banner = $('actTimerBanner');
  if (!banner) return;
  const pending = findPending3MinActDose(caseObj);
  if (!pending) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  const givenMs = Date.parse(pending.administeredAt);
  const dueMs = givenMs + 3 * 60000;
  const remainSec = Math.ceil((dueMs - Date.now()) / 1000);
  const isDue = remainSec <= 0;

  banner.classList.remove('hidden');
  banner.classList.toggle('act-timer-due', isDue);
  const countdownText = isDue
    ? '3-minute ACT check DUE NOW'
    : `3-min ACT check in ${Math.floor(remainSec / 60)}:${String(remainSec % 60).padStart(2, '0')}`;

  banner.innerHTML = `
    <span><strong>${escapeHtml(countdownText)}</strong> &middot; ${escapeHtml(doseTypeLabel(pending.doseType))} (${formatNum(Math.round(pending.doseIu))} IU)</span>
    <button id="bannerEnterActBtn" class="btn ${isDue ? 'btn-primary' : 'btn-secondary'} btn-sm" type="button">Enter 3-Min ACT</button>
  `;
  $('bannerEnterActBtn').onclick = () => openActPromptModal(caseObj, pending);

  if (
    isDue &&
    state.uiMode === 'edit' &&
    caseObj.timeMode === 'realtime' &&
    !state.dismissedActPromptDoseIds.has(pending.id) &&
    $('actPromptModal').classList.contains('hidden')
  ) {
    openActPromptModal(caseObj, pending);
  }
}

function renderProtamineSection(caseObj, calc, evalMs) {
  const started = Boolean(caseObj.protamineStartedAt);
  $('protamineStatusBadge').textContent = started ? 'Started' : 'Not started';
  $('protamineStatusBadge').className = started ? 'status-badge status-active' : 'chip';
  $('resetProtamineBtn').classList.toggle('hidden', !started);
  $('protamineSnapshotPanel').classList.toggle('hidden', !started);
  $('startProtamineBtn').textContent = started ? 'Update Start Snapshot' : 'Start Protamine';

  $('protamineReadyHint').textContent = `Live @ ${formatClock(evalMs)}: ${formatNum(Math.round(calc.residualHeparinIu))} IU → ${formatNum(calc.protamineMg, 1)} mg protamine (1:1)`;

  if (started) {
    $('protSnapshotTime').textContent = formatShortDateTime(caseObj.protamineStartedAt);
    $('protSnapshotBy').textContent = formatAuthor(
      caseObj.protamineStartedByName,
      caseObj.protamineStartedByRole
    );
    $('protSnapshotHeparin').textContent = `${formatNum(Math.round(Number(caseObj.protamineSnapshotHeparinIu) || 0))} IU`;
    $('protSnapshotDose').textContent = `${formatNum(Number(caseObj.protamineSnapshotMg) || 0, 1)} mg`;
    $('protSnapshotRounded').textContent = `Rounded up 10 mg: ${formatNum(Number(caseObj.protamineSnapshotRounded10Mg) || 0)} mg`;
  }

  const baseAct = getCaseBaselineActSec(caseObj);
  const postAct =
    caseObj.postProtamineActSec !== null &&
    caseObj.postProtamineActSec !== undefined &&
    Number.isFinite(Number(caseObj.postProtamineActSec)) &&
    Number(caseObj.postProtamineActSec) > 0
      ? Math.round(Number(caseObj.postProtamineActSec))
      : null;

  const hasBase = baseAct !== null;
  $('baselineActField').classList.toggle('hidden', hasBase);
  $('baselineActAutoWrap').classList.toggle('hidden', !hasBase);
  $('protamineActForm').classList.toggle('protamine-act-form-post-only', hasBase);
  $('baselineActAutoVal').textContent = hasBase ? `${baseAct} s` : '-- s';
  $('savePostProtamineActBtn').textContent = hasBase ? 'Save Post-Protamine ACT' : 'Save ACT Values';
  if (!hasBase && document.activeElement !== $('baselineActInput')) {
    $('baselineActInput').value = '';
  }
  if (document.activeElement !== $('postProtamineActInput')) {
    $('postProtamineActInput').value = postAct !== null ? String(postAct) : '';
  }

  $('compareBaselineAct').textContent = baseAct !== null ? `${baseAct} s` : '--';
  $('comparePostProtAct').textContent = postAct !== null ? `${postAct} s` : '--';
  $('comparePostProtActTime').textContent = caseObj.postProtamineActAt
    ? formatShortDateTime(caseObj.postProtamineActAt)
    : postAct !== null
      ? 'Recorded'
      : 'Not recorded';

  const deltaCard = $('compareDeltaCard');
  deltaCard.classList.remove('act-status-ok', 'act-status-warn');
  if (baseAct !== null && postAct !== null) {
    const diff = postAct - baseAct;
    const pct = baseAct > 0 ? (diff / baseAct) * 100 : 0;
    $('compareActDelta').textContent = `${diff >= 0 ? '+' : ''}${diff} s (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
    if (Math.abs(pct) <= 10 || Math.abs(diff) <= 15) {
      deltaCard.classList.add('act-status-ok');
      $('compareActStatus').textContent = 'Returned close to baseline ACT';
    } else if (diff > 15) {
      deltaCard.classList.add('act-status-warn');
      $('compareActStatus').textContent = 'Above baseline — check residual heparin / consider ACT recheck';
    } else {
      deltaCard.classList.add('act-status-ok');
      $('compareActStatus').textContent = 'Below pre-heparin baseline ACT';
    }
  } else {
    $('compareActDelta').textContent = '--';
    $('compareActStatus').textContent = 'Enter both ACT values to compare';
  }
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}

function summaryFilenameBase(caseObj) {
  const d = new Date(caseObj.caseStartTime || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = Number.isNaN(d.getTime())
    ? 'case'
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `PRODOSE_Pump_${String(caseObj.pumpNumber).replace(/[^a-zA-Z0-9_-]/g, '_')}_${stamp}`;
}

function renderSummaryModal(caseObj) {
  const evalMs = getEvalTimeMs(caseObj);
  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: evalMs,
  });
  const durations = calculateCaseEventDurations(caseObj.events || [], evalMs);
  const baseAct = getCaseBaselineActSec(caseObj);
  const postAct =
    caseObj.postProtamineActSec !== null &&
    caseObj.postProtamineActSec !== undefined &&
    Number.isFinite(Number(caseObj.postProtamineActSec)) &&
    Number(caseObj.postProtamineActSec) > 0
      ? Math.round(Number(caseObj.postProtamineActSec))
      : null;
  const actDiff = baseAct !== null && postAct !== null ? postAct - baseAct : null;
  const protStarted = Boolean(caseObj.protamineStartedAt);

  $('summaryModalTitle').textContent = `Case Summary · Pump #${caseObj.pumpNumber}`;
  $('summaryModalSub').textContent = `${getRemark(caseObj)} · ${(caseObj.doses || []).length} dose(s), ${durations.sortedEvents.length} event(s)`;

  const doseRows = (caseObj.doses || [])
    .map(
      (d) => `
        <tr>
          <td class="mono">${escapeHtml(formatShortDateTime(d.administeredAt))}</td>
          <td>${escapeHtml(doseTypeLabel(d.doseType))}</td>
          <td class="num-col mono">${formatNum(Math.round(d.doseIu))} IU</td>
          <td class="mono">${d.preActSec ? `${Math.round(d.preActSec)}s` : '—'}</td>
          <td class="mono">${d.postActSec ? `${Math.round(d.postActSec)}s` : '—'}</td>
          <td>${escapeHtml(formatAuthor(d.recordedByName, d.recordedByRole))}</td>
        </tr>
      `
    )
    .join('');

  const eventRows = durations.sortedEvents
    .map(
      (ev) => `
        <tr>
          <td class="mono">${escapeHtml(formatShortDateTime(ev.timestamp))}</td>
          <td>${escapeHtml(EVENT_TYPE_LABELS[ev.eventType] || ev.eventType)}</td>
          <td>${escapeHtml(formatAuthor(ev.recordedByName, ev.recordedByRole))}</td>
        </tr>
      `
    )
    .join('');

  $('summaryPreviewWrap').innerHTML = `
    <div class="summary-section">
      <h3>Patient &amp; PRODOSE Parameters</h3>
      <div class="summary-kv-grid">
        <div><span class="summary-kv-label">Sex / Height / TBW</span><strong class="mono">${caseObj.sex === 'female' ? 'Female' : 'Male'} · ${formatNum(caseObj.heightCm, 1)} cm · ${formatNum(caseObj.tbwKg, 1)} kg</strong></div>
        <div><span class="summary-kv-label">Devine IBW / W<sub>eff</sub></span><strong class="mono">${formatNum(calc.ibwKg, 1)} / ${formatNum(calc.effectiveWeightKg, 1)} kg</strong></div>
        <div><span class="summary-kv-label">BSA (Du Bois)</span><strong class="mono">${Number.isFinite(calc.bsaM2) ? `${formatNum(calc.bsaM2, 2)} m²` : '—'}</strong></div>
        <div><span class="summary-kv-label">Residual Heparin</span><strong class="mono text-teal">${formatNum(Math.round(calc.residualHeparinIu))} IU</strong></div>
        <div><span class="summary-kv-label">Protamine (1:1)</span><strong class="mono text-cobalt">${formatNum(calc.protamineMg, 1)} mg (${formatNum(calc.protamineRounded10Mg)} mg)</strong></div>
        <div><span class="summary-kv-label">Total / Initial Heparin</span><strong class="mono">${formatNum(Math.round(calc.totalHeparinIu))} / ${formatNum(Math.round(calc.initialHeparinIu))} IU</strong></div>
      </div>
    </div>

    <div class="summary-section">
      <h3>Protamine Reversal &amp; ACT Comparison</h3>
      <div class="summary-kv-grid">
        <div><span class="summary-kv-label">Protamine Started</span><strong class="mono">${protStarted ? escapeHtml(formatShortDateTime(caseObj.protamineStartedAt)) : 'Not started'}</strong></div>
        <div><span class="summary-kv-label">Snapshot Heparin / Protamine</span><strong class="mono">${protStarted ? `${formatNum(Math.round(Number(caseObj.protamineSnapshotHeparinIu) || 0))} IU / ${formatNum(Number(caseObj.protamineSnapshotMg) || 0, 1)} mg` : '—'}</strong></div>
        <div><span class="summary-kv-label">Pre-Heparin Baseline ACT</span><strong class="mono">${baseAct !== null ? `${baseAct} s` : '—'}</strong></div>
        <div><span class="summary-kv-label">Post-Protamine ACT</span><strong class="mono">${postAct !== null ? `${postAct} s` : '—'}</strong></div>
        <div><span class="summary-kv-label">Difference (Post − Base)</span><strong class="mono">${actDiff !== null ? `${actDiff >= 0 ? '+' : ''}${actDiff} s` : '—'}</strong></div>
      </div>
    </div>

    <div class="summary-section">
      <h3>Heparin Administration &amp; ACT Log</h3>
      ${doseRows ? `<div class="summary-table-wrap"><table class="summary-table"><thead><tr><th>Time</th><th>Type</th><th class="num-col">Dose</th><th>Pre ACT</th><th>3m ACT</th><th>Clinician</th></tr></thead><tbody>${doseRows}</tbody></table></div>` : '<p class="muted small" style="margin:0">No doses logged.</p>'}
    </div>

    <div class="summary-section">
      <h3>CPB Operative Timings &amp; Events</h3>
      <div class="summary-kv-grid" style="margin-bottom:8px">
        <div><span class="summary-kv-label">Bypass Time</span><strong class="mono">${durations.bypass.hasEvents ? formatEventDuration(durations.bypass.totalMs) : '—'}</strong></div>
        <div><span class="summary-kv-label">Cross-Clamp Time</span><strong class="mono">${durations.crossClamp.hasEvents ? formatEventDuration(durations.crossClamp.totalMs) : '—'}</strong></div>
        <div><span class="summary-kv-label">Circ. Arrest</span><strong class="mono">${durations.circArrest.hasEvents ? formatEventDuration(durations.circArrest.totalMs) : '—'}</strong></div>
        <div><span class="summary-kv-label">ACP Time</span><strong class="mono">${durations.acp.hasEvents ? formatEventDuration(durations.acp.totalMs) : '—'}</strong></div>
      </div>
      ${eventRows ? `<div class="summary-table-wrap"><table class="summary-table"><thead><tr><th>Time</th><th>Event</th><th>Clinician</th></tr></thead><tbody>${eventRows}</tbody></table></div>` : '<p class="muted small" style="margin:0">No CPB key events logged.</p>'}
    </div>
  `;
}

function renderAlertsModal(caseObj) {
  const { items, unreadCount } = buildCaseAlertItems(caseObj);
  $('alertsModalTitle').textContent = `Case Alerts · Pump #${caseObj.pumpNumber}`;
  if (items.length === 0) {
    $('alertsModalSub').textContent = 'No events recorded in this case yet.';
  } else if (unreadCount > 0) {
    $('alertsModalSub').textContent = `${unreadCount} new · ${items.length} total event${items.length === 1 ? '' : 's'}`;
  } else {
    $('alertsModalSub').textContent = `All ${items.length} event${items.length === 1 ? '' : 's'} acknowledged`;
  }
  $('ackAllAlertsBtn').disabled = unreadCount === 0;

  const wrap = $('alertsListWrap');
  if (items.length === 0) {
    wrap.innerHTML =
      '<div class="empty-state"><p style="margin:0">No doses or CPB key events have been logged for this case yet.</p></div>';
    return;
  }

  wrap.innerHTML = items
    .map(
      (it) => `
        <div class="alert-item ${it.isNew ? 'alert-item-new' : ''}">
          <div class="alert-item-head">
            <div class="alert-item-badges">
              ${it.isNew ? '<span class="alert-new-pill">NEW</span>' : '<span class="alert-seen-pill">Acknowledged</span>'}
              <span class="ev-tag ${it.kind === 'dose' ? 'alert-cat-dose' : it.kind === 'protamine' ? 'alert-cat-protamine' : 'alert-cat-event'}">${escapeHtml(it.badgeLabel)}</span>
            </div>
            <span class="mono small muted">${escapeHtml(formatShortDateTime(it.timestampIso))}</span>
          </div>
          <div class="alert-item-msg">${escapeHtml(it.message)}</div>
          ${it.note ? `<div class="alert-item-meta">Note: ${escapeHtml(it.note)}</div>` : ''}
        </div>
      `
    )
    .join('');
}

function renderCaseAlertsBadge(caseObj) {
  const { unreadCount } = buildCaseAlertItems(caseObj);
  $('caseAlertBtn').classList.toggle('has-unread-alerts', unreadCount > 0);
  const badge = $('caseAlertCountBadge');
  badge.textContent = String(unreadCount);
  badge.classList.toggle('hidden', unreadCount === 0);
  if (!$('alertsModal').classList.contains('hidden')) {
    renderAlertsModal(caseObj);
  }
}

function renderCaseDetailLive(caseObj) {
  const evalMs = getEvalTimeMs(caseObj);
  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: evalMs,
  });

  const protStartMs = caseObj.protamineStartedAt ? Date.parse(caseObj.protamineStartedAt) : NaN;
  const isProtFrozen = Number.isFinite(protStartMs);
  let displayHeparinIu = calc.residualHeparinIu;
  let displayProtamineMg = calc.protamineMg;
  let displayRounded10Mg = calc.protamineRounded10Mg;
  if (isProtFrozen) {
    const hasSnap =
      Number.isFinite(Number(caseObj.protamineSnapshotHeparinIu)) &&
      Number.isFinite(Number(caseObj.protamineSnapshotMg));
    if (hasSnap) {
      displayHeparinIu = Number(caseObj.protamineSnapshotHeparinIu);
      displayProtamineMg = Number(caseObj.protamineSnapshotMg);
      displayRounded10Mg = Number.isFinite(Number(caseObj.protamineSnapshotRounded10Mg))
        ? Number(caseObj.protamineSnapshotRounded10Mg)
        : Math.ceil(displayProtamineMg / 10) * 10;
    } else {
      const frozenCalc = calculateProdose({
        sex: caseObj.sex,
        heightCm: caseObj.heightCm,
        tbwKg: caseObj.tbwKg,
        doses: caseObj.doses || [],
        evalTimeMs: protStartMs,
      });
      displayHeparinIu = frozenCalc.residualHeparinIu;
      displayProtamineMg = frozenCalc.protamineMg;
      displayRounded10Mg = frozenCalc.protamineRounded10Mg;
    }
  }

  $('heroHeparinCard').classList.toggle('hero-frozen', isProtFrozen);
  $('heroProtamineCard').classList.toggle('hero-frozen', isProtFrozen);
  $('mobileStickyBar').classList.toggle('sticky-frozen', isProtFrozen);

  $('liveClockDisplay').textContent = formatClock(Date.now());
  $('caseElapsedMeta').textContent = formatElapsed(caseObj.caseStartTime, evalMs);
  $('caseStartMeta').textContent = formatShortDateTime(caseObj.caseStartTime);

  const protTimeStr = isProtFrozen ? formatClock(protStartMs) : '';
  $('heroHeparinVal').textContent = formatNum(Math.round(displayHeparinIu));
  $('heroHeparinSub').textContent = isProtFrozen
    ? `Frozen · Protamine started at ${protTimeStr}`
    : calc.steps.length > 0
      ? `At ${formatClock(evalMs)} (${caseObj.timeMode === 'manual' ? 'Manual CPB End' : 'Live Clock'})`
      : 'Add a heparin dose to begin calculating';

  $('heroProtamineVal').textContent = formatNum(displayProtamineMg, 1);
  $('heroProtamineSubPrefix').textContent = isProtFrozen
    ? `Frozen · Protamine started at ${protTimeStr}`
    : '1 mg per 100 IU remaining';
  $('heroProtamineRounded').textContent = `${formatNum(displayRounded10Mg)} mg`;
  $('mobileHeroHeparin').textContent = `${formatNum(Math.round(displayHeparinIu))} IU`;
  $('mobileHeroProtamine').textContent = `${formatNum(displayProtamineMg, 1)} mg`;
  $('mobileHeroRounded').textContent = isProtFrozen
    ? `@ ${protTimeStr}`
    : `(${formatNum(displayRounded10Mg)})`;

  const baseAct = getCaseBaselineActSec(caseObj);
  $('viewPreActVal').textContent = baseAct !== null ? `${baseAct} s` : 'Not recorded';
  $('viewPreActVal').classList.toggle('muted', baseAct === null);

  const viewStartBtn = $('viewStartProtamineBtn');
  viewStartBtn.disabled = isProtFrozen;
  viewStartBtn.classList.toggle('btn-protamine-frozen', isProtFrozen);
  viewStartBtn.classList.toggle('btn-cobalt', !isProtFrozen);
  viewStartBtn.textContent = isProtFrozen
    ? `Protamine Started · ${protTimeStr}`
    : 'Start Protamine';
  $('viewResetProtamineBtn').classList.toggle('hidden', !isProtFrozen);
  $('viewProtamineNote').textContent = isProtFrozen
    ? `Frozen at ${formatShortDateTime(caseObj.protamineStartedAt)} by ${formatAuthor(caseObj.protamineStartedByName, caseObj.protamineStartedByRole)}`
    : 'Tap when protamine starts to freeze values & sync across devices';

  $('statInitialIu').textContent = `${formatNum(Math.round(calc.initialHeparinIu))} IU`;
  $('statTotalIu').textContent = `${formatNum(Math.round(calc.totalHeparinIu))} IU`;
  $('statHalfLife').textContent = `${formatNum(calc.currentHalfLifeMin, 1)} min`;
  $('statRatioInit').textContent = `${formatNum(calc.protamineToInitialRatio, 2)} : 1`;

  $('heightInchesHint').textContent = `${formatNum(caseObj.heightCm / 2.54, 1)} in`;
  $('suggestedDoseHint').textContent = `300 IU/kg ≈ ${formatNum(calc.suggestedInitialDoseIu)} IU`;
  $('derivedIbw').textContent = `${formatNum(calc.ibwKg, 1)} kg`;
  $('derivedWeff').textContent = `${formatNum(calc.effectiveWeightKg, 1)} kg`;
  $('derivedBsa').textContent = Number.isFinite(calc.bsaM2)
    ? `${formatNum(calc.bsaM2, 2)} m²`
    : '-- m²';
  $('weightCapBadge').classList.toggle('hidden', !calc.usedTbwCap);
  $('obesityWarning').classList.toggle('hidden', !calc.obesityCaution);

  const futureBanner = $('futureDoseBanner');
  if (calc.futureDoses.length > 0) {
    futureBanner.classList.remove('hidden');
    futureBanner.textContent = `${calc.futureDoses.length} logged heparin dose(s) are timestamped after the current evaluation time and are excluded from this calculation.`;
  } else {
    futureBanner.classList.add('hidden');
    futureBanner.textContent = '';
  }

  renderDecayChart(caseObj, isProtFrozen ? protStartMs : evalMs, isProtFrozen);
  renderDoseTables(caseObj, calc);
  renderActTimerBanner(caseObj);
  renderProtamineSection(caseObj, calc, evalMs);
  renderEventTimersLive(caseObj, evalMs);
}

function renderCaseView() {
  const c = getCurrentCase();
  if (!c) {
    navigateToLobby();
    return;
  }

  $('loginView').classList.add('hidden');
  $('lobbyView').classList.add('hidden');
  $('caseView').classList.remove('hidden');
  $('mobileStickyBar').classList.remove('hidden');

  const isView = state.uiMode === 'view';
  $('caseUiModeBadge').textContent = isView ? 'Viewing Mode' : 'Edit Mode';
  $('caseUiModeBadge').className = `chip ui-mode-badge ${isView ? 'ui-mode-view' : 'ui-mode-edit'}`;

  $('casePumpTitle').textContent = `Pump #${c.pumpNumber}`;
  $('caseRemarkBadge').textContent = getRemark(c);
  $('caseStatusBadge').textContent = c.status === 'active' ? 'Active' : 'Completed';
  $('caseStatusBadge').className = `status-badge ${c.status === 'active' ? 'status-active' : 'status-completed'}`;
  $('caseModeBadge').textContent = c.timeMode === 'manual' ? 'Artificial Time' : 'Real-Time';
  $('caseCreatorMeta').textContent = formatAuthor(c.createdByName, c.createdByRole);
  $('toggleStatusBtn').textContent = c.status === 'active' ? 'End Case' : 'Reopen Case';

  $('modeRealtimeBtn').classList.toggle('active', c.timeMode === 'realtime');
  $('modeManualBtn').classList.toggle('active', c.timeMode === 'manual');
  $('realtimeStrip').classList.toggle('hidden', c.timeMode !== 'realtime');
  $('manualStrip').classList.toggle('hidden', c.timeMode !== 'manual');

  syncFormInputsFromCase();
  updateDoseFormActFields();
  renderCaseDetailLive(c);
  renderEventsLog(c);
  renderCaseAlertsBadge(c);
}

function render() {
  renderHeaderControls();
  if (!state.user) {
    renderLoginView();
    return;
  }
  if (state.currentCaseId) {
    renderCaseView();
  } else {
    renderLobby();
  }
}

// --- Mutation Handlers (auto upload & retrieve fresh dataset) ---
function applyMutationResponse(data) {
  if (Array.isArray(data.cases)) {
    state.cases = data.cases;
  }
  if (data.syncedAt) {
    state.syncConfig.lastSyncedAt = data.syncedAt;
  }
  state.lastSyncError = '';
  updateSyncBadge();
}

async function handleCreateCase({ pumpNumber, caseStartTime, timeMode }) {
  if (!state.user) return;
  try {
    const res = await apiFetch('/api/cases', {
      method: 'POST',
      body: JSON.stringify({
        pumpNumber,
        caseStartTime,
        timeMode,
        sex: 'male',
        heightCm: 170,
        tbwKg: 75,
        createdByName: state.user.name,
        createdByRole: state.user.role,
      }),
    });
    applyMutationResponse(res);
    const created = res.case;
    state.pendingPumpNumber = null;
    $('pumpInput').value = '';
    state.altPumpPrefix = '';
    state.selectedPumpPrefix = getFiscalYearPrefix();
    renderPumpPrefixOptions(state.selectedPumpPrefix);
    showToast(`Started ${getRemark(created)}`);
    navigateToCase(created.id);
  } catch (err) {
    state.lastSyncError = err.message;
    updateSyncBadge();
    showToast(err.message);
  }
}

async function handleLoadSampleCase() {
  if (!state.user) return;
  const startMs = Date.now() - 105 * 60000;
  try {
    const res = await apiFetch('/api/cases', {
      method: 'POST',
      body: JSON.stringify({
        pumpNumber: `${getFiscalYearPrefix(startMs)}-42`,
        caseStartTime: new Date(startMs).toISOString(),
        timeMode: 'manual',
        manualEndTime: new Date(startMs + 105 * 60000).toISOString(),
        sex: 'male',
        heightCm: 175,
        tbwKg: 85,
        baselineActSec: 122,
        createdByName: state.user.name,
        createdByRole: state.user.role,
        doses: [
          {
            doseType: 'initial',
            doseIu: 26000,
            administeredAt: new Date(startMs).toISOString(),
            note: 'Pre-CPB loading dose',
            preActSec: 122,
            postActSec: 465,
            postActAt: new Date(startMs + 3 * 60000).toISOString(),
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          },
          {
            doseType: 'prime',
            doseIu: 5000,
            administeredAt: new Date(startMs + 15 * 60000).toISOString(),
            note: 'CPB pump prime',
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          },
          {
            doseType: 'bolus',
            doseIu: 5000,
            administeredAt: new Date(startMs + 60 * 60000).toISOString(),
            note: 'Top-up bolus',
            preActSec: 385,
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          },
        ],
      }),
    });
    applyMutationResponse(res);
    showToast(`Loaded PRODOSE worked example (Pump #${res.case.pumpNumber})`);
    navigateToCase(res.case.id);
  } catch (err) {
    state.lastSyncError = err.message;
    updateSyncBadge();
    showToast(err.message);
  }
}

async function patchCurrentCase(updates) {
  const c = getCurrentCase();
  if (!c) return false;
  try {
    const res = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
    applyMutationResponse(res);
    render();
    return true;
  } catch (err) {
    state.lastSyncError = err.message;
    updateSyncBadge();
    showToast(err.message);
    return false;
  }
}

function scheduleParamSave() {
  clearTimeout(paramSaveTimer);
  paramSaveTimer = setTimeout(() => {
    const heightCm = Number($('heightInput').value);
    const tbwKg = Number($('weightInput').value);
    const sex = $('sexSelect').value;
    if (
      Number.isFinite(heightCm) &&
      heightCm >= 50 &&
      heightCm <= 250 &&
      Number.isFinite(tbwKg) &&
      tbwKg >= 10 &&
      tbwKg <= 250
    ) {
      patchCurrentCase({ sex, heightCm, tbwKg });
    }
  }, 400);
}

async function handleQuickDose(doseType, doseIu, note = '') {
  const c = getCurrentCase();
  if (!c || !state.user) return;
  if (!Number.isFinite(doseIu) || doseIu <= 0) {
    showToast('Enter a valid patient weight first.');
    return;
  }
  const parsedManualDose =
    c.timeMode === 'manual' && $('doseTimeInput').value
      ? parseDoseDateAndTime(state.doseDateChoice, $('doseTimeInput').value)
      : null;
  const timeIso =
    c.timeMode === 'manual' && $('doseTimeInput').value
      ? (parsedManualDose ? parsedManualDose.iso : c.caseStartTime)
      : new Date().toISOString();
  try {
    const res = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}/doses`, {
      method: 'POST',
      body: JSON.stringify({
        doseType,
        doseIu,
        administeredAt: timeIso,
        note,
        recordedByName: state.user.name,
        recordedByRole: state.user.role,
      }),
    });
    applyMutationResponse(res);
    render();
    showToast(
      `Added ${formatNum(doseIu)} IU ${doseTypeLabel(doseType)}${
        res.source === 'google_sheets' ? ' & synced' : ''
      }`
    );
    if ((doseType === 'initial' || doseType === 'supplemental') && res.dose && c.timeMode === 'manual') {
      openActPromptModal(res.case || getCurrentCase(), res.dose);
    }
  } catch (err) {
    state.lastSyncError = err.message;
    updateSyncBadge();
    showToast(err.message);
  }
}

function startEditDose(doseId) {
  const c = getCurrentCase();
  if (!c) return;
  const dose = (c.doses || []).find((d) => d.id === doseId);
  if (!dose) return;
  state.editingDoseId = doseId;
  $('doseTypeInput').value = dose.doseType;
  updateDoseFormActFields();
  $('doseIuInput').value = String(dose.doseIu);
  setDoseTimeFieldsFromTimestamp(dose.administeredAt);
  $('dosePreActInput').value = dose.preActSec ? String(Math.round(Number(dose.preActSec))) : '';
  $('dosePostActInput').value = dose.postActSec ? String(Math.round(Number(dose.postActSec))) : '';
  $('doseNoteInput').value = dose.note || '';
  $('doseSubmitBtn').textContent = 'Update Dose';
  $('doseCancelEditBtn').classList.remove('hidden');
  $('doseIuInput').focus();
}

function resetDoseForm() {
  const c = getCurrentCase();
  state.editingDoseId = null;
  $('doseTypeInput').value = 'bolus';
  updateDoseFormActFields();
  $('doseIuInput').value = '';
  $('dosePreActInput').value = '';
  $('dosePostActInput').value = '';
  $('doseNoteInput').value = '';
  setDoseTimeFieldsFromTimestamp(
    c && c.timeMode === 'manual' ? c.caseStartTime : Date.now()
  );
  $('doseSubmitBtn').textContent = 'Add Dose';
  $('doseCancelEditBtn').classList.add('hidden');
}

async function handleDeleteDose(doseId) {
  const c = getCurrentCase();
  if (!c) return;
  try {
    const res = await apiFetch(
      `/api/cases/${encodeURIComponent(c.id)}/doses/${encodeURIComponent(doseId)}`,
      { method: 'DELETE' }
    );
    applyMutationResponse(res);
    if (state.editingDoseId === doseId) resetDoseForm();
    render();
    showToast('Dose removed');
  } catch (err) {
    state.lastSyncError = err.message;
    updateSyncBadge();
    showToast(err.message);
  }
}

// --- Sheet Sync Modal ---
function loadCustomSyncUrls() {
  try {
    const raw = localStorage.getItem(CUSTOM_URLS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((u) => typeof u === 'string' && u.trim() && u !== DEFAULT_SCRIPT_URL)
      : [];
  } catch {
    return [];
  }
}

function saveCustomSyncUrls(urls) {
  try {
    localStorage.setItem(CUSTOM_URLS_KEY, JSON.stringify([...new Set(urls)]));
  } catch {
    // ignore storage errors
  }
}

function renderSyncUrlOptions(selectedUrl) {
  const sel = $('syncUrlSelect');
  const customs = loadCustomSyncUrls();
  const target = selectedUrl || DEFAULT_SCRIPT_URL;
  if (target && target !== DEFAULT_SCRIPT_URL && !customs.includes(target)) {
    customs.push(target);
    saveCustomSyncUrls(customs);
  }
  const opts = [
    `<option value="${escapeHtml(DEFAULT_SCRIPT_URL)}">Default PWH Google Sheet</option>`,
    ...customs.map(
      (u, idx) => `<option value="${escapeHtml(u)}">Custom URL #${idx + 1} (${escapeHtml(u.slice(0, 38))}…)</option>`
    ),
    '<option value="__add_new__">+ Add New URL…</option>',
  ];
  sel.innerHTML = opts.join('');
  sel.value = target;
  state.lastSelectedSyncUrl = sel.value;
  $('syncSelectedUrlPreview').textContent = sel.value;
}

function updatePasscodeUi() {
  const mode = $('syncPasscodeSelect').value;
  const input = $('syncPasscodeInput');
  input.classList.toggle('hidden', mode !== '__custom__');
  if (mode === '__default__') {
    $('passcodeHint').textContent = 'Uses the preset department team passcode.';
  } else if (mode === '__custom__') {
    $('passcodeHint').textContent = 'Enter a custom team passcode configured in your Apps Script.';
  } else {
    $('passcodeHint').textContent = 'Connect without a passcode (only if TEAM_PASSCODE is blank).';
  }
}

function openSyncModal() {
  renderSyncUrlOptions(state.syncConfig.scriptUrl || DEFAULT_SCRIPT_URL);
  $('syncPasscodeSelect').value =
    state.syncConfig.enabled && !state.syncConfig.hasPasscode ? '__none__' : '__default__';
  $('syncPasscodeInput').value = '';
  updatePasscodeUi();
  $('syncIntervalSelect').value = String(state.syncConfig.autoSyncSec ?? 10);
  $('syncDisconnectBtn').classList.toggle('hidden', !state.syncConfig.enabled);
  $('syncModalError').classList.add('hidden');
  $('syncModal').classList.remove('hidden');
}

function closeSyncModal() {
  $('syncModal').classList.add('hidden');
}

// --- Bind Events ---
function bindEvents() {
  // Mandatory Login
  document.querySelectorAll('.role-card').forEach((card) => {
    card.onclick = () => {
      state.selectedLoginRole = card.getAttribute('data-role');
      $('loginError').classList.add('hidden');
      renderLoginView();
    };
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const role = state.selectedLoginRole;
    const name = $('loginNameInput').value.trim();
    const password = $('loginPasswordInput').value;
    if (!VALID_ROLES.includes(role)) {
      $('loginError').textContent = 'Please select whether you are an Anaesthetist or Perfusionist.';
      $('loginError').classList.remove('hidden');
      return;
    }
    if (!name) {
      $('loginError').textContent = 'Please enter your name or initials.';
      $('loginError').classList.remove('hidden');
      return;
    }
    if (password !== APP_ACCESS_PASSWORD) {
      $('loginError').textContent = 'Incorrect app password. Please try again.';
      $('loginError').classList.remove('hidden');
      $('loginPasswordInput').focus();
      $('loginPasswordInput').select();
      return;
    }
    $('loginPasswordInput').value = '';
    saveUser({ name, role, accessToken: EXPECTED_ACCESS_TOKEN });
    setUiMode(role === 'Anaesthetist' ? 'view' : 'edit', { persist: true, rerender: false });
    render();
    await reloadData({ silent: true, useRefreshQuery: true });
    showToast(`Signed in as ${name} (${role})`);
  });

  $('switchUserBtn').onclick = () => {
    state.selectedLoginRole = state.user?.role || '';
    $('loginNameInput').value = state.user?.name || '';
    $('loginPasswordInput').value = '';
    saveUser(null);
    render();
  };

  $('uiModeViewBtn').onclick = () => {
    setUiMode('view');
    showToast('Switched to Viewing Mode');
  };
  $('uiModeEditBtn').onclick = () => {
    setUiMode('edit');
    showToast('Switched to Edit Mode');
  };

  $('brandLink').onclick = () => {
    if (state.user) navigateToLobby();
  };
  $('backBtn').onclick = navigateToLobby;
  $('reloadBtn').onclick = () => reloadData({ silent: false });
  $('sheetSyncBtn').onclick = openSyncModal;
  $('mobileQuickReloadBtn').onclick = () => reloadData({ silent: false });
  $('mobileJumpDoseBtn').onclick = () => {
    const card = $('doseSectionCard');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => $('doseIuInput').focus(), 250);
  };
  $('doseTimeNowBtn').onclick = () => {
    setDoseTimeFieldsFromTimestamp(Date.now());
  };
  $('doseDateBtn').onclick = openDoseDateModal;
  $('doseDateCloseBtn').onclick = closeDoseDateModal;
  $('doseDateModal').addEventListener('click', (e) => {
    if (e.target === $('doseDateModal')) closeDoseDateModal();
  });
  $('doseDateTodayBtn').onclick = () => {
    state.doseDateChoice = 'today';
    renderDoseDateButton();
    closeDoseDateModal();
  };
  $('doseDateYesterdayBtn').onclick = () => {
    state.doseDateChoice = 'yesterday';
    renderDoseDateButton();
    closeDoseDateModal();
  };
  $('doseTimeInput').addEventListener('blur', () => {
    const parsed = parseDoseDateAndTime(state.doseDateChoice, $('doseTimeInput').value);
    if (parsed) {
      $('doseTimeInput').value = parsed.normalizedTime;
    }
  });
  $('eventTimeClearBtn').onclick = () => {
    $('eventCustomTimeInput').value = '';
    showToast('Event buttons will stamp current time');
  };
  document.querySelectorAll('[data-event-type]').forEach((btn) => {
    btn.onclick = async () => {
      if (btn.disabled) return;
      const c = getCurrentCase();
      if (!c || !state.user) return;
      const eventType = btn.getAttribute('data-event-type');
      if (!VALID_EVENT_TYPES.includes(eventType)) return;
      const customRaw = $('eventCustomTimeInput').value;
      const timestamp = customRaw ? parseDateTimeLocal(customRaw) : new Date().toISOString();
      if (!timestamp) {
        showToast('Enter a valid custom event date/time.');
        return;
      }
      btn.disabled = true;
      try {
        const id =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const nextEvents = [
          ...(c.events || []),
          {
            id,
            eventType,
            timestamp,
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          },
        ];
        $('eventCustomTimeInput').value = '';
        const ok = await patchCurrentCase({ events: nextEvents });
        if (!ok) return;
        if (eventType === 'bypass_on') {
          try {
            const doseRes = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}/doses`, {
              method: 'POST',
              body: JSON.stringify({
                doseType: 'prime',
                doseIu: BYPASS_ON_AUTO_PRIME_IU,
                administeredAt: timestamp,
                note: 'Auto pump prime (Bypass ON)',
                recordedByName: state.user.name,
                recordedByRole: state.user.role,
              }),
            });
            applyMutationResponse(doseRes);
            render();
            showToast(`Recorded Bypass ON & added ${formatNum(BYPASS_ON_AUTO_PRIME_IU)} IU Pump Prime`);
          } catch (err) {
            state.lastSyncError = err.message;
            updateSyncBadge();
            showToast(`Recorded Bypass ON, but failed to add 5,000 IU Pump Prime: ${err.message}`);
          }
        } else {
          showToast(`Recorded ${EVENT_TYPE_LABELS[eventType] || eventType}`);
        }
      } finally {
        btn.disabled = false;
      }
    };
  });

  // Pump Year Prefix Dropdown & Enter Alternative Modal
  const closeAltPrefixModal = (restore = true) => {
    $('altPrefixModal').classList.add('hidden');
    $('altPrefixError').classList.add('hidden');
    if (restore) {
      renderPumpPrefixOptions(state.selectedPumpPrefix || getFiscalYearPrefix());
    }
  };
  $('pumpPrefixSelect').addEventListener('change', () => {
    const val = $('pumpPrefixSelect').value;
    if (val === '__enter_alt__') {
      $('altPrefixInput').value = '';
      $('altPrefixError').classList.add('hidden');
      $('altPrefixModal').classList.remove('hidden');
      setTimeout(() => $('altPrefixInput').focus(), 80);
    } else {
      state.selectedPumpPrefix = val;
    }
  });
  $('altPrefixCloseBtn').onclick = () => closeAltPrefixModal(true);
  $('altPrefixCancelBtn').onclick = () => closeAltPrefixModal(true);
  $('altPrefixModal').addEventListener('click', (e) => {
    if (e.target === $('altPrefixModal')) closeAltPrefixModal(true);
  });
  $('altPrefixForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = $('altPrefixInput').value.trim();
    if (!/^\d{4}$/.test(val)) {
      $('altPrefixError').textContent = 'Enter a 4-digit year prefix (e.g. 2526 or 2728).';
      $('altPrefixError').classList.remove('hidden');
      return;
    }
    const autoPrefix = getFiscalYearPrefix();
    state.altPumpPrefix = val === autoPrefix ? '' : val;
    state.selectedPumpPrefix = val;
    renderPumpPrefixOptions(val);
    closeAltPrefixModal(false);
    showToast(`Year prefix set to ${val}`);
  });

  // Pump Number Check (fiscal year prefix + 0-9999)
  $('pumpCheckForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const prefixSel = $('pumpPrefixSelect').value;
    const prefix = prefixSel === '__enter_alt__' ? state.selectedPumpPrefix : prefixSel;
    const check = validatePumpNumber($('pumpInput').value, prefix);
    if (!check.ok) {
      showToast(check.error);
      return;
    }
    state.pendingPumpNumber = check.pumpNumber;
    state.pendingMatches = state.cases.filter((c) => String(c.pumpNumber) === check.pumpNumber);
    renderPumpPrompt();
  });

  $('tabActive').onclick = () => {
    state.activeTab = 'active';
    renderLobby();
  };
  $('tabCompleted').onclick = () => {
    state.activeTab = 'completed';
    renderLobby();
  };
  $('caseSearchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderLobby();
  });

  $('modeRealtimeBtn').onclick = () => {
    patchCurrentCase({ timeMode: 'realtime' });
    setDoseTimeFieldsFromTimestamp(Date.now());
  };
  $('modeManualBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    const manualEndTime =
      c.manualEndTime ||
      new Date(Math.max(Date.now(), Date.parse(c.caseStartTime) + 90 * 60000)).toISOString();
    patchCurrentCase({ timeMode: 'manual', manualEndTime });
  };

  $('caseStartEditInput').addEventListener('change', (e) => {
    const iso = parseDateTimeLocal(e.target.value);
    if (iso) patchCurrentCase({ caseStartTime: iso });
  });
  $('manualEndInput').addEventListener('change', (e) => {
    const iso = parseDateTimeLocal(e.target.value);
    if (iso) patchCurrentCase({ manualEndTime: iso });
  });

  $('toggleStatusBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    const next = c.status === 'active' ? 'completed' : 'active';
    patchCurrentCase({ status: next });
    showToast(next === 'completed' ? 'Case marked completed' : 'Case reopened');
  };

  // Case Summary Modal & Exports
  const closeSummaryModal = () => $('summaryModal').classList.add('hidden');
  $('caseSummaryBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    renderSummaryModal(c);
    $('summaryModal').classList.remove('hidden');
  };
  $('summaryCloseBtn').onclick = closeSummaryModal;
  $('summaryModal').addEventListener('click', (e) => {
    if (e.target === $('summaryModal')) closeSummaryModal();
  });
  $('exportSummaryMdBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    const md = buildCaseSummaryMarkdown(c, getEvalTimeMs(c));
    downloadBlob(`${summaryFilenameBase(c)}.md`, new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    showToast('Exported Markdown summary');
  };
  $('exportSummaryPdfBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    const pdfBytes = buildCaseSummaryPdfBytes(c, getEvalTimeMs(c));
    downloadBlob(`${summaryFilenameBase(c)}.pdf`, new Blob([pdfBytes], { type: 'application/pdf' }));
    showToast('Exported PDF summary');
  };

  // Start Protamine & ACT Comparison (shared across Edit Mode & Viewing Mode)
  async function handleStartProtamine() {
    const c = getCurrentCase();
    if (!c || !state.user) return;
    const evalMs = getEvalTimeMs(c);
    const calc = calculateProdose({
      sex: c.sex,
      heightCm: c.heightCm,
      tbwKg: c.tbwKg,
      doses: c.doses || [],
      evalTimeMs: evalMs,
    });
    const round1 = (n) => Math.round(n * 10) / 10;
    await patchCurrentCase({
      protamineStartedAt: new Date(evalMs).toISOString(),
      protamineSnapshotHeparinIu: Math.round(calc.residualHeparinIu),
      protamineSnapshotMg: round1(calc.protamineMg),
      protamineSnapshotRounded10Mg: calc.protamineRounded10Mg,
      protamineStartedByName: state.user.name,
      protamineStartedByRole: state.user.role,
    });
    showToast(`Protamine started at ${formatClock(evalMs)}: ${formatNum(calc.protamineMg, 1)} mg (1:1)`);
  }
  async function handleResetProtamine() {
    await patchCurrentCase({ protamineStartedAt: null });
    showToast('Protamine snapshot cleared — live calculation resumed');
  }
  $('startProtamineBtn').onclick = handleStartProtamine;
  $('resetProtamineBtn').onclick = handleResetProtamine;
  $('viewStartProtamineBtn').onclick = handleStartProtamine;
  $('viewResetProtamineBtn').onclick = handleResetProtamine;
  $('protamineActForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = getCurrentCase();
    if (!c) return;
    const existingBase = getCaseBaselineActSec(c);
    const postRaw = $('postProtamineActInput').value.trim();
    const postProtamineActSec = postRaw === '' ? null : Number(postRaw);
    if (postProtamineActSec !== null && (!Number.isFinite(postProtamineActSec) || postProtamineActSec < 1 || postProtamineActSec > 3000)) {
      showToast('Enter a valid post-protamine ACT (1–3000 s).');
      return;
    }
    if (existingBase !== null) {
      await patchCurrentCase({
        postProtamineActSec: postProtamineActSec !== null ? Math.round(postProtamineActSec) : null,
        postProtamineActAt: postProtamineActSec !== null ? new Date().toISOString() : null,
      });
      showToast('Post-protamine ACT saved');
      return;
    }
    const baseRaw = $('baselineActInput').value.trim();
    const baselineActSec = baseRaw === '' ? null : Number(baseRaw);
    if (baselineActSec !== null && (!Number.isFinite(baselineActSec) || baselineActSec < 1 || baselineActSec > 3000)) {
      showToast('Enter a valid baseline ACT (1–3000 s).');
      return;
    }
    await patchCurrentCase({
      baselineActSec: baselineActSec !== null ? Math.round(baselineActSec) : null,
      postProtamineActSec: postProtamineActSec !== null ? Math.round(postProtamineActSec) : null,
      postProtamineActAt: postProtamineActSec !== null ? new Date().toISOString() : null,
    });
    showToast('ACT comparison values saved');
  });

  // 3-Minute ACT Prompt Modal
  const closeActPrompt = (dismiss = false) => {
    if (dismiss && state.actPromptDoseId) {
      state.dismissedActPromptDoseIds.add(state.actPromptDoseId);
    }
    $('actPromptModal').classList.add('hidden');
  };
  $('actPromptCloseBtn').onclick = () => closeActPrompt(true);
  $('actPromptLaterBtn').onclick = () => closeActPrompt(true);
  $('actPromptValueInput').addEventListener('input', updateActPromptThresholdUi);

  async function submitActPrompt(addSupplemental) {
    const c = getCurrentCase();
    const doseId = state.actPromptDoseId;
    if (!c || !doseId || !state.user) return;
    const actVal = Number($('actPromptValueInput').value);
    if (!Number.isFinite(actVal) || actVal < 1 || actVal > 3000) {
      showToast('Enter a valid ACT value (1–3000 s).');
      return;
    }
    try {
      const r1 = await apiFetch(
        `/api/cases/${encodeURIComponent(c.id)}/doses/${encodeURIComponent(doseId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            postActSec: Math.round(actVal),
            postActAt: new Date().toISOString(),
          }),
        }
      );
      applyMutationResponse(r1);
      state.dismissedActPromptDoseIds.add(doseId);

      if (addSupplemental) {
        const suppIu = Number($('actSuppDoseIuInput').value);
        const suppTime = parseDateTimeLocal($('actSuppTimeInput').value) || new Date().toISOString();
        if (!Number.isFinite(suppIu) || suppIu <= 0) {
          showToast('Enter a valid supplemental heparin dose (IU).');
          return;
        }
        const r2 = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}/doses`, {
          method: 'POST',
          body: JSON.stringify({
            doseType: 'supplemental',
            doseIu: suppIu,
            administeredAt: suppTime,
            preActSec: Math.round(actVal),
            note: `3-min ACT ${Math.round(actVal)}s (<400s)`,
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          }),
        });
        applyMutationResponse(r2);
        closeActPrompt(false);
        render();
        showToast(`Saved ACT ${Math.round(actVal)}s & added ${formatNum(suppIu)} IU supplemental`);
      } else {
        closeActPrompt(false);
        render();
        showToast(`Saved 3-min ACT: ${Math.round(actVal)} s`);
      }
    } catch (err) {
      state.lastSyncError = err.message;
      updateSyncBadge();
      showToast(err.message);
    }
  }

  $('actPromptForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitActPrompt(false);
  });
  $('actPromptSaveAndSuppBtn').onclick = () => submitActPrompt(true);

  $('doseTypeInput').addEventListener('change', updateDoseFormActFields);

  // Case Alerts Modal
  const closeAlertsModal = () => $('alertsModal').classList.add('hidden');
  $('caseAlertBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    renderAlertsModal(c);
    $('alertsModal').classList.remove('hidden');
  };
  $('alertsCloseBtn').onclick = closeAlertsModal;
  $('alertsModal').addEventListener('click', (e) => {
    if (e.target === $('alertsModal')) closeAlertsModal();
  });
  $('ackAllAlertsBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    acknowledgeAllCaseAlerts(c);
    renderCaseAlertsBadge(c);
    renderAlertsModal(c);
    showToast('All alerts acknowledged');
  };

  // Delete Modal
  const closeDeleteModal = () => $('deleteModal').classList.add('hidden');
  $('deleteCaseBtn').onclick = () => {
    const c = getCurrentCase();
    if (!c) return;
    $('deleteModalText').textContent = `Permanently delete ${getRemark(c)} and all ${(c.doses || []).length} logged dose(s)?`;
    $('deleteModal').classList.remove('hidden');
  };
  $('deleteCloseBtn').onclick = closeDeleteModal;
  $('deleteCancelBtn').onclick = closeDeleteModal;
  $('deleteConfirmBtn').onclick = async () => {
    const c = getCurrentCase();
    if (!c) return;
    closeDeleteModal();
    try {
      const res = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}`, {
        method: 'DELETE',
      });
      clearAckedAlertsForCase(c.id);
      applyMutationResponse(res);
      showToast(`Deleted ${getRemark(c)}`);
      navigateToLobby();
    } catch (err) {
      state.lastSyncError = err.message;
      updateSyncBadge();
      showToast(err.message);
    }
  };

  $('sexSelect').addEventListener('change', scheduleParamSave);
  $('heightInput').addEventListener('input', scheduleParamSave);
  $('weightInput').addEventListener('input', scheduleParamSave);

  $('quickInitialBtn').onclick = () => {
    const w = Number($('weightInput').value);
    const dose = Math.round((w * 300) / 500) * 500;
    handleQuickDose('initial', dose, '300 IU/kg initial loading');
  };
  $('quickPrimeBtn').onclick = () => handleQuickDose('prime', 5000, 'CPB pump prime');
  $('quickBolusBtn').onclick = () => handleQuickDose('bolus', 5000, 'Supplemental CPB bolus');

  $('doseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = getCurrentCase();
    if (!c || !state.user) return;
    const doseIu = Number($('doseIuInput').value);
    const doseType = $('doseTypeInput').value;
    const parsedTime = parseDoseDateAndTime(state.doseDateChoice, $('doseTimeInput').value);
    const administeredAt = parsedTime ? parsedTime.iso : null;
    const note = $('doseNoteInput').value.trim();
    const preRaw = $('dosePreActInput').value.trim();
    const postRaw = $('dosePostActInput').value.trim();
    const preActSec = preRaw === '' ? null : Number(preRaw);
    const postActSec = postRaw === '' ? null : Number(postRaw);
    const postActAt = postActSec !== null ? new Date().toISOString() : null;

    if (!Number.isFinite(doseIu) || doseIu <= 0) {
      showToast('Enter a valid heparin dose in IU.');
      return;
    }
    if (!administeredAt) {
      showToast('Enter a valid time in hh:mm format (e.g. 09:30).');
      $('doseTimeInput').focus();
      return;
    }
    $('doseTimeInput').value = parsedTime.normalizedTime;
    if (preActSec !== null && (!Number.isFinite(preActSec) || preActSec < 1 || preActSec > 3000)) {
      showToast('Enter a valid Pre-Dose ACT (1–3000 s).');
      return;
    }
    if (postActSec !== null && (!Number.isFinite(postActSec) || postActSec < 1 || postActSec > 3000)) {
      showToast('Enter a valid 3-Min Post-Dose ACT (1–3000 s).');
      return;
    }

    try {
      let res;
      const wasEdit = Boolean(state.editingDoseId);
      if (wasEdit) {
        res = await apiFetch(
          `/api/cases/${encodeURIComponent(c.id)}/doses/${encodeURIComponent(state.editingDoseId)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ doseType, doseIu, administeredAt, note, preActSec, postActSec, postActAt }),
          }
        );
        showToast('Dose updated');
      } else {
        res = await apiFetch(`/api/cases/${encodeURIComponent(c.id)}/doses`, {
          method: 'POST',
          body: JSON.stringify({
            doseType,
            doseIu,
            administeredAt,
            note,
            preActSec,
            postActSec,
            postActAt,
            recordedByName: state.user.name,
            recordedByRole: state.user.role,
          }),
        });
        showToast(`Added ${formatNum(doseIu)} IU`);
      }
      applyMutationResponse(res);
      resetDoseForm();
      render();
      if (!wasEdit && (doseType === 'initial' || doseType === 'supplemental') && postActSec === null && res.dose && c.timeMode === 'manual') {
        openActPromptModal(res.case || getCurrentCase(), res.dose);
      }
    } catch (err) {
      state.lastSyncError = err.message;
      updateSyncBadge();
      showToast(err.message);
    }
  });

  $('doseCancelEditBtn').onclick = resetDoseForm;

  // Sheet Sync Modal
  $('syncCloseBtn').onclick = closeSyncModal;
  $('syncPasscodeSelect').addEventListener('change', updatePasscodeUi);

  const closeAddUrlModal = (restore = true) => {
    $('addUrlModal').classList.add('hidden');
    $('addUrlError').classList.add('hidden');
    if (restore) {
      $('syncUrlSelect').value = state.lastSelectedSyncUrl || DEFAULT_SCRIPT_URL;
      $('syncSelectedUrlPreview').textContent = $('syncUrlSelect').value;
    }
  };
  $('syncUrlSelect').addEventListener('change', () => {
    const val = $('syncUrlSelect').value;
    if (val === '__add_new__') {
      $('newSyncUrlInput').value = '';
      $('addUrlError').classList.add('hidden');
      $('addUrlModal').classList.remove('hidden');
      setTimeout(() => $('newSyncUrlInput').focus(), 80);
    } else {
      state.lastSelectedSyncUrl = val;
      $('syncSelectedUrlPreview').textContent = val;
    }
  });
  $('addUrlCloseBtn').onclick = () => closeAddUrlModal(true);
  $('addUrlCancelBtn').onclick = () => closeAddUrlModal(true);
  $('addUrlForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('newSyncUrlInput').value.trim();
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      $('addUrlError').textContent = 'Enter a valid Google Apps Script Web App URL.';
      $('addUrlError').classList.remove('hidden');
      return;
    }
    const isGoogle = parsed.protocol === 'https:' && parsed.hostname === 'script.google.com';
    const isLocal = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!isGoogle && !isLocal) {
      $('addUrlError').textContent = 'URL must start with https://script.google.com/.';
      $('addUrlError').classList.remove('hidden');
      return;
    }
    const cleanUrl = parsed.toString();
    const customs = loadCustomSyncUrls();
    if (cleanUrl !== DEFAULT_SCRIPT_URL && !customs.includes(cleanUrl)) {
      customs.push(cleanUrl);
      saveCustomSyncUrls(customs);
    }
    renderSyncUrlOptions(cleanUrl);
    closeAddUrlModal(false);
    showToast('New Apps Script URL added');
  });

  $('copyScriptBtn').onclick = async () => {
    try {
      const res = await fetch('/api/sync/apps-script');
      const code = await res.text();
      await navigator.clipboard.writeText(code);
      showToast('Copied Code.gs to clipboard');
    } catch {
      showToast('Could not copy automatically — see google-apps-script/Code.gs');
    }
  };
  $('syncForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('syncModalError').classList.add('hidden');
    const selectedUrl = $('syncUrlSelect').value;
    const scriptUrl = selectedUrl === '__add_new__' ? state.lastSelectedSyncUrl : selectedUrl;
    const passMode = $('syncPasscodeSelect').value;
    const passcode =
      passMode === '__default__'
        ? DEFAULT_TEAM_PASSCODE
        : passMode === '__custom__'
          ? $('syncPasscodeInput').value
          : '';
    const body = {
      scriptUrl,
      passcode,
      autoSyncSec: Number($('syncIntervalSelect').value),
      pushLocalIfEmpty: $('pushLocalCheck').checked,
    };

    try {
      const res = await apiFetch('/api/sync/config', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      state.syncConfig = res;
      if (Array.isArray(res.cases)) state.cases = res.cases;
      state.lastSyncError = '';
      scheduleAutoRefresh();
      closeSyncModal();
      render();
      showToast(res.enabled ? 'Connected to Google Spreadsheet' : 'Switched to local mode');
    } catch (err) {
      $('syncModalError').textContent = err.message;
      $('syncModalError').classList.remove('hidden');
    }
  });
  $('syncDisconnectBtn').onclick = async () => {
    try {
      const res = await apiFetch('/api/sync/config', {
        method: 'PUT',
        body: JSON.stringify({ scriptUrl: '', passcode: '' }),
      });
      state.syncConfig = res;
      state.lastSyncError = '';
      scheduleAutoRefresh();
      closeSyncModal();
      render();
      showToast('Disconnected Google Spreadsheet sync');
    } catch (err) {
      $('syncModalError').textContent = err.message;
      $('syncModalError').classList.remove('hidden');
    }
  };

  window.addEventListener('popstate', () => {
    state.currentCaseId = readRouteCaseId();
    state.editingDoseId = null;
    render();
  });
}

// --- Boot ---
async function init() {
  bindEvents();
  state.currentCaseId = readRouteCaseId();
  render();

  await fetchSyncConfig();
  if (state.user) {
    await reloadData({ silent: true, useRefreshQuery: true });
  }
  connectEvents();

  setInterval(() => {
    if (!state.user) return;
    const promptRemarkNow = $('promptRemarkNow');
    if (promptRemarkNow && state.pendingPumpNumber !== null) {
      promptRemarkNow.textContent = formatPumpRemark(
        state.pendingPumpNumber,
        new Date().toISOString()
      );
    }

    const c = getCurrentCase();
    if (c && c.timeMode === 'realtime') {
      renderCaseDetailLive(c);
    } else if (c) {
      renderActTimerBanner(c);
    } else if (!state.currentCaseId && state.activeTab === 'active') {
      renderLobby();
    }
  }, 1000);
}

init();
