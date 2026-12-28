# PRODOSE CPB — One-Page Quick-Start Guide

Estimate residual **unfractionated heparin (IU)** and **1:1 protamine reversal dose (mg)** at the end of cardiopulmonary bypass using the strict iterative **PRODOSE** 2-compartment model (*Miles et al., PLoS Med 2021;18(6):e1003658*). Runs on phones, tablets, and desktops with free cross-device sync via our team Google Spreadsheet — no app store install or paid account required.

---

## 1. One-Time Phone Setup (1 Minute)

1. **Open the web app:** `https://hkgck.github.io/prodose-cpb/`
2. **Add to Home Screen (recommended on iPhone):** Open in **Safari** → tap **Share** (`□↑`) → **Add to Home Screen** → **Add**. It launches full-screen like a native app.
3. **Link the team Google Sheet:** Tap **Sheet Sync** (top right) → paste the team's **Apps Script Web App URL** (plus the **Team Passcode**, if one was set) → tap **Save & Connect**.
   - *No Google login needed on your phone.* Each device remembers the link automatically.

---

## 2. In-Theatre Workflow (Perfusionist & Anaesthetist)

| Step | Who | Action |
| :---: | :--- | :--- |
| **1. Sign In** | Everyone | Choose **Perfusionist** or **Anaesthetist** and enter your **name or initials** (tags every entry for clear handover). |
| **2. Open Case** | Perfusionist | Enter **Pump Number (`0–1000`)** → **Start Case Now**. Each case is auto-remarked with start time (e.g. `Pump #42 · 2026-12-28 08:15`). If that pump # was used before, open the existing case or enter a new start date/time. |
| **3. Log Doses** | Perfusionist | Enter **Sex**, **Height (cm)**, and **Weight (kg)**. Tap quick-add buttons (**+ Initial 300 IU/kg**, **+ Prime 5,000 IU**, **+ Bolus 5,000 IU**) or use the dose form + **Now** button. Every save uploads straight to the Google Sheet. |
| **4. Reversal** | Anaesthetist | Open the **Active** case on your phone to see live **Estimated Heparin (IU)** and **Protamine 1:1 (mg)** (plus **rounded up to 10 mg**) at the top and pinned in the bottom bar. Tap **↻ / Reload** anytime (also auto-refreshes every 10 s). |

---

## 3. Time Modes

- **Real-Time Mode (default):** Uses the live device clock and recalculates every second for active cases.
- **Artificial Time Mode:** Lets you enter custom **Case Start**, **dose times**, and **Time of Ending CPB** manually (ideal for planning ahead or retrospective review).

---

## 4. Clinical & Privacy Safety Notes

- **De-identified IDs only:** Use **Pump Number (`0–1000`)** — do **not** type patient names, HKID, or Hospital Numbers into the optional **Note** field.
- **Model scope:** Validated in adults **≤ 120 kg** undergoing CPB **≥ 28 °C** without dialysis or pre-existing coagulopathy. Heparin clearance slows in hypothermia (< 28 °C) and renal failure.
- **Always confirm clinically:** Use PRODOSE as a decision-support guide alongside **ACT / TEG / clinical haemostasis**.
- **Handover tip:** Tap **End Case** after reversal to move the case from **Active** to **Completed**.
