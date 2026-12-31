import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_DIR = path.resolve(__dirname, '..');
const WORKSPACE_HTML = path.join(APP_DIR, 'prodose-cpb.html');
const INDEX_HTML = path.join(APP_DIR, 'index.html');
const CODE_GS_PATH = path.join(APP_DIR, 'google-apps-script', 'Code.gs');

function readStandalone() {
  return fs.readFileSync(WORKSPACE_HTML, 'utf8');
}

function extractAppsScript(html) {
  const match = html.match(
    /<script\s+id="appsScriptSource"\s+type="text\/plain">([\s\S]*?)<\/script>/
  );
  assert.ok(match, 'Embedded appsScriptSource script tag must exist');
  return match[1];
}

function extractMainScript(html) {
  const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(matches.length, 1, 'Expected exactly one classic inline app <script>');
  return matches[0][1];
}

test('prodose-cpb.html and index.html exist and are byte-identical', () => {
  assert.ok(fs.existsSync(WORKSPACE_HTML), 'prodose-cpb.html missing');
  assert.ok(fs.existsSync(INDEX_HTML), 'index.html missing');
  const wsBuf = fs.readFileSync(WORKSPACE_HTML);
  const idxBuf = fs.readFileSync(INDEX_HTML);
  assert.equal(wsBuf.compare(idxBuf), 0, 'prodose-cpb.html and index.html must be byte-identical');
});

test('standalone HTML has zero external dependencies and no module scripts or pushState', () => {
  const html = readStandalone();
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/i, 'No external <script src=...> allowed');
  assert.doesNotMatch(html, /<script\b[^>]*type=["']module["']/i, 'No module scripts allowed for file://');
  assert.doesNotMatch(html, /<link\b[^>]*rel=["']stylesheet["']/i, 'No external stylesheet links allowed');
  assert.doesNotMatch(html, /@import\s+url\(/i, 'No CSS @import url(...) allowed');
  assert.doesNotMatch(html, /history\.pushState/i, 'Must use hash routing instead of history.pushState');
});

test('every CSS var(--token) referenced in <style> is declared inside :root', () => {
  const html = readStandalone();
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, '<style> block must exist');
  const css = styleMatch[1];

  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(rootMatch, ':root token block must exist');
  const declared = new Set([...rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const referenced = new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(?:,|\))/gi)].map((m) => m[1]));

  const missing = [...referenced].filter((tok) => !declared.has(tok));
  assert.deepEqual(missing, [], `Undefined CSS variables found: ${missing.join(', ')}`);
});

test('every static $() lookup matches an id in HTML or script templates', () => {
  const html = readStandalone();
  const mainScript = extractMainScript(html);
  const allIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const lookedUp = new Set([...mainScript.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));

  const missing = [...lookedUp].filter((id) => !allIds.has(id));
  assert.deepEqual(missing, [], `DOM IDs looked up but missing: ${missing.join(', ')}`);
});

test('main inline script passes node --check syntax validation', () => {
  const html = readStandalone();
  const mainScript = extractMainScript(html);
  execFileSync(process.execPath, ['--check'], { input: mainScript, stdio: ['pipe', 'pipe', 'pipe'] });
});

test('embedded Code.gs matches google-apps-script/Code.gs byte-for-byte and passes node --check', () => {
  const html = readStandalone();
  const embedded = extractAppsScript(html);
  const disk = fs.readFileSync(CODE_GS_PATH, 'utf8');
  assert.equal(embedded.trim(), disk.trim(), 'Embedded Code.gs must match google-apps-script/Code.gs');
  execFileSync(process.execPath, ['--check'], { input: embedded, stdio: ['pipe', 'pipe', 'pipe'] });
});

test('extracted PRODOSE engine functions pass benchmark, weight cap, obesity, and pump checks', () => {
  const html = readStandalone();
  const mainScript = extractMainScript(html);

  const startMarker = '// --- Strict Iterative PRODOSE Engine (from src/prodose.js) ---';
  const endMarker = '// --- Standalone Storage, Sync & Routing ---';
  const startIdx = mainScript.indexOf(startMarker);
  const endIdx = mainScript.indexOf(endMarker);
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'Engine section markers must exist');

  const engineCode = mainScript.slice(startIdx, endIdx);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${engineCode}
    this.__exports = {
      VALID_ROLES,
      validatePumpNumber,
      formatPumpRemark,
      calculateEffectiveWeightKg,
      calculateProdose,
    };`,
    sandbox
  );

  const {
    VALID_ROLES,
    validatePumpNumber,
    formatPumpRemark,
    calculateEffectiveWeightKg,
    calculateProdose,
  } = sandbox.__exports;

  assert.deepEqual([...VALID_ROLES], ['Anaesthetist', 'Perfusionist']);

  // Worked benchmark: Male, 175 cm, 85 kg; 26,000 IU @ t=0, 5,000 @ t=15m, 5,000 @ t=60m; eval @ t=105m
  const t0 = Date.UTC(2026, 11, 28, 8, 0, 0);
  const bench = calculateProdose({
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    doses: [
      { id: 'd1', doseType: 'initial', doseIu: 26000, administeredAt: new Date(t0).toISOString() },
      { id: 'd2', doseType: 'prime', doseIu: 5000, administeredAt: new Date(t0 + 15 * 60000).toISOString() },
      { id: 'd3', doseType: 'bolus', doseIu: 5000, administeredAt: new Date(t0 + 60 * 60000).toISOString() },
    ],
    evalTimeMs: t0 + 105 * 60000,
  });
  assert.equal(Math.round(bench.residualHeparinIu), 18524);
  assert.equal(bench.protamineMg.toFixed(1), '185.2');

  // Underweight TBW < IBW cap
  const underweight = calculateEffectiveWeightKg('male', 180, 55);
  assert.equal(underweight.usedTbwCap, true);
  assert.equal(underweight.effectiveWeightKg, 55);

  // Obesity caution
  const obese = calculateEffectiveWeightKg('male', 175, 130);
  assert.equal(obese.obesityCaution, true);

  // Pump number validation & remark formatting
  assert.equal(validatePumpNumber(0, '2627').ok, true);
  assert.equal(validatePumpNumber(42, '2627').pumpNumber, '2627-42');
  assert.equal(validatePumpNumber('2627-0042').pumpNumber, '2627-42');
  assert.equal(validatePumpNumber(9999, '2728').pumpNumber, '2728-9999');
  assert.equal(validatePumpNumber(-1).ok, false);
  assert.equal(validatePumpNumber(10000).ok, false);
  assert.equal(validatePumpNumber(12.5).ok, false);
  assert.equal(validatePumpNumber('abc').ok, false);

  const remark = formatPumpRemark('2627-42', '2026-12-28T08:15:00');
  assert.match(remark, /^Pump #2627-42 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('standalone HTML includes iPhone and mobile UX optimizations', () => {
  const html = readStandalone();
  const requiredTokens = [
    'viewport-fit=cover',
    'apple-mobile-web-app-capable',
    'apple-mobile-web-app-title',
    'apple-touch-icon',
    'font-size: 16px',
    'env(safe-area-inset-bottom)',
    'id="mobileStickyBar"',
    'dose-cards-mobile',
    'id="doseTimeNowBtn"',
    'inputmode="decimal"',
  ];
  for (const token of requiredTokens) {
    assert.ok(html.includes(token), `Expected mobile UX token missing: ${token}`);
  }
});

test('number inputs allow round heparin doses and arbitrary decimal height/weight', () => {
  const files = [WORKSPACE_HTML, path.join(APP_DIR, 'public', 'index.html')];
  for (const filePath of files) {
    const html = fs.readFileSync(filePath, 'utf8');
    const doseTag = html.match(/<input[^>]*id="doseIuInput"[^>]*>/);
    assert.ok(doseTag, `Missing #doseIuInput in ${path.basename(filePath)}`);
    const minVal = Number(doseTag[0].match(/min="([^"]+)"/)?.[1]);
    const stepVal = Number(doseTag[0].match(/step="([^"]+)"/)?.[1]);
    assert.equal(minVal, 1, `#doseIuInput min must be 1 in ${path.basename(filePath)}`);
    assert.equal(stepVal, 1, `#doseIuInput step must be 1 in ${path.basename(filePath)}`);
    for (const dose of [2500, 5000, 10000, 25000]) {
      assert.equal(
        (dose - minVal) % stepVal,
        0,
        `Dose ${dose} must satisfy HTML5 min+k*step validation`
      );
    }

    const heightTag = html.match(/<input[^>]*id="heightInput"[^>]*>/);
    const weightTag = html.match(/<input[^>]*id="weightInput"[^>]*>/);
    assert.ok(heightTag && heightTag[0].includes('step="any"'), '#heightInput must use step="any"');
    assert.ok(weightTag && weightTag[0].includes('step="any"'), '#weightInput must use step="any"');
  }
});

test('standalone HTML enforces app password gate, Du Bois BSA, and CPB key events panel', () => {
  const html = readStandalone();
  const mainScript = extractMainScript(html);

  // Password gate: input exists, constant is set, and preset password never leaks in visible HTML markup
  assert.ok(html.includes('id="loginPasswordInput"'), 'Missing #loginPasswordInput');
  assert.ok(
    mainScript.includes("const APP_ACCESS_PASSWORD = 'pwhcardiac';"),
    'Missing APP_ACCESS_PASSWORD constant'
  );
  const htmlWithoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  assert.equal(
    htmlWithoutScripts.toLowerCase().includes('pwhcardiac'),
    false,
    'Preset password must not appear in visible HTML markup'
  );

  // BSA readout exists and eventsSectionCard appears immediately before trace-details
  assert.ok(html.includes('id="derivedBsa"'), 'Missing #derivedBsa');
  const eventsIdx = html.indexOf('id="eventsSectionCard"');
  const traceIdx = html.indexOf('class="card trace-details"');
  assert.ok(eventsIdx !== -1 && traceIdx !== -1, 'Events and trace sections must exist');
  assert.ok(eventsIdx < traceIdx, 'Events section must appear before Step-by-Step trace');

  const expectedTypes = [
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
  for (const t of expectedTypes) {
    assert.ok(html.includes(`data-event-type="${t}"`), `Missing button for event type ${t}`);
  }
  const publicHtml = fs.readFileSync(path.join(APP_DIR, 'public', 'index.html'), 'utf8');
  for (const [name, src] of [['prodose-cpb.html', html], ['public/index.html', publicHtml]]) {
    assert.ok(src.includes('id="btnEvRewarm"'), `Missing #btnEvRewarm in ${name}`);
    assert.ok(src.includes('id="evRewarmTime"'), `Missing #evRewarmTime in ${name}`);
  }

  // Run extracted Du Bois BSA and event duration helpers in vm
  const startMarker = '// --- Strict Iterative PRODOSE Engine (from src/prodose.js) ---';
  const endMarker = '// --- Standalone Storage, Sync & Routing ---';
  const engineCode = mainScript.slice(
    mainScript.indexOf(startMarker),
    mainScript.indexOf(endMarker)
  );
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${engineCode}
    this.__exports = { calculateDuBoisBsaM2, calculateCaseEventDurations };`,
    sandbox
  );
  const { calculateDuBoisBsaM2, calculateCaseEventDurations } = sandbox.__exports;
  assert.equal(calculateDuBoisBsaM2(170, 70).toFixed(2), '1.81');
  assert.equal(calculateDuBoisBsaM2(175, 85).toFixed(2), '2.01');

  const t0 = Date.UTC(2026, 11, 28, 8, 0, 0);
  const ev = calculateCaseEventDurations(
    [
      { id: '1', eventType: 'bypass_on', timestamp: new Date(t0).toISOString() },
      { id: '2', eventType: 'xclamp_on', timestamp: new Date(t0 + 10 * 60000).toISOString() },
      { id: '3', eventType: 'xclamp_off', timestamp: new Date(t0 + 40 * 60000).toISOString() },
      { id: '4', eventType: 'bypass_off', timestamp: new Date(t0 + 55 * 60000).toISOString() },
      { id: '5', eventType: 'circ_arrest_on', timestamp: new Date(t0 + 20 * 60000).toISOString() },
      { id: '6', eventType: 'acp_on', timestamp: new Date(t0 + 22 * 60000).toISOString() },
      { id: '7', eventType: 'rewarm', timestamp: new Date(t0 + 45 * 60000).toISOString() },
    ],
    t0 + 30 * 60000
  );
  assert.equal(ev.bypass.totalMin, 55);
  assert.equal(ev.crossClamp.totalMin, 30);
  assert.equal(ev.circArrest.isActive, true);
  assert.equal(ev.circArrest.totalMin, 10);
  assert.equal(ev.acp.isActive, true);
  assert.equal(ev.acp.totalMin, 8);
  assert.equal(ev.rewarmMs, t0 + 45 * 60000);
});

test('per-case event alerts modal and orange CPB key events theme are configured consistently', () => {
  const htmlFiles = [WORKSPACE_HTML, path.join(APP_DIR, 'public', 'index.html')];
  for (const filePath of htmlFiles) {
    const html = fs.readFileSync(filePath, 'utf8');
    const name = path.basename(filePath);
    const manualIdx = html.indexOf('id="modeManualBtn"');
    const alertIdx = html.indexOf('id="caseAlertBtn"');
    const endCaseIdx = html.indexOf('id="toggleStatusBtn"');
    assert.ok(manualIdx !== -1 && alertIdx !== -1 && endCaseIdx !== -1, `Missing header buttons in ${name}`);
    assert.ok(
      manualIdx < alertIdx && alertIdx < endCaseIdx,
      `#caseAlertBtn must sit between #modeManualBtn and #toggleStatusBtn in ${name}`
    );

    const requiredIds = [
      'id="caseAlertCountBadge"',
      'id="alertsModal"',
      'id="alertsModalTitle"',
      'id="alertsModalSub"',
      'id="ackAllAlertsBtn"',
      'id="alertsListWrap"',
      'class="card card-accent-orange" id="eventsSectionCard"',
    ];
    for (const token of requiredIds) {
      assert.ok(html.includes(token), `Missing ${token} in ${name}`);
    }
  }

  const standaloneCss = readStandalone().match(/<style>([\s\S]*?)<\/style>/)[1];
  const publicCss = fs.readFileSync(path.join(APP_DIR, 'public', 'styles.css'), 'utf8');
  for (const [label, css] of [['standalone', standaloneCss], ['public/styles.css', publicCss]]) {
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)[1];
    for (const tok of ['--orange', '--orange-dark', '--orange-soft', '--orange-hover', '--orange-border', '--orange-muted']) {
      assert.ok(rootBlock.includes(`${tok}:`), `Missing ${tok} in :root of ${label}`);
    }
    const activeRule = css.match(/\.event-btn-active\s*\{([^}]*)\}/);
    assert.ok(activeRule, `Missing .event-btn-active rule in ${label}`);
    assert.ok(activeRule[1].includes('var(--orange)'), `.event-btn-active must use var(--orange) in ${label}`);
    assert.equal(activeRule[1].includes('var(--teal)'), false, `.event-btn-active must not use var(--teal) in ${label}`);
  }

  const mainScript = extractMainScript(readStandalone());
  for (const symbol of ['ACK_ALERTS_KEY', 'buildCaseAlertItems', 'acknowledgeAllCaseAlerts', 'renderCaseAlertsBadge']) {
    assert.ok(mainScript.includes(symbol), `Missing ${symbol} in standalone script`);
  }
});

test('sync URL/passcode dropdowns, Code.gs shift cipher, 2-part pump, ACT 3-min popup, Start Protamine, and Summary PDF/MD are wired', () => {
  const html = readStandalone();
  const mainScript = extractMainScript(html);
  const embeddedGs = extractAppsScript(html);

  const requiredIds = [
    'id="syncUrlSelect"',
    'id="addUrlModal"',
    'id="newSyncUrlInput"',
    'id="syncPasscodeSelect"',
    'id="pumpPrefixSelect"',
    'id="altPrefixModal"',
    'id="altPrefixInput"',
    'id="dosePreActInput"',
    'id="dosePostActInput"',
    'id="actTimerBanner"',
    'id="actPromptModal"',
    'id="actLowSupplementalBox"',
    'id="actPromptSaveAndSuppBtn"',
    'id="protamineSectionCard"',
    'id="startProtamineBtn"',
    'id="baselineActField"',
    'id="baselineActInput"',
    'id="baselineActAutoWrap"',
    'id="baselineActAutoVal"',
    'id="postProtamineActInput"',
    'id="compareBaselineAct"',
    'id="caseSummaryBtn"',
    'id="summaryModal"',
    'id="exportSummaryMdBtn"',
    'id="exportSummaryPdfBtn"',
  ];
  for (const tok of requiredIds) {
    assert.ok(html.includes(tok), `Missing ${tok} in prodose-cpb.html`);
  }
  assert.ok(html.includes('__enter_alt__'), 'Prefix dropdown must include Enter alternative option');
  assert.ok(html.includes('mobile-web-app-capable'), 'Android PWA meta tag must exist');
  assert.equal(html.includes('id="pumpPrefixInput"'), false, 'Legacy #pumpPrefixInput must be replaced by #pumpPrefixSelect');

  const publicCss = fs.readFileSync(path.join(APP_DIR, 'public', 'styles.css'), 'utf8');
  const standaloneCss = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  for (const [label, css] of [['public/styles.css', publicCss], ['standalone', standaloneCss]]) {
    for (const cssTok of ['select.pump-prefix-select', 'input[type="number"].pump-seq-input', 'overflow-x: clip', '.dose-form-extended']) {
      assert.ok(css.includes(cssTok), `Missing ${cssTok} in ${label}`);
    }
  }

  assert.ok(
    html.includes('https://script.google.com/macros/s/AKfycbytF4YMWZrBGHkC1Avh6nWP-M3OO_Sdr7HkAn67ytbekuMX-TGblqNBb4978YMgo4qoKw/exec'),
    'Default Apps Script Web App URL must be embedded'
  );
  assert.ok(html.includes('max="9999"'), '#pumpInput must allow up to 9999');

  // Verify Code.gs default passcode and reversible +1 shift cipher in VM
  assert.ok(embeddedGs.includes("const TEAM_PASSCODE = 'pwhcardiac';"), 'Code.gs must default TEAM_PASSCODE');
  assert.ok(embeddedGs.includes("setNumberFormat('@')"), 'Code.gs must force plain text cell format for encrypted values');

  const gsSandbox = {};
  vm.createContext(gsSandbox);
  vm.runInContext(
    `${embeddedGs}\nthis.__gs = { encodeSheetCell, decodeSheetCell, shiftAlnum, CASE_HEADERS, DOSE_HEADERS };`,
    gsSandbox
  );
  const { encodeSheetCell, decodeSheetCell, shiftAlnum, CASE_HEADERS, DOSE_HEADERS } = gsSandbox.__gs;
  assert.equal(shiftAlnum('123abcXYZ90', 1), '234bcdYZA01');
  assert.equal(encodeSheetCell('2627-42'), '~3738-53');
  assert.equal(decodeSheetCell('~3738-53'), '2627-42');
  assert.equal(decodeSheetCell('plain-legacy'), 'plain-legacy');
  assert.ok(CASE_HEADERS.includes('protamineStartedAt'));
  assert.ok(CASE_HEADERS.includes('postProtamineActSec'));
  assert.ok(DOSE_HEADERS.includes('preActSec'));
  assert.ok(DOSE_HEADERS.includes('postActSec'));

  // Verify visible HTML outside <script> never leaks the hardcoded password
  const visibleHtml = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  assert.equal(visibleHtml.toLowerCase().includes('pwhcardiac'), false, 'Password must never appear in visible HTML markup');

  // Verify standalone extracted PDF exporter produces valid PDF 1.4 bytes
  const startMarker = '// --- Strict Iterative PRODOSE Engine (from src/prodose.js) ---';
  const endMarker = '// --- Standalone Storage, Sync & Routing ---';
  const engineCode = mainScript.slice(mainScript.indexOf(startMarker), mainScript.indexOf(endMarker));
  const pdfSandbox = { TextEncoder };
  vm.createContext(pdfSandbox);
  vm.runInContext(
    `${engineCode}\nthis.__pdf = { buildCaseSummaryPdfBytes, buildCaseSummaryMarkdown };`,
    pdfSandbox
  );
  const sample = {
    pumpNumber: '2627-42',
    caseStartTime: '2026-12-28T08:00:00.000Z',
    timeMode: 'manual',
    manualEndTime: '2026-12-28T09:00:00.000Z',
    sex: 'male',
    heightCm: 175,
    tbwKg: 85,
    doses: [{ id: '1', doseType: 'initial', doseIu: 25000, administeredAt: '2026-12-28T08:00:00.000Z', preActSec: 120, postActSec: 460 }],
    events: [],
  };
  const bytes = pdfSandbox.__pdf.buildCaseSummaryPdfBytes(sample, Date.parse('2026-12-28T09:00:00.000Z'));
  const text = new TextDecoder('ascii').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n') && text.trimEnd().endsWith('%%EOF'));
});

test('frozen light-red protamine hero boxes and Viewing/Edit mode switch are wired consistently', () => {
  const htmlFiles = [WORKSPACE_HTML, path.join(APP_DIR, 'public', 'index.html')];
  const requiredIds = [
    'id="uiModeSwitch"',
    'id="uiModeViewBtn"',
    'id="uiModeEditBtn"',
    'id="caseUiModeBadge"',
    'id="viewPreActCard"',
    'id="viewPreActVal"',
    'id="heroHeparinCard"',
    'id="heroProtamineCard"',
    'id="heroProtamineSubPrefix"',
    'id="viewProtamineBar"',
    'id="viewStartProtamineBtn"',
    'id="viewResetProtamineBtn"',
    'id="viewProtamineNote"',
    'id="patientParamsCard"',
    'id="decayChartCard"',
  ];

  for (const filePath of htmlFiles) {
    const html = fs.readFileSync(filePath, 'utf8');
    const name = path.basename(filePath);
    for (const idAttr of requiredIds) {
      assert.ok(html.includes(idAttr), `Missing ${idAttr} in ${name}`);
    }
    const switchUserIdx = html.indexOf('id="switchUserBtn"');
    const modeSwitchIdx = html.indexOf('id="uiModeSwitch"');
    assert.ok(switchUserIdx !== -1 && modeSwitchIdx > switchUserIdx, `#uiModeSwitch must be rightmost in .topbar-right in ${name}`);
  }

  const standaloneCss = readStandalone().match(/<style>([\s\S]*?)<\/style>/)[1];
  const publicCss = fs.readFileSync(path.join(APP_DIR, 'public', 'styles.css'), 'utf8');
  for (const [label, css] of [['standalone', standaloneCss], ['public/styles.css', publicCss]]) {
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)[1];
    for (const tok of ['--red-dark', '--bg-edit', '--bg-view', '--view-border', '--edit-border']) {
      assert.ok(rootBlock.includes(`${tok}:`), `Missing ${tok} in :root of ${label}`);
    }
    for (const ruleTok of [
      '.hero-frozen',
      '.sticky-frozen',
      'body.in-case-view.mode-view',
      'body.in-case-view.mode-edit',
      '.mode-switch-pill',
      '.btn-protamine-frozen',
    ]) {
      assert.ok(css.includes(ruleTok), `Missing ${ruleTok} rule in ${label}`);
    }
  }

  const standaloneScript = extractMainScript(readStandalone());
  const publicScript = fs.readFileSync(path.join(APP_DIR, 'public', 'app.js'), 'utf8');
  for (const [label, script] of [['standalone', standaloneScript], ['public/app.js', publicScript]]) {
    for (const sym of [
      'UI_MODE_KEY',
      'setUiMode',
      'handleStartProtamine',
      'handleResetProtamine',
    ]) {
      assert.ok(script.includes(sym), `Missing ${sym} in ${label}`);
    }
  }
});

test('Bypass ON auto-logs a 5,000 IU pump prime heparin dose with the same timestamp', () => {
  const standaloneHtml = readStandalone();
  const standaloneScript = extractMainScript(standaloneHtml);
  const publicHtml = fs.readFileSync(path.join(APP_DIR, 'public', 'index.html'), 'utf8');
  const publicScript = fs.readFileSync(path.join(APP_DIR, 'public', 'app.js'), 'utf8');

  for (const [label, html] of [['standalone', standaloneHtml], ['public/index.html', publicHtml]]) {
    assert.ok(
      html.includes('id="btnEvBypassOn"') && html.includes('5,000 IU Pump Prime'),
      `Expected Bypass ON tooltip mentioning 5,000 IU Pump Prime in ${label}`
    );
  }

  for (const [label, script] of [['standalone', standaloneScript], ['public/app.js', publicScript]]) {
    assert.ok(
      script.includes('const BYPASS_ON_AUTO_PRIME_IU = 5000;'),
      `Missing BYPASS_ON_AUTO_PRIME_IU constant in ${label}`
    );
    assert.ok(
      script.includes("eventType === 'bypass_on'"),
      `Missing bypass_on check in ${label}`
    );
    assert.ok(
      script.includes("doseType: 'prime'") &&
        script.includes('doseIu: BYPASS_ON_AUTO_PRIME_IU') &&
        script.includes('administeredAt: timestamp'),
      `Missing auto prime dose payload matching bypass_on timestamp in ${label}`
    );
  }
});

test('separated dose date (Today/Yesterday) and free-text hh:mm time input are wired in both apps', () => {
  const standaloneHtml = readStandalone();
  const publicHtml = fs.readFileSync(path.join(APP_DIR, 'public', 'index.html'), 'utf8');
  for (const [label, html] of [['standalone', standaloneHtml], ['public/index.html', publicHtml]]) {
    for (const tok of [
      'id="doseDateBtn"',
      'id="doseDateModal"',
      'id="doseDateTodayBtn"',
      'id="doseDateYesterdayBtn"',
      'id="doseDateTodaySub"',
      'id="doseDateYesterdaySub"',
      'placeholder="hh:mm"',
    ]) {
      assert.ok(html.includes(tok), `Missing ${tok} in ${label}`);
    }
    const timeTag = html.match(/<input[^>]*id="doseTimeInput"[^>]*>/);
    assert.ok(timeTag && timeTag[0].includes('type="text"'), `#doseTimeInput must be type="text" in ${label}`);
    assert.equal(
      timeTag[0].includes('inputmode="numeric"'),
      false,
      `#doseTimeInput must not set inputmode="numeric" (hides ':' on iOS) in ${label}`
    );
  }

  const mainScript = extractMainScript(standaloneHtml);
  const startMarker = '// --- Strict Iterative PRODOSE Engine (from src/prodose.js) ---';
  const endMarker = '// --- Standalone Storage, Sync & Routing ---';
  const engineCode = mainScript.slice(mainScript.indexOf(startMarker), mainScript.indexOf(endMarker));
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${engineCode}
    this.__dt = { formatLocalDateYmd, formatTimeHm, resolveDoseDateYmd, detectDoseDateChoice, parseDoseDateAndTime };`,
    sandbox
  );
  const { resolveDoseDateYmd, detectDoseDateChoice, parseDoseDateAndTime } = sandbox.__dt;
  const nowMs = new Date(2026, 11, 31, 14, 20, 0, 0).getTime();
  assert.equal(resolveDoseDateYmd('today', nowMs), '2026-12-31');
  assert.equal(resolveDoseDateYmd('yesterday', nowMs), '2026-12-30');
  assert.equal(detectDoseDateChoice(new Date(2026, 11, 30, 23, 55, 0, 0).getTime(), nowMs), 'yesterday');
  const parsed = parseDoseDateAndTime('yesterday', '0930', nowMs);
  assert.equal(parsed.normalizedTime, '09:30');
  assert.equal(parsed.dateYmd, '2026-12-30');
  assert.equal(parseDoseDateAndTime('today', '25:00', nowMs), null);
});

