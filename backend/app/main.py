from __future__ import annotations

import asyncio
import io
import json
import logging
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

from . import __version__
from .adapters.base import BaseZigbeeAdapter
from .adapters.demo import DemoAdapter
from .adapters.z2m import Z2MAdapter
from .adapters.zha import ZHAAdapter
from .config import settings
from .database import AtlasDatabase
from .graph_engine import build_topology, simulate_outage
from .updater import UpdateChecker
from .models import (
    FloorplanRecord,
    HealthSummary,
    NetworkInfo,
    OutageSimulationResult,
    PlacementUpdate,
    RuntimeThresholds,
    TopologySnapshot,
    TrafficPacket,
    ZigbeeDevice,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("zigbee_atlas")

ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024  # 20 MB


class AtlasState:
    def __init__(self) -> None:
        self.db = AtlasDatabase(settings.data_dir)
        self.adapter: Optional[BaseZigbeeAdapter] = None
        self.snapshot: TopologySnapshot = TopologySnapshot(
            network=NetworkInfo(source=settings.resolved_source(), connected=False),
            health=HealthSummary(),
            devices=[],
            links=[],
        )
        self.recent_packets: deque[TrafficPacket] = deque(maxlen=300)
        self.packet_timestamps: deque[float] = deque(maxlen=2000)
        self.device_msg_times: dict[str, deque[float]] = {}
        self.ws_clients: set[WebSocket] = set()
        self.thresholds = self._load_thresholds()
        self._last_raw_devices: list[ZigbeeDevice] = []
        self._last_network: NetworkInfo = self.snapshot.network
        self.permit_join_until: Optional[str] = None
        self.permit_join_router: Optional[str] = None
        self.updater = UpdateChecker()

    def _load_thresholds(self) -> RuntimeThresholds:
        saved = self.db.get_setting("thresholds")
        if isinstance(saved, dict):
            try:
                return RuntimeThresholds(**saved)
            except Exception:
                pass
        return RuntimeThresholds(
            stale_hours=settings.stale_hours,
            weak_lqi_threshold=settings.weak_lqi_threshold,
            low_battery_threshold=settings.low_battery_threshold,
            poll_interval_seconds=settings.poll_interval_seconds,
        )

    def save_thresholds(self, t: RuntimeThresholds) -> None:
        self.thresholds = t
        self.db.set_setting("thresholds", t.model_dump())

    def messages_per_minute(self) -> float:
        now = time.time()
        cutoff = now - 60.0
        while self.packet_timestamps and self.packet_timestamps[0] < cutoff:
            self.packet_timestamps.popleft()
        return float(len(self.packet_timestamps))

    def device_msg_counts_1h(self) -> dict[str, int]:
        now = time.time()
        cutoff = now - 3600.0
        counts: dict[str, int] = {}
        for ieee, dq in list(self.device_msg_times.items()):
            while dq and dq[0] < cutoff:
                dq.popleft()
            if dq:
                counts[ieee] = len(dq)
        return counts

    async def broadcast(self, message: dict[str, Any]) -> None:
        if not self.ws_clients:
            return
        payload = json.dumps(message)
        dead: list[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    async def handle_topology(self, raw_devices: list[ZigbeeDevice], network: NetworkInfo) -> None:
        self._last_raw_devices = [d.model_copy(deep=True) for d in raw_devices]
        self._last_network = network.model_copy(deep=True)

        # Persist device states & incident transitions
        missing_rows = self.db.record_scan(
            [d.model_dump() for d in raw_devices],
            weak_lqi_threshold=self.thresholds.weak_lqi_threshold,
            low_battery_threshold=self.thresholds.low_battery_threshold,
        )

        # Append vanished ("missing") devices as ghost entries so UI can track & investigate them
        all_devices = [d.model_copy(deep=True) for d in raw_devices]
        for mr in missing_rows:
            all_devices.append(
                ZigbeeDevice(
                    ieee=mr["ieee"],
                    nwk="0xFFFF",
                    name=mr["name"],
                    manufacturer=mr.get("manufacturer") or "Unknown",
                    model=mr.get("model") or "Unknown",
                    device_type=mr.get("device_type") or "EndDevice",
                    power_source=mr.get("power_source") or "Unknown",
                    available=False,
                    is_missing=True,
                    last_seen=mr.get("last_seen_online"),
                    lqi=mr.get("last_lqi"),
                    rssi=mr.get("last_rssi"),
                    battery=mr.get("last_battery"),
                    area_name=mr.get("area_name"),
                )
            )

        stats = self.db.get_device_stats()
        active_inc = self.db.count_active_incidents()
        # Preserve active permit-join countdown across topology refreshes
        if self.permit_join_until:
            try:
                if datetime.fromisoformat(self.permit_join_until) <= datetime.now(timezone.utc):
                    self.permit_join_until = None
                    self.permit_join_router = None
            except Exception:
                self.permit_join_until = None
                self.permit_join_router = None
        network.permit_join_until = self.permit_join_until
        network.permit_join_router = self.permit_join_router
        self.snapshot = build_topology(
            devices=all_devices,
            network=network,
            device_stats=stats,
            msg_counts_1h=self.device_msg_counts_1h(),
            messages_per_minute=self.messages_per_minute(),
            active_incidents=active_inc,
            weak_lqi_threshold=self.thresholds.weak_lqi_threshold,
            low_battery_threshold=self.thresholds.low_battery_threshold,
            stale_hours=self.thresholds.stale_hours,
        )

        await self.broadcast({"type": "topology", "data": self.snapshot.model_dump()})

    async def handle_packet(self, raw: dict[str, Any]) -> None:
        ieee = str(raw.get("device_ieee") or "").lower()
        if not ieee:
            return
        by_ieee = {d.ieee: d for d in self.snapshot.devices}
        dev = by_ieee.get(ieee)
        if not dev:
            return
        # Route packet to the matching protocol's hub (Zigbee Coord / Thread BR / Matter Hub)
        hub_ieee = self.snapshot.network.coordinator_ieee
        if dev.protocol == "thread" and self.snapshot.network.thread_border_router_id:
            hub_ieee = self.snapshot.network.thread_border_router_id
        elif dev.protocol == "matter_wifi" and self.snapshot.network.matter_hub_id:
            hub_ieee = self.snapshot.network.matter_hub_id
        coord = by_ieee.get(hub_ieee)
        if not coord:
            return

        direction = str(raw.get("direction") or "uplink")
        # Path stored on device is device -> ... -> protocol hub
        base_path = list(dev.route_path) if dev.route_path else [dev.ieee, coord.ieee]
        if direction == "downlink":
            path = list(reversed(base_path))
            src_ieee, src_name = coord.ieee, coord.name
            tgt_ieee, tgt_name = dev.ieee, dev.name
        else:
            path = base_path
            src_ieee, src_name = dev.ieee, dev.name
            tgt_ieee, tgt_name = coord.ieee, coord.name

        path_names = [by_ieee[p].name if p in by_ieee else p for p in path]
        now = time.time()
        self.packet_timestamps.append(now)
        dq = self.device_msg_times.setdefault(ieee, deque(maxlen=500))
        dq.append(now)

        pkt = TrafficPacket(
            id=uuid.uuid4().hex[:12],
            timestamp=datetime.now(timezone.utc).isoformat(),
            protocol=dev.protocol,
            source_ieee=src_ieee,
            source_name=src_name,
            target_ieee=tgt_ieee,
            target_name=tgt_name,
            direction=direction,
            event_type=str(raw.get("event_type") or "state_changed"),
            summary=str(raw.get("summary") or ""),
            entity_id=raw.get("entity_id"),
            path=path,
            path_names=path_names,
            hop_count=max(0, len(path) - 1),
            min_lqi=dev.route_min_lqi,
            route_source=dev.route_source,
        )
        self.recent_packets.appendleft(pkt)
        self.snapshot.health.messages_per_minute = round(self.messages_per_minute(), 1)
        await self.broadcast({"type": "packet", "data": pkt.model_dump()})

        # Keep entity state live in snapshot & notify UI immediately
        ent_id = raw.get("entity_id")
        if ent_id and "entity_state" in raw:
            new_state = raw.get("entity_state")
            new_attrs = raw.get("entity_attributes") or {}
            for ent in dev.entities:
                if ent.entity_id == ent_id:
                    ent.state = new_state
                    if new_attrs:
                        ent.attributes.update(new_attrs)
                    await self.broadcast(
                        {
                            "type": "entity_updated",
                            "data": {
                                "ieee": dev.ieee,
                                "entity_id": ent_id,
                                "state": ent.state,
                                "attributes": ent.attributes,
                            },
                        }
                    )
                    break


state = AtlasState()


def _create_adapter() -> BaseZigbeeAdapter:
    src = settings.resolved_source()
    logger.info("Initializing Zigbee Atlas adapter: %s", src)
    if src == "zha":
        return ZHAAdapter(
            ha_url=settings.ha_url,
            ha_token=settings.resolved_ha_token(),
            poll_interval=state.thresholds.poll_interval_seconds,
            verify_ssl=settings.ha_verify_ssl,
        )
    if src == "z2m":
        return Z2MAdapter(
            mqtt_host=settings.mqtt_host,
            mqtt_port=settings.mqtt_port,
            username=settings.mqtt_username,
            password=settings.mqtt_password,
            base_topic=settings.mqtt_base_topic,
        )
    return DemoAdapter()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.adapter = _create_adapter()
    await state.adapter.start(state.handle_topology, state.handle_packet)
    state.updater.start()
    try:
        yield
    finally:
        await state.updater.stop()
        if state.adapter:
            await state.adapter.stop()


app = FastAPI(
    title="MeshAtlas",
    version=__version__,
    description="Interactive Zigbee, Thread & Matter Mesh Topology, Floorplan Overlay, Live Message Flow & Failure Tracker",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# -------------------- REST API --------------------

@app.get("/api/health")
async def api_health():
    return {
        "status": "ok",
        "version": __version__,
        "source": state.snapshot.network.source,
        "connected": state.snapshot.network.connected,
        "health": state.snapshot.health.model_dump(),
        "network": state.snapshot.network.model_dump(),
        "update": state.updater.status,
    }


@app.get("/api/version")
async def api_version(force: bool = False):
    """Return current MeshAtlas version and latest GitHub Release update status."""
    return await state.updater.check(force=force)


@app.get("/api/ha-summary")
async def api_ha_summary():
    """Compact endpoint designed for the Home Assistant custom integration coordinator."""
    h = state.snapshot.health
    n = state.snapshot.network
    u = state.updater.status
    return {
        "version": __version__,
        "latest_version": u.get("latest_version") or __version__,
        "update_available": bool(u.get("update_available", False)),
        "release_name": u.get("release_name"),
        "release_url": u.get("release_url"),
        "release_summary": u.get("release_summary"),
        "source": n.source,
        "connected": n.connected,
        "channel": n.channel,
        "thread_channel": n.thread_channel,
        "thread_network_name": n.thread_network_name,
        "channel_conflict": h.channel_conflict,
        "protocols_active": n.protocols_active,
        "coordinator_name": n.coordinator_name,
        "health_score": h.health_score,
        "mesh_healthy": h.offline_devices == 0 and h.missing_devices == 0 and h.health_score >= 80,
        "total_devices": h.total_devices,
        "online_devices": h.online_devices,
        "offline_devices": h.offline_devices,
        "missing_devices": h.missing_devices,
        "zigbee_devices": h.zigbee_devices,
        "thread_devices": h.thread_devices,
        "matter_wifi_devices": h.matter_wifi_devices,
        "routers": h.routers,
        "end_devices": h.end_devices,
        "weak_links": h.weak_links,
        "spof_routers": h.spof_routers,
        "low_battery_devices": h.low_battery_devices,
        "avg_lqi": h.avg_lqi,
        "active_incidents": h.active_incidents,
        "messages_per_minute": h.messages_per_minute,
        "offline_device_names": h.offline_device_names,
        "low_battery_names": h.low_battery_names,
        "spof_router_names": h.spof_router_names,
        "last_updated": n.last_updated,
    }


@app.get("/api/topology", response_model=TopologySnapshot)
async def api_topology():
    return state.snapshot


@app.get("/api/traffic", response_model=list[TrafficPacket])
async def api_traffic(limit: int = Query(100, ge=1, le=300)):
    return list(state.recent_packets)[:limit]


@app.get("/api/incidents")
async def api_incidents(active_only: bool = False, limit: int = Query(200, ge=1, le=500)):
    return [inc.model_dump() for inc in state.db.get_incidents(active_only=active_only, limit=limit)]


@app.get("/api/devices/{ieee}/history")
async def api_device_history(ieee: str, hours: int = Query(24, ge=1, le=168)):
    return {
        "ieee": ieee.lower(),
        "samples": state.db.get_lqi_history(ieee.lower(), hours=hours),
    }


@app.get("/api/devices/{ieee}/usage")
async def api_device_usage(ieee: str):
    """Discover Home Assistant automations, scripts, scenes, and dashboard views using this Zigbee device."""
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    norm = ieee.lower()
    dev = next((d for d in state.snapshot.devices if d.ieee == norm), None)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    entity_ids = [e.entity_id for e in dev.entities]
    return await state.adapter.get_device_usage(norm, dev.device_reg_id, entity_ids)


ALLOWED_CONTROL_SERVICES: dict[str, set[str]] = {
    "light": {"turn_on", "turn_off", "toggle"},
    "switch": {"turn_on", "turn_off", "toggle"},
    "button": {"press"},
    "select": {"select_option"},
    "number": {"set_value"},
    "fan": {"turn_on", "turn_off", "toggle", "set_percentage"},
    "cover": {"open_cover", "close_cover", "stop_cover", "set_cover_position"},
    "lock": {"lock", "unlock"},
    "siren": {"turn_on", "turn_off"},
    "valve": {"open_valve", "close_valve", "stop_valve"},
}


class DeviceControlRequest(BaseModel):
    entity_id: str
    service: str
    service_data: dict[str, Any] = {}


@app.post("/api/devices/{ieee}/control")
async def api_control_device(ieee: str, req: DeviceControlRequest):
    """Execute a safe allowlisted Home Assistant / Z2M control action on a Zigbee device entity."""
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    norm = ieee.lower()
    dev = next((d for d in state.snapshot.devices if d.ieee == norm), None)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    ent = next((e for e in dev.entities if e.entity_id == req.entity_id), None)
    if not ent:
        raise HTTPException(status_code=404, detail=f"Entity '{req.entity_id}' not found on device")

    domain = ent.domain or (req.entity_id.split(".", 1)[0] if "." in req.entity_id else "")
    allowed = ALLOWED_CONTROL_SERVICES.get(domain, set())
    if req.service not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"Service '{domain}.{req.service}' is not permitted",
        )

    res = await state.adapter.control_entity(
        ieee=norm,
        entity_id=req.entity_id,
        domain=domain,
        service=req.service,
        service_data=req.service_data or None,
    )
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("message") or "Control command failed")
    return res


class PermitJoinRequest(BaseModel):
    duration: int = 120
    via_router_ieee: Optional[str] = None


@app.post("/api/permit-join")
async def api_permit_join(req: PermitJoinRequest):
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    dur = max(0, min(254, int(req.duration)))
    via = req.via_router_ieee.lower() if req.via_router_ieee else None
    res = await state.adapter.permit_join(duration=dur, via_router_ieee=via)
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("message") or "Permit join failed")

    if dur > 0:
        until = (datetime.now(timezone.utc) + timedelta(seconds=dur)).isoformat()
        router_dev = next((d for d in state.snapshot.devices if via and d.ieee == via), None)
        state.permit_join_until = until
        state.permit_join_router = router_dev.name if router_dev else None
    else:
        state.permit_join_until = None
        state.permit_join_router = None

    state.snapshot.network.permit_join_until = state.permit_join_until
    state.snapshot.network.permit_join_router = state.permit_join_router
    await state.broadcast(
        {
            "type": "permit_join",
            "data": {
                "permit_join_until": state.permit_join_until,
                "permit_join_router": state.permit_join_router,
            },
        }
    )
    return {
        **res,
        "permit_join_until": state.permit_join_until,
        "permit_join_router": state.permit_join_router,
    }


@app.post("/api/devices/{ieee}/reconfigure")
async def api_reconfigure_device(ieee: str):
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    norm = ieee.lower()
    dev = next((d for d in state.snapshot.devices if d.ieee == norm), None)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    res = await state.adapter.reconfigure_device(norm)
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("message") or "Reconfigure failed")
    return res


class RemoveDeviceRequest(BaseModel):
    force: bool = True
    start_permit_join: bool = False
    permit_duration: int = 120
    via_router_ieee: Optional[str] = None


@app.post("/api/devices/{ieee}/remove")
async def api_remove_device(ieee: str, req: RemoveDeviceRequest):
    """Remove a Zigbee device from ZHA/Z2M and optionally open pairing mode immediately for re-adding."""
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    norm = ieee.lower()
    dev = next((d for d in state.snapshot.devices if d.ieee == norm), None)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    if dev.device_type == "Coordinator":
        raise HTTPException(status_code=400, detail="Cannot remove the Zigbee Coordinator")

    res = await state.adapter.remove_device(norm, force=req.force)
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("message") or "Remove failed")

    # Prevent removed device from immediately showing up as an unexpected missing ghost
    state.db.delete_known_device(norm)

    permit_res = None
    if req.start_permit_join:
        dur = max(15, min(254, int(req.permit_duration)))
        via = req.via_router_ieee.lower() if req.via_router_ieee else None
        permit_res = await state.adapter.permit_join(duration=dur, via_router_ieee=via)
        if permit_res.get("ok"):
            until = (datetime.now(timezone.utc) + timedelta(seconds=dur)).isoformat()
            router_dev = next((d for d in state.snapshot.devices if via and d.ieee == via), None)
            state.permit_join_until = until
            state.permit_join_router = router_dev.name if router_dev else None
            state.snapshot.network.permit_join_until = state.permit_join_until
            state.snapshot.network.permit_join_router = state.permit_join_router
            await state.broadcast(
                {
                    "type": "permit_join",
                    "data": {
                        "permit_join_until": state.permit_join_until,
                        "permit_join_router": state.permit_join_router,
                    },
                }
            )

    return {
        "ok": True,
        "message": res.get("message", "Device removed"),
        "permit_join": permit_res,
        "permit_join_until": state.permit_join_until,
    }


@app.post("/api/devices/{ieee}/trace")
async def api_trace_device(ieee: str, direction: str = Query("uplink")):
    """Fire an on-demand visual trace pulse along the device's route to/from the Coordinator."""
    norm = ieee.lower()
    dev = next((d for d in state.snapshot.devices if d.ieee == norm), None)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    await state.handle_packet(
        {
            "device_ieee": norm,
            "direction": direction if direction in ("uplink", "downlink", "event") else "event",
            "event_type": "manual_trace",
            "summary": f"Manual Route Trace ({dev.route_source.replace('_', ' ')}, {dev.hop_count or 0} hops)",
            "entity_id": None,
        }
    )
    return {
        "ok": True,
        "ieee": norm,
        "route_path": dev.route_path,
        "hop_count": dev.hop_count,
        "route_source": dev.route_source,
        "route_min_lqi": dev.route_min_lqi,
    }


@app.delete("/api/devices/{ieee}/forget")
async def api_forget_missing(ieee: str):
    removed = state.db.forget_missing_device(ieee.lower())
    if not removed:
        raise HTTPException(status_code=404, detail="Device is not a missing/ghost device")
    if state._last_raw_devices:
        await state.handle_topology(state._last_raw_devices, state._last_network)
    return {"ok": True}


class SimulateOutageRequest(BaseModel):
    offline_ieees: list[str]


@app.post("/api/simulate-outage", response_model=OutageSimulationResult)
async def api_simulate_outage(req: SimulateOutageRequest):
    return simulate_outage(state.snapshot, [i.lower() for i in req.offline_ieees])


@app.post("/api/scan")
async def api_trigger_scan():
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    return await state.adapter.trigger_topology_scan()


@app.post("/api/refresh")
async def api_refresh():
    if not state.adapter:
        raise HTTPException(status_code=503, detail="Adapter not initialized")
    ok = await state.adapter.refresh_now()
    return {"ok": ok}


# -------------------- Settings --------------------

@app.get("/api/settings", response_model=RuntimeThresholds)
async def api_get_settings():
    return state.thresholds


@app.put("/api/settings", response_model=RuntimeThresholds)
async def api_update_settings(t: RuntimeThresholds):
    state.save_thresholds(t)
    if state._last_raw_devices:
        await state.handle_topology(state._last_raw_devices, state._last_network)
    return state.thresholds


# -------------------- Floorplans --------------------

@app.get("/api/floorplans", response_model=list[FloorplanRecord])
async def api_list_floorplans():
    return state.db.list_floorplans()


@app.post("/api/floorplans", response_model=FloorplanRecord)
async def api_upload_floorplan(
    name: str = Form(...),
    file: UploadFile = File(...),
    floor_order: Optional[int] = Form(None),
):
    orig = Path(file.filename or "floorplan.png")
    ext = orig.suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported image format '{ext}'. Allowed: {', '.join(sorted(ALLOWED_IMAGE_EXTS))}",
        )
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="Image exceeds 20 MB limit")
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Empty file uploaded")

    width, height = 1400, 900
    if ext != ".svg":
        try:
            with Image.open(io.BytesIO(content)) as im:
                width, height = im.size
        except Exception:
            raise HTTPException(status_code=400, detail="Uploaded file is not a valid image")

    fp_id = uuid.uuid4().hex[:12]
    safe_filename = f"{fp_id}{ext}"
    dest = state.db.floorplans_dir / safe_filename
    dest.write_bytes(content)

    record = state.db.create_floorplan(
        fp_id,
        name.strip() or "Floorplan",
        safe_filename,
        width,
        height,
        floor_order=floor_order,
    )
    await state.broadcast({"type": "floorplans_updated"})
    return record


class ReorderFloorplansReq(BaseModel):
    ordered_ids: list[str]


@app.put("/api/floorplans/reorder")
async def api_reorder_floorplans(req: ReorderFloorplansReq):
    """Persist vertical floor stacking order (index 0 = lowest floor, last = highest floor)."""
    if not req.ordered_ids:
        raise HTTPException(status_code=400, detail="ordered_ids cannot be empty")
    state.db.reorder_floorplans(req.ordered_ids)
    await state.broadcast({"type": "floorplans_updated"})
    return {"ok": True, "floorplans": [fp.model_dump() for fp in state.db.list_floorplans()]}


@app.get("/api/floorplans/export")
async def api_export_floorplans():
    return JSONResponse(state.db.export_placements())


@app.get("/api/floorplans/{floorplan_id}/image")
async def api_floorplan_image(floorplan_id: str):
    fp = state.db.get_floorplan(floorplan_id)
    if not fp:
        raise HTTPException(status_code=404, detail="Floorplan not found")
    path = (state.db.floorplans_dir / fp.filename).resolve()
    if not str(path).startswith(str(state.db.floorplans_dir.resolve())) or not path.is_file():
        raise HTTPException(status_code=404, detail="Floorplan image missing on disk")
    media_type = "image/svg+xml" if path.suffix.lower() == ".svg" else None
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "no-cache"})


@app.put("/api/floorplans/{floorplan_id}/image", response_model=FloorplanRecord)
async def api_replace_floorplan_image(
    floorplan_id: str,
    file: UploadFile = File(...),
    name: Optional[str] = Form(None),
):
    """Replace an existing floorplan image (e.g. re-saving from built-in Floorplan Builder) without losing device pins."""
    existing = state.db.get_floorplan(floorplan_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Floorplan not found")

    orig = Path(file.filename or "floorplan.svg")
    ext = orig.suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported image format '{ext}'. Allowed: {', '.join(sorted(ALLOWED_IMAGE_EXTS))}",
        )
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="Image exceeds 20 MB limit")
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Empty file uploaded")

    width, height = 1400, 900
    if ext != ".svg":
        try:
            with Image.open(io.BytesIO(content)) as im:
                width, height = im.size
        except Exception:
            raise HTTPException(status_code=400, detail="Uploaded file is not a valid image")

    new_filename = f"{floorplan_id}-{uuid.uuid4().hex[:6]}{ext}"
    dest = state.db.floorplans_dir / new_filename
    dest.write_bytes(content)

    clean_name = name.strip() if name and name.strip() else None
    old_filename = state.db.update_floorplan_image(floorplan_id, new_filename, width, height, name=clean_name)
    if old_filename and old_filename != new_filename:
        old_path = state.db.floorplans_dir / old_filename
        if old_path.is_file():
            try:
                old_path.unlink()
            except Exception:
                pass

    await state.broadcast({"type": "floorplans_updated"})
    updated = state.db.get_floorplan(floorplan_id)
    assert updated is not None
    return updated


class UpdateFloorplanReq(BaseModel):
    name: Optional[str] = None
    floor_order: Optional[int] = None


@app.patch("/api/floorplans/{floorplan_id}")
async def api_update_floorplan(floorplan_id: str, req: UpdateFloorplanReq):
    clean_name = req.name.strip() if req.name is not None else None
    if clean_name == "":
        clean_name = "Floorplan"
    if not state.db.update_floorplan(floorplan_id, name=clean_name, floor_order=req.floor_order):
        raise HTTPException(status_code=404, detail="Floorplan not found")
    await state.broadcast({"type": "floorplans_updated"})
    return {"ok": True}


@app.delete("/api/floorplans/{floorplan_id}")
async def api_delete_floorplan(floorplan_id: str):
    filename = state.db.delete_floorplan(floorplan_id)
    if not filename:
        raise HTTPException(status_code=404, detail="Floorplan not found")
    path = state.db.floorplans_dir / filename
    if path.is_file():
        try:
            path.unlink()
        except Exception:
            pass
    await state.broadcast({"type": "floorplans_updated"})
    return {"ok": True}


@app.put("/api/floorplans/{floorplan_id}/placements")
async def api_upsert_placement(floorplan_id: str, update: PlacementUpdate):
    if not state.db.get_floorplan(floorplan_id):
        raise HTTPException(status_code=404, detail="Floorplan not found")
    state.db.upsert_placement(
        floorplan_id,
        update.ieee.lower(),
        update.x,
        update.y,
        exclusive=update.exclusive,
    )
    await state.broadcast(
        {
            "type": "placement_updated",
            "data": {
                "floorplan_id": floorplan_id,
                "ieee": update.ieee.lower(),
                "x": update.x,
                "y": update.y,
                "exclusive": update.exclusive,
            },
        }
    )
    return {"ok": True}


@app.delete("/api/floorplans/{floorplan_id}/placements/{ieee}")
async def api_delete_placement(floorplan_id: str, ieee: str):
    state.db.delete_placement(floorplan_id, ieee.lower())
    await state.broadcast({"type": "floorplans_updated"})
    return {"ok": True}


# -------------------- Live WebSocket --------------------

@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    state.ws_clients.add(ws)
    try:
        # Send initial state snapshot & recent traffic burst
        await ws.send_text(
            json.dumps(
                {
                    "type": "init",
                    "data": {
                        "topology": state.snapshot.model_dump(),
                        "recent_packets": [p.model_dump() for p in list(state.recent_packets)[:60]],
                    },
                }
            )
        )
        while True:
            # Keep alive; accept optional ping
            text = await ws.receive_text()
            if text == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        state.ws_clients.discard(ws)


# -------------------- Frontend Static SPA --------------------

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
if STATIC_DIR.is_dir():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        candidate = (STATIC_DIR / full_path).resolve()
        if full_path and str(candidate).startswith(str(STATIC_DIR.resolve())) and candidate.is_file():
            return FileResponse(candidate)
        index = STATIC_DIR / "index.html"
        if index.is_file():
            return FileResponse(index)
        raise HTTPException(status_code=404, detail="Frontend not built")
