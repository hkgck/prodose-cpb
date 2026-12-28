import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDecayCurvePoints,
  calculateCaseEventDurations,
  calculateDevineIbwKg,
  calculateDuBoisBsaM2,
  calculateEffectiveWeightKg,
  calculateProdose,
  formatPumpRemark,
  validatePumpNumber,
} from '../src/prodose.js';

test('validatePumpNumber accepts integers 0-1000 and rejects invalid values', () => {
  assert.deepEqual(validatePumpNumber(0), { ok: true, pumpNumber: 0 });
  assert.deepEqual(validatePumpNumber('42'), { ok: true, pumpNumber: 42 });
  assert.deepEqual(validatePumpNumber(1000), { ok: true, pumpNumber: 1000 });

  for (const bad of [-1, 1001, 12.5, '12.5', '', '   ', 'abc', null, undefined, '1e2']) {
    assert.equal(validatePumpNumber(bad).ok, false, `expected ${String(bad)} to be invalid`);
  }
});

test('formatPumpRemark includes pump number and formatted start date/time', () => {
  const iso = new Date(2026, 11, 28, 8, 15, 0).toISOString();
  assert.equal(formatPumpRemark(42, iso), 'Pump #42 · 2026-12-28 08:15');
  assert.equal(formatPumpRemark(0, iso), 'Pump #0 · 2026-12-28 08:15');
});

test('Devine IBW matches reference values for male and female', () => {
  const maleIbw = calculateDevineIbwKg('male', 175);
  assert.ok(Math.abs(maleIbw - 70.46) < 0.05, `expected ~70.46, got ${maleIbw}`);

  const femaleIbw = calculateDevineIbwKg('female', 165);
  assert.ok(Math.abs(femaleIbw - 56.91) < 0.05, `expected ~56.91, got ${femaleIbw}`);
});

test('effective weight caps at TBW when TBW < IBW and flags obesity > 120 kg', () => {
  const light = calculateEffectiveWeightKg('male', 180, 62);
  assert.equal(light.effectiveWeightKg, 62);
  assert.equal(light.usedTbwCap, true);
  assert.equal(light.obesityCaution, false);

  const heavy = calculateEffectiveWeightKg('male', 175, 130);
  assert.equal(heavy.usedTbwCap, false);
  assert.equal(heavy.obesityCaution, true);
  assert.ok(Math.abs(heavy.effectiveWeightKg - 70.46) < 0.05);
});

test('single dose strictly decays over time (fixes PDF double-negative typo)', () => {
  const t0 = Date.parse('2026-12-26T08:00:00.000Z');
  const res = calculateProdose({
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    doses: [{ id: '1', doseType: 'initial', doseIu: 26000, administeredAt: t0 }],
    evalTimeMs: t0 + 60 * 60000,
  });
  assert.ok(res.residualHeparinIu < 26000, 'heparin must decrease over time');
  assert.ok(res.residualHeparinIu > 10000, 'residual heparin should remain realistic');
});

test('multi-dose worked example reproduces 18,524 IU / 185.2 mg protamine', () => {
  const t0 = Date.parse('2026-12-26T08:00:00.000Z');
  const res = calculateProdose({
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    doses: [
      { id: 'd1', doseType: 'initial', doseIu: 26000, administeredAt: t0 },
      { id: 'd2', doseType: 'prime', doseIu: 5000, administeredAt: t0 + 15 * 60000 },
      { id: 'd3', doseType: 'bolus', doseIu: 5000, administeredAt: t0 + 60 * 60000 },
    ],
    evalTimeMs: t0 + 105 * 60000,
  });

  assert.equal(Math.round(res.residualHeparinIu), 18524);
  assert.ok(Math.abs(res.protamineMg - 185.24) < 0.2);
  assert.equal(res.protamineRounded10Mg, 190);
  assert.equal(res.totalHeparinIu, 36000);
  assert.equal(res.initialHeparinIu, 26000);
  assert.equal(res.steps.length, 3);
  assert.equal(res.futureDoses.length, 0);
});

test('future doses beyond evalTimeMs are excluded and reported', () => {
  const t0 = Date.parse('2026-12-26T08:00:00.000Z');
  const res = calculateProdose({
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    doses: [
      { id: 'd1', doseType: 'initial', doseIu: 26000, administeredAt: t0 },
      { id: 'd2', doseType: 'bolus', doseIu: 5000, administeredAt: t0 + 90 * 60000 },
    ],
    evalTimeMs: t0 + 60 * 60000,
  });

  assert.equal(res.steps.length, 1);
  assert.equal(res.futureDoses.length, 1);
  assert.equal(res.totalHeparinIu, 26000);
});

test('decay curve points start at baseline 0 and end at eval residual', () => {
  const t0 = Date.parse('2026-12-26T08:00:00.000Z');
  const evalMs = t0 + 60 * 60000;
  const pts = buildDecayCurvePoints({
    sex: 'female',
    heightCm: 165,
    tbwKg: 60,
    doses: [{ id: 'd1', doseType: 'initial', doseIu: 20000, administeredAt: t0 }],
    evalTimeMs: evalMs,
    samplesPerInterval: 10,
  });
  assert.equal(pts[0].heparinIu, 0);
  assert.equal(pts[1].heparinIu, 20000);
  assert.equal(pts[pts.length - 1].kind, 'eval');
  assert.equal(pts[pts.length - 1].tMs, evalMs);
});

test('calculateDuBoisBsaM2 matches reference values and rejects invalid inputs', () => {
  assert.equal(calculateDuBoisBsaM2(170, 70).toFixed(2), '1.81');
  assert.equal(calculateDuBoisBsaM2(175, 85).toFixed(2), '2.01');
  assert.ok(Number.isNaN(calculateDuBoisBsaM2(0, 70)));
  assert.ok(Number.isNaN(calculateDuBoisBsaM2(170, -5)));
  assert.ok(Number.isNaN(calculateDuBoisBsaM2('bad', 70)));
});

test('calculateCaseEventDurations handles multi-run intervals, unsorted inputs, live ON timers, and heparin loading', () => {
  const t0 = Date.UTC(2026, 11, 28, 8, 0, 0);
  const res = calculateCaseEventDurations(
    [
      // Intentionally unsorted
      { id: 'b2-off', eventType: 'bypass_off', timestamp: new Date(t0 + 100 * 60000).toISOString() },
      { id: 'hep-1', eventType: 'heparin_loading', timestamp: new Date(t0).toISOString() },
      { id: 'b1-on', eventType: 'bypass_on', timestamp: new Date(t0 + 10 * 60000).toISOString() },
      { id: 'b1-off', eventType: 'bypass_off', timestamp: new Date(t0 + 50 * 60000).toISOString() },
      { id: 'b2-on', eventType: 'bypass_on', timestamp: new Date(t0 + 70 * 60000).toISOString() },
      { id: 'xc1-on', eventType: 'xclamp_on', timestamp: new Date(t0 + 20 * 60000).toISOString() },
      { id: 'xc1-off', eventType: 'xclamp_off', timestamp: new Date(t0 + 45 * 60000).toISOString() },
      { id: 'xc2-on', eventType: 'xclamp_on', timestamp: new Date(t0 + 75 * 60000).toISOString() },
      { id: 'xc2-off', eventType: 'xclamp_off', timestamp: new Date(t0 + 90 * 60000).toISOString() },
      { id: 'ca-on', eventType: 'circ_arrest_on', timestamp: new Date(t0 + 80 * 60000).toISOString() },
      { id: 'acp-on', eventType: 'acp_on', timestamp: new Date(t0 + 82 * 60000).toISOString() },
      { id: 'bad', eventType: 'unknown_event', timestamp: new Date(t0).toISOString() },
    ],
    t0 + 95 * 60000
  );

  assert.equal(res.heparinLoadingMs, t0);
  assert.equal(res.bypass.totalMin, 70); // 40 + 30
  assert.equal(res.bypass.completedRuns, 2);
  assert.equal(res.bypass.isActive, false);
  assert.equal(res.crossClamp.totalMin, 40); // 25 + 15
  assert.equal(res.crossClamp.completedRuns, 2);
  assert.equal(res.circArrest.isActive, true);
  assert.equal(res.circArrest.totalMin, 15); // 95 - 80
  assert.equal(res.acp.isActive, true);
  assert.equal(res.acp.totalMin, 13); // 95 - 82
  assert.equal(res.sortedEvents.length, 11);
});
