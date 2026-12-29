# Zigbee Atlas

> **Interactive Zigbee Mesh Topology, Custom Floorplan Studio, Live Hop-by-Hop Message Flow Visualizer, Device Controls & Failure Tracker for Home Assistant (ZHA & Zigbee2MQTT).**

![License: MIT](https://img.shields.io/badge/License-MIT-cyan.svg)
![Home Assistant](https://img.shields.io/badge/Home%20Assistant-ZHA%20%26%20Z2M-41BDF5.svg)
![HACS Compatible](https://img.shields.io/badge/HACS-Custom%20Integration-orange.svg)
[![Project Page](https://img.shields.io/badge/Website-GitHub%20Pages-22d3ee.svg)](https://honkamies.github.io/ZigbeeAtlas/)

🌐 **Project Page & Gallery:** [https://honkamies.github.io/ZigbeeAtlas/](https://honkamies.github.io/ZigbeeAtlas/)

---

## Introduction

Managing a growing Zigbee smart home quickly gets opaque: devices silently drop off, battery sensors cling to weak routers on the other side of the house, and it's hard to tell *which* repeater a sensor relies on — or *which* Home Assistant automations and dashboards will break if you replace or remove a device.

**Zigbee Atlas** turns your Zigbee mesh into a live, interactive command center built for Home Assistant (**ZHA** and **Zigbee2MQTT**):

- **See your real mesh — and your actual home:** Explore devices in Force, Radial Hop, or Hierarchy layouts, or upload your own multi-floor house floorplans with an **RF Signal Coverage Heatmap**.
- **Watch messages travel live:** Glowing signal comets animate hop-by-hop from sensor → router → coordinator (and back on commands) in real time.
- **Control, inspect & jump straight into Home Assistant:** Toggle lights/switches, blink physical devices with **Identify**, see every **HA automation, script, scene, and dashboard view** using a device (with 1-click deep-links), and repair or **Remove & Re-Pair** stubborn devices without hunting through menus.
- **Catch problems before they cascade:** Track offline/missing devices, low batteries, weak links, 2.4 GHz Wi-Fi overlap, and **Single-Point-of-Failure (SPOF) routers** with a built-in **What-If Outage Simulator**.

---

## Screenshots

### Interactive Mesh Topology Map
![Zigbee Atlas Mesh Map](docs/screenshots/01-mesh-map.png)

### Floorplan Studio (Custom Image Overlay + RF Signal Heatmap + Device Controls)
![Zigbee Atlas Floorplan Studio](docs/screenshots/02-floorplan-studio.png)

### Radial Hop Rings & What-If Router Outage Simulator
![Zigbee Atlas Outage Simulator](docs/screenshots/03-radial-outage-sim.png)

### Health, Failures, Quick Repair & 2.4 GHz RF Spectrum Analyzer
![Zigbee Atlas Health & Failures](docs/screenshots/04-health-failures.png)

### Live Hop-by-Hop Zigbee Message Flow
![Zigbee Atlas Live Traffic](docs/screenshots/05-live-traffic.png)

---

## Features

- **Interactive Mesh Topology Map (60fps HTML5 Canvas)**
  - **3 instant layouts:** Force-Directed Mesh, Radial Hop Rings, and Hierarchical Tree.
  - Distinct iconography for **Coordinator**, **Routers**, **End Devices**, **Offline/Missing Devices**, and **Single-Point-of-Failure (SPOF) Routers**.
  - LQI color-coded links, active route highlighting, drag-and-pin nodes, pan/zoom, search, and smart filters (`All`, `Routers`, `End`, `Offline`, `Weak LQI`, `SPOF`).
- **Floorplan Studio (Custom Image Overlay)**
  - Upload **your own floorplan images** (PNG, JPG, WebP, SVG) with **multi-floor support** (Ground Floor, Upstairs, Yard, Garage, etc.).
  - Drag-and-drop or click-to-place devices onto their real-world rooms.
  - **RF Signal Coverage / LQI Heatmap Overlay** to spot weak zones visually.
  - **Live glowing message packets flying across your floorplan** in real time.
  - Background dim control, pin scaling, JSON backup export, and one-click **PNG snapshot export**.
- **Live Hop-by-Hop Message Flow & Route Tracer**
  - Streams real-time Zigbee events (`state_changed`, `zha_event`, `call_service` in ZHA, or live MQTT topics in Zigbee2MQTT).
  - Reconstructs actual multi-hop paths using **Zigbee Routing Tables**, **Parent-Child Trees**, and **LQI-Weighted Dijkstra Shortest Paths** (clearly labeled per device).
  - Animates glowing comet packets and relay ripples across both the Mesh Map and Floorplan Studio.
  - **What-If Router Outage Simulator:** Test taking any router offline to instantly see which devices **reroute** vs become **orphaned**.
- **Live Device Controls & Identify**
  - Control paired Zigbee lights (ON/OFF, brightness, Kelvin color temperature), smart switches/plugs (with safety confirmations on critical power plugs), covers, fans, locks, selects, numbers, and **Identify buttons** (blink/flash a physical device to find it in a room).
  - Watch the glowing downlink command pulse travel from the Coordinator → Router(s) → Device, followed by the uplink confirmation pulse in real time.
- **Home Assistant Usage & Deep-Links**
  - Select any Zigbee device to see every **Home Assistant automation, script, scene, and Lovelace dashboard view** (both storage and YAML) referencing it — with 1-click links straight into HA's Automation Editor or exact Dashboard tab.
  - Displays an automatic **Impact Warning** before removing a device if automations or dashboards depend on it.
- **Troubleshoot & Repair Toolkit**
  - **Reconfigure Device** (re-push Zigbee bindings & reporting without losing HA entity IDs or automations).
  - **Remove & Auto-Re-Pair** (delete a dead/stuck device from ZHA or Z2M and immediately open a 120s pairing window).
  - **Pair via Specific Router** (join stubborn sensors directly through a nearby healthy router).
  - **2.4 GHz Zigbee vs Wi-Fi Channel Overlap Analyzer** and direct deep-links to each device's Home Assistant page.
- **Failure, Outage & Missing Device Tracker (SQLite)**
  - Tracks offline transitions, vanished ("ghost/missing") devices, weak LQI links, low batteries, and SPOF routers.
  - Computes an overall **Mesh Health Score (0–100%)**, per-device **Uptime %**, **24h LQI sparklines**, and actionable root-cause hints.
- **Native Home Assistant Integration (HACS-Ready)**
  - Ships with `custom_components/zigbee_atlas` featuring a **100% UI Config Flow** (no YAML required).
  - Automatically registers a **Zigbee Atlas sidebar panel** (`mdi:zigbee`) right inside Home Assistant.
  - Exposes native sensors (`sensor.zigbee_atlas_health_score`, `sensor.zigbee_atlas_offline_devices`, `binary_sensor.zigbee_atlas_mesh_problem`, `button.zigbee_atlas_trigger_topology_scan`, etc.) for HA dashboards & outage alert automations.

---

## Architecture

```mermaid
flowchart LR
    HA["Home Assistant (ZHA WebSocket)"] --> API["Zigbee Atlas Backend (FastAPI + SQLite)"]
    Z2M["Zigbee2MQTT (MQTT Broker)"] --> API
    API --> UI["Interactive Web UI (Mesh + Floorplan Studio)"]
    API --> HAC["HA Custom Integration (Sensors + Sidebar Panel)"]
```

---

## Quick Start (Docker Compose)

1. Clone this repository and create your `.env`:
   ```bash
   git clone https://github.com/honkamies/ZigbeeAtlas.git
   cd ZigbeeAtlas
   cp .env.example .env
   ```

2. Edit `.env`:
   - **For Home Assistant ZHA:** set `HA_URL` and a Home Assistant Long-Lived Access Token in `HA_TOKEN`.
   - **For Zigbee2MQTT:** set `ZIGBEE_ATLAS_SOURCE=z2m` and `MQTT_HOST` (plus optional credentials/base topic).
   - **To try Demo Mode instantly:** set `ZIGBEE_ATLAS_DEMO=true`.

3. Launch:
   ```bash
   docker compose up -d --build
   ```

4. Open **`http://<your-host>:8095`**.

---

## Home Assistant Integration (HACS / Manual)

1. In HACS, add this repository as a **Custom Repository** (category: **Integration**), or copy `custom_components/zigbee_atlas` into your Home Assistant `/config/custom_components/zigbee_atlas` directory.
2. Restart Home Assistant.
3. Go to **Settings → Devices & Services → Add Integration → Zigbee Atlas**.
4. Enter your Zigbee Atlas URL (e.g. `http://192.168.1.50:8095`) and leave **Add Zigbee Atlas to Home Assistant sidebar** checked.

### Exposed Home Assistant Entities

| Entity | Description |
|---|---|
| `sensor.zigbee_atlas_health_score` | Overall Zigbee mesh health score (`0–100%`) |
| `sensor.zigbee_atlas_online_devices` | Count of online Zigbee devices |
| `sensor.zigbee_atlas_offline_devices` | Count of offline devices (lists names in attributes) |
| `sensor.zigbee_atlas_weak_links` | Count of links below the LQI warning threshold |
| `sensor.zigbee_atlas_spof_routers` | Count of single-point-of-failure routers |
| `sensor.zigbee_atlas_average_lqi` | Mean mesh LQI across online devices |
| `sensor.zigbee_atlas_active_incidents` | Currently open outage/weak-signal/battery incidents |
| `sensor.zigbee_atlas_messages_per_minute` | Live Zigbee message rate |
| `binary_sensor.zigbee_atlas_mesh_problem` | Turns `on` when devices drop offline or health degrades |
| `button.zigbee_atlas_trigger_topology_scan` | Triggers an active ZHA/Z2M topology scan |

---

## REST & WebSocket API

- `GET /api/topology` — Full device list, links, active routes, SPOFs, and health summary
- `GET /api/ha-summary` — Compact summary used by the Home Assistant integration
- `GET /api/traffic` — Recent live Zigbee message stream with resolved hop paths
- `GET /api/incidents` — Active & historical outage/failure records
- `GET /api/devices/{ieee}/usage` — Discover HA automations, scripts, scenes, and dashboard views using a device
- `POST /api/devices/{ieee}/control` — Execute safe allowlisted HA/Z2M controls (lights, switches, identify, selects, numbers)
- `POST /api/devices/{ieee}/reconfigure` — Re-push Zigbee bindings & reporting
- `POST /api/devices/{ieee}/remove` — Remove a device and optionally open Permit Join immediately
- `POST /api/permit-join` — Open Zigbee pairing globally or via a specific router
- `POST /api/devices/{ieee}/trace` — Fire an on-demand visual route trace pulse
- `POST /api/simulate-outage` — Simulate router outages (`{"offline_ieees": [...]}`)
- `POST /api/scan` — Trigger an active ZHA/Z2M topology scan
- `GET / POST / DELETE /api/floorplans` — Multi-floor custom image and device placement management
- `WS /ws` — Real-time topology & live message flow stream

---

## License

MIT — feel free to use, modify, and share!
