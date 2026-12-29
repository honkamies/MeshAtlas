from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional

import aiomqtt

from ..graph_engine import normalize_nwk
from ..models import NeighborInfo, NetworkInfo, ZigbeeDevice
from .base import BaseZigbeeAdapter, PacketCallback, TopologyCallback

logger = logging.getLogger("zigbee_atlas.z2m")


class Z2MAdapter(BaseZigbeeAdapter):
    """Zigbee2MQTT MQTT adapter for GitHub community users running Z2M."""

    name = "z2m"

    def __init__(
        self,
        mqtt_host: str,
        mqtt_port: int = 1883,
        username: str = "",
        password: str = "",
        base_topic: str = "zigbee2mqtt",
    ) -> None:
        self.mqtt_host = mqtt_host
        self.mqtt_port = mqtt_port
        self.username = username or None
        self.password = password or None
        self.base_topic = base_topic.strip("/")
        self._stop_event = asyncio.Event()
        self._task: Optional[asyncio.Task] = None
        self._client: Optional[aiomqtt.Client] = None
        self._on_topology: Optional[TopologyCallback] = None
        self._on_packet: Optional[PacketCallback] = None

        self._raw_devices: list[dict[str, Any]] = []
        self._raw_links: list[dict[str, Any]] = []
        self._bridge_info: dict[str, Any] = {}
        self._avail_by_name: dict[str, bool] = {}
        self._state_by_name: dict[str, dict[str, Any]] = {}
        self._name_to_ieee: dict[str, str] = {}

    async def start(self, on_topology: TopologyCallback, on_packet: PacketCallback) -> None:
        self._on_topology = on_topology
        self._on_packet = on_packet
        self._stop_event.clear()
        self._task = asyncio.create_task(self._run_loop(), name="z2m-adapter")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def refresh_now(self) -> bool:
        await self._emit_topology()
        return self._client is not None

    async def trigger_topology_scan(self) -> dict:
        if not self._client:
            return {"ok": False, "message": "MQTT broker not connected"}
        try:
            await self._client.publish(
                f"{self.base_topic}/bridge/request/networkmap",
                json.dumps({"type": "raw", "routes": True}),
            )
            return {"ok": True, "message": "Zigbee2MQTT networkmap scan requested."}
        except Exception as exc:
            return {"ok": False, "message": f"Z2M scan request failed: {exc}"}

    async def control_entity(
        self,
        ieee: str,
        entity_id: str,
        domain: str,
        service: str,
        service_data: dict | None = None,
    ) -> dict:
        if not self._client:
            return {"ok": False, "message": "MQTT broker not connected"}
        fname = next((name for name, addr in self._name_to_ieee.items() if addr == ieee.lower()), None)
        if not fname:
            return {"ok": False, "message": f"Unknown Z2M device {ieee}"}
        payload: dict[str, Any] = {}
        if service == "turn_on":
            payload["state"] = "ON"
        elif service == "turn_off":
            payload["state"] = "OFF"
        elif service == "toggle":
            payload["state"] = "TOGGLE"
        elif service == "press":
            payload["identify"] = 5
        if service_data:
            if "brightness" in service_data:
                payload["brightness"] = service_data["brightness"]
            if "option" in service_data:
                payload["state"] = service_data["option"]
        try:
            await self._client.publish(f"{self.base_topic}/{fname}/set", json.dumps(payload))
            return {"ok": True, "message": f"Published Z2M command to {fname}"}
        except Exception as exc:
            return {"ok": False, "message": f"Z2M publish failed: {exc}"}

    async def permit_join(self, duration: int = 60, via_router_ieee: str | None = None) -> dict:
        if not self._client:
            return {"ok": False, "message": "MQTT broker not connected"}
        dur = max(0, min(254, int(duration)))
        payload: dict[str, Any] = {"value": dur > 0, "time": dur}
        if via_router_ieee:
            fname = next((n for n, a in self._name_to_ieee.items() if a == via_router_ieee.lower()), None)
            if fname:
                payload["device"] = fname
        try:
            await self._client.publish(f"{self.base_topic}/bridge/request/permit_join", json.dumps(payload))
            return {"ok": True, "duration": dur, "message": f"Z2M permit_join set ({dur}s)."}
        except Exception as exc:
            return {"ok": False, "message": f"Z2M permit_join failed: {exc}"}

    async def reconfigure_device(self, ieee: str) -> dict:
        if not self._client:
            return {"ok": False, "message": "MQTT broker not connected"}
        fname = next((n for n, a in self._name_to_ieee.items() if a == ieee.lower()), ieee)
        try:
            await self._client.publish(
                f"{self.base_topic}/bridge/request/device/configure",
                json.dumps({"id": fname}),
            )
            return {"ok": True, "message": f"Requested Z2M reconfigure for {fname}."}
        except Exception as exc:
            return {"ok": False, "message": f"Z2M reconfigure failed: {exc}"}

    async def remove_device(self, ieee: str, force: bool = False) -> dict:
        if not self._client:
            return {"ok": False, "message": "MQTT broker not connected"}
        fname = next((n for n, a in self._name_to_ieee.items() if a == ieee.lower()), ieee)
        try:
            await self._client.publish(
                f"{self.base_topic}/bridge/request/device/remove",
                json.dumps({"id": fname, "force": force}),
            )
            return {"ok": True, "message": f"Removed '{fname}' from Zigbee2MQTT."}
        except Exception as exc:
            return {"ok": False, "message": f"Z2M remove failed: {exc}"}

    async def _run_loop(self) -> None:
        backoff = 3
        while not self._stop_event.is_set():
            try:
                async with aiomqtt.Client(
                    hostname=self.mqtt_host,
                    port=self.mqtt_port,
                    username=self.username,
                    password=self.password,
                ) as client:
                    self._client = client
                    backoff = 3
                    await client.subscribe(f"{self.base_topic}/#")
                    # Request initial network map
                    await client.publish(
                        f"{self.base_topic}/bridge/request/networkmap",
                        json.dumps({"type": "raw", "routes": True}),
                    )
                    async for msg in client.messages:
                        if self._stop_event.is_set():
                            break
                        topic = str(msg.topic)
                        try:
                            payload = json.loads(msg.payload.decode("utf-8"))
                        except Exception:
                            payload = msg.payload.decode("utf-8", errors="ignore")
                        await self._handle_mqtt(topic, payload)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Z2M MQTT error (%s); reconnecting in %ss", exc, backoff)
            finally:
                self._client = None
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=backoff)
            except asyncio.TimeoutError:
                pass
            backoff = min(30, backoff * 2)

    async def _handle_mqtt(self, topic: str, payload: Any) -> None:
        prefix = f"{self.base_topic}/"
        if not topic.startswith(prefix):
            return
        sub = topic[len(prefix) :]

        if sub == "bridge/devices" and isinstance(payload, list):
            self._raw_devices = payload
            self._name_to_ieee = {
                d.get("friendly_name", ""): str(d.get("ieee_address", "")).lower()
                for d in payload
                if d.get("friendly_name") and d.get("ieee_address")
            }
            await self._emit_topology()
        elif sub == "bridge/info" and isinstance(payload, dict):
            self._bridge_info = payload
            await self._emit_topology()
        elif sub == "bridge/response/networkmap" and isinstance(payload, dict):
            val = (payload.get("data") or {}).get("value") or {}
            if isinstance(val, dict) and isinstance(val.get("links"), list):
                self._raw_links = val["links"]
                await self._emit_topology()
        elif sub.endswith("/availability"):
            fname = sub[: -len("/availability")]
            if isinstance(payload, dict):
                self._avail_by_name[fname] = payload.get("state") == "online"
            else:
                self._avail_by_name[fname] = str(payload).lower() == "online"
        elif not sub.startswith("bridge/") and "/" not in sub and isinstance(payload, dict):
            self._state_by_name[sub] = payload
            ieee = self._name_to_ieee.get(sub)
            if ieee and self._on_packet:
                keys = [k for k in payload.keys() if k not in ("linkquality", "last_seen")][:3]
                summary = ", ".join(f"{k}={payload[k]}" for k in keys) or "telemetry update"
                await self._on_packet(
                    {
                        "device_ieee": ieee,
                        "direction": "uplink",
                        "event_type": "mqtt_message",
                        "summary": summary,
                        "entity_id": sub,
                    }
                )

    async def _emit_topology(self) -> None:
        if not self._on_topology or not self._raw_devices:
            return
        rel_names = {0: "Parent", 1: "Child", 2: "Sibling", 3: "NoneOfTheAbove"}
        links_by_src: dict[str, list[NeighborInfo]] = {}
        for lk in self._raw_links:
            src = str((lk.get("source") or {}).get("ieeeAddr") or "").lower()
            tgt = str((lk.get("target") or {}).get("ieeeAddr") or "").lower()
            if not src or not tgt:
                continue
            links_by_src.setdefault(src, []).append(
                NeighborInfo(
                    ieee=tgt,
                    nwk=normalize_nwk((lk.get("target") or {}).get("networkAddress")),
                    lqi=int(lk.get("lqi") or 0),
                    relationship=rel_names.get(lk.get("relationship"), "Sibling"),
                    depth=lk.get("depth"),
                )
            )

        devices: list[ZigbeeDevice] = []
        coord_ieee = ""
        coord_name = ""
        for rd in self._raw_devices:
            ieee = str(rd.get("ieee_address") or "").lower()
            if not ieee:
                continue
            fname = rd.get("friendly_name") or ieee
            dtype = rd.get("type") or "EndDevice"
            if dtype == "Coordinator":
                coord_ieee = ieee
                coord_name = fname
            st = self._state_by_name.get(fname, {})
            avail = self._avail_by_name.get(fname, True)
            if rd.get("disabled"):
                avail = False
            lqi = st.get("linkquality")
            batt = st.get("battery")
            last_seen = st.get("last_seen") or rd.get("last_seen")
            if isinstance(last_seen, (int, float)):
                last_seen = datetime.fromtimestamp(last_seen / 1000.0, tz=timezone.utc).isoformat()
            defn = rd.get("definition") or {}
            devices.append(
                ZigbeeDevice(
                    ieee=ieee,
                    nwk=normalize_nwk(rd.get("network_address")),
                    name=fname,
                    manufacturer=str(rd.get("manufacturer") or defn.get("vendor") or "Unknown"),
                    model=str(rd.get("model_id") or defn.get("model") or "Unknown"),
                    device_type=dtype,
                    power_source=str(rd.get("power_source") or ("Mains" if dtype != "EndDevice" else "Battery")),
                    available=avail,
                    last_seen=last_seen,
                    lqi=int(lqi) if lqi is not None else None,
                    battery=float(batt) if batt is not None else None,
                    neighbors=links_by_src.get(ieee, []),
                )
            )

        net = (self._bridge_info.get("network") or {})
        coord_meta = (self._bridge_info.get("coordinator") or {})
        network = NetworkInfo(
            source="z2m",
            connected=True,
            coordinator_name=coord_name or "Z2M Coordinator",
            coordinator_ieee=coord_ieee,
            radio_type=str(coord_meta.get("type") or "Zigbee2MQTT"),
            channel=net.get("channel"),
            pan_id=str(net.get("pan_id")) if net.get("pan_id") is not None else None,
            extended_pan_id=str(net.get("extended_pan_id")) if net.get("extended_pan_id") else None,
            last_updated=datetime.now(timezone.utc).isoformat(),
        )
        await self._on_topology(devices, network)
