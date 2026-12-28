import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server.js';

function startTestServer(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prodose-test-'));
  const dataPath = path.join(tmpDir, 'cases.json');
  const app = createApp(dataPath, options);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            app.locals.closeSse();
            server.close(() => {
              fs.rmSync(tmpDir, { recursive: true, force: true });
              done();
            });
          }),
      });
    });
  });
}

function startMockAppsScriptServer(expectedPasscode = 'secret123') {
  const sheetCases = [];
  const receivedActions = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET') {
      if (expectedPasscode && url.searchParams.get('passcode') !== expectedPasscode) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid team passcode.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          updatedAt: new Date().toISOString(),
          cases: sheetCases,
        })
      );
      return;
    }

    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        if (expectedPasscode && parsed.passcode !== expectedPasscode) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid team passcode.' }));
          return;
        }
        receivedActions.push(parsed);
        const { action, payload } = parsed;
        if (action === 'createCase' && payload.case) {
          sheetCases.push(payload.case);
        } else if (action === 'updateCase' && payload.case) {
          const i = sheetCases.findIndex((c) => c.id === payload.case.id);
          if (i >= 0) sheetCases[i] = payload.case;
          else sheetCases.push(payload.case);
        } else if (action === 'addDose' && payload.dose) {
          const c = sheetCases.find((x) => x.id === payload.caseId);
          if (c) {
            c.doses = [...(c.doses || []), payload.dose];
            if (payload.case) {
              c.residualHeparinIu = payload.case.residualHeparinIu;
              c.protamineMg = payload.case.protamineMg;
            }
          }
        } else if (action === 'deleteCase' && payload.caseId) {
          const i = sheetCases.findIndex((c) => c.id === payload.caseId);
          if (i >= 0) sheetCases.splice(i, 1);
        } else if (action === 'replaceAll' && Array.isArray(payload.cases)) {
          sheetCases.length = 0;
          sheetCases.push(...payload.cases);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            action,
            updatedAt: new Date().toISOString(),
            cases: sheetCases,
          })
        );
      });
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/exec`,
        sheetCases,
        receivedActions,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('Pump number validation, role validation, duplicate pump creation, and SSE broadcasts work', async () => {
  const srv = await startTestServer();
  const receivedEvents = [];
  const abortController = new AbortController();

  const ssePromise = new Promise((resolve, reject) => {
    const req = http.get(`${srv.baseUrl}/api/events`, (res) => {
      assert.equal(res.statusCode, 200);
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const part of parts) {
          const eventMatch = part.match(/^event:\s*(.+)$/m);
          const dataMatch = part.match(/^data:\s*(.+)$/m);
          if (eventMatch && dataMatch) {
            receivedEvents.push({
              event: eventMatch[1].trim(),
              data: JSON.parse(dataMatch[1]),
            });
            if (receivedEvents.length >= 6) {
              req.destroy();
              resolve();
            }
          }
        }
      });
      res.on('error', () => resolve());
      res.on('close', () => resolve());
    });
    req.on('error', (err) => {
      if (abortController.signal.aborted) resolve();
      else reject(err);
    });
    setTimeout(() => {
      abortController.abort();
      req.destroy();
      resolve();
    }, 3000);
  });

  try {
    await new Promise((r) => setTimeout(r, 80));

    // Reject out-of-range pump number
    const badPump = await fetch(`${srv.baseUrl}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pumpNumber: 10000,
        createdByName: 'Alex',
        createdByRole: 'Perfusionist',
      }),
    });
    assert.equal(badPump.status, 400);

    // Reject missing/invalid role
    const badRole = await fetch(`${srv.baseUrl}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pumpNumber: 12,
        createdByName: 'Alex',
        createdByRole: 'Visitor',
      }),
    });
    assert.equal(badRole.status, 400);

    // Create Pump #2627-0 (valid lower boundary)
    const r1 = await fetch(`${srv.baseUrl}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pumpPrefix: '2627',
        pumpNumber: 0,
        caseStartTime: '2026-12-28T08:00:00.000Z',
        timeMode: 'realtime',
        sex: 'male',
        heightCm: 175,
        tbwKg: 85,
        createdByName: 'Alex',
        createdByRole: 'Perfusionist',
      }),
    });
    assert.equal(r1.status, 201);
    const { case: c1 } = await r1.json();
    assert.equal(c1.pumpNumber, '2627-0');
    assert.match(c1.pumpRemark, /^Pump #2627-0 · /);

    // Add initial dose with baseline pre-ACT and low 3-min post-ACT
    const rDose = await fetch(`${srv.baseUrl}/api/cases/${c1.id}/doses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        doseType: 'initial',
        doseIu: 26000,
        administeredAt: '2026-12-28T08:05:00.000Z',
        preActSec: 124,
        postActSec: 365,
        note: 'Loading bolus',
        recordedByName: 'Dr. Chan',
        recordedByRole: 'Anaesthetist',
      }),
    });
    assert.equal(rDose.status, 201);
    const doseData = await rDose.json();
    assert.equal(doseData.case.doses.length, 1);
    assert.equal(doseData.dose.recordedByRole, 'Anaesthetist');
    assert.equal(doseData.dose.preActSec, 124);
    assert.equal(doseData.dose.postActSec, 365);
    assert.equal(doseData.case.baselineActSec, 124);

    // Add supplemental heparin dose (for ACT < 400 s)
    const rSupp = await fetch(`${srv.baseUrl}/api/cases/${c1.id}/doses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        doseType: 'supplemental',
        doseIu: 5000,
        administeredAt: '2026-12-28T08:09:00.000Z',
        preActSec: 365,
        postActSec: 482,
        note: 'Pre-CPB supplemental',
        recordedByName: 'Alex',
        recordedByRole: 'Perfusionist',
      }),
    });
    assert.equal(rSupp.status, 201);
    const suppData = await rSupp.json();
    assert.equal(suppData.dose.doseType, 'supplemental');
    assert.equal(suppData.dose.postActSec, 482);

    // Patch protamine snapshot & post-protamine ACT
    const rProt = await fetch(`${srv.baseUrl}/api/cases/${c1.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protamineStartedAt: '2026-12-28T09:45:00.000Z',
        protamineSnapshotHeparinIu: 18500,
        protamineSnapshotMg: 185.0,
        protamineSnapshotRounded10Mg: 190,
        protamineStartedByName: 'Dr. Chan',
        protamineStartedByRole: 'Anaesthetist',
        postProtamineActSec: 128,
      }),
    });
    assert.equal(rProt.status, 200);
    const protData = await rProt.json();
    assert.equal(protData.case.protamineSnapshotHeparinIu, 18500);
    assert.equal(protData.case.postProtamineActSec, 128);
    assert.ok(protData.case.postProtamineActAt);

    // Create duplicate Pump #2627-0 with custom start time
    const r2 = await fetch(`${srv.baseUrl}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pumpNumber: '2627-0',
        caseStartTime: '2026-12-28T14:30:00.000Z',
        timeMode: 'manual',
        manualEndTime: '2026-12-28T16:00:00.000Z',
        createdByName: 'Dr. Chan',
        createdByRole: 'Anaesthetist',
      }),
    });
    assert.equal(r2.status, 201);
    const { case: c2 } = await r2.json();
    assert.notEqual(c2.id, c1.id);
    assert.notEqual(c2.pumpRemark, c1.pumpRemark);

    await ssePromise;
    assert.equal(receivedEvents[0].event, 'snapshot');
    assert.equal(receivedEvents[1].data.reason, 'case_created');
    assert.equal(receivedEvents[2].data.reason, 'dose_added');
    assert.equal(receivedEvents[3].data.reason, 'dose_added');
    assert.ok(receivedEvents.some((e) => e.data && e.data.cases && e.data.cases.length === 2));
  } finally {
    abortController.abort();
    await srv.close();
  }
});

test('Google Spreadsheet sync uploads on entry, computes summary, and retrieves external changes on reload', async () => {
  const mockSheet = await startMockAppsScriptServer('secret123');
  const srv = await startTestServer({ allowLocalSyncUrl: true });

  try {
    // Configure sync against mock Apps Script server
    const cfgRes = await fetch(`${srv.baseUrl}/api/sync/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scriptUrl: mockSheet.url,
        passcode: 'secret123',
        autoSyncSec: 10,
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.hasPasscode, true);
    assert.equal(cfg.passcode, undefined, 'plaintext passcode must never be exposed');

    // Create case -> should auto-upload to mock sheet
    const startIso = '2026-12-28T08:00:00.000Z';
    const endIso = '2026-12-28T09:45:00.000Z';
    const cRes = await fetch(`${srv.baseUrl}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pumpPrefix: '2627',
        pumpNumber: 42,
        caseStartTime: startIso,
        timeMode: 'manual',
        manualEndTime: endIso,
        sex: 'male',
        heightCm: 175,
        tbwKg: 85,
        createdByName: 'Alex',
        createdByRole: 'Perfusionist',
      }),
    });
    assert.equal(cRes.status, 201);
    const created = await cRes.json();
    assert.equal(created.source, 'google_sheets');
    assert.equal(mockSheet.sheetCases.length, 1);

    // Add initial dose -> should upload computed summary
    const dRes = await fetch(`${srv.baseUrl}/api/cases/${created.case.id}/doses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        doseType: 'initial',
        doseIu: 26000,
        administeredAt: startIso,
        recordedByName: 'Alex',
        recordedByRole: 'Perfusionist',
      }),
    });
    assert.equal(dRes.status, 201);
    const addPayload = mockSheet.receivedActions.find((a) => a.action === 'addDose');
    assert.ok(addPayload, 'expected addDose POST to mock sheet');
    assert.equal(addPayload.payload.pumpNumber, '2627-42');
    assert.ok(addPayload.payload.case.residualHeparinIu > 0);
    assert.ok(addPayload.payload.case.protamineMg > 0);
    assert.equal(addPayload.payload.dose.recordedByRole, 'Perfusionist');

    // Simulate another clinician logging a dose directly into the Google Sheet
    mockSheet.sheetCases[0].doses.push({
      id: 'external-dose-2',
      doseType: 'bolus',
      doseIu: 5000,
      administeredAt: '2026-12-28T09:00:00.000Z',
      note: 'Entered from phone',
      recordedByName: 'Dr. Chan',
      recordedByRole: 'Anaesthetist',
      createdAt: '2026-12-28T09:00:00.000Z',
      updatedAt: '2026-12-28T09:00:00.000Z',
    });

    // Reload button endpoint retrieves external dose
    const reloadRes = await fetch(`${srv.baseUrl}/api/sync/reload`, { method: 'POST' });
    assert.equal(reloadRes.status, 200);
    const reloaded = await reloadRes.json();
    assert.equal(reloaded.source, 'google_sheets');
    assert.equal(reloaded.cases[0].doses.length, 2);
    assert.equal(reloaded.cases[0].doses[1].recordedByName, 'Dr. Chan');

    // Page reload refresh=1 endpoint also retrieves from sheet
    const refreshRes = await fetch(`${srv.baseUrl}/api/cases?refresh=1`);
    assert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    assert.equal(refreshed.source, 'google_sheets');
    assert.equal(refreshed.cases[0].doses.length, 2);

    // Patch CPB key events and verify BSA + durations sync to sheet
    const patchEventsRes = await fetch(`${srv.baseUrl}/api/cases/${created.case.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            id: 'ev-hep',
            eventType: 'heparin_loading',
            timestamp: '2026-12-28T08:00:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-bp-on',
            eventType: 'bypass_on',
            timestamp: '2026-12-28T08:15:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-xc-on',
            eventType: 'xclamp_on',
            timestamp: '2026-12-28T08:25:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-ca-on',
            eventType: 'circ_arrest_on',
            timestamp: '2026-12-28T08:40:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-acp-on',
            eventType: 'acp_on',
            timestamp: '2026-12-28T08:42:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-acp-off',
            eventType: 'acp_off',
            timestamp: '2026-12-28T08:52:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-ca-off',
            eventType: 'circ_arrest_off',
            timestamp: '2026-12-28T08:55:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-xc-off',
            eventType: 'xclamp_off',
            timestamp: '2026-12-28T09:10:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
          {
            id: 'ev-bp-off',
            eventType: 'bypass_off',
            timestamp: '2026-12-28T09:35:00.000Z',
            recordedByName: 'Alex',
            recordedByRole: 'Perfusionist',
          },
        ],
      }),
    });
    assert.equal(patchEventsRes.status, 200);
    const updatePayload = mockSheet.receivedActions.find((a) => a.action === 'updateCase');
    assert.ok(updatePayload, 'expected updateCase POST to mock sheet');
    assert.equal(updatePayload.payload.case.bsaM2, 2.01);
    assert.equal(updatePayload.payload.case.bypassMin, 80);
    assert.equal(updatePayload.payload.case.crossClampMin, 45);
    assert.equal(updatePayload.payload.case.circArrestMin, 15);
    assert.equal(updatePayload.payload.case.acpMin, 10);
    assert.equal(JSON.parse(updatePayload.payload.case.eventsJson).length, 9);

    // Apps Script template route serves Code.gs
    const scriptText = await fetch(`${srv.baseUrl}/api/sync/apps-script`).then((r) => r.text());
    assert.match(scriptText, /function doPost/);
    assert.match(scriptText, /LockService/);
    assert.match(scriptText, /eventsJson/);
  } finally {
    await srv.close();
    await mockSheet.close();
  }
});
