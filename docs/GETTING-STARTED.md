# Getting started with BusDojo (from GitHub to a working .exe)

**English** | [日本語](GETTING-STARTED.ja.md)

BusDojo lets you **ask an AI** to build small apps that receive CAN data, convert it, show it on gauges and save it.
Finished apps can be exported as an **.exe** that runs on other PCs with a double-click.

```
Download from GitHub → Start → Connect hardware → Ask the AI (flow, gauges) → Check with the simulation → Export .exe → Use the .exe
```

> **Note:** the BusDojo screens are currently in Japanese. Labels are shown here in Japanese with their meaning in English.

> **For the AI:** this file is for people. Follow "アプリを一通り作る" (build an app end to end) in `AI-GUIDE.md` —
> every step can be done with the MCP tools.

---

## 0. What you need

| Item | Needed? | Notes |
|---|---|---|
| Windows 10 / 11 PC | Required | Microsoft Edge (used for the .exe window) |
| [Node.js](https://nodejs.org/) 22.9 or later | Required | Runs BusDojo |
| An AI that can use MCP (e.g. [Claude Code](https://docs.claude.com/en/docs/claude-code/overview)) | Required | Operates BusDojo |
| NUCLEO-G474RE + CAN module (SN65HVD230) | For hardware | BusDojo flashes the firmware (step 3) |
| USB-CAN adapter (candleLight / CANable) | For hardware | Needs Python 3.12 + python-can (step 3) |

Without hardware you can still try everything with the **demo bus** (a fake bus inside BusDojo that sends engine speed and other
CAN frames).

> **You can ask the AI to install Node.js and Python too.** If your AI runs without Node.js (e.g. the Claude desktop app),
> get the folder in step 1, open it in the AI and paste this. It will take you through starting BusDojo (step 2).
> ```
> Get BusDojo ready to use. Check what is missing and show me a list of what you will install first. Install it after I say OK
> ```
> When Windows asks whether to allow changes, check it yourself and press Yes. Manual steps are given below.

## 1. Download from GitHub

```powershell
git clone https://github.com/busdojodev-prog/busdojo.git
```
(or use "Code → Download ZIP" on GitHub and unzip; the folder is then named `busdojo-main`)

## 2. Start

Double-click **`start.cmd`** in the folder. The first run installs packages (`npm install`) and takes a few minutes.
When "Server now running" appears, open **http://127.0.0.1:1880/** in your browser.
Keep the black window open while you use BusDojo.

> **These messages in the black window are fine — just carry on:**
> `npm warn install-scripts …`, `npm notice New major version of npm available …`,
> `[warn] Projects disabled …`, `[warn] Using unencrypted credentials`

| Button at the top | What it does |
|---|---|
| 写真 (Photo) | Photos of the connected hardware and a wiring check |
| プログラム (Program) | The Node-RED editor (the flows) |
| ダッシュボード (Dashboard) | Gauges and charts |
| ▶ シミュレーション (Simulation) | Starts CAN communication for the flows (blinks red). Press again to stop |
| AI に頼む (Ask the AI) | How to ask the AI, with example requests to copy (in Japanese) |
| exe に書き出す (Export to exe) | Turn your app into an .exe |

### Once it is running, ask the AI this

1. Keep BusDojo open, and open the **BusDojo folder** in your AI (e.g. Claude Code; see step 4)
2. Copy and paste this:
   ```
   Fill in the Function "エンジンの値に変換" in group ① of the sample as its description says. When it works, show me the dashboard
   ```
3. In a few minutes the AI writes the code, runs it and shows you the chart

No hardware is needed.

The **サンプル** (Sample) tab under Program has examples in groups ①–⑥ (its description is an overview).

> **The Function "エンジンの値に変換" in group ① is empty on purpose** (for practice: ask the AI to write it, step 5).
> So right after downloading, the debug node "変換結果" in ① shows nothing even with the simulation on. Nothing is broken.

## 3. Connect hardware (if you use it)

To let the AI do it, paste this after step 4. Plugging in USB and wiring are up to you.
```
Set up the USB-CAN and NUCLEO. Check what is missing and show me a list of what you will install first. Install it after I say OK, then check that they can communicate
```

To do it yourself:

1. **Connect the NUCLEO over USB.** It appears in the photo view. If BusDojo firmware is not installed, a dialog
   "**NUCLEO にファームを書き込みますか？**" (Write firmware to the NUCLEO?) appears — press **書き込む** (Write).
   It takes from a few seconds to about 30 seconds; do not unplug the USB
2. **CAN module:** hover over the NUCLEO photo to open a menu and choose "SN65HVD230". Wire it as the lines show
3. **USB-CAN:** it appears in the photo view when plugged in, but **plugging it in is not enough to communicate**:
   BusDojo opens it through Python
   - Install [Python 3.12.10](https://www.python.org/downloads/release/python-31210/), "Windows installer (64-bit)" (3.12, not 3.13 or later; "Install Now" is fine)
   - Open a new PowerShell window and run once:
     ```powershell
     & "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" -m pip install "python-can[gs_usb]" libusb-package
     ```

   Choose the partner from the menu over the CAN module or USB-CAN photo to check the connection (a green "届いた" means received)

## 4. Let the AI read BusDojo

Open the BusDojo folder in the AI (Claude Code example), keeping BusDojo running. An ordinary chat window cannot operate it.

- **Claude desktop app:** choose the BusDojo folder in the Code view
- **Terminal:**
  ```powershell
  cd <BusDojo folder>
  claude
  ```

The folder path is shown under **AI に頼む** (Ask the AI) in BusDojo.

Type `/mcp`; when **`busdojo`** shows as connected you are ready (allow it the first time you are asked).
The AI reads `CLAUDE.md` and `AI-GUIDE.md` to learn how to use BusDojo.

## 5. Ask the AI

Just ask in plain words. The AI builds the flow, places gauges, checks with the simulation and shows you a screenshot.

**To try it first (demo bus):**
> Fill in the Function "エンジンの値に変換" in group ① of the sample as its description says. When it works, show me the dashboard

**To build your own app:**
> Make an app in a new tab "Engine view" that takes engine speed and vehicle speed from 0x0C0 on the demo bus and shows them on a
> half gauge and a chart. Turn it red above 6000 rpm. Check it with the simulation and show me the screen

> Show the battery voltage from 0x3E0 on the USB-CAN (byte0-1, mV) on the free-layout panel as a number and an LED (on below 12 V)

**Tips**
- Give the **CAN ID and the byte layout** (which bytes mean what, and any scaling). The AI asks if something is unclear
- You can name the kind of gauge (gauge, chart, number, LED, table) and the values that should turn red
- To change the look, say "make the gauge bigger" or "put the chart below" (the AI takes screenshots to check)
- You can also lay out nodes yourself in the Program view, write a spec in a Function's description and ask "fill in this Function"

## 6. Check with the simulation

Press **▶ シミュレーション** (Simulation) in the top bar: flows start talking over CAN (the button blinks red).
Watch the gauges in the Dashboard. Press it again to stop. The AI switches it on and off itself when checking.

Stop it when you are done. While it runs, sample ① adds one line per second to `data\engine-log.csv`.

## 7. Export as an .exe

Ask the AI, or do it yourself:

- **Ask the AI:** "Export the Engine view tab as an .exe named engine-view" → after a few minutes **`dist\engine-view.exe`**
  appears in the BusDojo folder
- **Yourself:** **exe に書き出す** (Export to exe) in the top bar → choose tabs → **書き出す** (Export) → **exe を保存** (Save exe)

The first export downloads Python, so it takes a few extra minutes. The .exe is about 150 MB.

## 8. Use the .exe

- **Double-click** the .exe to open a dashboard-only window (Edge app window). Closing it stops the app
- To use it on **another PC**, just copy the .exe (no Node.js or Python needed; Windows and Edge are required)
- The .exe **always communicates** (there is no simulation button). Connect the NUCLEO / USB-CAN before starting it
- Do not run BusDojo at the same time on the same PC (they compete for the hardware). Close BusDojo (the `start.cmd` window) first
  (if it is still running, the .exe asks you to close it and waits)
- Saved data goes to `Documents\BusDojo\<name>`. The .exe is not signed, so SmartScreen appears the first time
  ("More info" → "Run anyway")

## Updating to a new version

What you make is stored here. **Copy it somewhere else before updating.**

- `flows.json`: flows and dashboards
- `panels\`: free-layout panel layouts
- `data\`: saved data

If you used the ZIP, unzip the new version into another folder and copy these three into it.
With Git, `git pull` may stop if you have changed `flows.json`.
The samples are in `flows.json` too, so copying it keeps the samples from your old version.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `start.cmd` says Node.js is missing or too old | Install [Node.js](https://nodejs.org/) 22.9 or later and open it again (or ask the AI; see step 0) |
| Not sure what to do next | Press **AI に頼む** (Ask the AI) at the top, or paste the request in step 2 into your AI |
| "CAN の相手から返事がありません" (no reply from the CAN partner, `send: tx full`) | Nothing on the bus acknowledges what the NUCLEO sends. Check the USB-CAN setup (step 3, item 3), wiring and termination. With only a NUCLEO connected this is expected |
| A node says "Python 3.12 が見つかりません" (not found) or "python-can … 未インストール" (not installed) | Step 3, item 3. It connects by itself a few seconds after installing (no restart needed) |
| "COM○ を開けません" (cannot open the COM port) | Is an exported .exe or another serial program using the NUCLEO? |
| Simulation is on but "変換結果" in ① shows nothing | The Function in ① is still empty. Ask the AI to fill it (step 5) |
| **USB検出** (USB detection) badge is red | Is BusDojo (the `start.cmd` window) still running? |
| Nodes have a dashed red border | That hardware (NUCLEO / USB-CAN) is not visible over USB. Reconnect it |
| Nodes are grey with "シミュレーション停止中" | Press **▶ シミュレーション** (Simulation) |
| The AI cannot reach BusDojo | Is BusDojo running? Did you open the BusDojo folder in the AI? (check with `/mcp`) If you have just installed Node.js, reopen the AI session |
| The .exe window does not appear | Show `%LOCALAPPDATA%\BusDojoApps\<name>.log` to the AI |
