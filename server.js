import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VALID_DOSE_TYPES,
  VALID_EVENT_TYPES,
  VALID_ROLES,
  calculateCaseEventDurations,
  calculateProdose,
  formatPumpRemark,
  getCaseBaselineActSec,
  getFiscalYearPrefix,
  validatePumpNumber,
} from './src/prodose.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const PRODOSE_MODULE_PATH = path.resolve(__dirname, 'src', 'prodose.js');
const APPS_SCRIPT_PATH = path.resolve(__dirname, 'google-apps-script', 'Code.gs');
const MAX_BODY_BYTES = 512 * 1024;

const VALID_SEX = new Set(['male', 'female']);
const VALID_TIME_MODES = new Set(['realtime', 'manual']);
const VALID_STATUSES = new Set(['active', 'completed']);
const VALID_DOSE_TYPE_SET = new Set(VALID_DOSE_TYPES);
const VALID_ROLE_SET = new Set(VALID_ROLES);
const VALID_EVENT_TYPE_SET = new Set(VALID_EVENT_TYPES);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function safeIso(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function clampString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function toNullableNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeActSec(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return { ok: true, value: null };
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 3000) {
    return { ok: false, error: 'ACT value must be between 1 and 3000 seconds.' };
  }
  return { ok: true, value: Math.round(n) };
}

function normalizeRole(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return VALID_ROLE_SET.has(trimmed) ? trimmed : null;
}

function sortCases(cases) {
  return [...cases].sort((a, b) => Date.parse(b.caseStartTime) - Date.parse(a.caseStartTime));
}

function sortDoses(doses) {
  return [...doses].sort((a, b) => Date.parse(a.administeredAt) - Date.parse(b.administeredAt));
}

function normalizeEvents(rawEvents, fallbackIso = new Date().toISOString()) {
  let list = rawEvents;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  const normalized = [];
  for (const ev of list.slice(0, 200)) {
    if (!ev || typeof ev !== 'object') continue;
    const eventType = String(ev.eventType || '').toLowerCase();
    if (!VALID_EVENT_TYPE_SET.has(eventType)) continue;
    const timestamp = safeIso(ev.timestamp, fallbackIso);
    if (!timestamp) continue;
    normalized.push({
      id: String(ev.id || crypto.randomUUID()),
      eventType,
      timestamp,
      recordedByName: clampString(String(ev.recordedByName || ''), 80),
      recordedByRole: normalizeRole(ev.recordedByRole) || 'Perfusionist',
    });
  }
  return normalized.sort((a, b) => {
    const dt = Date.parse(a.timestamp) - Date.parse(b.timestamp);
    return dt !== 0 ? dt : String(a.id).localeCompare(String(b.id));
  });
}

function roundNum(val, decimals = 1) {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function buildSheetCaseSummary(caseObj) {
  const evalMs =
    caseObj.timeMode === 'manual' && caseObj.manualEndTime && Number.isFinite(Date.parse(caseObj.manualEndTime))
      ? Date.parse(caseObj.manualEndTime)
      : Date.now();
  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: evalMs,
  });
  const events = normalizeEvents(caseObj.events ?? caseObj.eventsJson, caseObj.caseStartTime);
  const durations = calculateCaseEventDurations(events, evalMs);
  return {
    ...caseObj,
    pumpRemark: formatPumpRemark(caseObj.pumpNumber, caseObj.caseStartTime),
    ibwKg: roundNum(calc.ibwKg, 1),
    effectiveWeightKg: roundNum(calc.effectiveWeightKg, 1),
    bsaM2: roundNum(calc.bsaM2, 2),
    residualHeparinIu: Math.round(calc.residualHeparinIu),
    protamineMg: roundNum(calc.protamineMg, 1),
    events,
    eventsJson: JSON.stringify(events),
    bypassMin: durations.bypass.hasEvents ? roundNum(durations.bypass.totalMin, 1) : '',
    crossClampMin: durations.crossClamp.hasEvents ? roundNum(durations.crossClamp.totalMin, 1) : '',
    circArrestMin: durations.circArrest.hasEvents ? roundNum(durations.circArrest.totalMin, 1) : '',
    acpMin: durations.acp.hasEvents ? roundNum(durations.acp.totalMin, 1) : '',
    baselineActSec: getCaseBaselineActSec(caseObj),
    protamineStartedAt: caseObj.protamineStartedAt || null,
    protamineSnapshotHeparinIu: toNullableNum(caseObj.protamineSnapshotHeparinIu),
    protamineSnapshotMg: toNullableNum(caseObj.protamineSnapshotMg),
    protamineSnapshotRounded10Mg: toNullableNum(caseObj.protamineSnapshotRounded10Mg),
    protamineStartedByName: clampString(String(caseObj.protamineStartedByName || ''), 80),
    protamineStartedByRole: normalizeRole(caseObj.protamineStartedByRole) || '',
    postProtamineActSec: toNullableNum(caseObj.postProtamineActSec),
    postProtamineActAt: caseObj.postProtamineActAt || null,
  };
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function validateSyncUrl(rawUrl, allowLocalSyncUrl = false) {
  if (rawUrl === null || rawUrl === undefined || String(rawUrl).trim() === '') {
    return { ok: true, url: '' };
  }
  const str = String(rawUrl).trim();
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return { ok: false, error: 'Invalid Google Apps Script Web App URL.' };
  }
  const isGoogleScript =
    parsed.protocol === 'https:' && parsed.hostname === 'script.google.com';
  const isLocalMock =
    allowLocalSyncUrl &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');

  if (!isGoogleScript && !isLocalMock) {
    return {
      ok: false,
      error: 'URL must be a Google Apps Script Web App URL starting with https://script.google.com/.',
    };
  }
  return { ok: true, url: parsed.toString() };
}

function normalizeIncomingCase(raw) {
  const caseStartTime = safeIso(raw.caseStartTime, new Date().toISOString());
  const pCheck = validatePumpNumber(
    raw.pumpNumber,
    raw.pumpPrefix || getFiscalYearPrefix(caseStartTime)
  );
  const pumpNumber = pCheck.ok ? pCheck.pumpNumber : getFiscalYearPrefix(caseStartTime) + '-0';
  const doses = Array.isArray(raw.doses)
    ? sortDoses(
        raw.doses.map((d) => ({
          id: String(d.id || crypto.randomUUID()),
          doseType: VALID_DOSE_TYPE_SET.has(String(d.doseType || '').toLowerCase())
            ? String(d.doseType).toLowerCase()
            : 'bolus',
          doseIu: Number(d.doseIu) || 0,
          administeredAt: safeIso(d.administeredAt, caseStartTime),
          note: clampString(String(d.note || ''), 200),
          preActSec: toNullableNum(d.preActSec),
          postActSec: toNullableNum(d.postActSec),
          postActAt: d.postActAt ? safeIso(d.postActAt, null) : null,
          recordedByName: clampString(String(d.recordedByName || ''), 80),
          recordedByRole: normalizeRole(d.recordedByRole) || 'Perfusionist',
          createdAt: safeIso(d.createdAt, caseStartTime),
          updatedAt: safeIso(d.updatedAt, caseStartTime),
        }))
      )
    : [];
  const events = normalizeEvents(raw.events ?? raw.eventsJson, caseStartTime);

  return {
    id: String(raw.id || crypto.randomUUID()),
    pumpNumber,
    pumpRemark: clampString(String(raw.pumpRemark || ''), 120) || formatPumpRemark(pumpNumber, caseStartTime),
    status: VALID_STATUSES.has(String(raw.status || '').toLowerCase())
      ? String(raw.status).toLowerCase()
      : 'active',
    caseStartTime,
    timeMode: VALID_TIME_MODES.has(String(raw.timeMode || '').toLowerCase())
      ? String(raw.timeMode).toLowerCase()
      : 'realtime',
    manualEndTime: raw.manualEndTime ? safeIso(raw.manualEndTime, null) : null,
    sex: VALID_SEX.has(String(raw.sex || '').toLowerCase()) ? String(raw.sex).toLowerCase() : 'male',
    heightCm: Number(raw.heightCm) || 170,
    tbwKg: Number(raw.tbwKg) || 75,
    ibwKg: Number.isFinite(Number(raw.ibwKg)) ? Number(raw.ibwKg) : undefined,
    effectiveWeightKg: Number.isFinite(Number(raw.effectiveWeightKg))
      ? Number(raw.effectiveWeightKg)
      : undefined,
    bsaM2: Number.isFinite(Number(raw.bsaM2)) ? Number(raw.bsaM2) : undefined,
    residualHeparinIu: Number.isFinite(Number(raw.residualHeparinIu))
      ? Number(raw.residualHeparinIu)
      : undefined,
    protamineMg: Number.isFinite(Number(raw.protamineMg)) ? Number(raw.protamineMg) : undefined,
    baselineActSec: toNullableNum(raw.baselineActSec),
    protamineStartedAt: raw.protamineStartedAt ? safeIso(raw.protamineStartedAt, null) : null,
    protamineSnapshotHeparinIu: toNullableNum(raw.protamineSnapshotHeparinIu),
    protamineSnapshotMg: toNullableNum(raw.protamineSnapshotMg),
    protamineSnapshotRounded10Mg: toNullableNum(raw.protamineSnapshotRounded10Mg),
    protamineStartedByName: clampString(String(raw.protamineStartedByName || ''), 80),
    protamineStartedByRole: normalizeRole(raw.protamineStartedByRole) || '',
    postProtamineActSec: toNullableNum(raw.postProtamineActSec),
    postProtamineActAt: raw.postProtamineActAt ? safeIso(raw.postProtamineActAt, null) : null,
    createdByName: clampString(String(raw.createdByName || ''), 80) || 'Team Member',
    createdByRole: normalizeRole(raw.createdByRole) || 'Perfusionist',
    doses,
    events,
    createdAt: safeIso(raw.createdAt, caseStartTime),
    updatedAt: safeIso(raw.updatedAt, caseStartTime),
  };
}

function normalizeDoseInput(input, existing = null) {
  const doseIu =
    input.doseIu !== undefined ? Number(input.doseIu) : existing ? existing.doseIu : NaN;
  if (!Number.isFinite(doseIu) || doseIu <= 0 || doseIu > 200000) {
    return { error: 'Dose must be between 1 and 200,000 IU.' };
  }

  const doseType =
    input.doseType !== undefined
      ? String(input.doseType).toLowerCase()
      : existing
        ? existing.doseType
        : 'bolus';
  if (!VALID_DOSE_TYPE_SET.has(doseType)) {
    return { error: 'Dose type must be initial, supplemental, prime, or bolus.' };
  }

  const administeredAt =
    input.administeredAt !== undefined
      ? safeIso(input.administeredAt)
      : existing
        ? existing.administeredAt
        : new Date().toISOString();
  if (!administeredAt) {
    return { error: 'Invalid administration date/time.' };
  }

  const note =
    input.note !== undefined ? clampString(input.note, 200) : existing ? existing.note : '';

  const recordedByName =
    input.recordedByName !== undefined
      ? clampString(input.recordedByName, 80)
      : existing
        ? existing.recordedByName
        : '';
  if (!recordedByName) {
    return { error: 'Clinician name is required to record a dose.' };
  }

  const recordedByRole =
    input.recordedByRole !== undefined
      ? normalizeRole(input.recordedByRole)
      : existing
        ? normalizeRole(existing.recordedByRole)
        : null;
  if (!recordedByRole) {
    return { error: 'Role must be Anaesthetist or Perfusionist.' };
  }

  const preActCheck =
    input.preActSec !== undefined
      ? normalizeActSec(input.preActSec)
      : { ok: true, value: existing ? toNullableNum(existing.preActSec) : null };
  if (!preActCheck.ok) return { error: preActCheck.error };

  const postActCheck =
    input.postActSec !== undefined
      ? normalizeActSec(input.postActSec)
      : { ok: true, value: existing ? toNullableNum(existing.postActSec) : null };
  if (!postActCheck.ok) return { error: postActCheck.error };

  const postActAt =
    input.postActAt !== undefined
      ? input.postActAt
        ? safeIso(input.postActAt, null)
        : null
      : existing
        ? existing.postActAt || null
        : postActCheck.value !== null
          ? new Date().toISOString()
          : null;

  return {
    doseIu,
    doseType,
    administeredAt,
    note,
    preActSec: preActCheck.value,
    postActSec: postActCheck.value,
    postActAt,
    recordedByName,
    recordedByRole,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendFile(res, filePath, contentTypeOverride = null) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      sendJson(res, 404, { error: 'File not found.' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = contentTypeOverride || MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
    });
    res.end(content);
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('Request payload too large.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        const err = new Error('Malformed JSON body.');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function safeDecodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function createApp(
  dataFilePath = path.join(__dirname, 'data', 'cases.json'),
  options = {}
) {
  const syncConfigPath =
    options.syncConfigPath || path.join(path.dirname(dataFilePath), 'sync-config.json');
  const allowLocalSyncUrl = Boolean(options.allowLocalSyncUrl);

  const loadedStore = readJsonFile(dataFilePath, { cases: [] });
  const store = {
    cases: Array.isArray(loadedStore?.cases) ? loadedStore.cases : [],
  };

  const savedSync = readJsonFile(syncConfigPath, null);
  const syncConfig = {
    scriptUrl: savedSync?.scriptUrl ?? process.env.GOOGLE_SCRIPT_URL ?? '',
    passcode: savedSync?.passcode ?? process.env.GOOGLE_SHEET_PASSCODE ?? '',
    autoSyncSec:
      Number.isFinite(Number(savedSync?.autoSyncSec)) && Number(savedSync.autoSyncSec) >= 0
        ? Number(savedSync.autoSyncSec)
        : 10,
    lastSyncedAt: savedSync?.lastSyncedAt || null,
    lastError: null,
  };

  const sseClients = new Set();

  function persistStore() {
    writeJsonAtomic(dataFilePath, store);
  }

  function persistSyncConfig() {
    writeJsonAtomic(syncConfigPath, {
      scriptUrl: syncConfig.scriptUrl,
      passcode: syncConfig.passcode,
      autoSyncSec: syncConfig.autoSyncSec,
      lastSyncedAt: syncConfig.lastSyncedAt,
    });
  }

  function publicSyncInfo() {
    return {
      enabled: Boolean(syncConfig.scriptUrl),
      scriptUrl: syncConfig.scriptUrl,
      hasPasscode: Boolean(syncConfig.passcode),
      autoSyncSec: syncConfig.autoSyncSec,
      lastSyncedAt: syncConfig.lastSyncedAt,
      lastError: syncConfig.lastError,
    };
  }

  function formatEvent(eventName, payload) {
    return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  function broadcast(reason = 'updated', caseId = null, source = 'local') {
    const payload = {
      reason,
      caseId,
      source,
      syncedAt: syncConfig.lastSyncedAt,
      updatedAt: new Date().toISOString(),
      cases: sortCases(store.cases),
    };
    const msg = formatEvent('cases_updated', payload);
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  async function sheetPull() {
    const url = new URL(syncConfig.scriptUrl);
    url.searchParams.set('action', 'getAll');
    if (syncConfig.passcode) {
      url.searchParams.set('passcode', syncConfig.passcode);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from Google Sheet Web App`);
      }
      const data = await response.json();
      if (!data || data.ok !== true || !Array.isArray(data.cases)) {
        throw new Error(data?.error || 'Unexpected response from Google Sheet Web App.');
      }
      store.cases = sortCases(data.cases.map(normalizeIncomingCase));
      syncConfig.lastSyncedAt = data.updatedAt || new Date().toISOString();
      syncConfig.lastError = null;
      persistStore();
      persistSyncConfig();
      return { cases: store.cases, syncedAt: syncConfig.lastSyncedAt, source: 'google_sheets' };
    } catch (err) {
      syncConfig.lastError = err.message || String(err);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function sheetPost(action, payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(syncConfig.scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        redirect: 'follow',
        body: JSON.stringify({
          passcode: syncConfig.passcode,
          action,
          payload,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from Google Sheet Web App`);
      }
      const data = await response.json();
      if (!data || data.ok !== true || !Array.isArray(data.cases)) {
        throw new Error(data?.error || 'Unexpected response from Google Sheet Web App.');
      }
      store.cases = sortCases(data.cases.map(normalizeIncomingCase));
      syncConfig.lastSyncedAt = data.updatedAt || new Date().toISOString();
      syncConfig.lastError = null;
      persistStore();
      persistSyncConfig();
      return { cases: store.cases, syncedAt: syncConfig.lastSyncedAt, source: 'google_sheets' };
    } catch (err) {
      syncConfig.lastError = err.message || String(err);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // Heartbeat keepalive every 25s
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  async function handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendJson(res, 400, { error: 'Invalid request URL.' });
      return;
    }
    const pathname = url.pathname;

    // Shared ES module route
    if (method === 'GET' && pathname === '/prodose.js') {
      sendFile(res, PRODOSE_MODULE_PATH, 'application/javascript; charset=utf-8');
      return;
    }

    // Copyable Google Apps Script template
    if (method === 'GET' && pathname === '/api/sync/apps-script') {
      sendFile(res, APPS_SCRIPT_PATH, 'text/plain; charset=utf-8');
      return;
    }

    // Health check
    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        status: 'ok',
        activeClients: sseClients.size,
        caseCount: store.cases.length,
        syncEnabled: Boolean(syncConfig.scriptUrl),
      });
      return;
    }

    // Sync configuration endpoints
    if (pathname === '/api/sync/config') {
      if (method === 'GET') {
        sendJson(res, 200, publicSyncInfo());
        return;
      }
      if (method === 'PUT') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
        const urlCheck = validateSyncUrl(body.scriptUrl, allowLocalSyncUrl);
        if (!urlCheck.ok) {
          sendJson(res, 400, { error: urlCheck.error });
          return;
        }

        const prevUrl = syncConfig.scriptUrl;
        syncConfig.scriptUrl = urlCheck.url;
        if (body.passcode !== undefined) {
          syncConfig.passcode = clampString(String(body.passcode || ''), 128);
        } else if (!urlCheck.url) {
          syncConfig.passcode = '';
        }
        if (body.autoSyncSec !== undefined) {
          const sec = Number(body.autoSyncSec);
          if (Number.isFinite(sec) && sec >= 0 && sec <= 300) {
            syncConfig.autoSyncSec = Math.round(sec);
          }
        }
        syncConfig.lastError = null;

        if (!syncConfig.scriptUrl) {
          syncConfig.lastSyncedAt = null;
          persistSyncConfig();
          broadcast('sync_disabled', null, 'local');
          sendJson(res, 200, { ...publicSyncInfo(), cases: sortCases(store.cases) });
          return;
        }

        try {
          const existingLocal = [...store.cases];
          let pulled = await sheetPull();
          if (
            pulled.cases.length === 0 &&
            existingLocal.length > 0 &&
            body.pushLocalIfEmpty === true
          ) {
            pulled = await sheetPost('replaceAll', {
              cases: existingLocal.map(buildSheetCaseSummary),
            });
          }
          broadcast('sheet_reloaded', null, 'google_sheets');
          sendJson(res, 200, { ...publicSyncInfo(), cases: pulled.cases });
        } catch (err) {
          syncConfig.scriptUrl = prevUrl;
          sendJson(res, 502, {
            error: `Could not connect to Google Sheet Web App: ${err.message}`,
            ...publicSyncInfo(),
          });
        }
        return;
      }
      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }

    // Manual reload endpoint
    if (method === 'POST' && pathname === '/api/sync/reload') {
      if (syncConfig.scriptUrl) {
        try {
          const pulled = await sheetPull();
          broadcast('sheet_reloaded', null, 'google_sheets');
          sendJson(res, 200, {
            cases: pulled.cases,
            syncedAt: pulled.syncedAt,
            source: 'google_sheets',
          });
        } catch (err) {
          sendJson(res, 502, {
            error: `Google Sheet reload failed: ${err.message}`,
            cases: sortCases(store.cases),
            syncedAt: syncConfig.lastSyncedAt,
            source: 'local_cache',
          });
        }
        return;
      }
      const reloaded = readJsonFile(dataFilePath, { cases: [] });
      store.cases = Array.isArray(reloaded?.cases) ? reloaded.cases : store.cases;
      const nowIso = new Date().toISOString();
      syncConfig.lastSyncedAt = nowIso;
      broadcast('local_reloaded', null, 'local');
      sendJson(res, 200, {
        cases: sortCases(store.cases),
        syncedAt: nowIso,
        source: 'local',
      });
      return;
    }

    // Real-time Server-Sent Events stream
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      sseClients.add(res);
      res.write(
        formatEvent('snapshot', {
          updatedAt: new Date().toISOString(),
          syncedAt: syncConfig.lastSyncedAt,
          source: syncConfig.scriptUrl ? 'google_sheets' : 'local',
          cases: sortCases(store.cases),
        })
      );
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // Cases collection routes
    if (pathname === '/api/cases') {
      if (method === 'GET') {
        const shouldRefresh = url.searchParams.get('refresh') === '1';
        if (shouldRefresh && syncConfig.scriptUrl) {
          try {
            const pulled = await sheetPull();
            broadcast('sheet_reloaded', null, 'google_sheets');
            sendJson(res, 200, {
              cases: pulled.cases,
              syncedAt: pulled.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, {
              error: `Google Sheet retrieval failed: ${err.message}`,
              cases: sortCases(store.cases),
              syncedAt: syncConfig.lastSyncedAt,
              source: 'local_cache',
            });
          }
          return;
        }
        sendJson(res, 200, {
          cases: sortCases(store.cases),
          syncedAt: syncConfig.lastSyncedAt,
          source: syncConfig.scriptUrl ? 'google_sheets' : 'local',
        });
        return;
      }

      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }

        const pumpCheck = validatePumpNumber(body.pumpNumber, body.pumpPrefix);
        if (!pumpCheck.ok) {
          sendJson(res, 400, { error: pumpCheck.error });
          return;
        }
        const pumpNumber = pumpCheck.pumpNumber;

        const createdByName = clampString(body.createdByName, 80);
        if (!createdByName) {
          sendJson(res, 400, { error: 'Clinician name is required.' });
          return;
        }
        const createdByRole = normalizeRole(body.createdByRole);
        if (!createdByRole) {
          sendJson(res, 400, { error: 'Role must be Anaesthetist or Perfusionist.' });
          return;
        }

        const caseStartTime = safeIso(body.caseStartTime, new Date().toISOString());
        if (!caseStartTime) {
          sendJson(res, 400, { error: 'Invalid case start date/time.' });
          return;
        }

        const timeMode = body.timeMode ? String(body.timeMode).toLowerCase() : 'realtime';
        if (!VALID_TIME_MODES.has(timeMode)) {
          sendJson(res, 400, { error: 'Time mode must be realtime or manual.' });
          return;
        }

        const sex = body.sex ? String(body.sex).toLowerCase() : 'male';
        if (!VALID_SEX.has(sex)) {
          sendJson(res, 400, { error: 'Sex must be male or female.' });
          return;
        }

        const heightCm = body.heightCm !== undefined ? Number(body.heightCm) : 170;
        if (!Number.isFinite(heightCm) || heightCm < 50 || heightCm > 250) {
          sendJson(res, 400, { error: 'Height must be between 50 and 250 cm.' });
          return;
        }

        const tbwKg = body.tbwKg !== undefined ? Number(body.tbwKg) : 75;
        if (!Number.isFinite(tbwKg) || tbwKg < 10 || tbwKg > 250) {
          sendJson(res, 400, { error: 'Total body weight must be between 10 and 250 kg.' });
          return;
        }

        const manualEndTime =
          body.manualEndTime !== undefined &&
          body.manualEndTime !== null &&
          body.manualEndTime !== ''
            ? safeIso(body.manualEndTime)
            : timeMode === 'manual'
              ? new Date(Date.parse(caseStartTime) + 105 * 60000).toISOString()
              : null;
        if (body.manualEndTime && !manualEndTime) {
          sendJson(res, 400, { error: 'Invalid CPB end date/time.' });
          return;
        }

        const nowIso = new Date().toISOString();
        const doses = [];
        if (Array.isArray(body.doses)) {
          for (const rawDose of body.doses.slice(0, 100)) {
            const normalized = normalizeDoseInput({
              ...rawDose,
              recordedByName: rawDose.recordedByName ?? createdByName,
              recordedByRole: rawDose.recordedByRole ?? createdByRole,
            });
            if (normalized.error) {
              sendJson(res, 400, { error: normalized.error });
              return;
            }
            doses.push({
              id: crypto.randomUUID(),
              ...normalized,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          }
        }

        const events = normalizeEvents(body.events, caseStartTime);
        const baselineCheck = normalizeActSec(body.baselineActSec);
        if (!baselineCheck.ok) {
          sendJson(res, 400, { error: baselineCheck.error });
          return;
        }
        const postProtCheck = normalizeActSec(body.postProtamineActSec);
        if (!postProtCheck.ok) {
          sendJson(res, 400, { error: postProtCheck.error });
          return;
        }

        const newCase = buildSheetCaseSummary({
          id: crypto.randomUUID(),
          pumpNumber,
          pumpRemark: formatPumpRemark(pumpNumber, caseStartTime),
          status: 'active',
          caseStartTime,
          timeMode,
          manualEndTime,
          sex,
          heightCm,
          tbwKg,
          baselineActSec: baselineCheck.value,
          protamineStartedAt: body.protamineStartedAt ? safeIso(body.protamineStartedAt, null) : null,
          protamineSnapshotHeparinIu: toNullableNum(body.protamineSnapshotHeparinIu),
          protamineSnapshotMg: toNullableNum(body.protamineSnapshotMg),
          protamineSnapshotRounded10Mg: toNullableNum(body.protamineSnapshotRounded10Mg),
          protamineStartedByName: clampString(String(body.protamineStartedByName || ''), 80),
          protamineStartedByRole: normalizeRole(body.protamineStartedByRole) || '',
          postProtamineActSec: postProtCheck.value,
          postProtamineActAt: body.postProtamineActAt ? safeIso(body.postProtamineActAt, null) : null,
          createdByName,
          createdByRole,
          doses: sortDoses(doses),
          events,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('createCase', { case: newCase });
            const syncedCase = result.cases.find((c) => c.id === newCase.id) || newCase;
            broadcast('case_created', syncedCase.id, 'google_sheets');
            sendJson(res, 201, {
              case: syncedCase,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        store.cases.push(newCase);
        persistStore();
        broadcast('case_created', newCase.id, 'local');
        sendJson(res, 201, { case: newCase, cases: sortCases(store.cases), source: 'local' });
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }

    // Single case routes: /api/cases/:id
    const caseMatch = pathname.match(/^\/api\/cases\/([^/]+)$/);
    if (caseMatch) {
      const caseId = safeDecodeParam(caseMatch[1]);
      if (!caseId) {
        sendJson(res, 400, { error: 'Invalid case ID.' });
        return;
      }
      const idx = store.cases.findIndex((c) => c.id === caseId);
      if (idx === -1) {
        sendJson(res, 404, { error: 'Case not found.' });
        return;
      }
      const found = store.cases[idx];

      if (method === 'GET') {
        sendJson(res, 200, { case: found });
        return;
      }

      if (method === 'PATCH') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }

        const updated = { ...found };
        if (body.pumpNumber !== undefined) {
          const pCheck = validatePumpNumber(body.pumpNumber, body.pumpPrefix);
          if (!pCheck.ok) {
            sendJson(res, 400, { error: pCheck.error });
            return;
          }
          updated.pumpNumber = pCheck.pumpNumber;
        }
        if (body.status !== undefined) {
          const status = String(body.status).toLowerCase();
          if (!VALID_STATUSES.has(status)) {
            sendJson(res, 400, { error: 'Status must be active or completed.' });
            return;
          }
          updated.status = status;
        }
        if (body.timeMode !== undefined) {
          const timeMode = String(body.timeMode).toLowerCase();
          if (!VALID_TIME_MODES.has(timeMode)) {
            sendJson(res, 400, { error: 'Time mode must be realtime or manual.' });
            return;
          }
          updated.timeMode = timeMode;
          if (timeMode === 'manual' && !updated.manualEndTime && body.manualEndTime === undefined) {
            updated.manualEndTime = new Date().toISOString();
          }
        }
        if (body.caseStartTime !== undefined) {
          const parsed = safeIso(body.caseStartTime);
          if (!parsed) {
            sendJson(res, 400, { error: 'Invalid case start date/time.' });
            return;
          }
          updated.caseStartTime = parsed;
        }
        if (body.manualEndTime !== undefined) {
          if (body.manualEndTime === null || body.manualEndTime === '') {
            updated.manualEndTime = null;
          } else {
            const parsed = safeIso(body.manualEndTime);
            if (!parsed) {
              sendJson(res, 400, { error: 'Invalid CPB end date/time.' });
              return;
            }
            updated.manualEndTime = parsed;
          }
        }
        if (body.sex !== undefined) {
          const sex = String(body.sex).toLowerCase();
          if (!VALID_SEX.has(sex)) {
            sendJson(res, 400, { error: 'Sex must be male or female.' });
            return;
          }
          updated.sex = sex;
        }
        if (body.heightCm !== undefined) {
          const h = Number(body.heightCm);
          if (!Number.isFinite(h) || h < 50 || h > 250) {
            sendJson(res, 400, { error: 'Height must be between 50 and 250 cm.' });
            return;
          }
          updated.heightCm = h;
        }
        if (body.tbwKg !== undefined) {
          const w = Number(body.tbwKg);
          if (!Number.isFinite(w) || w < 10 || w > 250) {
            sendJson(res, 400, { error: 'Total body weight must be between 10 and 250 kg.' });
            return;
          }
          updated.tbwKg = w;
        }
        if (body.events !== undefined) {
          updated.events = normalizeEvents(body.events, updated.caseStartTime);
        }
        if (body.baselineActSec !== undefined) {
          const actCheck = normalizeActSec(body.baselineActSec);
          if (!actCheck.ok) {
            sendJson(res, 400, { error: actCheck.error });
            return;
          }
          updated.baselineActSec = actCheck.value;
        }
        if (body.protamineStartedAt !== undefined) {
          if (body.protamineStartedAt === null || body.protamineStartedAt === '') {
            updated.protamineStartedAt = null;
            updated.protamineSnapshotHeparinIu = null;
            updated.protamineSnapshotMg = null;
            updated.protamineSnapshotRounded10Mg = null;
            updated.protamineStartedByName = '';
            updated.protamineStartedByRole = '';
          } else {
            const parsed = safeIso(body.protamineStartedAt);
            if (!parsed) {
              sendJson(res, 400, { error: 'Invalid protamine start date/time.' });
              return;
            }
            updated.protamineStartedAt = parsed;
          }
        }
        if (body.protamineSnapshotHeparinIu !== undefined) {
          updated.protamineSnapshotHeparinIu = toNullableNum(body.protamineSnapshotHeparinIu);
        }
        if (body.protamineSnapshotMg !== undefined) {
          updated.protamineSnapshotMg = toNullableNum(body.protamineSnapshotMg);
        }
        if (body.protamineSnapshotRounded10Mg !== undefined) {
          updated.protamineSnapshotRounded10Mg = toNullableNum(body.protamineSnapshotRounded10Mg);
        }
        if (body.protamineStartedByName !== undefined) {
          updated.protamineStartedByName = clampString(String(body.protamineStartedByName || ''), 80);
        }
        if (body.protamineStartedByRole !== undefined) {
          updated.protamineStartedByRole = normalizeRole(body.protamineStartedByRole) || '';
        }
        if (body.postProtamineActSec !== undefined) {
          const postCheck = normalizeActSec(body.postProtamineActSec);
          if (!postCheck.ok) {
            sendJson(res, 400, { error: postCheck.error });
            return;
          }
          updated.postProtamineActSec = postCheck.value;
          if (postCheck.value === null) {
            updated.postProtamineActAt = null;
          } else if (body.postProtamineActAt === undefined) {
            updated.postProtamineActAt = new Date().toISOString();
          }
        }
        if (body.postProtamineActAt !== undefined) {
          updated.postProtamineActAt = body.postProtamineActAt
            ? safeIso(body.postProtamineActAt, null)
            : null;
        }

        updated.updatedAt = new Date().toISOString();
        const summarized = buildSheetCaseSummary(updated);

        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('updateCase', { case: summarized });
            const syncedCase = result.cases.find((c) => c.id === caseId) || summarized;
            broadcast('case_updated', caseId, 'google_sheets');
            sendJson(res, 200, {
              case: syncedCase,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        store.cases[idx] = summarized;
        persistStore();
        broadcast('case_updated', caseId, 'local');
        sendJson(res, 200, { case: summarized, cases: sortCases(store.cases), source: 'local' });
        return;
      }

      if (method === 'DELETE') {
        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('deleteCase', { caseId });
            broadcast('case_deleted', caseId, 'google_sheets');
            sendJson(res, 200, {
              deletedId: caseId,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        const [removed] = store.cases.splice(idx, 1);
        persistStore();
        broadcast('case_deleted', removed.id, 'local');
        sendJson(res, 200, { deletedId: removed.id, cases: sortCases(store.cases), source: 'local' });
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }

    // Doses collection route: /api/cases/:id/doses
    const dosesMatch = pathname.match(/^\/api\/cases\/([^/]+)\/doses$/);
    if (dosesMatch) {
      const caseId = safeDecodeParam(dosesMatch[1]);
      const idx = caseId ? store.cases.findIndex((c) => c.id === caseId) : -1;
      if (idx === -1) {
        sendJson(res, 404, { error: 'Case not found.' });
        return;
      }
      const found = store.cases[idx];

      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
        const normalized = normalizeDoseInput(body);
        if (normalized.error) {
          sendJson(res, 400, { error: normalized.error });
          return;
        }

        const nowIso = new Date().toISOString();
        const dose = {
          id: crypto.randomUUID(),
          ...normalized,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        const nextBaseline =
          dose.doseType === 'initial' && dose.preActSec !== null && !toNullableNum(found.baselineActSec)
            ? dose.preActSec
            : found.baselineActSec;
        const updatedCase = buildSheetCaseSummary({
          ...found,
          baselineActSec: nextBaseline,
          doses: sortDoses([...(found.doses || []), dose]),
          updatedAt: nowIso,
        });

        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('addDose', {
              caseId: updatedCase.id,
              pumpNumber: updatedCase.pumpNumber,
              pumpRemark: updatedCase.pumpRemark,
              dose,
              case: updatedCase,
            });
            const syncedCase = result.cases.find((c) => c.id === caseId) || updatedCase;
            broadcast('dose_added', caseId, 'google_sheets');
            sendJson(res, 201, {
              dose,
              case: syncedCase,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        store.cases[idx] = updatedCase;
        persistStore();
        broadcast('dose_added', caseId, 'local');
        sendJson(res, 201, {
          dose,
          case: updatedCase,
          cases: sortCases(store.cases),
          source: 'local',
        });
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }

    // Single dose route: /api/cases/:id/doses/:doseId
    const doseMatch = pathname.match(/^\/api\/cases\/([^/]+)\/doses\/([^/]+)$/);
    if (doseMatch) {
      const caseId = safeDecodeParam(doseMatch[1]);
      const doseId = safeDecodeParam(doseMatch[2]);
      const idx = caseId ? store.cases.findIndex((c) => c.id === caseId) : -1;
      if (idx === -1) {
        sendJson(res, 404, { error: 'Case not found.' });
        return;
      }
      const found = store.cases[idx];
      const doseIdx = doseId ? (found.doses || []).findIndex((d) => d.id === doseId) : -1;
      if (doseIdx === -1) {
        sendJson(res, 404, { error: 'Dose not found.' });
        return;
      }

      if (method === 'PATCH') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err.statusCode || 400, { error: err.message });
          return;
        }
        const existing = found.doses[doseIdx];
        const normalized = normalizeDoseInput(body, existing);
        if (normalized.error) {
          sendJson(res, 400, { error: normalized.error });
          return;
        }
        const nowIso = new Date().toISOString();
        const updatedDose = {
          ...existing,
          ...normalized,
          updatedAt: nowIso,
        };
        const nextDoses = [...found.doses];
        nextDoses[doseIdx] = updatedDose;
        const nextBaseline =
          updatedDose.doseType === 'initial' && updatedDose.preActSec !== null && !toNullableNum(found.baselineActSec)
            ? updatedDose.preActSec
            : found.baselineActSec;
        const updatedCase = buildSheetCaseSummary({
          ...found,
          baselineActSec: nextBaseline,
          doses: sortDoses(nextDoses),
          updatedAt: nowIso,
        });

        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('updateDose', {
              caseId: updatedCase.id,
              pumpNumber: updatedCase.pumpNumber,
              pumpRemark: updatedCase.pumpRemark,
              dose: updatedDose,
              case: updatedCase,
            });
            const syncedCase = result.cases.find((c) => c.id === caseId) || updatedCase;
            broadcast('dose_updated', caseId, 'google_sheets');
            sendJson(res, 200, {
              dose: updatedDose,
              case: syncedCase,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        store.cases[idx] = updatedCase;
        persistStore();
        broadcast('dose_updated', caseId, 'local');
        sendJson(res, 200, {
          dose: updatedDose,
          case: updatedCase,
          cases: sortCases(store.cases),
          source: 'local',
        });
        return;
      }

      if (method === 'DELETE') {
        const nowIso = new Date().toISOString();
        const updatedCase = buildSheetCaseSummary({
          ...found,
          doses: (found.doses || []).filter((d) => d.id !== doseId),
          updatedAt: nowIso,
        });

        if (syncConfig.scriptUrl) {
          try {
            const result = await sheetPost('deleteDose', {
              caseId: updatedCase.id,
              doseId,
              case: updatedCase,
            });
            const syncedCase = result.cases.find((c) => c.id === caseId) || updatedCase;
            broadcast('dose_deleted', caseId, 'google_sheets');
            sendJson(res, 200, {
              deletedDoseId: doseId,
              case: syncedCase,
              cases: result.cases,
              syncedAt: result.syncedAt,
              source: 'google_sheets',
            });
          } catch (err) {
            sendJson(res, 502, { error: `Google Sheet sync failed: ${err.message}` });
          }
          return;
        }

        store.cases[idx] = updatedCase;
        persistStore();
        broadcast('dose_deleted', caseId, 'local');
        sendJson(res, 200, {
          deletedDoseId: doseId,
          case: updatedCase,
          cases: sortCases(store.cases),
          source: 'local',
        });
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed.' });
      return;
    }

    // Unknown API route
    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'API endpoint not found.' });
      return;
    }

    // Static assets & SPA fallback
    if (method === 'GET' || method === 'HEAD') {
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch {
        sendJson(res, 400, { error: 'Invalid path.' });
        return;
      }
      const relative = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, relative);
      const isInsidePublic =
        resolved === PUBLIC_DIR || resolved.startsWith(`${PUBLIC_DIR}${path.sep}`);

      if (isInsidePublic && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        sendFile(res, resolved);
        return;
      }

      sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8');
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('Server error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error.' });
      } else {
        res.end();
      }
    });
  });

  server.locals = {
    closeSse: () => {
      clearInterval(heartbeat);
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore closed sockets
        }
      }
      sseClients.clear();
    },
  };

  return server;
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const server = createApp();
  server.listen(port, host, () => {
    console.log(`PRODOSE CPB server listening on http://localhost:${port}`);
    for (const ip of getLanAddresses()) {
      console.log(`  LAN access (phones/tablets on same Wi-Fi): http://${ip}:${port}`);
    }
  });
}
