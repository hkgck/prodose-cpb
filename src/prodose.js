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

  const out = { sortedEvents, heparinLoadingMs };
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

export function validatePumpNumber(value) {
  if (value === null || value === undefined || value === '') {
    return { ok: false, error: 'Pump number is required (whole number from 0 to 1000).' };
  }
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: 'Pump number must be a whole number from 0 to 1000.' };
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 0 || num > 1000) {
    return { ok: false, error: 'Pump number must be between 0 and 1000.' };
  }
  return { ok: true, pumpNumber: num };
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
