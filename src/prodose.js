/**
 * Strict iterative PRODOSE 2-compartment heparin decay & 1:1 protamine model.
 * Reference: Miles et al., PLoS Med 2021;18(6):e1003658 (NCT03532594).
 *
 * Uses the corrected slow-compartment decay exponent:
 *   C_t = C_0 * [0.1 * 0.5^(t / 10) + 0.9 * 0.5^(t / t_half(C_0))]
 * where t_half(C_0) = 26 + 0.323 * (C_0 / W_eff) in minutes,
 * and W_eff = min(TBW_kg, Devine_IBW_kg).
 */

export const VALID_ROLES = ['Anaesthetist', 'Perfusionist'];

export const VALID_EVENT_TYPES = [
  'heparin_loading',
  'bypass_on',
  'bypass_off',
  'xclamp_on',
  'xclamp_off',
  'circ_arrest_on',
  'circ_arrest_off',
  'acp_on',
  'acp_off',
  'rewarm',
];

export const EVENT_TYPE_LABELS = {
  heparin_loading: 'Heparin Loading',
  bypass_on: 'Bypass ON',
  bypass_off: 'Bypass OFF',
  xclamp_on: 'Aortic Cross-Clamp ON',
  xclamp_off: 'Aortic Cross-Clamp OFF',
  circ_arrest_on: 'Circulatory Arrest ON',
  circ_arrest_off: 'Circulatory Arrest OFF',
  acp_on: 'ACP ON',
  acp_off: 'ACP OFF',
  rewarm: 'Rewarm',
};

export function calculateDuBoisBsaM2(heightCm, tbwKg) {
  const h = Number(heightCm);
  const w = Number(tbwKg);
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(w) || w <= 0) {
    return NaN;
  }
  return 0.007184 * Math.pow(w, 0.425) * Math.pow(h, 0.725);
}

export function calculateCaseEventDurations(events = [], evalTimeMs = Date.now()) {
  const evalMs = toMs(evalTimeMs);
  const validSet = new Set(VALID_EVENT_TYPES);
  const sortedEvents = (Array.isArray(events) ? events : [])
    .map((ev, index) => ({
      ev,
      index,
      ms: toMs(ev && ev.timestamp),
      eventType: String((ev && ev.eventType) || '').toLowerCase(),
    }))
    .filter((item) => validSet.has(item.eventType) && Number.isFinite(item.ms))
    .sort((a, b) => {
      if (a.ms !== b.ms) return a.ms - b.ms;
      const idA = String(a.ev.id ?? '');
      const idB = String(b.ev.id ?? '');
      if (idA !== idB) return idA.localeCompare(idB);
      return a.index - b.index;
    })
    .map((item) => item.ev);

  let heparinLoadingMs = null;
  let rewarmMs = null;
  const pairs = {
    bypass: { on: 'bypass_on', off: 'bypass_off' },
    crossClamp: { on: 'xclamp_on', off: 'xclamp_off' },
    circArrest: { on: 'circ_arrest_on', off: 'circ_arrest_off' },
    acp: { on: 'acp_on', off: 'acp_off' },
  };
  const trackers = {};
  for (const key of Object.keys(pairs)) {
    trackers[key] = {
      totalMs: 0,
      isActive: false,
      activeStartMs: null,
      completedRuns: 0,
      hasEvents: false,
    };
  }

  for (const ev of sortedEvents) {
    const ms = toMs(ev.timestamp);
    if (ev.eventType === 'heparin_loading') {
      heparinLoadingMs = ms;
      continue;
    }
    if (ev.eventType === 'rewarm') {
      rewarmMs = ms;
      continue;
    }
    for (const [key, spec] of Object.entries(pairs)) {
      const tr = trackers[key];
      if (ev.eventType === spec.on) {
        tr.hasEvents = true;
        if (!tr.isActive) {
          tr.isActive = true;
          tr.activeStartMs = ms;
        }
      } else if (ev.eventType === spec.off) {
        tr.hasEvents = true;
        if (tr.isActive && tr.activeStartMs !== null) {
          tr.totalMs += Math.max(0, ms - tr.activeStartMs);
          tr.completedRuns += 1;
          tr.isActive = false;
          tr.activeStartMs = null;
        }
      }
    }
  }

  const out = { sortedEvents, heparinLoadingMs, rewarmMs };
  for (const [key, tr] of Object.entries(trackers)) {
    let totalMs = tr.totalMs;
    if (tr.isActive && tr.activeStartMs !== null && Number.isFinite(evalMs)) {
      totalMs += Math.max(0, evalMs - tr.activeStartMs);
    }
    out[key] = {
      totalMs,
      totalMin: totalMs / 60000,
      isActive: tr.isActive,
      activeStartMs: tr.activeStartMs,
      completedRuns: tr.completedRuns,
      hasEvents: tr.hasEvents,
    };
  }
  return out;
}

export const VALID_DOSE_TYPES = ['initial', 'supplemental', 'prime', 'bolus'];

export const SHEET_CIPHER_PREFIX = '~';

export function shiftAlnum(input, delta) {
  const s = String(input ?? '');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      out += String.fromCharCode(48 + (((c - 48 + delta) % 10) + 10) % 10);
    } else if (c >= 65 && c <= 90) {
      out += String.fromCharCode(65 + (((c - 65 + delta) % 26) + 26) % 26);
    } else if (c >= 97 && c <= 122) {
      out += String.fromCharCode(97 + (((c - 97 + delta) % 26) + 26) % 26);
    } else {
      out += s[i];
    }
  }
  return out;
}

export function encodeSheetCell(value) {
  if (value === null || value === undefined || value === '') return '';
  return `${SHEET_CIPHER_PREFIX}${shiftAlnum(String(value), 1)}`;
}

export function decodeSheetCell(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  if (s.startsWith(SHEET_CIPHER_PREFIX)) {
    return shiftAlnum(s.slice(SHEET_CIPHER_PREFIX.length), -1);
  }
  return s;
}

export function getFiscalYearPrefix(dateInput = Date.now()) {
  const ms = toMs(dateInput);
  const d = Number.isFinite(ms) ? new Date(ms) : new Date();
  const year = d.getFullYear();
  const startYear = d.getMonth() >= 3 ? year : year - 1;
  const yyStart = String(((startYear % 100) + 100) % 100).padStart(2, '0');
  const yyEnd = String((((startYear + 1) % 100) + 100) % 100).padStart(2, '0');
  return `${yyStart}${yyEnd}`;
}

export function getDoseTypeLabel(type) {
  if (type === 'initial') return 'Initial Loading';
  if (type === 'supplemental') return 'Pre-CPB Supplemental';
  if (type === 'prime') return 'Pump Prime';
  return 'CPB Bolus';
}

export function getCaseBaselineActSec(caseObj) {
  if (!caseObj) return null;
  const sorted = sortDosesChronologically(caseObj.doses || []);
  for (const item of sorted) {
    if (String(item.dose.doseType || '').toLowerCase() === 'initial') {
      const act = Number(item.dose.preActSec);
      if (Number.isFinite(act) && act > 0) {
        return Math.round(act);
      }
    }
  }
  const fallback = Number(caseObj.baselineActSec);
  if (Number.isFinite(fallback) && fallback > 0) {
    return Math.round(fallback);
  }
  return null;
}

export function validatePumpNumber(value, prefixOverride = null) {
  if (value === null || value === undefined || value === '') {
    return { ok: false, error: 'Pump number is required (0 to 9999).' };
  }
  const raw = String(value).trim();
  let prefix;
  let seqStr;

  const compoundMatch = raw.match(/^(\d{4})-(\d+)$/);
  if (compoundMatch) {
    prefix = compoundMatch[1];
    seqStr = compoundMatch[2];
  } else if (/^\d+$/.test(raw)) {
    seqStr = raw;
    if (prefixOverride !== null && prefixOverride !== undefined && String(prefixOverride).trim() !== '') {
      const cleanPrefix = String(prefixOverride).trim();
      if (!/^\d{4}$/.test(cleanPrefix)) {
        return { ok: false, error: 'Financial-year prefix must be 4 digits (e.g. 2627).' };
      }
      prefix = cleanPrefix;
    } else {
      prefix = getFiscalYearPrefix();
    }
  } else {
    return {
      ok: false,
      error: 'Pump number must be a whole number from 0 to 9999 (or format 2627-42).',
    };
  }

  const seq = Number(seqStr);
  if (!Number.isInteger(seq) || seq < 0 || seq > 9999) {
    return { ok: false, error: 'Pump number sequence must be between 0 and 9999.' };
  }

  return {
    ok: true,
    pumpPrefix: prefix,
    pumpSeq: seq,
    pumpNumber: `${prefix}-${seq}`,
  };
}

export function formatPumpRemark(pumpNumber, caseStartTimeIso) {
  const ms = toMs(caseStartTimeIso);
  if (!Number.isFinite(ms)) {
    return `Pump #${pumpNumber}`;
  }
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
  return `Pump #${pumpNumber} · ${stamp}`;
}

export function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

export function calculateDevineIbwKg(sex, heightCm) {
  const h = Number(heightCm);
  if (!Number.isFinite(h) || h <= 0) {
    return NaN;
  }
  const heightIn = h / 2.54;
  const base = String(sex).toLowerCase() === 'female' ? 45.5 : 50.0;
  return base + 2.3 * (heightIn - 60.0);
}

export function calculateEffectiveWeightKg(sex, heightCm, tbwKg) {
  const tbw = Number(tbwKg);
  const ibwRaw = calculateDevineIbwKg(sex, heightCm);
  const ibwKg = Number.isFinite(ibwRaw) ? Math.max(1, ibwRaw) : NaN;
  const validTbw = Number.isFinite(tbw) && tbw > 0;
  const effectiveWeightKg =
    validTbw && Number.isFinite(ibwKg) ? Math.min(tbw, ibwKg) : NaN;

  return {
    ibwKg: Number.isFinite(ibwRaw) ? ibwRaw : NaN,
    effectiveWeightKg,
    usedTbwCap: validTbw && Number.isFinite(ibwRaw) ? tbw < ibwRaw : false,
    obesityCaution: validTbw ? tbw > 120 : false,
  };
}

export function decaySingleInterval(c0, dtMin, effectiveWeightKg) {
  const safeDt = Math.max(0, dtMin);
  const tHalfMin = 26.0 + 0.323 * (c0 / effectiveWeightKg);
  const fastDecay = Math.pow(0.5, safeDt / 10.0);
  const slowDecay = Math.pow(0.5, safeDt / tHalfMin);
  const cEnd = c0 * (0.1 * fastDecay + 0.9 * slowDecay);
  return { tHalfMin, fastDecay, slowDecay, cEnd };
}

export function sortDosesChronologically(doses = []) {
  return doses
    .map((dose, index) => ({
      dose,
      index,
      administeredAtMs: toMs(
        dose.administeredAtMs !== undefined ? dose.administeredAtMs : dose.administeredAt
      ),
      doseIu: Number(dose.doseIu),
    }))
    .filter(
      (item) =>
        Number.isFinite(item.administeredAtMs) &&
        Number.isFinite(item.doseIu) &&
        item.doseIu > 0
    )
    .sort((a, b) => {
      if (a.administeredAtMs !== b.administeredAtMs) {
        return a.administeredAtMs - b.administeredAtMs;
      }
      const idA = String(a.dose.id ?? '');
      const idB = String(b.dose.id ?? '');
      if (idA !== idB) {
        return idA.localeCompare(idB);
      }
      return a.index - b.index;
    });
}

export function calculateProdose({ sex, heightCm, tbwKg, doses = [], evalTimeMs }) {
  const weightInfo = calculateEffectiveWeightKg(sex, heightCm, tbwKg);
  const evalMs = toMs(evalTimeMs);
  const sorted = sortDosesChronologically(doses);

  const included = [];
  const futureDoses = [];
  for (const item of sorted) {
    if (Number.isFinite(evalMs) && item.administeredAtMs > evalMs) {
      futureDoses.push(item.dose);
    } else {
      included.push(item);
    }
  }

  const validWeights =
    Number.isFinite(weightInfo.effectiveWeightKg) && weightInfo.effectiveWeightKg > 0;
  const steps = [];
  let cPrev = 0;

  if (validWeights && Number.isFinite(evalMs)) {
    for (let i = 0; i < included.length; i += 1) {
      const current = included[i];
      const c0 = cPrev + current.doseIu;
      const nextAtMs =
        i + 1 < included.length ? included[i + 1].administeredAtMs : evalMs;
      const dtMin = Math.max(0, (nextAtMs - current.administeredAtMs) / 60000);
      const { tHalfMin, fastDecay, slowDecay, cEnd } = decaySingleInterval(
        c0,
        dtMin,
        weightInfo.effectiveWeightKg
      );

      steps.push({
        dose: current.dose,
        administeredAtMs: current.administeredAtMs,
        nextAtMs,
        cPrev,
        c0,
        dtMin,
        tHalfMin,
        fastDecay,
        slowDecay,
        cEnd,
      });
      cPrev = cEnd;
    }
  }

  const residualHeparinIu = validWeights && included.length > 0 ? cPrev : 0;
  const protamineMg = residualHeparinIu / 100.0;
  const protamineRounded10Mg =
    protamineMg > 0 ? Math.ceil(protamineMg / 10.0) * 10 : 0;
  const totalHeparinIu = included.reduce((sum, item) => sum + item.doseIu, 0);
  const initialItem =
    included.find((item) => item.dose.doseType === 'initial') || included[0] || null;
  const initialHeparinIu = initialItem ? initialItem.doseIu : 0;
  const currentHalfLifeMin =
    steps.length > 0 ? steps[steps.length - 1].tHalfMin : 26.0;
  const protamineToInitialRatio =
    initialHeparinIu > 0 ? protamineMg / (initialHeparinIu / 100.0) : 0;
  const protamineToTotalRatio =
    totalHeparinIu > 0 ? protamineMg / (totalHeparinIu / 100.0) : 0;

  return {
    ...weightInfo,
    bsaM2: calculateDuBoisBsaM2(heightCm, tbwKg),
    residualHeparinIu,
    protamineMg,
    protamineRounded10Mg,
    totalHeparinIu,
    initialHeparinIu,
    currentHalfLifeMin,
    protamineToInitialRatio,
    protamineToTotalRatio,
    steps,
    futureDoses,
    evalTimeMs: evalMs,
    suggestedInitialDoseIu:
      Number.isFinite(Number(tbwKg)) && Number(tbwKg) > 0
        ? Math.round((Number(tbwKg) * 300) / 500) * 500
        : 0,
  };
}

export function buildDecayCurvePoints({
  sex,
  heightCm,
  tbwKg,
  doses = [],
  evalTimeMs,
  samplesPerInterval = 24,
}) {
  const result = calculateProdose({ sex, heightCm, tbwKg, doses, evalTimeMs });
  if (!result.steps.length || !Number.isFinite(result.effectiveWeightKg)) {
    return [];
  }

  const points = [];
  for (let i = 0; i < result.steps.length; i += 1) {
    const step = result.steps[i];
    points.push({
      tMs: step.administeredAtMs,
      heparinIu: step.cPrev,
      kind: i === 0 ? 'baseline' : 'bolus_pre',
    });
    points.push({
      tMs: step.administeredAtMs,
      heparinIu: step.c0,
      kind: 'bolus_post',
      doseType: step.dose.doseType,
      doseIu: step.dose.doseIu,
    });

    const spanMs = step.nextAtMs - step.administeredAtMs;
    if (spanMs > 0) {
      const n = Math.max(2, samplesPerInterval);
      for (let s = 1; s < n; s += 1) {
        const frac = s / n;
        const tMs = step.administeredAtMs + spanMs * frac;
        const dtMin = (spanMs * frac) / 60000;
        const { cEnd } = decaySingleInterval(
          step.c0,
          dtMin,
          result.effectiveWeightKg
        );
        points.push({
          tMs,
          heparinIu: cEnd,
          kind: 'sample',
        });
      }
    }

    if (i === result.steps.length - 1) {
      points.push({
        tMs: step.nextAtMs,
        heparinIu: step.cEnd,
        kind: 'eval',
      });
    }
  }

  return points;
}

export function formatDateTimeLocal(value, includeSeconds = false) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
  return includeSeconds ? `${base}:${pad(d.getSeconds())}` : base;
}

export function parseDateTimeLocal(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const parsed = new Date(value);
  const ms = parsed.getTime();
  return Number.isFinite(ms) ? parsed.toISOString() : null;
}

export function formatLocalDateYmd(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatTimeHm(value) {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function resolveDoseDateYmd(choice, nowMs = Date.now()) {
  const baseMs = toMs(nowMs);
  const d = new Date(Number.isFinite(baseMs) ? baseMs : Date.now());
  const norm = String(choice || 'today').trim().toLowerCase();
  if (norm === 'yesterday') {
    const y = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    return formatLocalDateYmd(y.getTime());
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(norm)) {
    return norm;
  }
  return formatLocalDateYmd(d.getTime());
}

export function detectDoseDateChoice(value, nowMs = Date.now()) {
  const ymd = formatLocalDateYmd(value);
  if (!ymd) return 'today';
  if (ymd === resolveDoseDateYmd('today', nowMs)) return 'today';
  if (ymd === resolveDoseDateYmd('yesterday', nowMs)) return 'yesterday';
  return ymd;
}

export function parseDoseDateAndTime(dateChoice, timeStr, nowMs = Date.now()) {
  const raw = String(timeStr ?? '').trim();
  if (!raw) return null;
  let hh;
  let mm;
  const colonMatch = raw.match(/^(\d{1,2})[:.](\d{2})$/);
  const compactMatch = raw.match(/^(\d{2})(\d{2})$/);
  if (colonMatch) {
    hh = Number(colonMatch[1]);
    mm = Number(colonMatch[2]);
  } else if (compactMatch) {
    hh = Number(compactMatch[1]);
    mm = Number(compactMatch[2]);
  } else {
    return null;
  }
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  const dateYmd = resolveDoseDateYmd(dateChoice, nowMs);
  const parts = dateYmd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) return null;
  const [year, month, day] = parts;
  const localDate = new Date(year, month - 1, day, hh, mm, 0, 0);
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day ||
    !Number.isFinite(localDate.getTime())
  ) {
    return null;
  }
  const pad = (n) => String(n).padStart(2, '0');
  return {
    iso: localDate.toISOString(),
    normalizedTime: `${pad(hh)}:${pad(mm)}`,
    dateYmd,
  };
}

function fmtSummaryDateTime(iso) {
  const ms = toMs(iso);
  if (!Number.isFinite(ms)) return '-';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function fmtSummaryDuration(tr) {
  if (!tr || !tr.hasEvents) return '-';
  const totalSec = Math.floor(Math.max(0, tr.totalMs) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s${tr.isActive ? ' (ON)' : ''}`;
}

function fmtSummaryNum(val, decimals = 0) {
  if (!Number.isFinite(Number(val))) return '-';
  return Number(val).toFixed(decimals);
}

function fmtSummaryAuthor(name, role) {
  if (name && role) return `${name} (${role})`;
  return name || role || '-';
}

function escMdCell(val) {
  return String(val ?? '-').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function buildCaseSummaryMarkdown(caseObj, evalTimeMs = Date.now()) {
  if (!caseObj) return '';
  const evalMs = toMs(evalTimeMs);
  const safeEvalMs = Number.isFinite(evalMs) ? evalMs : Date.now();
  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: safeEvalMs,
  });
  const durations = calculateCaseEventDurations(caseObj.events || [], safeEvalMs);
  const baselineAct = getCaseBaselineActSec(caseObj);
  const postProtAct =
    caseObj.postProtamineActSec !== null &&
    caseObj.postProtamineActSec !== undefined &&
    Number.isFinite(Number(caseObj.postProtamineActSec)) &&
    Number(caseObj.postProtamineActSec) > 0
      ? Math.round(Number(caseObj.postProtamineActSec))
      : null;
  const actDelta = baselineAct !== null && postProtAct !== null ? postProtAct - baselineAct : null;
  const actDeltaPct =
    actDelta !== null && baselineAct > 0 ? (actDelta / baselineAct) * 100 : null;
  const remark = caseObj.pumpRemark || formatPumpRemark(caseObj.pumpNumber, caseObj.caseStartTime);
  const protStarted = Boolean(caseObj.protamineStartedAt);

  const lines = [
    `# PRODOSE CPB Case Summary — Pump #${caseObj.pumpNumber}`,
    '',
    `- **Case Remark:** ${remark}`,
    `- **Status:** ${caseObj.status === 'completed' ? 'Completed' : 'Active'}`,
    `- **Mode:** ${caseObj.timeMode === 'manual' ? 'Artificial Time' : 'Real-Time'}`,
    `- **Started:** ${fmtSummaryDateTime(caseObj.caseStartTime)}`,
    `- **Evaluation Time:** ${fmtSummaryDateTime(safeEvalMs)}`,
    `- **Created By:** ${fmtSummaryAuthor(caseObj.createdByName, caseObj.createdByRole)}`,
    `- **Generated At:** ${fmtSummaryDateTime(Date.now())}`,
    '',
    '## Patient Parameters',
    '',
    '| Parameter | Value |',
    '| --- | --- |',
    `| Sex | ${caseObj.sex === 'female' ? 'Female' : 'Male'} |`,
    `| Height | ${fmtSummaryNum(caseObj.heightCm, 1)} cm (${fmtSummaryNum(Number(caseObj.heightCm) / 2.54, 1)} in) |`,
    `| Total Body Weight | ${fmtSummaryNum(caseObj.tbwKg, 1)} kg |`,
    `| Devine IBW | ${fmtSummaryNum(calc.ibwKg, 1)} kg |`,
    `| Effective Weight (W_eff) | ${fmtSummaryNum(calc.effectiveWeightKg, 1)} kg${calc.usedTbwCap ? ' (TBW < IBW cap)' : ''} |`,
    `| BSA (Du Bois) | ${Number.isFinite(calc.bsaM2) ? `${fmtSummaryNum(calc.bsaM2, 2)} m²` : '-'} |`,
    '',
    '## Current PRODOSE Reversal Readout',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Estimated Residual Heparin | ${Math.round(calc.residualHeparinIu).toLocaleString('en-US')} IU |`,
    `| Protamine Required (1:1) | ${fmtSummaryNum(calc.protamineMg, 1)} mg |`,
    `| Rounded Up (10 mg) | ${calc.protamineRounded10Mg} mg |`,
    `| Total Heparin Given | ${Math.round(calc.totalHeparinIu).toLocaleString('en-US')} IU |`,
    `| Initial Dose | ${Math.round(calc.initialHeparinIu).toLocaleString('en-US')} IU |`,
    `| Current t1/2 | ${fmtSummaryNum(calc.currentHalfLifeMin, 1)} min |`,
    `| Protamine : Initial Ratio | ${fmtSummaryNum(calc.protamineToInitialRatio, 2)} : 1 |`,
    '',
    '## Protamine Reversal & Pre/Post-Bypass ACT Comparison',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Protamine Started At | ${protStarted ? fmtSummaryDateTime(caseObj.protamineStartedAt) : 'Not started'} |`,
    `| Started By | ${protStarted ? fmtSummaryAuthor(caseObj.protamineStartedByName, caseObj.protamineStartedByRole) : '-'} |`,
    `| Final Heparin Snapshot | ${protStarted && caseObj.protamineSnapshotHeparinIu !== null && caseObj.protamineSnapshotHeparinIu !== undefined ? `${Math.round(Number(caseObj.protamineSnapshotHeparinIu)).toLocaleString('en-US')} IU` : '-'} |`,
    `| Protamine Dose Snapshot (1:1) | ${protStarted && caseObj.protamineSnapshotMg !== null && caseObj.protamineSnapshotMg !== undefined ? `${fmtSummaryNum(caseObj.protamineSnapshotMg, 1)} mg (rounded ${caseObj.protamineSnapshotRounded10Mg ?? '-'} mg)` : '-'} |`,
    `| Pre-Heparin Baseline ACT | ${baselineAct !== null ? `${baselineAct} s` : 'Not recorded'} |`,
    `| Post-Protamine ACT | ${postProtAct !== null ? `${postProtAct} s` : 'Not recorded'} |`,
    `| ACT Change (Post − Baseline) | ${actDelta !== null ? `${actDelta >= 0 ? '+' : ''}${actDelta} s (${actDeltaPct >= 0 ? '+' : ''}${actDeltaPct.toFixed(1)}%)` : '-'} |`,
    '',
    '## Heparin Administration & ACT Log',
    '',
  ];

  const sortedDoses = sortDosesChronologically(caseObj.doses || []);
  if (sortedDoses.length === 0) {
    lines.push('_No heparin doses recorded._', '');
  } else {
    lines.push(
      '| # | Time | Type | Dose (IU) | Pre-Dose ACT (s) | 3-Min Post-Dose ACT (s) | Note | Clinician |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    sortedDoses.forEach((item, idx) => {
      const d = item.dose;
      const preAct = Number.isFinite(Number(d.preActSec)) && Number(d.preActSec) > 0 ? `${Math.round(Number(d.preActSec))} s` : '-';
      const postAct = Number.isFinite(Number(d.postActSec)) && Number(d.postActSec) > 0 ? `${Math.round(Number(d.postActSec))} s` : '-';
      lines.push(
        `| ${idx + 1} | ${escMdCell(fmtSummaryDateTime(d.administeredAt))} | ${escMdCell(getDoseTypeLabel(d.doseType))} | ${Math.round(Number(d.doseIu) || 0).toLocaleString('en-US')} | ${preAct} | ${postAct} | ${escMdCell(d.note || '-')} | ${escMdCell(fmtSummaryAuthor(d.recordedByName, d.recordedByRole))} |`
      );
    });
    lines.push('');
  }

  lines.push(
    '## CPB Operative Timings & Key Events',
    '',
    '| Interval | Duration |',
    '| --- | --- |',
    `| Heparin Loading Time | ${durations.heparinLoadingMs !== null ? fmtSummaryDateTime(durations.heparinLoadingMs) : '-'} |`,
    `| Bypass Time | ${fmtSummaryDuration(durations.bypass)} |`,
    `| Aortic Cross-Clamp Time | ${fmtSummaryDuration(durations.crossClamp)} |`,
    `| Circulatory Arrest Time | ${fmtSummaryDuration(durations.circArrest)} |`,
    `| ACP Time | ${fmtSummaryDuration(durations.acp)} |`,
    ''
  );

  if (durations.sortedEvents.length === 0) {
    lines.push('_No CPB key events recorded._', '');
  } else {
    lines.push('| # | Time | Event | Clinician |', '| --- | --- | --- | --- |');
    durations.sortedEvents.forEach((ev, idx) => {
      lines.push(
        `| ${idx + 1} | ${escMdCell(fmtSummaryDateTime(ev.timestamp))} | ${escMdCell(EVENT_TYPE_LABELS[ev.eventType] || ev.eventType)} | ${escMdCell(fmtSummaryAuthor(ev.recordedByName, ev.recordedByRole))} |`
      );
    });
    lines.push('');
  }

  lines.push('## Step-by-Step Strict Iterative PRODOSE Trace', '');
  if (calc.steps.length === 0) {
    lines.push('_No calculation intervals available._', '');
  } else {
    lines.push(
      '| # | C0 (prev + dose) | dt (min) | t1/2 (min) | Fast Decay | Slow Decay | Ct (IU) |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    );
    calc.steps.forEach((s, idx) => {
      lines.push(
        `| ${idx + 1} | ${Math.round(s.cPrev)} + ${Math.round(s.dose.doseIu)} = ${Math.round(s.c0)} | ${s.dtMin.toFixed(2)} | ${s.tHalfMin.toFixed(2)} | ${s.fastDecay.toFixed(4)} | ${s.slowDecay.toFixed(4)} | ${Math.round(s.cEnd).toLocaleString('en-US')} |`
      );
    });
    lines.push('');
  }

  if (calc.obesityCaution) {
    lines.push('> Caution: Total body weight exceeds 120 kg; verify reversal clinically with ACT/TEG.', '');
  }
  lines.push('_Reference: Strict iterative PRODOSE 2-compartment model (Miles et al., PLoS Med 2021;18(6):e1003658). Confirm clinical reversal with ACT/TEG._');
  return lines.join('\n');
}

function sanitizePdfText(value) {
  return String(value ?? '')
    .replace(/[·•]/g, '-')
    .replace(/[–—−]/g, '-')
    .replace(/²/g, '2')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/½/g, '1/2')
    .replace(/Δ/g, 'd')
    .replace(/×/g, 'x')
    .replace(/≈/g, '~')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function pdfEscape(str) {
  return sanitizePdfText(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapPdfLine(text, maxChars) {
  const s = sanitizePdfText(text);
  if (s.length <= maxChars) return [s];
  const words = s.split(' ');
  const out = [];
  let line = '';
  for (const w of words) {
    if (!line) {
      line = w;
    } else if (line.length + 1 + w.length <= maxChars) {
      line += ` ${w}`;
    } else {
      out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out;
}

export function buildCaseSummaryPdfBytes(caseObj, evalTimeMs = Date.now()) {
  const evalMs = toMs(evalTimeMs);
  const safeEvalMs = Number.isFinite(evalMs) ? evalMs : Date.now();
  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses || [],
    evalTimeMs: safeEvalMs,
  });
  const durations = calculateCaseEventDurations(caseObj.events || [], safeEvalMs);
  const baselineAct = getCaseBaselineActSec(caseObj);
  const postProtAct =
    caseObj.postProtamineActSec !== null &&
    caseObj.postProtamineActSec !== undefined &&
    Number.isFinite(Number(caseObj.postProtamineActSec)) &&
    Number(caseObj.postProtamineActSec) > 0
      ? Math.round(Number(caseObj.postProtamineActSec))
      : null;
  const actDelta = baselineAct !== null && postProtAct !== null ? postProtAct - baselineAct : null;
  const actDeltaPct =
    actDelta !== null && baselineAct > 0 ? (actDelta / baselineAct) * 100 : null;
  const protStarted = Boolean(caseObj.protamineStartedAt);

  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN = 40;
  const pages = [];
  let ops = [];
  let y = 0;

  function startPage(isFirst) {
    ops = [];
    if (isFirst) {
      ops.push('0.043 0.478 0.459 rg', `0 ${PAGE_H - 76} ${PAGE_W} 76 re f`);
      ops.push(
        `BT /F2 17 Tf 1 1 1 rg ${MARGIN} ${PAGE_H - 36} Td (${pdfEscape('PRODOSE CPB - CASE SUMMARY')}) Tj ET`
      );
      ops.push(
        `BT /F1 10 Tf 0.90 0.96 0.96 rg ${MARGIN} ${PAGE_H - 56} Td (${pdfEscape(`Pump #${caseObj.pumpNumber}  |  Generated ${fmtSummaryDateTime(Date.now())}`)}) Tj ET`
      );
      y = PAGE_H - 96;
    } else {
      ops.push(
        `BT /F2 10 Tf 0.32 0.40 0.47 rg ${MARGIN} ${PAGE_H - 38} Td (${pdfEscape(`PRODOSE CPB Case Summary - Pump #${caseObj.pumpNumber} (cont.)`)}) Tj ET`
      );
      ops.push('0.86 0.89 0.92 RG 0.6 w', `${MARGIN} ${PAGE_H - 46} m ${PAGE_W - MARGIN} ${PAGE_H - 46} l S`);
      y = PAGE_H - 68;
    }
    pages.push(ops);
  }

  function ensureSpace(heightNeeded) {
    if (y - heightNeeded < 62) {
      startPage(false);
    }
  }

  function drawSectionHeading(title) {
    ensureSpace(28);
    y -= 6;
    ops.push('0.114 0.373 0.655 RG 1.2 w', `${MARGIN} ${y - 4} m ${PAGE_W - MARGIN} ${y - 4} l S`);
    ops.push(
      `BT /F2 11 Tf 0.059 0.137 0.200 rg ${MARGIN} ${y} Td (${pdfEscape(title)}) Tj ET`
    );
    y -= 18;
  }

  function drawTextLine(text, { font = 'F1', size = 9, color = '0.059 0.137 0.200', indent = 0, step = 13, maxChars = 98 } = {}) {
    const wrapped = wrapPdfLine(text, maxChars);
    for (const part of wrapped) {
      ensureSpace(step + 2);
      ops.push(
        `BT /${font} ${size} Tf ${color} rg ${MARGIN + indent} ${y} Td (${pdfEscape(part)}) Tj ET`
      );
      y -= step;
    }
  }

  startPage(true);

  // KPI highlight box
  const boxTop = y;
  ops.push('0.918 0.949 0.984 rg', `${MARGIN} ${boxTop - 52} ${PAGE_W - MARGIN * 2} 52 re f`);
  ops.push('0.741 0.835 0.941 RG 0.8 w', `${MARGIN} ${boxTop - 52} ${PAGE_W - MARGIN * 2} 52 re S`);
  const kpiHep = `${Math.round(protStarted && caseObj.protamineSnapshotHeparinIu != null ? Number(caseObj.protamineSnapshotHeparinIu) : calc.residualHeparinIu).toLocaleString('en-US')} IU`;
  const kpiProt = `${fmtSummaryNum(protStarted && caseObj.protamineSnapshotMg != null ? Number(caseObj.protamineSnapshotMg) : calc.protamineMg, 1)} mg`;
  const kpiRound = `${protStarted && caseObj.protamineSnapshotRounded10Mg != null ? caseObj.protamineSnapshotRounded10Mg : calc.protamineRounded10Mg} mg`;
  const kpiAct = `${baselineAct !== null ? `${baselineAct}s` : '-'} -> ${postProtAct !== null ? `${postProtAct}s` : '-'}`;
  const cols = [MARGIN + 12, MARGIN + 150, MARGIN + 280, MARGIN + 395];
  const labels = [
    protStarted ? 'FINAL HEPARIN (SNAPSHOT)' : 'RESIDUAL HEPARIN',
    'PROTAMINE (1:1)',
    'ROUNDED UP 10 MG',
    'ACT (BASE -> POST)',
  ];
  const vals = [kpiHep, kpiProt, kpiRound, kpiAct];
  for (let i = 0; i < 4; i += 1) {
    ops.push(`BT /F2 7 Tf 0.32 0.40 0.47 rg ${cols[i]} ${boxTop - 18} Td (${pdfEscape(labels[i])}) Tj ET`);
    ops.push(`BT /F2 12 Tf 0.059 0.137 0.200 rg ${cols[i]} ${boxTop - 37} Td (${pdfEscape(vals[i])}) Tj ET`);
  }
  y = boxTop - 68;

  drawSectionHeading('1. Case Overview & Patient Parameters');
  drawTextLine(`Remark: ${caseObj.pumpRemark || formatPumpRemark(caseObj.pumpNumber, caseObj.caseStartTime)}`);
  drawTextLine(`Status: ${caseObj.status === 'completed' ? 'Completed' : 'Active'}   |   Mode: ${caseObj.timeMode === 'manual' ? 'Artificial Time' : 'Real-Time'}   |   Started: ${fmtSummaryDateTime(caseObj.caseStartTime)}`);
  drawTextLine(`Created By: ${fmtSummaryAuthor(caseObj.createdByName, caseObj.createdByRole)}   |   Eval Time: ${fmtSummaryDateTime(safeEvalMs)}`);
  drawTextLine(`Sex: ${caseObj.sex === 'female' ? 'Female' : 'Male'}   |   Height: ${fmtSummaryNum(caseObj.heightCm, 1)} cm   |   TBW: ${fmtSummaryNum(caseObj.tbwKg, 1)} kg   |   BSA (Du Bois): ${Number.isFinite(calc.bsaM2) ? `${fmtSummaryNum(calc.bsaM2, 2)} m2` : '-'}`);
  drawTextLine(`Devine IBW: ${fmtSummaryNum(calc.ibwKg, 1)} kg   |   Effective Weight (Weff): ${fmtSummaryNum(calc.effectiveWeightKg, 1)} kg${calc.usedTbwCap ? ' (TBW < IBW cap)' : ''}`);
  drawTextLine(`Total Heparin: ${Math.round(calc.totalHeparinIu).toLocaleString('en-US')} IU   |   Initial Dose: ${Math.round(calc.initialHeparinIu).toLocaleString('en-US')} IU   |   Current t1/2: ${fmtSummaryNum(calc.currentHalfLifeMin, 1)} min`);

  drawSectionHeading('2. Protamine Reversal & Pre/Post-Bypass ACT Comparison');
  drawTextLine(`Protamine Started: ${protStarted ? `${fmtSummaryDateTime(caseObj.protamineStartedAt)} by ${fmtSummaryAuthor(caseObj.protamineStartedByName, caseObj.protamineStartedByRole)}` : 'Not started'}`);
  if (protStarted) {
    drawTextLine(`Snapshot Residual Heparin: ${Math.round(Number(caseObj.protamineSnapshotHeparinIu) || 0).toLocaleString('en-US')} IU   |   Protamine 1:1: ${fmtSummaryNum(caseObj.protamineSnapshotMg, 1)} mg (rounded ${caseObj.protamineSnapshotRounded10Mg ?? '-'} mg)`);
  }
  drawTextLine(`Pre-Heparin Baseline ACT: ${baselineAct !== null ? `${baselineAct} s` : 'Not recorded'}   |   Post-Protamine ACT: ${postProtAct !== null ? `${postProtAct} s` : 'Not recorded'}`);
  drawTextLine(`ACT Change (Post - Baseline): ${actDelta !== null ? `${actDelta >= 0 ? '+' : ''}${actDelta} s (${actDeltaPct >= 0 ? '+' : ''}${actDeltaPct.toFixed(1)}%)` : '-'}`);

  drawSectionHeading('3. Heparin Administration & ACT Log');
  const sortedDoses = sortDosesChronologically(caseObj.doses || []);
  if (sortedDoses.length === 0) {
    drawTextLine('No heparin doses recorded.', { color: '0.32 0.40 0.47' });
  } else {
    drawTextLine('Time              Type                   Dose(IU)  PreACT  3mACT  Clinician', { font: 'F3', size: 8, color: '0.32 0.40 0.47', step: 11, maxChars: 110 });
    sortedDoses.forEach((item) => {
      const d = item.dose;
      const tStr = fmtSummaryDateTime(d.administeredAt).padEnd(18, ' ');
      const tyStr = getDoseTypeLabel(d.doseType).slice(0, 21).padEnd(23, ' ');
      const iuStr = String(Math.round(Number(d.doseIu) || 0)).padStart(8, ' ') + '  ';
      const preStr = (Number.isFinite(Number(d.preActSec)) && Number(d.preActSec) > 0 ? `${Math.round(Number(d.preActSec))}s` : '-').padEnd(8, ' ');
      const postStr = (Number.isFinite(Number(d.postActSec)) && Number(d.postActSec) > 0 ? `${Math.round(Number(d.postActSec))}s` : '-').padEnd(7, ' ');
      const auth = fmtSummaryAuthor(d.recordedByName, d.recordedByRole).slice(0, 22);
      drawTextLine(`${tStr}${tyStr}${iuStr}${preStr}${postStr}${auth}`, { font: 'F3', size: 7.5, step: 11, maxChars: 120 });
      if (d.note) {
        drawTextLine(`  Note: ${d.note}`, { font: 'F1', size: 7.5, color: '0.32 0.40 0.47', step: 10, maxChars: 105 });
      }
    });
  }

  drawSectionHeading('4. CPB Operative Timings & Key Events');
  drawTextLine(`Heparin Loading: ${durations.heparinLoadingMs !== null ? fmtSummaryDateTime(durations.heparinLoadingMs) : '-'}   |   Bypass: ${fmtSummaryDuration(durations.bypass)}   |   Cross-Clamp: ${fmtSummaryDuration(durations.crossClamp)}`);
  drawTextLine(`Circ. Arrest: ${fmtSummaryDuration(durations.circArrest)}   |   ACP: ${fmtSummaryDuration(durations.acp)}`);
  if (durations.sortedEvents.length === 0) {
    drawTextLine('No CPB key events recorded.', { color: '0.32 0.40 0.47' });
  } else {
    durations.sortedEvents.forEach((ev, idx) => {
      drawTextLine(
        `${idx + 1}. ${fmtSummaryDateTime(ev.timestamp)}  -  ${EVENT_TYPE_LABELS[ev.eventType] || ev.eventType}  (${fmtSummaryAuthor(ev.recordedByName, ev.recordedByRole)})`,
        { font: 'F3', size: 7.5, step: 11, maxChars: 110 }
      );
    });
  }

  drawSectionHeading('5. Step-by-Step PRODOSE Trace');
  if (calc.steps.length === 0) {
    drawTextLine('No calculation intervals available.', { color: '0.32 0.40 0.47' });
  } else {
    drawTextLine('#   C0 (IU)         dt(m)   t1/2(m)   Fast     Slow     Ct (IU)', { font: 'F3', size: 8, color: '0.32 0.40 0.47', step: 11, maxChars: 110 });
    calc.steps.forEach((s, idx) => {
      const line = `${String(idx + 1).padEnd(4, ' ')}${String(Math.round(s.c0)).padEnd(16, ' ')}${s.dtMin.toFixed(1).padEnd(8, ' ')}${s.tHalfMin.toFixed(1).padEnd(10, ' ')}${s.fastDecay.toFixed(4).padEnd(9, ' ')}${s.slowDecay.toFixed(4).padEnd(9, ' ')}${Math.round(s.cEnd)}`;
      drawTextLine(line, { font: 'F3', size: 7.5, step: 11, maxChars: 110 });
    });
  }

  if (calc.obesityCaution) {
    y -= 4;
    drawTextLine('Caution: Total body weight exceeds 120 kg; verify reversal with ACT/TEG.', { font: 'F2', size: 8.5, color: '0.486 0.208 0.016' });
  }

  // Footers
  const totalPages = pages.length;
  for (let p = 0; p < totalPages; p += 1) {
    pages[p].push('0.86 0.89 0.92 RG 0.5 w', `${MARGIN} 42 m ${PAGE_W - MARGIN} 42 l S`);
    pages[p].push(
      `BT /F1 7.5 Tf 0.45 0.52 0.58 rg ${MARGIN} 28 Td (${pdfEscape('Strict iterative PRODOSE model (Miles et al., PLoS Med 2021). Confirm reversal clinically with ACT/TEG.')}) Tj ET`
    );
    pages[p].push(
      `BT /F1 7.5 Tf 0.45 0.52 0.58 rg ${PAGE_W - MARGIN - 54} 28 Td (${pdfEscape(`Page ${p + 1} of ${totalPages}`)}) Tj ET`
    );
  }

  // Assemble PDF 1.4 objects
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj('');
  const pagesId = addObj('');
  const f1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const f2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const f3Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');

  const pageIds = [];
  const encoder = new TextEncoder();
  for (const pOps of pages) {
    const stream = pOps.join('\n');
    const streamLen = encoder.encode(stream).length;
    const contentId = addObj(`<< /Length ${streamLen} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R /F3 ${f3Id} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(encoder.encode(pdf).length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = encoder.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return encoder.encode(pdf);
}
