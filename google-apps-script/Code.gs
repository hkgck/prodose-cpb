/**
 * PRODOSE CPB — Free Google Spreadsheet Sync Web App (Apps Script)
 *
 * Setup:
 * 1. Create a Google Sheet on your Google Drive (e.g., "PRODOSE CPB Cases").
 * 2. Open Extensions -> Apps Script, replace Code.gs with this entire file, and Save.
 * 3. TEAM_PASSCODE defaults to your department team passcode (update below if desired).
 * 4. Click Deploy -> New deployment -> Web app (or Manage deployments -> Edit -> New version -> Deploy):
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec)
 *    and select/add it inside the PRODOSE CPB app's "Sheet Sync" modal.
 *
 * Privacy / Obfuscation:
 * - Every data cell written to the sheet is transformed with a reversible +1 alphanumeric
 *   shift cipher (0->1..9->0, a->b..z->a, A->B..Z->A) prefixed with '~' and stored as
 *   plain text ('@') so raw sheet viewers cannot read values directly.
 * - Legacy unencrypted rows (without a leading '~') are still read cleanly.
 *
 * Note: Clients POST JSON with Content-Type: text/plain;charset=utf-8 to avoid
 * cross-origin CORS preflight failures against Google Apps Script web apps.
 */

const TEAM_PASSCODE = 'pwhcardiac';
const SHEET_CIPHER_PREFIX = '~';

const CASES_SHEET = 'Cases';
const DOSES_SHEET = 'Doses';

const CASE_HEADERS = [
  'id',
  'pumpNumber',
  'pumpRemark',
  'status',
  'caseStartTime',
  'timeMode',
  'manualEndTime',
  'sex',
  'heightCm',
  'tbwKg',
  'ibwKg',
  'effectiveWeightKg',
  'residualHeparinIu',
  'protamineMg',
  'createdByName',
  'createdByRole',
  'createdAt',
  'updatedAt',
  'bsaM2',
  'eventsJson',
  'bypassMin',
  'crossClampMin',
  'circArrestMin',
  'acpMin',
  'baselineActSec',
  'protamineStartedAt',
  'protamineSnapshotHeparinIu',
  'protamineSnapshotMg',
  'protamineSnapshotRounded10Mg',
  'protamineStartedByName',
  'protamineStartedByRole',
  'postProtamineActSec',
  'postProtamineActAt',
];

const DOSE_HEADERS = [
  'id',
  'caseId',
  'pumpNumber',
  'pumpRemark',
  'doseType',
  'doseIu',
  'administeredAt',
  'note',
  'recordedByName',
  'recordedByRole',
  'createdAt',
  'updatedAt',
  'preActSec',
  'postActSec',
  'postActAt',
];

function shiftAlnum(input, delta) {
  const s = String(input === null || input === undefined ? '' : input);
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

function encodeSheetCell(value) {
  if (value === null || value === undefined || value === '') return '';
  return SHEET_CIPHER_PREFIX + shiftAlnum(String(value), 1);
}

function decodeSheetCell(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  if (s.indexOf(SHEET_CIPHER_PREFIX) === 0) {
    return shiftAlnum(s.slice(SHEET_CIPHER_PREFIX.length), -1);
  }
  return s;
}

function encodeRow(rowValues) {
  return rowValues.map((v) => encodeSheetCell(v));
}

function toNullableNum(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = Number(val);
  return isFinite(n) ? n : null;
}

function jsonOutput(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function checkPasscode(provided) {
  if (!TEAM_PASSCODE) return true;
  return String(provided || '') === String(TEAM_PASSCODE);
}

function ensureSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else if (sheet.getLastColumn() < headers.length) {
    const startCol = sheet.getLastColumn() + 1;
    const missing = headers.slice(startCol - 1);
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold');
  }
  return sheet;
}

function readRowsAsObjects(sheet, headers) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const rows = [];
  for (let i = 0; i < values.length; i += 1) {
    const raw = values[i];
    if (!raw[0]) continue;
    const obj = {};
    for (let j = 0; j < headers.length; j += 1) {
      obj[headers[j]] = decodeSheetCell(raw[j]);
    }
    rows.push({ rowNumber: i + 2, data: obj });
  }
  return rows;
}

function readAllCases(ss) {
  const casesSheet = ensureSheet(ss, CASES_SHEET, CASE_HEADERS);
  const dosesSheet = ensureSheet(ss, DOSES_SHEET, DOSE_HEADERS);

  const caseRows = readRowsAsObjects(casesSheet, CASE_HEADERS);
  const doseRows = readRowsAsObjects(dosesSheet, DOSE_HEADERS);

  const dosesByCase = {};
  for (let i = 0; i < doseRows.length; i += 1) {
    const d = doseRows[i].data;
    const cid = String(d.caseId || '');
    if (!dosesByCase[cid]) dosesByCase[cid] = [];
    dosesByCase[cid].push({
      id: String(d.id),
      doseType: String(d.doseType || 'bolus'),
      doseIu: Number(d.doseIu) || 0,
      administeredAt: String(d.administeredAt || ''),
      note: String(d.note || ''),
      preActSec: toNullableNum(d.preActSec),
      postActSec: toNullableNum(d.postActSec),
      postActAt: d.postActAt ? String(d.postActAt) : null,
      recordedByName: String(d.recordedByName || ''),
      recordedByRole: String(d.recordedByRole || ''),
      createdAt: String(d.createdAt || ''),
      updatedAt: String(d.updatedAt || ''),
    });
  }

  const cases = caseRows.map((entry) => {
    const c = entry.data;
    const cid = String(c.id);
    const doses = (dosesByCase[cid] || []).sort(
      (a, b) => Date.parse(a.administeredAt) - Date.parse(b.administeredAt)
    );
    let events = [];
    if (c.eventsJson) {
      try {
        const parsed = JSON.parse(String(c.eventsJson));
        if (Array.isArray(parsed)) events = parsed;
      } catch (ignore) {
        events = [];
      }
    }
    return {
      id: cid,
      pumpNumber: String(c.pumpNumber || ''),
      pumpRemark: String(c.pumpRemark || ''),
      status: String(c.status || 'active'),
      caseStartTime: String(c.caseStartTime || ''),
      timeMode: String(c.timeMode || 'realtime'),
      manualEndTime: c.manualEndTime ? String(c.manualEndTime) : null,
      sex: String(c.sex || 'male'),
      heightCm: Number(c.heightCm) || 170,
      tbwKg: Number(c.tbwKg) || 75,
      ibwKg: toNullableNum(c.ibwKg),
      effectiveWeightKg: toNullableNum(c.effectiveWeightKg),
      bsaM2: toNullableNum(c.bsaM2),
      residualHeparinIu:
        c.residualHeparinIu === '' || c.residualHeparinIu === null
          ? 0
          : Number(c.residualHeparinIu) || 0,
      protamineMg:
        c.protamineMg === '' || c.protamineMg === null ? 0 : Number(c.protamineMg) || 0,
      bypassMin: toNullableNum(c.bypassMin),
      crossClampMin: toNullableNum(c.crossClampMin),
      circArrestMin: toNullableNum(c.circArrestMin),
      acpMin: toNullableNum(c.acpMin),
      baselineActSec: toNullableNum(c.baselineActSec),
      protamineStartedAt: c.protamineStartedAt ? String(c.protamineStartedAt) : null,
      protamineSnapshotHeparinIu: toNullableNum(c.protamineSnapshotHeparinIu),
      protamineSnapshotMg: toNullableNum(c.protamineSnapshotMg),
      protamineSnapshotRounded10Mg: toNullableNum(c.protamineSnapshotRounded10Mg),
      protamineStartedByName: String(c.protamineStartedByName || ''),
      protamineStartedByRole: String(c.protamineStartedByRole || ''),
      postProtamineActSec: toNullableNum(c.postProtamineActSec),
      postProtamineActAt: c.postProtamineActAt ? String(c.postProtamineActAt) : null,
      createdByName: String(c.createdByName || ''),
      createdByRole: String(c.createdByRole || ''),
      doses,
      events,
      createdAt: String(c.createdAt || ''),
      updatedAt: String(c.updatedAt || ''),
    };
  });

  cases.sort((a, b) => Date.parse(b.caseStartTime) - Date.parse(a.caseStartTime));
  return cases;
}

function caseToRow(c) {
  return CASE_HEADERS.map((h) => {
    const v = c[h];
    if (v === null || v === undefined) return '';
    return v;
  });
}

function doseToRow(d, caseId, pumpNumber, pumpRemark) {
  return [
    d.id,
    caseId,
    pumpNumber === null || pumpNumber === undefined ? '' : pumpNumber,
    pumpRemark || '',
    d.doseType || 'bolus',
    Number(d.doseIu) || 0,
    d.administeredAt || '',
    d.note || '',
    d.recordedByName || '',
    d.recordedByRole || '',
    d.createdAt || '',
    d.updatedAt || '',
    d.preActSec === null || d.preActSec === undefined ? '' : d.preActSec,
    d.postActSec === null || d.postActSec === undefined ? '' : d.postActSec,
    d.postActAt || '',
  ];
}

function writeTextRow(sheet, rowNumber, rowValues) {
  const encoded = encodeRow(rowValues);
  const range = sheet.getRange(rowNumber, 1, 1, encoded.length);
  range.setNumberFormat('@');
  range.setValues([encoded]);
}

function upsertRowById(sheet, headers, id, rowValues) {
  const rows = readRowsAsObjects(sheet, headers);
  for (let i = 0; i < rows.length; i += 1) {
    if (String(rows[i].data.id) === String(id)) {
      writeTextRow(sheet, rows[i].rowNumber, rowValues);
      return;
    }
  }
  writeTextRow(sheet, sheet.getLastRow() + 1, rowValues);
}

function deleteRowsMatching(sheet, headers, columnKey, targetValue) {
  const rows = readRowsAsObjects(sheet, headers);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (String(rows[i].data[columnKey]) === String(targetValue)) {
      sheet.deleteRow(rows[i].rowNumber);
    }
  }
}

function syncDoseCaseMeta(dosesSheet, caseId, pumpNumber, pumpRemark) {
  const rows = readRowsAsObjects(dosesSheet, DOSE_HEADERS);
  for (let i = 0; i < rows.length; i += 1) {
    if (String(rows[i].data.caseId) === String(caseId)) {
      const range = dosesSheet.getRange(rows[i].rowNumber, 3, 1, 2);
      range.setNumberFormat('@');
      range.setValues([[encodeSheetCell(pumpNumber), encodeSheetCell(pumpRemark)]]);
    }
  }
}

function replaceAllData(ss, casesList) {
  const casesSheet = ensureSheet(ss, CASES_SHEET, CASE_HEADERS);
  const dosesSheet = ensureSheet(ss, DOSES_SHEET, DOSE_HEADERS);

  if (casesSheet.getLastRow() > 1) {
    casesSheet.deleteRows(2, casesSheet.getLastRow() - 1);
  }
  if (dosesSheet.getLastRow() > 1) {
    dosesSheet.deleteRows(2, dosesSheet.getLastRow() - 1);
  }

  const caseValues = [];
  const doseValues = [];
  for (let i = 0; i < casesList.length; i += 1) {
    const c = casesList[i];
    caseValues.push(encodeRow(caseToRow(c)));
    const doses = Array.isArray(c.doses) ? c.doses : [];
    for (let j = 0; j < doses.length; j += 1) {
      doseValues.push(encodeRow(doseToRow(doses[j], c.id, c.pumpNumber, c.pumpRemark)));
    }
  }

  if (caseValues.length > 0) {
    const cRange = casesSheet.getRange(2, 1, caseValues.length, CASE_HEADERS.length);
    cRange.setNumberFormat('@');
    cRange.setValues(caseValues);
  }
  if (doseValues.length > 0) {
    const dRange = dosesSheet.getRange(2, 1, doseValues.length, DOSE_HEADERS.length);
    dRange.setNumberFormat('@');
    dRange.setValues(doseValues);
  }
}

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (!checkPasscode(params.passcode)) {
      return jsonOutput({ ok: false, error: 'Invalid team passcode.' });
    }
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const cases = readAllCases(ss);
    return jsonOutput({
      ok: true,
      updatedAt: new Date().toISOString(),
      cases,
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const req = JSON.parse(rawBody);
    if (!checkPasscode(req.passcode)) {
      return jsonOutput({ ok: false, error: 'Invalid team passcode.' });
    }

    const action = String(req.action || '');
    const payload = req.payload || {};
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const casesSheet = ensureSheet(ss, CASES_SHEET, CASE_HEADERS);
    const dosesSheet = ensureSheet(ss, DOSES_SHEET, DOSE_HEADERS);

    if (action === 'createCase' && payload.case) {
      upsertRowById(casesSheet, CASE_HEADERS, payload.case.id, caseToRow(payload.case));
      const doses = Array.isArray(payload.case.doses) ? payload.case.doses : [];
      for (let i = 0; i < doses.length; i += 1) {
        upsertRowById(
          dosesSheet,
          DOSE_HEADERS,
          doses[i].id,
          doseToRow(doses[i], payload.case.id, payload.case.pumpNumber, payload.case.pumpRemark)
        );
      }
    } else if (action === 'updateCase' && payload.case) {
      upsertRowById(casesSheet, CASE_HEADERS, payload.case.id, caseToRow(payload.case));
      syncDoseCaseMeta(
        dosesSheet,
        payload.case.id,
        payload.case.pumpNumber,
        payload.case.pumpRemark
      );
    } else if (action === 'deleteCase' && payload.caseId) {
      deleteRowsMatching(casesSheet, CASE_HEADERS, 'id', payload.caseId);
      deleteRowsMatching(dosesSheet, DOSE_HEADERS, 'caseId', payload.caseId);
    } else if ((action === 'addDose' || action === 'updateDose') && payload.dose) {
      if (payload.case) {
        upsertRowById(casesSheet, CASE_HEADERS, payload.case.id, caseToRow(payload.case));
      }
      upsertRowById(
        dosesSheet,
        DOSE_HEADERS,
        payload.dose.id,
        doseToRow(
          payload.dose,
          payload.caseId || (payload.case && payload.case.id),
          payload.pumpNumber !== undefined
            ? payload.pumpNumber
            : payload.case
              ? payload.case.pumpNumber
              : '',
          payload.pumpRemark || (payload.case ? payload.case.pumpRemark : '')
        )
      );
    } else if (action === 'deleteDose' && payload.doseId) {
      deleteRowsMatching(dosesSheet, DOSE_HEADERS, 'id', payload.doseId);
      if (payload.case) {
        upsertRowById(casesSheet, CASE_HEADERS, payload.case.id, caseToRow(payload.case));
      }
    } else if (action === 'replaceAll' && Array.isArray(payload.cases)) {
      replaceAllData(ss, payload.cases);
    } else if (action !== 'getAll') {
      return jsonOutput({ ok: false, error: 'Unsupported action: ' + action });
    }

    SpreadsheetApp.flush();
    const cases = readAllCases(ss);
    return jsonOutput({
      ok: true,
      action,
      updatedAt: new Date().toISOString(),
      cases,
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {
      // lock already released
    }
  }
}
