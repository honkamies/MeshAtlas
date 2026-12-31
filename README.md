# MeshAtlas

> **Unified Zigbee, Thread & Matter Mesh Topology Map, Custom Floorplan Studio with RF Heatmaps, Live Hop-by-Hop Message Flow Visualizer, Device Controls & Failure Tracker for Home Assistant.**

![License: MIT](https://img.shields.io/badge/License-MIT-cyan.svg)
![Protocols](https://img.shields.io/badge/Protocols-Zigbee%20%7C%20Thread%20%7C%20Matter-2dd4bf.svg)
![Home Assistant](https://img.shields.io/badge/Home%20Assistant-ZHA%20%7C%20Z2M%20%7C%20OTBR%20%7C%20Matter-41BDF5.svg)
![HACS Compatible](https://img.shields.io/badge/HACS-Custom%20Integration-orange.svg)
[![Project Page](https://img.shields.io/badge/Website-GitHub%20Pages-22d3ee.svg)](https://honkamies.github.io/MeshAtlas/)

🌐 **Project Page & Gallery:** [https://honkamies.github.io/MeshAtlas/](https://honkamies.github.io/MeshAtlas/)

---

## Introduction

Modern smart homes rarely run a single wireless protocol anymore — you have **Zigbee** sensors and plugs, **Thread** Border Routers and Matter-over-Thread devices, plus **Matter over Wi-Fi** lights — all sharing the same rooms and 2.4 GHz RF spectrum.

**MeshAtlas** *(formerly Zigbee Atlas)* unifies **Zigbee (ZHA & Zigbee2MQTT)**, **Thread (OpenThread Border Router)**, and **Matter** into one live, interactive command center for Home Assistant:

- **Color- & shape-coded multi-protocol mesh:** Instantly distinguish **Zigbee** (Cyan/Emerald hexagons, squares & circles), **Thread** (Electric Teal octagons & dashed mesh links), and **Matter over Wi-Fi** (Vivid Fuchsia diamonds with Multi-Admin Fabrics display), with instant protocol filter pills across every view.
- **See your real mesh — and your actual home:** Explore devices in Force, Radial Hop, or Hierarchy layouts, or upload your own multi-floor house floorplans with an **RF Signal Coverage Heatmap**.
- **Watch messages travel live:** Glowing protocol-colored comets animate hop-by-hop across both the topology graph and your floorplan in real time.
- **Control, inspect & jump straight into Home Assistant:** Toggle lights/switches, blink physical devices with **Identify**, inspect every **HA automation, script, scene, and dashboard view** using a device (with 1-click deep-links), and repair or **Remove & Re-Pair** stubborn Zigbee devices.
- **Catch RF & mesh problems early:** Track offline/missing devices across all protocols, low batteries, weak links, **2.4 GHz Zigbee + Thread vs Wi-Fi channel coexistence**, and **Single-Point-of-Failure (SPOF) routers** with a built-in **What-If Outage Simulator**.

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
- **Floorplan Studio, Multi-Floor 3D Stack & Built-in Blueprint Builder**
  - Upload **your own multi-floor images** (PNG, JPG, WebP, SVG) **or draw your own floorplans from scratch** inside the built-in **Cyber-Blueprint Builder** (rooms, walls, 4-way flip/mirror doors, double-pane windows, stairs, fixtures, custom colors, real-world `m`/inches scale or Freeform mode, exact length inputs, element locking, double-click quick selection, and starter templates).
  - Switch seamlessly between **Single Floor (2D)**, **All Floors Side-by-Side Grid**, and an interactive **3D Isometric Stacked Building View** with vertical cross-floor RF beams and live packets traveling between floors.
  - **RF Signal Coverage / LQI Heatmap Overlay**, cross-floor portal badges, floor stack reordering, and one-click **PNG snapshot export**.
  - **Embeddable Home Assistant Dashboard Card (`?embed=floorplan`):** Click **HA Card** to generate a ready-to-paste `type: iframe` Webpage card showing only your live floorplan & devices—complete with a compact floating quick-control popup to toggle lights, check telemetry, and trace routes directly from your HA dashboard.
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
- **Native Home Assistant Integration & Automatic Update Detection**
  - Ships with `custom_components/zigbee_atlas` featuring a **100% UI Config Flow** (no YAML required).
  - Automatically registers a **MeshAtlas sidebar panel** right inside Home Assistant.
  - Exposes native sensors (`sensor.zigbee_atlas_health_score`, `sensor.zigbee_atlas_offline_devices`, `binary_sensor.zigbee_atlas_mesh_problem`, `button.zigbee_atlas_trigger_topology_scan`, etc.) plus a native **`update.zigbee_atlas_meshatlas_server`** Update entity so new MeshAtlas releases appear in **Home Assistant → Settings → Updates**.
  - Built-in cached GitHub Releases update checker in the web UI (opt-out via `CHECK_UPDATES=false`) and pre-built multi-arch Docker images (`ghcr.io/honkamies/meshatlas:latest` for `amd64` & `arm64`).

---

## Architecture

```mermaid
flowchart LR
    HA["Home Assistant (ZHA · Thread OTBR · Matter)"] --> API["MeshAtlas Backend (FastAPI + SQLite)"]
    Z2M["Zigbee2MQTT (MQTT Broker)"] --> API
    API --> UI["Interactive Web UI (Mesh + Multi-Floor 3D Studio + Blueprint Builder)"]
    API --> HAC["HA Custom Integration (Sensors + Update Entity + Sidebar Panel + Embed Card)"]
```

---

## Quick Start (Docker Compose)

1. Clone this repository and create your `.env`:
   ```bash
   git clone https://github.com/honkamies/MeshAtlas.git
   cd MeshAtlas
   cp .env.example .env
   ```

2. Edit `.env`:
   - **For Home Assistant ZHA:** set `HA_URL` and a Home Assistant Long-Lived Access Token in `HA_TOKEN`.
   - **For Zigbee2MQTT:** set `ZIGBEE_ATLAS_SOURCE=z2m` and `MQTT_HOST` (plus optional credentials/base topic).
   - **To try Demo Mode instantly:** set `ZIGBEE_ATLAS_DEMO=true`.

3. Launch (or uncomment `image: ghcr.io/honkamies/meshatlas:latest` in `docker-compose.yml` for pre-built `amd64`/`arm64` images):
   ```bash
   docker compose up -d --build
   ```

4. Open **`http://<your-host>:8095`**.

---

## Home Assistant Integration (HACS / Manual)

1. In HACS, add this repository as a **Custom Repository** (category: **Integration**), or copy `custom_components/zigbee_atlas` into your Home Assistant `/config/custom_components/zigbee_atlas` directory.
2. Restart Home Assistant.
3. Go to **Settings → Devices & Services → Add Integration → MeshAtlas (Zigbee, Thread & Matter)**.
4. Enter your MeshAtlas URL (e.g. `http://192.168.1.50:8095`) and leave **Add MeshAtlas to Home Assistant sidebar** checked.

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
| `update.zigbee_atlas_meshatlas_server` | Native Home Assistant Update entity for new MeshAtlas GitHub Releases |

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
- `GET / POST / PATCH / DELETE /api/floorplans` — Multi-floor images, reordering, built-in blueprint SVG updates (`PUT /api/floorplans/{id}/image`), and device placements
- `GET /api/version` — Installed version & latest GitHub Release update status (`?force=true` to re-check)
- `WS /ws` — Real-time topology & live message flow stream

---

## License

MIT — feel free to use, modify, and share!
