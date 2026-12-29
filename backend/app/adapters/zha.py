from __future__ import annotations

import asyncio
import json
import logging
import re
import ssl
import time
from datetime import datetime, timezone
from typing import Any, Optional

import websockets

from ..graph_engine import normalize_nwk
from ..models import DeviceEntity, NeighborInfo, NetworkInfo, RouteEntry, ZigbeeDevice
from .base import BaseZigbeeAdapter, PacketCallback, TopologyCallback

logger = logging.getLogger("zigbee_atlas.zha")


class ZHAAdapter(BaseZigbeeAdapter):
    """Live Home Assistant ZHA WebSocket adapter (topology + real-time Zigbee traffic)."""

    name = "zha"

    def __init__(
        self,
        ha_url: str,
        ha_token: str,
        poll_interval: int = 30,
        verify_ssl: bool = True,
    ) -> None:
        self.ha_url = ha_url.rstrip("/")
        self.ha_token = ha_token
        self.poll_interval = max(10, poll_interval)
        self.verify_ssl = verify_ssl
        self._stop_event = asyncio.Event()
        self._refresh_event = asyncio.Event()
        self._task: Optional[asyncio.Task] = None
        self._ws: Any = None
        self._msg_id = 10
        self._pending: dict[int, asyncio.Future] = {}
        self._entity_to_ieee: dict[str, str] = {}
        self._ieee_to_name: dict[str, str] = {}
        self._coordinator_ieee: str = ""
        self._areas: dict[str, str] = {}
        self._states: dict[str, dict[str, Any]] = {}
        self._dashboard_index: dict[str, list[dict[str, str]]] = {}
        self._dashboard_index_ts: float = 0.0
        self._on_topology: Optional[TopologyCallback] = None
        self._on_packet: Optional[PacketCallback] = None

    def _ws_url(self) -> str:
        if self.ha_url.startswith("https://"):
            return "wss://" + self.ha_url[len("https://") :] + "/api/websocket"
        if self.ha_url.startswith("http://"):
            return "ws://" + self.ha_url[len("http://") :] + "/api/websocket"
        return f"ws://{self.ha_url}/api/websocket"

    async def start(self, on_topology: TopologyCallback, on_packet: PacketCallback) -> None:
        self._on_topology = on_topology
        self._on_packet = on_packet
        self._stop_event.clear()
        self._task = asyncio.create_task(self._run_loop(), name="zha-adapter")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._ws:
            try:
                await self._ws.close()
            except Exception:
                pass
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def refresh_now(self) -> bool:
        self._refresh_event.set()
        return self._ws is not None

    async def trigger_topology_scan(self) -> dict:
        if not self._ws:
            return {"ok": False, "message": "Not connected to Home Assistant WebSocket"}
        try:
            await self._call("zha/topology/update", timeout=20.0)
            # Schedule a refresh shortly after scan starts
            asyncio.create_task(self._delayed_refresh(6.0))
            return {"ok": True, "message": "ZHA topology scan triggered; updating map in a few seconds."}
        except Exception as exc:
            return {"ok": False, "message": f"Topology scan failed: {exc}"}

    async def control_entity(
        self,
        ieee: str,
        entity_id: str,
        domain: str,
        service: str,
        service_data: dict | None = None,
    ) -> dict:
        if not self._ws:
            return {"ok": False, "message": "Not connected to Home Assistant WebSocket"}
        mapped_ieee = self._entity_to_ieee.get(entity_id)
        if mapped_ieee != ieee.lower():
            return {"ok": False, "message": f"Entity '{entity_id}' does not belong to device {ieee}"}
        payload: dict[str, Any] = {
            "domain": domain,
            "service": service,
            "target": {"entity_id": entity_id},
        }
        if service_data:
            payload["service_data"] = service_data
        try:
            await self._call("call_service", payload, timeout=12.0)
            return {"ok": True, "message": f"Executed {domain}.{service} on {entity_id}"}
        except Exception as exc:
            return {"ok": False, "message": f"Service call failed: {exc}"}

    async def permit_join(self, duration: int = 60, via_router_ieee: str | None = None) -> dict:
        if not self._ws:
            return {"ok": False, "message": "Not connected to Home Assistant WebSocket"}
        dur = max(0, min(254, int(duration)))
        service_data: dict[str, Any] = {"duration": dur}
        if via_router_ieee:
            service_data["ieee"] = via_router_ieee.lower()
        try:
            await self._call(
                "call_service",
                {"domain": "zha", "service": "permit", "service_data": service_data},
                timeout=15.0,
            )
            via_label = (
                f" via {self._ieee_to_name.get(via_router_ieee.lower(), via_router_ieee)}"
                if via_router_ieee
                else " network-wide"
            )
            msg = (
                "Permit join closed."
                if dur == 0
                else f"Pairing enabled for {dur}s{via_label}. Put your Zigbee device into pairing mode now."
            )
            return {"ok": True, "duration": dur, "message": msg}
        except Exception as exc:
            return {"ok": False, "message": f"Permit join failed: {exc}"}

    async def reconfigure_device(self, ieee: str) -> dict:
        if not self._ws:
            return {"ok": False, "message": "Not connected to Home Assistant WebSocket"}
        norm = ieee.lower()
        try:
            res = await self._call("zha/devices/reconfigure", {"ieee": norm}, timeout=30.0)
            asyncio.create_task(self._delayed_refresh(4.0))
            return {
                "ok": True,
                "message": f"Reconfigure completed for {self._ieee_to_name.get(norm, norm)}.",
                "details": res,
            }
        except Exception as exc:
            return {"ok": False, "message": f"Reconfigure failed (battery devices must be woken up first): {exc}"}

    async def remove_device(self, ieee: str, force: bool = False) -> dict:
        if not self._ws:
            return {"ok": False, "message": "Not connected to Home Assistant WebSocket"}
        norm = ieee.lower()
        if norm == self._coordinator_ieee:
            return {"ok": False, "message": "Refusing to remove the Zigbee Coordinator!"}
        name = self._ieee_to_name.get(norm, norm)
        try:
            await self._call(
                "call_service",
                {"domain": "zha", "service": "remove", "service_data": {"ieee": norm}},
                timeout=20.0,
            )
            asyncio.create_task(self._delayed_refresh(3.0))
            return {"ok": True, "message": f"Removed '{name}' from ZHA. Ready to re-pair."}
        except Exception as exc:
            return {"ok": False, "message": f"Failed to remove '{name}': {exc}"}

    async def _ensure_dashboard_index(self) -> dict[str, list[dict[str, str]]]:
        """Build/cache entity_id -> list of HA dashboard views (both storage and YAML)."""
        now = time.time()
        if self._dashboard_index and (now - self._dashboard_index_ts) < 120:
            return self._dashboard_index
        if not self._ws:
            return self._dashboard_index

        index: dict[str, list[dict[str, str]]] = {}
        entity_re = re.compile(r"\b[a-z][a-z0-9_]*\.[a-z0-9_]+\b")

        try:
            panels = await self._call("get_panels", timeout=10.0) or {}
        except Exception:
            panels = {}

        dashboards: list[tuple[Optional[str], str, str]] = []  # (url_path_for_api, url_slug, title)
        seen_slugs: set[str] = set()
        for slug, info in panels.items():
            if not isinstance(info, dict) or info.get("component_name") != "lovelace":
                continue
            title = info.get("title") or slug
            api_path = None if slug == "lovelace" else slug
            dashboards.append((api_path, slug, str(title)))
            seen_slugs.add(slug)
        if "lovelace" not in seen_slugs:
            dashboards.insert(0, (None, "lovelace", "Overview"))

        for api_path, slug, dash_title in dashboards:
            try:
                payload = {"url_path": api_path} if api_path is not None else {}
                cfg = await self._call("lovelace/config", payload, timeout=8.0)
            except Exception:
                continue
            if not isinstance(cfg, dict):
                continue
            views = cfg.get("views") or []
            for v_idx, view in enumerate(views):
                if not isinstance(view, dict):
                    continue
                v_path = view.get("path")
                v_slug = str(v_path) if v_path not in (None, "") else str(v_idx)
                v_title = str(view.get("title") or v_path or f"View {v_idx + 1}")
                url = f"{self.ha_url}/{slug}/{v_slug}"
                blob = json.dumps(view)
                found_entities = set(entity_re.findall(blob))
                entry = {
                    "dashboard_title": dash_title,
                    "dashboard_url_path": slug,
                    "view_title": v_title,
                    "view_path": v_slug,
                    "url": url,
                }
                for eid in found_entities:
                    index.setdefault(eid, []).append(entry)

        self._dashboard_index = index
        self._dashboard_index_ts = now
        return index

    async def get_device_usage(
        self, ieee: str, device_reg_id: str | None, entity_ids: list[str]
    ) -> dict:
        if not self._ws:
            return {
                "ieee": ieee,
                "ha_url": self.ha_url,
                "automations": [],
                "scripts": [],
                "scenes": [],
                "dashboards": [],
            }

        auto_ids: set[str] = set()
        script_ids: set[str] = set()
        scene_ids: set[str] = set()

        # 1. Query HA's built-in search/related for the device itself
        if device_reg_id:
            try:
                rel = await self._call(
                    "search/related",
                    {"item_type": "device", "item_id": device_reg_id},
                    timeout=10.0,
                ) or {}
                auto_ids.update(rel.get("automation") or [])
                script_ids.update(rel.get("script") or [])
                scene_ids.update(rel.get("scene") or [])
            except Exception as exc:
                logger.debug("search/related device failed: %s", exc)

        # Also query search/related for primary entities (catches template/entity-only automations)
        for eid in entity_ids[:15]:
            try:
                rel = await self._call(
                    "search/related",
                    {"item_type": "entity", "item_id": eid},
                    timeout=6.0,
                ) or {}
                auto_ids.update(rel.get("automation") or [])
                script_ids.update(rel.get("script") or [])
                scene_ids.update(rel.get("scene") or [])
            except Exception:
                continue

        # 2. Format automations, scripts, scenes with direct HA Editor URLs
        automations: list[dict[str, Any]] = []
        for aid in sorted(auto_ids):
            st = self._states.get(aid, {})
            attrs = st.get("attributes") or {}
            raw_id = attrs.get("id")
            edit_url = (
                f"{self.ha_url}/config/automation/edit/{raw_id}"
                if raw_id
                else f"{self.ha_url}/config/automation/dashboard"
            )
            automations.append(
                {
                    "entity_id": aid,
                    "name": attrs.get("friendly_name") or aid.split(".", 1)[-1].replace("_", " "),
                    "state": st.get("state") or "unknown",
                    "last_triggered": attrs.get("last_triggered"),
                    "edit_url": edit_url,
                }
            )

        scripts: list[dict[str, Any]] = []
        for sid in sorted(script_ids):
            st = self._states.get(sid, {})
            attrs = st.get("attributes") or {}
            obj_id = sid.split(".", 1)[-1]
            scripts.append(
                {
                    "entity_id": sid,
                    "name": attrs.get("friendly_name") or obj_id.replace("_", " "),
                    "state": st.get("state") or "unknown",
                    "edit_url": f"{self.ha_url}/config/script/edit/{obj_id}",
                }
            )

        scenes: list[dict[str, Any]] = []
        for scid in sorted(scene_ids):
            st = self._states.get(scid, {})
            attrs = st.get("attributes") or {}
            raw_id = attrs.get("id")
            edit_url = (
                f"{self.ha_url}/config/scene/edit/{raw_id}"
                if raw_id
                else f"{self.ha_url}/config/scene/dashboard"
            )
            scenes.append(
                {
                    "entity_id": scid,
                    "name": attrs.get("friendly_name") or scid.split(".", 1)[-1].replace("_", " "),
                    "edit_url": edit_url,
                }
            )

        # 3. Match entities against cached Lovelace dashboard view index
        dash_index = await self._ensure_dashboard_index()
        dash_map: dict[tuple[str, str], dict[str, Any]] = {}
        for eid in entity_ids:
            for hit in dash_index.get(eid, []):
                key = (hit["dashboard_url_path"], hit["view_path"])
                if key not in dash_map:
                    dash_map[key] = {**hit, "matched_entities": [eid]}
                elif eid not in dash_map[key]["matched_entities"]:
                    dash_map[key]["matched_entities"].append(eid)

        dashboards = sorted(
            dash_map.values(),
            key=lambda x: (x["dashboard_title"].lower(), x["view_title"].lower()),
        )

        return {
            "ieee": ieee,
            "ha_url": self.ha_url,
            "automations": automations,
            "scripts": scripts,
            "scenes": scenes,
            "dashboards": dashboards,
        }

    async def _delayed_refresh(self, delay: float) -> None:
        await asyncio.sleep(delay)
        self._refresh_event.set()

    async def _call(self, msg_type: str, payload: Optional[dict[str, Any]] = None, timeout: float = 15.0) -> Any:
        if not self._ws:
            raise RuntimeError("WebSocket disconnected")
        self._msg_id += 1
        mid = self._msg_id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[mid] = fut
        body = {"id": mid, "type": msg_type}
        if payload:
            body.update(payload)
        await self._ws.send(json.dumps(body))
        try:
            res = await asyncio.wait_for(fut, timeout=timeout)
            return res
        finally:
            self._pending.pop(mid, None)

    async def _run_loop(self) -> None:
        backoff = 2
        while not self._stop_event.is_set():
            try:
                ssl_ctx = None
                ws_url = self._ws_url()
                if ws_url.startswith("wss://") and not self.verify_ssl:
                    ssl_ctx = ssl.create_default_context()
                    ssl_ctx.check_hostname = False
                    ssl_ctx.verify_mode = ssl.CERT_NONE

                logger.info("Connecting to Home Assistant WebSocket: %s", ws_url)
                async with websockets.connect(
                    ws_url,
                    max_size=30_000_000,
                    ping_interval=25,
                    ping_timeout=15,
                    ssl=ssl_ctx,
                ) as ws:
                    self._ws = ws
                    hello = json.loads(await ws.recv())
                    if hello.get("type") != "auth_required":
                        raise RuntimeError(f"Unexpected HA greeting: {hello}")
                    await ws.send(json.dumps({"type": "auth", "access_token": self.ha_token}))
                    auth = json.loads(await ws.recv())
                    if auth.get("type") != "auth_ok":
                        raise RuntimeError(f"HA auth failed: {auth}")

                    logger.info("Authenticated with Home Assistant WebSocket (HA %s)", auth.get("ha_version"))
                    backoff = 2

                    reader = asyncio.create_task(self._reader_loop(ws))
                    poller = asyncio.create_task(self._poller_loop())

                    # Subscribe to live events for real-time packet animation
                    for ev in ("state_changed", "zha_event", "call_service"):
                        try:
                            await self._call("subscribe_events", {"event_type": ev})
                        except Exception as exc:
                            logger.warning("Failed to subscribe to %s: %s", ev, exc)

                    # Wait until either reader fails or stop requested
                    done, pending = await asyncio.wait(
                        [reader, poller], return_when=asyncio.FIRST_COMPLETED
                    )
                    for t in pending:
                        t.cancel()
                        try:
                            await t
                        except asyncio.CancelledError:
                            pass
                    for t in done:
                        if not t.cancelled() and t.exception():
                            raise t.exception()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("ZHA WebSocket error (%s); reconnecting in %ss", exc, backoff)
            finally:
                self._ws = None
                for fut in self._pending.values():
                    if not fut.done():
                        fut.set_exception(RuntimeError("Disconnected"))
                self._pending.clear()

            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=backoff)
            except asyncio.TimeoutError:
                pass
            backoff = min(30, backoff * 2)

    async def _reader_loop(self, ws: Any) -> None:
        async for raw in ws:
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            mtype = msg.get("type")
            if mtype == "result":
                mid = msg.get("id")
                fut = self._pending.get(mid)
                if fut and not fut.done():
                    if msg.get("success", True):
                        fut.set_result(msg.get("result"))
                    else:
                        fut.set_exception(RuntimeError(str(msg.get("error"))))
            elif mtype == "event":
                await self._handle_event(msg.get("event", {}))

    async def _poller_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                await self._sync_topology()
            except Exception as exc:
                logger.warning("Topology sync error: %s", exc)
            self._refresh_event.clear()
            try:
                await asyncio.wait_for(self._refresh_event.wait(), timeout=self.poll_interval)
            except asyncio.TimeoutError:
                pass

    async def _sync_topology(self) -> None:
        raw_devices = await self._call("zha/devices", timeout=20.0) or []
        try:
            raw_net = await self._call("zha/network/settings", timeout=10.0) or {}
        except Exception:
            raw_net = {}
        try:
            raw_areas = await self._call("config/area_registry/list", timeout=10.0) or []
            self._areas = {a["area_id"]: a["name"] for a in raw_areas if "area_id" in a}
        except Exception:
            pass
        try:
            raw_states = await self._call("get_states", timeout=15.0) or []
            self._states = {s["entity_id"]: s for s in raw_states if "entity_id" in s}
        except Exception:
            pass

        devices: list[ZigbeeDevice] = []
        entity_map: dict[str, str] = {}
        name_map: dict[str, str] = {}
        coord_ieee = ""
        coord_name = ""

        for rd in raw_devices:
            ieee = str(rd.get("ieee", "")).lower()
            if not ieee:
                continue
            display_name = (rd.get("user_given_name") or rd.get("name") or ieee).strip()
            dtype = rd.get("device_type") or "EndDevice"
            if rd.get("active_coordinator") or dtype == "Coordinator":
                dtype = "Coordinator"
                coord_ieee = ieee
                coord_name = display_name

            area_id = rd.get("area_id")
            area_name = self._areas.get(area_id) if area_id else None

            # Parse entities & extract battery percentage if present
            entities: list[DeviceEntity] = []
            battery: Optional[float] = None
            for ent in rd.get("entities") or []:
                eid = ent.get("entity_id")
                if not eid:
                    continue
                entity_map[eid] = ieee
                st = self._states.get(eid, {})
                attrs = st.get("attributes", {})
                state_val = st.get("state")
                dclass = attrs.get("device_class")
                unit = attrs.get("unit_of_measurement")
                domain = eid.split(".", 1)[0] if "." in eid else ""
                control_attrs: dict[str, Any] = {}
                for k in (
                    "brightness",
                    "color_temp_kelvin",
                    "min_color_temp_kelvin",
                    "max_color_temp_kelvin",
                    "supported_color_modes",
                    "options",
                    "min",
                    "max",
                    "step",
                    "mode",
                    "event_type",
                    "event_types",
                    "current_position",
                    "percentage",
                ):
                    if k in attrs and attrs[k] is not None:
                        control_attrs[k] = attrs[k]

                entities.append(
                    DeviceEntity(
                        entity_id=eid,
                        name=ent.get("name") or attrs.get("friendly_name") or eid,
                        domain=domain,
                        state=str(state_val) if state_val is not None else None,
                        unit=unit,
                        device_class=dclass,
                        attributes=control_attrs,
                    )
                )
                if dclass == "battery" and state_val not in (None, "unknown", "unavailable"):
                    try:
                        battery = float(state_val)
                    except ValueError:
                        pass

            # Parse neighbors
            neighbors: list[NeighborInfo] = []
            for nb in rd.get("neighbors") or []:
                nb_ieee = str(nb.get("ieee", "")).lower()
                if not nb_ieee:
                    continue
                try:
                    nb_lqi = int(nb.get("lqi") or 0)
                except (ValueError, TypeError):
                    nb_lqi = 0
                try:
                    depth = int(nb["depth"]) if nb.get("depth") is not None else None
                except (ValueError, TypeError):
                    depth = None
                neighbors.append(
                    NeighborInfo(
                        ieee=nb_ieee,
                        nwk=normalize_nwk(nb.get("nwk")),
                        lqi=nb_lqi,
                        relationship=str(nb.get("relationship") or "Unknown"),
                        device_type=str(nb.get("device_type") or "Unknown"),
                        depth=depth,
                        rx_on_when_idle=str(nb.get("rx_on_when_idle")) if nb.get("rx_on_when_idle") is not None else None,
                    )
                )

            # Parse routing table
            routes: list[RouteEntry] = []
            for rt in rd.get("routes") or []:
                if not rt.get("dest_nwk") or not rt.get("next_hop"):
                    continue
                routes.append(
                    RouteEntry(
                        dest_nwk=normalize_nwk(rt.get("dest_nwk")),
                        next_hop=normalize_nwk(rt.get("next_hop")),
                        route_status=str(rt.get("route_status") or "Active"),
                        many_to_one=bool(rt.get("many_to_one", False)),
                    )
                )

            lqi_val = rd.get("lqi")
            try:
                lqi_int = int(lqi_val) if lqi_val is not None else None
            except (ValueError, TypeError):
                lqi_int = None

            rssi_val = rd.get("rssi")
            try:
                rssi_int = int(rssi_val) if rssi_val is not None else None
            except (ValueError, TypeError):
                rssi_int = None

            power_src = str(rd.get("power_source") or "Unknown")
            if "battery" in power_src.lower():
                power_src = "Battery"
            elif "mains" in power_src.lower() or "dc" in power_src.lower():
                power_src = "Mains"

            name_map[ieee] = display_name
            devices.append(
                ZigbeeDevice(
                    ieee=ieee,
                    nwk=normalize_nwk(rd.get("nwk")),
                    name=display_name,
                    manufacturer=str(rd.get("manufacturer") or "Unknown"),
                    model=str(rd.get("model") or "Unknown"),
                    device_type=dtype,
                    power_source=power_src,
                    available=bool(rd.get("available", True)),
                    last_seen=rd.get("last_seen"),
                    lqi=lqi_int,
                    rssi=rssi_int,
                    battery=battery,
                    area_id=area_id,
                    area_name=area_name,
                    device_reg_id=rd.get("device_reg_id"),
                    quirk_applied=bool(rd.get("quirk_applied", False)),
                    quirk_class=rd.get("quirk_class"),
                    neighbors=neighbors,
                    routes=routes,
                    entities=entities,
                )
            )

        self._entity_to_ieee = entity_map
        self._ieee_to_name = name_map
        self._coordinator_ieee = coord_ieee

        # ---- Thread (OTBR) & Matter Multi-Protocol Discovery ----
        protocols_active: list[str] = ["zigbee"] if devices else []
        thread_channel: Optional[int] = None
        thread_net_name: Optional[str] = None
        thread_br_name: Optional[str] = None
        thread_br_id: Optional[str] = None
        matter_hub_id: Optional[str] = None

        try:
            otbr_info = await self._call("otbr/info", timeout=8.0) or {}
        except Exception:
            otbr_info = {}
        try:
            thread_ds = await self._call("thread/list_datasets", timeout=8.0) or {}
        except Exception:
            thread_ds = {}

        # Identify preferred Thread dataset & Border Router
        pref_ds = next(
            (ds for ds in (thread_ds.get("datasets") or []) if ds.get("preferred")),
            (thread_ds.get("datasets") or [None])[0],
        )
        if pref_ds:
            thread_channel = pref_ds.get("channel")
            thread_net_name = pref_ds.get("network_name")

        if isinstance(otbr_info, dict) and otbr_info:
            ext_addr, br_meta = next(iter(otbr_info.items()))
            if isinstance(br_meta, dict):
                thread_channel = br_meta.get("channel") or thread_channel
            thread_br_id = f"thread:br:{str(ext_addr).lower()}"
            thread_br_name = f"Thread Border Router ({thread_net_name or 'OTBR'})"
            protocols_active.append("thread")
            name_map[thread_br_id] = thread_br_name
            devices.append(
                ZigbeeDevice(
                    ieee=thread_br_id,
                    nwk="OTBR",
                    name=thread_br_name,
                    protocol="thread",
                    manufacturer="OpenThread",
                    model="Border Router (OTBR)",
                    device_type="BorderRouter",
                    power_source="Mains",
                    available=True,
                    lqi=255,
                    rssi=0,
                    network_name=thread_net_name,
                    mac_address=str(ext_addr).lower(),
                )
            )

        # Discover Matter devices (both Matter-over-Thread and Matter-over-Wi-Fi/Ethernet)
        try:
            cfg_entries = await self._call("config_entries/get", timeout=10.0) or []
            matter_entry_ids = {
                e["entry_id"] for e in cfg_entries if e.get("domain") == "matter"
            }
        except Exception:
            matter_entry_ids = set()

        if matter_entry_ids:
            try:
                dev_reg = await self._call("config/device_registry/list", timeout=12.0) or []
                ent_reg = await self._call("config/entity_registry/list", timeout=12.0) or []
            except Exception:
                dev_reg, ent_reg = [], []

            ents_by_dev: dict[str, list[dict[str, Any]]] = {}
            for er in ent_reg:
                did = er.get("device_id")
                if did:
                    ents_by_dev.setdefault(did, []).append(er)

            matter_devs_raw = [
                d for d in dev_reg if any(ce in matter_entry_ids for ce in d.get("config_entries") or [])
            ]
            has_matter_wifi = False

            for md in matter_devs_raw:
                dev_id = md.get("id")
                if not dev_id:
                    continue
                try:
                    diag = await self._call("matter/node_diagnostics", {"device_id": dev_id}, timeout=8.0) or {}
                except Exception:
                    diag = {}

                net_type = str(diag.get("network_type") or "wifi").lower()
                is_thread = net_type == "thread"
                proto = "thread" if is_thread else "matter_wifi"
                if proto not in protocols_active:
                    protocols_active.append(proto)
                if not is_thread:
                    has_matter_wifi = True

                node_id = diag.get("node_id")
                mac = diag.get("mac_address")
                uid = f"matter:{node_id or dev_id[:12]}"
                m_name = (md.get("name_by_user") or md.get("name") or uid).strip()
                raw_ntype = str(diag.get("node_type") or "end_device").lower()
                dtype = "Router" if "router" in raw_ntype else "EndDevice"
                avail = bool(diag.get("available", True))
                area_id = md.get("area_id")
                area_name = self._areas.get(area_id) if area_id else None

                # Build entities + extract RSSI / battery if present
                m_entities: list[DeviceEntity] = []
                m_rssi: Optional[int] = None
                m_batt: Optional[float] = None
                for er in ents_by_dev.get(dev_id, []):
                    eid = er.get("entity_id")
                    if not eid or er.get("disabled_by"):
                        continue
                    entity_map[eid] = uid
                    st = self._states.get(eid, {})
                    attrs = st.get("attributes") or {}
                    sval = st.get("state")
                    dclass = attrs.get("device_class")
                    unit = attrs.get("unit_of_measurement")
                    dom = eid.split(".", 1)[0] if "." in eid else ""
                    c_attrs = {
                        k: attrs[k]
                        for k in (
                            "brightness",
                            "color_temp_kelvin",
                            "min_color_temp_kelvin",
                            "max_color_temp_kelvin",
                            "supported_color_modes",
                            "options",
                            "min",
                            "max",
                            "step",
                            "event_type",
                            "event_types",
                        )
                        if k in attrs and attrs[k] is not None
                    }
                    m_entities.append(
                        DeviceEntity(
                            entity_id=eid,
                            name=er.get("name") or attrs.get("friendly_name") or eid,
                            domain=dom,
                            state=str(sval) if sval is not None else None,
                            unit=unit,
                            device_class=dclass,
                            attributes=c_attrs,
                        )
                    )
                    if sval not in (None, "unknown", "unavailable"):
                        if dclass == "signal_strength" or "rssi" in eid.lower():
                            try:
                                m_rssi = int(float(sval))
                            except ValueError:
                                pass
                        if dclass == "battery":
                            try:
                                m_batt = float(sval)
                            except ValueError:
                                pass

                # Estimate comparable 0..255 LQI from RSSI (-95..-35 dBm)
                est_lqi: Optional[int] = None
                if m_rssi is not None:
                    est_lqi = max(15, min(255, int(round((m_rssi + 95) / 60.0 * 255))))
                elif avail:
                    est_lqi = 190

                fabrics = [
                    str(f.get("vendor_name") or f.get("fabric_label") or f"Fabric #{f.get('fabric_index')}")
                    for f in (diag.get("active_fabrics") or [])
                    if isinstance(f, dict)
                ]
                ips = [str(ip) for ip in (diag.get("ip_adresses") or diag.get("ip_addresses") or [])]

                name_map[uid] = m_name
                devices.append(
                    ZigbeeDevice(
                        ieee=uid,
                        nwk=f"M#{node_id}" if node_id is not None else "MATTER",
                        name=m_name,
                        protocol=proto,
                        manufacturer=str(md.get("manufacturer") or "Unknown"),
                        model=str(md.get("model") or "Matter Device"),
                        device_type=dtype,
                        power_source="Battery" if (m_batt is not None or "sleepy" in raw_ntype) else "Mains",
                        available=avail,
                        lqi=est_lqi,
                        rssi=m_rssi,
                        battery=m_batt,
                        area_id=area_id,
                        area_name=area_name,
                        device_reg_id=dev_id,
                        ip_addresses=ips,
                        mac_address=str(mac).lower() if mac else None,
                        network_name=diag.get("network_name") or (thread_net_name if is_thread else None),
                        matter_node_id=node_id,
                        fabrics=fabrics,
                        entities=m_entities,
                    )
                )

            if has_matter_wifi:
                matter_hub_id = "matter:hub:server"
                name_map[matter_hub_id] = "Matter Server (Wi-Fi Fabric)"
                devices.append(
                    ZigbeeDevice(
                        ieee=matter_hub_id,
                        nwk="FABRIC",
                        name="Matter Server (Wi-Fi Fabric)",
                        protocol="matter_wifi",
                        manufacturer="Home Assistant",
                        model="Matter Server",
                        device_type="MatterHub",
                        power_source="Mains",
                        available=True,
                        lqi=255,
                        rssi=0,
                    )
                )

        self._entity_to_ieee = entity_map
        self._ieee_to_name = name_map

        net_info_raw = (raw_net.get("settings") or {}).get("network_info") or {}
        network = NetworkInfo(
            source="zha",
            connected=True,
            coordinator_name=coord_name,
            coordinator_ieee=coord_ieee,
            radio_type=str(raw_net.get("radio_type") or "ezsp").upper(),
            channel=net_info_raw.get("channel"),
            pan_id=str(net_info_raw.get("pan_id")) if net_info_raw.get("pan_id") is not None else None,
            extended_pan_id=net_info_raw.get("extended_pan_id"),
            thread_channel=thread_channel,
            thread_network_name=thread_net_name,
            thread_border_router_name=thread_br_name,
            thread_border_router_id=thread_br_id,
            matter_hub_id=matter_hub_id,
            protocols_active=protocols_active or ["zigbee"],
            ha_url=self.ha_url,
            last_updated=datetime.now(timezone.utc).isoformat(),
        )

        if self._on_topology:
            await self._on_topology(devices, network)

    async def _handle_event(self, event: dict[str, Any]) -> None:
        if not self._on_packet or not self._coordinator_ieee:
            return
        etype = event.get("event_type")
        data = event.get("data") or {}

        if etype == "zha_event":
            ieee = str(data.get("device_ieee") or "").lower()
            if not ieee or ieee == self._coordinator_ieee:
                return
            cmd = data.get("command") or "event"
            cluster = data.get("cluster_id")
            summary = f"ZHA {cmd}" + (f" (cluster {cluster})" if cluster is not None else "")
            await self._on_packet(
                {
                    "device_ieee": ieee,
                    "direction": "event",
                    "event_type": "zha_event",
                    "summary": summary,
                    "entity_id": None,
                }
            )
            return

        if etype == "state_changed":
            eid = data.get("entity_id")
            if not eid or eid not in self._entity_to_ieee:
                return
            ieee = self._entity_to_ieee[eid]
            if ieee == self._coordinator_ieee:
                return
            old_s = (data.get("old_state") or {}).get("state")
            new_st = data.get("new_state") or {}
            new_s = new_st.get("state")
            unit = (new_st.get("attributes") or {}).get("unit_of_measurement", "")
            new_attrs = new_st.get("attributes") or {}
            self._states[eid] = new_st
            trimmed_attrs = {
                k: new_attrs[k]
                for k in (
                    "brightness",
                    "color_temp_kelvin",
                    "min_color_temp_kelvin",
                    "max_color_temp_kelvin",
                    "supported_color_modes",
                    "options",
                    "min",
                    "max",
                    "step",
                    "event_type",
                    "event_types",
                    "current_position",
                    "percentage",
                )
                if k in new_attrs and new_attrs[k] is not None
            }

            direction = "failure" if new_s == "unavailable" else "uplink"
            if old_s != new_s:
                summary = f"{eid.split('.', 1)[-1]}: {old_s} → {new_s}{(' ' + unit) if unit else ''}"
            else:
                summary = f"{eid.split('.', 1)[-1]} update ({new_s}{(' ' + unit) if unit else ''})"
            await self._on_packet(
                {
                    "device_ieee": ieee,
                    "direction": direction,
                    "event_type": "state_changed",
                    "summary": summary,
                    "entity_id": eid,
                    "entity_state": str(new_s) if new_s is not None else None,
                    "entity_attributes": trimmed_attrs,
                }
            )
            return

        if etype == "call_service":
            sdata = data.get("service_data") or {}
            target_eids = sdata.get("entity_id")
            if isinstance(target_eids, str):
                target_eids = [target_eids]
            elif not isinstance(target_eids, list):
                return
            domain = data.get("domain", "")
            service = data.get("service", "")
            for eid in target_eids:
                ieee = self._entity_to_ieee.get(eid)
                if ieee and ieee != self._coordinator_ieee:
                    await self._on_packet(
                        {
                            "device_ieee": ieee,
                            "direction": "downlink",
                            "event_type": "call_service",
                            "summary": f"Command {domain}.{service} → {eid.split('.', 1)[-1]}",
                            "entity_id": eid,
                        }
                    )
