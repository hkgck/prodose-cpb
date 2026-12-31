import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCaseSummaryMarkdown,
  buildCaseSummaryPdfBytes,
  buildDecayCurvePoints,
  calculateCaseEventDurations,
  calculateDevineIbwKg,
  calculateDuBoisBsaM2,
  calculateEffectiveWeightKg,
  calculateProdose,
  decodeSheetCell,
  detectDoseDateChoice,
  encodeSheetCell,
  formatLocalDateYmd,
  formatPumpRemark,
  formatTimeHm,
  getCaseBaselineActSec,
  getFiscalYearPrefix,
  parseDoseDateAndTime,
  resolveDoseDateYmd,
  shiftAlnum,
  validatePumpNumber,
} from '../src/prodose.js';

test('getFiscalYearPrefix computes Apr-Mar financial-year prefix correctly', () => {
  assert.equal(getFiscalYearPrefix(new Date(2026, 2, 31)), '2526');
  assert.equal(getFiscalYearPrefix(new Date(2026, 3, 1)), '2627');
  assert.equal(getFiscalYearPrefix(new Date(2026, 11, 28)), '2627');
  assert.equal(getFiscalYearPrefix(new Date(2027, 2, 31)), '2627');
  assert.equal(getFiscalYearPrefix(new Date(2027, 3, 1)), '2728');
  assert.equal(getFiscalYearPrefix(new Date(2028, 2, 31)), '2728');
});

test('validatePumpNumber accepts two-part FY prefix + 0-9999 without leading zeros and rejects invalid values', () => {
  assert.deepEqual(validatePumpNumber(0, '2627'), {
    ok: true,
    pumpPrefix: '2627',
    pumpSeq: 0,
    pumpNumber: '2627-0',
  });
  assert.deepEqual(validatePumpNumber('42', '2627'), {
    ok: true,
    pumpPrefix: '2627',
    pumpSeq: 42,
    pumpNumber: '2627-42',
  });
  assert.deepEqual(validatePumpNumber('2627-0042'), {
    ok: true,
    pumpPrefix: '2627',
    pumpSeq: 42,
    pumpNumber: '2627-42',
  });
  assert.deepEqual(validatePumpNumber('2728-9999'), {
    ok: true,
    pumpPrefix: '2728',
    pumpSeq: 9999,
    pumpNumber: '2728-9999',
  });

  for (const bad of [-1, 10000, '2627-10000', '26-42', 12.5, '12.5', '', '   ', 'abc', null, undefined, '1e2']) {
    assert.equal(validatePumpNumber(bad).ok, false, `expected ${String(bad)} to be invalid`);
  }
  assert.equal(validatePumpNumber('42', '26').ok, false);
});

test('shiftAlnum / encodeSheetCell / decodeSheetCell round-trip accurately with legacy fallback', () => {
  assert.equal(shiftAlnum('0129abzABZ-.:', 1), '1230bcaBCA-.:');
  assert.equal(encodeSheetCell('2627-42'), '~3738-53');
  assert.equal(decodeSheetCell('~3738-53'), '2627-42');
  assert.equal(decodeSheetCell(encodeSheetCell('Alex Chan (Perfusionist)')), 'Alex Chan (Perfusionist)');
  assert.equal(decodeSheetCell(encodeSheetCell('~literal~test!')), '~literal~test!');
  assert.equal(encodeSheetCell(''), '');
  assert.equal(encodeSheetCell(null), '');
  assert.equal(decodeSheetCell('legacy-plain'), 'legacy-plain');
});

test('formatPumpRemark includes pump number and formatted start date/time', () => {
  const iso = new Date(2026, 11, 28, 8, 15, 0).toISOString();
  assert.equal(formatPumpRemark('2627-42', iso), 'Pump #2627-42 · 2026-12-28 08:15');
  assert.equal(formatPumpRemark('2627-0', iso), 'Pump #2627-0 · 2026-12-28 08:15');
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
      { id: 'rw-1', eventType: 'rewarm', timestamp: new Date(t0 + 88 * 60000).toISOString() },
      { id: 'bad', eventType: 'unknown_event', timestamp: new Date(t0).toISOString() },
    ],
    t0 + 95 * 60000
  );

  assert.equal(res.heparinLoadingMs, t0);
  assert.equal(res.rewarmMs, t0 + 88 * 60000);
  assert.equal(res.bypass.totalMin, 70); // 40 + 30
  assert.equal(res.bypass.completedRuns, 2);
  assert.equal(res.bypass.isActive, false);
  assert.equal(res.crossClamp.totalMin, 40); // 25 + 15
  assert.equal(res.crossClamp.completedRuns, 2);
  assert.equal(res.circArrest.isActive, true);
  assert.equal(res.circArrest.totalMin, 15); // 95 - 80
  assert.equal(res.acp.isActive, true);
  assert.equal(res.acp.totalMin, 13); // 95 - 82
  assert.equal(res.sortedEvents.length, 12);
});

test('supplemental dose, getCaseBaselineActSec, Markdown summary, and PDF 1.4 summary export work', () => {
  const t0 = Date.UTC(2026, 11, 28, 8, 0, 0);
  const caseObj = {
    id: 'case-1',
    pumpNumber: '2627-42',
    pumpRemark: 'Pump #2627-42 · 2026-12-28 08:00',
    status: 'completed',
    caseStartTime: new Date(t0).toISOString(),
    timeMode: 'manual',
    manualEndTime: new Date(t0 + 105 * 60000).toISOString(),
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    createdByName: 'Alex',
    createdByRole: 'Perfusionist',
    protamineStartedAt: new Date(t0 + 105 * 60000).toISOString(),
    protamineSnapshotHeparinIu: 18524,
    protamineSnapshotMg: 185.2,
    protamineSnapshotRounded10Mg: 190,
    protamineStartedByName: 'Dr. Chan',
    protamineStartedByRole: 'Anaesthetist',
    postProtamineActSec: 128,
    postProtamineActAt: new Date(t0 + 115 * 60000).toISOString(),
    doses: [
      {
        id: 'd1',
        doseType: 'initial',
        doseIu: 26000,
        administeredAt: new Date(t0).toISOString(),
        preActSec: 122,
        postActSec: 365,
        recordedByName: 'Alex',
        recordedByRole: 'Perfusionist',
      },
      {
        id: 'd2',
        doseType: 'supplemental',
        doseIu: 5000,
        administeredAt: new Date(t0 + 4 * 60000).toISOString(),
        preActSec: 365,
        postActSec: 482,
        note: 'ACT < 400s',
        recordedByName: 'Alex',
        recordedByRole: 'Perfusionist',
      },
    ],
    events: [
      { id: 'e1', eventType: 'bypass_on', timestamp: new Date(t0 + 10 * 60000).toISOString(), recordedByName: 'Alex', recordedByRole: 'Perfusionist' },
      { id: 'e2', eventType: 'bypass_off', timestamp: new Date(t0 + 95 * 60000).toISOString(), recordedByName: 'Alex', recordedByRole: 'Perfusionist' },
    ],
  };

  const calc = calculateProdose({
    sex: caseObj.sex,
    heightCm: caseObj.heightCm,
    tbwKg: caseObj.tbwKg,
    doses: caseObj.doses,
    evalTimeMs: t0 + 105 * 60000,
  });
  assert.equal(calc.totalHeparinIu, 31000);
  assert.equal(getCaseBaselineActSec(caseObj), 122);

  const md = buildCaseSummaryMarkdown(caseObj, t0 + 105 * 60000);
  assert.ok(md.includes('Pump #2627-42'));
  assert.ok(md.includes('Pre-CPB Supplemental'));
  assert.ok(md.includes('122 s'));
  assert.ok(md.includes('128 s'));
  assert.ok(md.includes('+6 s'));
  assert.ok(md.includes('185.2 mg'));

  const pdfBytes = buildCaseSummaryPdfBytes(caseObj, t0 + 105 * 60000);
  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.length > 1000);
  const pdfText = new TextDecoder('ascii').decode(pdfBytes);
  assert.ok(pdfText.startsWith('%PDF-1.4\n'));
  assert.ok(pdfText.includes('xref\n'));
  assert.ok(pdfText.includes('startxref\n'));
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'));
  assert.ok(pdfText.includes('Pump #2627-42'));
});

test('dose date/time helpers handle Today, Yesterday, older dates, and hh:mm formats', () => {
  const now = new Date(2026, 11, 31, 14, 20, 0, 0).getTime();
  assert.equal(formatLocalDateYmd(now), '2026-12-31');
  assert.equal(formatTimeHm(now), '14:20');
  assert.equal(resolveDoseDateYmd('today', now), '2026-12-31');
  assert.equal(resolveDoseDateYmd('yesterday', now), '2026-12-30');
  assert.equal(resolveDoseDateYmd('2026-12-25', now), '2026-12-25');

  assert.equal(detectDoseDateChoice(new Date(2026, 11, 31, 8, 0).getTime(), now), 'today');
  assert.equal(detectDoseDateChoice(new Date(2026, 11, 30, 23, 59).getTime(), now), 'yesterday');
  assert.equal(detectDoseDateChoice(new Date(2026, 11, 20, 9, 15).getTime(), now), '2026-12-20');

  const p1 = parseDoseDateAndTime('today', '09:30', now);
  assert.equal(p1.dateYmd, '2026-12-31');
  assert.equal(p1.normalizedTime, '09:30');
  assert.equal(formatTimeHm(p1.iso), '09:30');

  const p2 = parseDoseDateAndTime('today', '9:30', now);
  assert.equal(p2.normalizedTime, '09:30');

  const p3 = parseDoseDateAndTime('yesterday', '0930', now);
  assert.equal(p3.dateYmd, '2026-12-30');
  assert.equal(p3.normalizedTime, '09:30');
  assert.equal(formatLocalDateYmd(p3.iso), '2026-12-30');

  const p4 = parseDoseDateAndTime('today', '23:59', now);
  assert.equal(p4.normalizedTime, '23:59');

  const p5 = parseDoseDateAndTime('today', '00:00', now);
  assert.equal(p5.normalizedTime, '00:00');

  assert.equal(parseDoseDateAndTime('today', '25:00', now), null);
  assert.equal(parseDoseDateAndTime('today', '12:60', now), null);
  assert.equal(parseDoseDateAndTime('today', '', now), null);
  assert.equal(parseDoseDateAndTime('today', 'abc', now), null);
});
