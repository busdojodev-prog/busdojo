# BusDojo

**English** | [日本語](README.ja.md)

BusDojo is a Windows environment for building small apps that **receive CAN data, convert it, show it on gauges and save it** —
by **asking an AI** to build them in [Node-RED](https://nodered.org/). You can also **check your wiring on a photo** of the
microcontroller board (NUCLEO), the CAN module and a USB-CAN adapter.

You describe what you want (or lay out the flow and write a spec in each Function node's description);
the AI writes the code over MCP, runs it and checks it. Finished apps can be **exported as a single .exe**
that runs on other Windows PCs with a double-click.

Version: **0.1.3** (see [CHANGELOG.md](CHANGELOG.md))

**New here? Start with [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)**: download from GitHub → let the AI build a flow and
gauges → check it with the simulation → export an .exe and use it on another PC.

> **Note:** the BusDojo screens and node labels are currently in **Japanese**. This README gives each label in Japanese with its
> meaning in English, e.g. **▶ シミュレーション** (Simulation). An English UI is planned.

## Start

Double-click `start.cmd` (the first run installs packages with `npm install`). Requires Node.js 22.9 or later (`start.cmd` stops with a message if it is missing or too old).
You can also ask the AI to install Node.js and Python for you ([Getting started](docs/GETTING-STARTED.md), step 0).

Open http://127.0.0.1:1880/ and switch views with the buttons at the top:

| Button | What it shows |
|---|---|
| 写真 (Photo) | Photos of the NUCLEO / USB-CAN detected over USB, with the module wiring and its status. The right panel shows pins and NUCLEO status |
| プログラム (Program) | The Node-RED editor (`/editor/`; can also be opened in another tab) |
| ダッシュボード (Dashboard) | Gauges and charts (`/dashboard`) |

### Once it is running, ask the AI this

Keep BusDojo open, open **this folder** in your AI (e.g. Claude Code) and paste this. No hardware is needed.

```
Fill in the Function "エンジンの値に変換" in group ① of the sample as its description says. When it works, show me the dashboard
```

**AI に頼む** (Ask the AI) in the top bar has more example requests to copy (in Japanese).

## Simulation (start / stop CAN communication)

There is a **▶ シミュレーション** (Simulation) button in the top bar of BusDojo and of the Node-RED editor.
- **Node-RED flows only talk over CAN while the simulation is running** (`can in` / `can out` on the demo bus or USB-CAN,
  `nucleo in` / `nucleo out`). While running, the button blinks red and a red line appears under the top bar
- When stopped, the buses are closed (other programs can use the USB-CAN). `can in` / `nucleo in` emit nothing and
  `can out` / `nucleo out` send nothing; their node status is grey, "シミュレーション停止中" (simulation stopped).
  Inject and Function nodes still run, but nothing goes out on CAN
- BusDojo starts with the simulation stopped. The photo view's check frame (when wired) runs regardless of the simulation
- Exported .exe apps always communicate (there is no button)
- The AI checks and switches it with the MCP tool `nr_simulation`

Hardware nodes (`can in` / `can out` in orange, `nucleo in` / `nucleo out` in blue) have a thick black border, a shadow and
bold labels in the editor (palette category "BusDojo（ハードウェア）" = hardware).
When the NUCLEO or USB-CAN is not visible over USB, the nodes that use it turn reddish with a dashed red border, and the top bar
shows "NUCLEO 未接続" / "USB-CAN 未接続" (not connected). Those nodes then emit and send nothing (no errors; status "未接続").
Demo-bus nodes are not affected.

## Open a dashboard page in another tab

- On the Dashboard view, **このページを別タブで ↗** (open this page in another tab) in the top bar opens the current page in a new browser tab
- In the Node-RED editor, right-click any dashboard node (page, group, widget, free-layout panel): the first menu item,
  **ダッシュボードで開く ↗** (open in dashboard), opens the page that node is on

## Layout

```
busdojo/
├─ start.cmd                     Start BusDojo
├─ settings.js                   Node-RED settings (listens on 127.0.0.1:1880 only)
├─ flows.json                    Flows (the "サンプル" (Sample) tab)
├─ AI-GUIDE.md                   Rules and procedures for the AI (in Japanese; the AI reads it)
├─ CLAUDE.md                     Read automatically by Claude Code
├─ mcp/server.js                 MCP server the AI uses to operate Node-RED (no dependencies; can also export .exe with nr_export)
├─ docs/GETTING-STARTED.md       Getting started (download from GitHub to using the .exe). Japanese: GETTING-STARTED.ja.md
├─ dist/                         .exe files exported by the AI (not in Git)
├─ packages/
│  ├─ busdojo-nodes/             Custom nodes (can in / can out / bus config, nucleo in / out, simulation switch) and can_bridge.py
│  ├─ busdojo-photo/             BusDojo screens and photo view (public/), plus USB detection, serial, firmware flashing
│  ├─ busdojo-panel/             Free-layout panel (a custom dashboard widget; no build step)
│  └─ busdojo-export/            Export a tab as a standalone .exe
├─ panels/                       Free-layout panel layouts (one file per panel node)
├─ data/                         Where file nodes save
├─ firmware/                     NUCLEO-G474RE firmware (build.ps1 [-Flash] [-Release]); prebuilt release in firmware/release/
├─ docs/05-firmware.md           Firmware notes (Japanese)
└─ tools/                        Manual CAN tools (can_listen / can_send / can_probe)
```

## Let the AI build it (MCP)

`.mcp.json` at the repository root registers the MCP server, so opening Claude Code in this folder is enough.
For Claude Desktop, add this to `mcpServers` in its settings (adjust the path):

```json
"busdojo": {
  "command": "node",
  "args": ["C:\\path\\to\\busdojo\\mcp\\server.js"]
}
```

The Function in group ① of the sample ("エンジンの値に変換") is left empty on purpose, as an example for the AI to fill in. Until it is filled, the debug node in ① shows nothing.

Example requests: "Fill in the Function in group ① of the sample as its description says",
"Make an app that shows the demo bus engine speed on a gauge, and export it as an .exe".
You can write requests in English; the AI translates as needed.

MCP tools (used by the AI):

| Tool | What it does |
|---|---|
| `nr_layout_guide` | Read the AI guide (AI-GUIDE.md) |
| `nr_get_flows` / `nr_update_nodes` / `nr_set_function` | Read flows · add / change / remove nodes · write a Function (all deploy) |
| `nr_list_node_types` | List available node types |
| `nr_simulation` | Show / start / stop the simulation (CAN communication) |
| `nr_inject` / `nr_debug` | Press an inject · collect debug output (to check behaviour) |
| `nr_screenshot` | Take a screenshot of a dashboard page (to check layout) |
| `nr_export` / `nr_export_status` | Export tabs as an .exe; the result is placed in `dist/` |

## Sample: ECU emulation

USB-CAN and NUCLEO are both CAN endpoints in Node-RED (`can in` / `can out`, `nucleo in` / `nucleo out`).
ECU behaviour (responses to requests, periodic frames) is written in Function nodes (by the AI).
The **サンプル** (Sample) tab holds the examples, boxed in numbered groups; its description is an overview.
Groups ③④ are the ECU and the tester: the NUCLEO acts as an ECU (answers OBD-II mode 01 requests on 0x7E0 with 0x7E8 and sends
0x0C0 every 100 ms); the USB-CAN acts as a tester (asks for engine speed, vehicle speed and coolant temperature every second and
charts them at http://127.0.0.1:1880/dashboard/ecu).
http://127.0.0.1:1880/dashboard/ecu-panel is a control panel built from standard widgets (switches, sliders, buttons, gauges, a table…).
http://127.0.0.1:1880/dashboard/panel is the free-layout panel: press **✎ 編集** (Edit), drag widgets (gauge, chart, number, LED,
switch, button, slider, text) anywhere, and **保存** (Save) stores the layout in `panels/`.
Sending from the NUCLEO requires firmware 0.4.0 or later.

## Export a standalone app (.exe)

**exe に書き出す** (Export to exe) in the top bar turns the selected tabs into a single .exe (`packages/busdojo-export`).
- Double-click it to open only the dashboard in an Edge app window (no address bar; no editor or admin API, so flows cannot be
  changed). No console window. Closing the window stops the app. Double-clicking while it runs opens the running app's window
- Log: `%LOCALAPPDATA%\BusDojoApps\<name>.log`. If it cannot start, the reason is also shown on screen
- Runs on Windows PCs without Node.js or Python (Node, Node-RED and Python for USB-CAN are bundled; about 150 MB)
- Exports the **deployed** flows. The first run unpacks to `%LOCALAPPDATA%\BusDojoApps\<name>-<timestamp>` (later runs start quickly)
- File nodes save to `Documents\BusDojo\<name>`
- Free-layout panel layouts are included. Whether the panel can be edited in the .exe is chosen at export time; layouts saved in the
  .exe go to `Documents\BusDojo\<name>\panels`
- Do not run BusDojo (Node-RED) and the .exe at the same time on one PC — they compete for the NUCLEO COM port and the USB-CAN
  (if BusDojo is running, the .exe waits until you close it)
- The .exe is not signed, so SmartScreen appears on first launch ("More info" → "Run anyway")
- Work folder: `%LOCALAPPDATA%\BusDojo\export\<timestamp>-<name>`; Python is prepared once in `export-cache` and reused

## Using a USB-CAN adapter

Set the bus config (`busdojo-can-bus`) to "USB-CAN". candleLight / CANable (gs_usb) adapters are opened with python-can.

```powershell
& "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" -m pip install "python-can[gs_usb]" libusb-package
```

Python is looked up in this order: `BUSDOJO_PYTHON` → `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` → `%ProgramFiles%\Python312\python.exe` → `python`.
It is looked up every time the adapter is opened, so installing it while BusDojo is running works without a restart.

## Photo view

- USB detection: `packages/busdojo-photo/scan.ps1` (every 1.5 s). The **USB検出** (USB detection) badge in the top bar is green
  when detection is running, yellow when it is late (6 s+), red when it has stopped (15 s+)
- When a NUCLEO is detected, its COM port is read by `serial.ps1` (`BUSDOJO_COM` pins the port).
  The NUCLEO boots in monitor mode, so BusDojo sends `env bench` / `can join` / `wire test`
- **NUCLEO firmware:** when a NUCLEO is connected, BusDojo checks whether BusDojo firmware is installed and up to date.
  If not (no version reply within 10 s of opening the port) or if it is old, a dialog asks whether to flash it. Pressing
  **書き込む** (Write) copies the release firmware (`firmware/release/busdojo-<version>.bin`) to the NUCLEO's USB drive (D: etc.),
  which flashes it (an ST-LINK feature; no toolchain needed). **あとで** (Later) won't ask again until the NUCLEO is reconnected.
  **ファームを書き込む** (Write firmware) on the NUCLEO tab of the right panel reflashes at any time
- The NUCLEO and USB-CAN appear when detected over USB. Choose the CAN module from the menu that appears over the NUCLEO photo
- Click the NUCLEO, the CAN module or the USB-CAN to select it (it lights up with a blue frame; click empty space to deselect).
  The right panel shows information about the selection (NUCLEO: pins / NUCLEO / JSON tabs; CAN module and USB-CAN: info, pins,
  notes) and is hidden when nothing is selected. Hovering a row of a pin table highlights that pin on the photo
- **配置を保存** (Save layout) writes pin positions to files (NUCLEO: `public/boards/nucleo-g474re-photo.json`; CAN module /
  USB-CAN: `boxes` in `public/modules/<id>.json`). Until saved, adjusted pin positions exist only in that browser
- The CAN module and USB-CAN start unwired. Choose the partner from the menu over either photo to draw the CANH / CANL / GND
  wires; **結線を外す** (Unwire) removes them. Changing the module or unplugging the USB-CAN also unwires. While unwired, no check
  frames are sent, the USB-CAN badge reads "未結線（確認しない）" (not wired, not checked) and Node-RED can use the USB-CAN
- **While the photo view is visible and the CAN module and USB-CAN are wired, the photo view uses the USB-CAN.** It sends a check
  frame (ID 0x5BD, `42 44 seq`) about once a second; when the NUCLEO receives it, the USB-CAN badge turns green
  ("届いた" = received). Meanwhile Node-RED's USB-CAN nodes pause with the status "写真タブが USB-CAN を使用中" (photo view is
  using USB-CAN). Leaving the photo view (another tab or window) returns it to Node-RED within 6 s. The demo bus always runs

## License

[Apache License 2.0](LICENSE). Free to use, modify, redistribute and use at work (keep the copyright notice and [NOTICE](NOTICE)).

- The license does not grant permission to use the name "BusDojo" (Apache-2.0, section 6). If you distribute a modified
  version, please give it a name that cannot be mistaken for the official one
- Dependencies and bundled software (Node.js, Node-RED, Node-RED Dashboard 2.0, Python, python-can, etc.) are under their own licenses
- No warranty. You are responsible for what you send on a CAN bus

## Custom work (paid)

BusDojo itself is free. The following is available as paid work:

- Support for new hardware (USB-CAN adapters, CAN modules, other MCU boards, etc.)
- Flows, dashboards and firmware tailored to your use
- Other protocols such as KWP

Testing is done on the bench only. Modifications that affect safety, such as rewriting a real vehicle's ECU, are not accepted.

Contact **busdojo.dev@gmail.com** (what you want to do, the hardware, and when you need it).
BusDojo is a one-person project, so replies may take a few days.
