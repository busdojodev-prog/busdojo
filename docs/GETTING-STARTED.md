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

## 1. Download from GitHub

```powershell
git clone https://github.com/busdojodev-prog/busdojo.git
```
(or use "Code → Download ZIP" on GitHub and unzip)

## 2. Start

Double-click **`start.cmd`** in the folder. The first run installs packages (`npm install`) and takes a few minutes.
When "Server now running" appears, open **http://127.0.0.1:1880/** in your browser.

| Button at the top | What it does |
|---|---|
| 写真 (Photo) | Photos of the connected hardware and a wiring check |
| プログラム (Program) | The Node-RED editor (the flows) |
| ダッシュボード (Dashboard) | Gauges and charts |
| ▶ シミュレーション (Simulation) | While on, flows talk over CAN (blinks red) |
| exe に書き出す (Export to exe) | Turn your app into an .exe |

The **サンプル** (Sample) tab under Program has examples in groups ①–⑥ (its description is an overview).

> **The Function "エンジンの値に変換" in group ① is empty on purpose** (for practice: ask the AI to write it, step 5).
> So right after downloading, the debug node "変換結果" in ① shows nothing even with the simulation on. Nothing is broken.

## 3. Connect hardware (if you use it)

1. **Connect the NUCLEO over USB.** It appears in the photo view. If BusDojo firmware is not installed, a dialog
   "**NUCLEO にファームを書き込みますか？**" (Write firmware to the NUCLEO?) appears — press **書き込む** (Write).
   It takes about 30 seconds; do not unplug the USB
2. **CAN module:** hover over the NUCLEO photo to open a menu and choose "SN65HVD230". Wire it as the lines show
3. **USB-CAN:** it appears in the photo view when plugged in. Install Python 3.12, then run once:
   ```powershell
   py -3.12 -m pip install "python-can[gs_usb]" libusb-package
   ```
   Choose the partner from the menu over the CAN module or USB-CAN photo to check the connection (a green "届いた" means received)

## 4. Let the AI read BusDojo

Start the AI in the BusDojo folder (Claude Code example), keeping BusDojo running:
```powershell
cd busdojo
claude
```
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
- Saved data goes to `Documents\BusDojo\<name>`. The .exe is not signed, so SmartScreen appears the first time
  ("More info" → "Run anyway")

## Troubleshooting

| Symptom | What to check |
|---|---|
| `start.cmd` says Node.js is missing or too old | Install [Node.js](https://nodejs.org/) 22.9 or later and open it again |
| Simulation is on but "変換結果" in ① shows nothing | The Function in ① is still empty. Ask the AI to fill it (step 5) |
| **USB検出** (USB detection) badge is red | Is BusDojo (the `start.cmd` window) still running? |
| Nodes have a dashed red border | That hardware (NUCLEO / USB-CAN) is not visible over USB. Reconnect it |
| Nodes are grey with "シミュレーション停止中" | Press **▶ シミュレーション** (Simulation) |
| The AI cannot reach BusDojo | Is BusDojo running? Did you start the AI in the BusDojo folder? (check with `/mcp`) |
| The .exe window does not appear | Show `%LOCALAPPDATA%\BusDojoApps\<name>.log` to the AI |
