# PRODOSE CPB — Pump Number, Role Login & Free Google Spreadsheet Sync

A **zero-dependency** Node.js web application implementing the **strict iterative PRODOSE 2-compartment heparin decay recursion** (10-minute fast-compartment half-life, corrected slow-compartment decay exponent, $W_{\text{eff}} = \min(\text{TBW},\,\text{Devine IBW})$, and **1:1 protamine reversal** at `1 mg / 100 IU`), designed for cross-device synchronisation with **no paid subscriptions**.

Reference: Miles LF et al., *PLoS Med*. 2021;18(6):e1003658 (NCT03532594).

## Live Web App & Single-File Download
- **Web App (GitHub Pages — phones, tablets & desktops):** https://hkgck.github.io/prodose-cpb/
- **Standalone offline HTML download:** [prodose-cpb.html](prodose-cpb.html) (identical single-file copy served at `index.html`)
- **One-page teammate quick-start guide:** [TEAM_GUIDE.md](TEAM_GUIDE.md)

Open the web app link on any device, sign in as **Anaesthetist** or **Perfusionist**, and paste your Google Apps Script Web App URL once under **Sheet Sync** to sync across devices via your own Google Spreadsheet.

## What's Included
- **Mandatory Clinician Login Gate:** Every user must select **Anaesthetist** or **Perfusionist** and enter their name/initials before accessing cases or logging heparin doses. Use the top-bar button to switch users.
- **Pump Number (`0–1000`) + Start-Time Remark:** Cases are identified by an integer pump number (`0–1000`) automatically remarked with the case start date and time (e.g., `Pump #42 · 2026-12-28 08:15`). Entering a pump number that already exists shows prior matching case(s) with an **Open Case** button and requires specifying a **Case Start Date & Time** to create a separate case.
- **Real-Time & Artificial Time Modes:**
  - **Real-Time Mode:** Live device clock recalculating every second.
  - **Artificial Time Mode:** Manually enter exact **Case Start**, **Time of Heparin Given**, and **Time of Ending CPB**.
- **Two-Way Google Spreadsheet Sync (Free via Apps Script) + Reload Button:**
  - Automatically uploads every case creation, edit, deletion, parameter update, and heparin dose to a Google Spreadsheet on your Google Drive.
  - Automatically retrieves the latest data from the spreadsheet on **page load** and after **every data entry**.
  - Prominent **Reload** button in the top bar (plus configurable background auto-refresh every 10–30s).
  - Also supports real-time **LAN SSE push** (`/api/events`) across devices connected to the same local server.

## Quick Start (Local Server — Zero Dependencies)

Requires Node.js 20+. No `npm install` needed:

```bash
cd prodose-app
node server.js
```

Open the printed local URL or LAN address (e.g. `http://192.168.1.x:3000`) on your phone/tablet.

## Setting Up Free Google Spreadsheet Sync (4 Steps)

1. Create a blank **Google Sheet** in your Google Drive (e.g., `PRODOSE CPB Cases`).
2. Open **Extensions → Apps Script**, replace the editor contents with [google-apps-script/Code.gs](google-apps-script/Code.gs) (or click **Sheet Sync → Copy Code.gs** in the app), optionally set `TEAM_PASSCODE`, and Save.
3. Click **Deploy → New deployment → Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
4. Copy the generated Web App URL (`https://script.google.com/macros/s/.../exec`), click **Sheet Sync** in the PRODOSE app top bar, paste the URL (and optional passcode), and click **Save & Connect**.

### Spreadsheet Tabs Created Automatically
- **`Cases`**: `id`, `pumpNumber`, `pumpRemark`, `status`, `caseStartTime`, `timeMode`, `manualEndTime`, `sex`, `heightCm`, `tbwKg`, `ibwKg`, `effectiveWeightKg`, `residualHeparinIu`, `protamineMg`, `createdByName`, `createdByRole`, `createdAt`, `updatedAt`
- **`Doses`**: `id`, `caseId`, `pumpNumber`, `pumpRemark`, `doseType`, `doseIu`, `administeredAt`, `note`, `recordedByName`, `recordedByRole`, `createdAt`, `updatedAt`

*(Note: Apps Script handles ~1–2 s request latency and uses `LockService` to prevent simultaneous overwrite conflicts when an anaesthetist and perfusionist save at the same moment. For zero local server at all, you can host the standalone HTML version on GitHub Pages / Netlify / Drive — everyone's phone talks directly to the same Apps Script Web App URL.)*

## Run Automated Tests

```bash
npm test
```

## Clinical & Privacy Note
- Using **Pump Number (0–1000)** avoids placing patient identifiers (such as Hospital Numbers) into Google Drive.
- The PRODOSE model excluded patients < 18 years, total body weight > 120 kg, dialysis dependence, and therapeutic hypothermia < 28 °C. Always verify heparin reversal clinically with ACT/TEG.
