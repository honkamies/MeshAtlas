from __future__ import annotations

import asyncio
import random
from datetime import datetime, timedelta, timezone
from typing import Optional

from ..models import DeviceEntity, NeighborInfo, NetworkInfo, RouteEntry, ZigbeeDevice
from .base import BaseZigbeeAdapter, PacketCallback, TopologyCallback


class DemoAdapter(BaseZigbeeAdapter):
    """Rich simulated 20-device smart home Zigbee mesh for instant GitHub previews & testing."""

    name = "demo"

    def __init__(self) -> None:
        self._stop_event = asyncio.Event()
        self._task: Optional[asyncio.Task] = None
        self._on_topology: Optional[TopologyCallback] = None
        self._on_packet: Optional[PacketCallback] = None
        self._devices: list[ZigbeeDevice] = []

    async def start(self, on_topology: TopologyCallback, on_packet: PacketCallback) -> None:
        self._on_topology = on_topology
        self._on_packet = on_packet
        self._stop_event.clear()
        self._devices = self._build_demo_devices()
        await self._emit_topology()
        self._task = asyncio.create_task(self._traffic_loop(), name="demo-adapter")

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
        return True

    async def trigger_topology_scan(self) -> dict:
        # Slightly jitter LQIs to simulate a fresh scan
        for d in self._devices:
            if d.available and d.device_type != "Coordinator" and d.lqi:
                d.lqi = max(25, min(255, d.lqi + random.randint(-8, 8)))
                for nb in d.neighbors:
                    nb.lqi = max(20, min(255, nb.lqi + random.randint(-6, 6)))
        await self._emit_topology()
        return {"ok": True, "message": "Demo topology scan completed."}

    async def control_entity(
        self,
        ieee: str,
        entity_id: str,
        domain: str,
        service: str,
        service_data: dict | None = None,
    ) -> dict:
        dev = next((d for d in self._devices if d.ieee == ieee.lower()), None)
        if not dev:
            return {"ok": False, "message": "Device not found"}
        ent = next((e for e in dev.entities if e.entity_id == entity_id), None)
        if ent:
            if service == "turn_on":
                ent.state = "on"
            elif service == "turn_off":
                ent.state = "off"
            elif service == "toggle":
                ent.state = "off" if ent.state == "on" else "on"
            if service_data and "brightness" in service_data:
                ent.attributes["brightness"] = service_data["brightness"]
        if self._on_packet:
            await self._on_packet(
                {
                    "device_ieee": dev.ieee,
                    "direction": "downlink",
                    "event_type": "call_service",
                    "summary": f"Command {domain}.{service} → {entity_id.split('.', 1)[-1]}",
                    "entity_id": entity_id,
                    "entity_state": ent.state if ent else None,
                    "entity_attributes": ent.attributes if ent else {},
                }
            )
        return {"ok": True, "message": f"Demo executed {domain}.{service}"}

    async def permit_join(self, duration: int = 60, via_router_ieee: str | None = None) -> dict:
        return {"ok": True, "duration": duration, "message": f"Demo permit join opened for {duration}s."}

    async def reconfigure_device(self, ieee: str) -> dict:
        return {"ok": True, "message": f"Demo reconfigured device {ieee}."}

    async def remove_device(self, ieee: str, force: bool = False) -> dict:
        self._devices = [d for d in self._devices if d.ieee != ieee.lower()]
        await self._emit_topology()
        return {"ok": True, "message": f"Demo removed device {ieee}."}

    async def get_device_usage(
        self, ieee: str, device_reg_id: str | None, entity_ids: list[str]
    ) -> dict:
        dev = next((d for d in self._devices if d.ieee == ieee.lower()), None)
        if not dev or dev.device_type == "Coordinator":
            return {"ieee": ieee, "ha_url": None, "automations": [], "scripts": [], "scenes": [], "dashboards": []}
        return {
            "ieee": ieee,
            "ha_url": "http://homeassistant.local:8123",
            "automations": [
                {
                    "entity_id": f"automation.{dev.name.lower().replace(' ', '_')}_auto",
                    "name": f"{dev.area_name or 'Home'}: {dev.name} Automation",
                    "state": "on",
                    "edit_url": "http://homeassistant.local:8123/config/automation/dashboard",
                }
            ],
            "scripts": [],
            "scenes": [],
            "dashboards": [
                {
                    "dashboard_title": "Home Overview",
                    "dashboard_url_path": "lovelace",
                    "view_title": dev.area_name or "Main",
                    "view_path": "0",
                    "url": "http://homeassistant.local:8123/lovelace/0",
                    "matched_entities": entity_ids[:1],
                }
            ],
        }

    def _build_demo_devices(self) -> list[ZigbeeDevice]:
        now = datetime.now(timezone.utc)
        iso = lambda mins=0: (now - timedelta(minutes=mins)).isoformat()

        specs = [
            ("00:12:4b:00:00:00:00:01", "0x0000", "Home Assistant Connect ZBT-2", "Coordinator", "Mains", "Nabu Casa", "ZBT-2", "Utility Room", True, 255, -20, None, iso(0)),
            ("00:12:4b:00:00:00:01:01", "0x1001", "Living Room Smart Plug", "Router", "Mains", "NOUS", "A1Z", "Living Room", True, 224, -44, None, iso(1)),
            ("00:12:4b:00:00:00:01:02", "0x1002", "Kitchen Ceiling Light", "Router", "Mains", "Signify", "LTA004", "Kitchen", True, 208, -51, None, iso(1)),
            ("00:12:4b:00:00:00:01:03", "0x1003", "Hallway Repeater", "Router", "Mains", "IKEA", "E1746", "Hallway", True, 196, -55, None, iso(2)),
            ("00:12:4b:00:00:00:01:04", "0x1004", "Bedroom Floor Lamp", "Router", "Mains", "Signify", "LCT015", "Bedroom", True, 168, -64, None, iso(2)),
            ("00:12:4b:00:00:00:01:05", "0x1005", "Office Desk Plug", "Router", "Mains", "NOUS", "A1Z", "Office", True, 184, -58, None, iso(1)),
            ("00:12:4b:00:00:00:01:06", "0x1006", "Garage Relay Switch", "Router", "Mains", "SONOFF", "ZBMINIL2", "Garage", True, 92, -78, None, iso(3)),
            ("00:12:4b:00:00:00:01:07", "0x1007", "Sauna Repeater", "Router", "Mains", "Tuya", "TS0207", "Sauna", False, 0, None, None, iso(4320)),
            ("00:12:4b:00:00:00:02:01", "0x2001", "Front Door Contact", "EndDevice", "Battery", "Aqara", "MCCGQ11LM", "Hallway", True, 188, -57, 86.0, iso(4)),
            ("00:12:4b:00:00:00:02:02", "0x2002", "Living Room Temp & Humidity", "EndDevice", "Battery", "Aqara", "WSDCGQ11LM", "Living Room", True, 212, -49, 74.0, iso(3)),
            ("00:12:4b:00:00:00:02:03", "0x2003", "Kitchen Motion Sensor", "EndDevice", "Battery", "Philips", "SML003", "Kitchen", True, 195, -54, 91.0, iso(1)),
            ("00:12:4b:00:00:00:02:04", "0x2004", "Bedroom Dimmer Remote", "EndDevice", "Battery", "IKEA", "RODRET", "Bedroom", True, 142, -68, 14.0, iso(15)),
            ("00:12:4b:00:00:00:02:05", "0x2005", "Garage Door Tilt Sensor", "EndDevice", "Battery", "Aqara", "DJT11LM", "Garage", True, 64, -84, 52.0, iso(7)),
            ("00:12:4b:00:00:00:02:06", "0x2006", "Garden Gate Sensor", "EndDevice", "Battery", "Aqara", "MCCGQ11LM", "Garage", True, 52, -88, 38.0, iso(11)),
            ("00:12:4b:00:00:00:02:07", "0x2007", "Office Air Quality", "EndDevice", "Battery", "SONOFF", "SNZB-02D", "Office", True, 176, -61, 67.0, iso(2)),
            ("00:12:4b:00:00:00:02:08", "0x2008", "Sauna Temperature Sensor", "EndDevice", "Battery", "Aqara", "WSDCGQ11LM", "Sauna", False, 0, None, 9.0, iso(4310)),
            ("00:12:4b:00:00:00:02:09", "0x2009", "Dishwasher Leak Sensor", "EndDevice", "Battery", "Aqara", "SJCGQ11LM", "Kitchen", True, 180, -59, 95.0, iso(8)),
            ("00:12:4b:00:00:00:02:10", "0x2010", "Patio Smart Button", "EndDevice", "Battery", "SONOFF", "SNZB-01P", "Living Room", False, 0, None, 4.0, iso(1900)),
        ]

        devs: dict[str, ZigbeeDevice] = {}
        for ieee, nwk, name, dtype, pwr, mfr, mdl, area, avail, lqi, rssi, batt, lseen in specs:
            devs[ieee] = ZigbeeDevice(
                ieee=ieee,
                nwk=nwk,
                name=name,
                device_type=dtype,
                power_source=pwr,
                manufacturer=mfr,
                model=mdl,
                area_name=area,
                available=avail,
                lqi=lqi,
                rssi=rssi,
                battery=batt,
                last_seen=lseen,
                entities=[
                    DeviceEntity(
                        entity_id=f"{'light' if 'Light' in name or 'Lamp' in name else 'switch' if 'Plug' in name or 'Switch' in name else 'sensor'}.{name.lower().replace(' ', '_').replace('&', '')}",
                        name=name,
                        domain="sensor",
                        state="online" if avail else "unavailable",
                    )
                ],
            )

        def link(a: str, b: str, lqi: int, rel_ab: str = "Sibling", rel_ba: str = "Sibling") -> None:
            devs[a].neighbors.append(NeighborInfo(ieee=b, nwk=devs[b].nwk, lqi=lqi, relationship=rel_ab, device_type=devs[b].device_type))
            devs[b].neighbors.append(NeighborInfo(ieee=a, nwk=devs[a].nwk, lqi=max(20, lqi - 6), relationship=rel_ba, device_type=devs[a].device_type))

        c = "00:12:4b:00:00:00:00:01"
        r1, r2, r3, r4, r5, r6, r7 = [f"00:12:4b:00:00:00:01:0{i}" for i in range(1, 8)]
        # Mesh backbone
        link(c, r1, 228, "Child", "Parent")
        link(c, r2, 210, "Child", "Parent")
        link(c, r3, 198, "Child", "Parent")
        link(c, r5, 186, "Child", "Parent")
        link(r1, r2, 192)
        link(r1, r3, 205)
        link(r2, r3, 174)
        link(r3, r4, 176, "Child", "Parent")
        link(r5, r4, 154)
        link(r3, r6, 94, "Child", "Parent")   # Garage relay is SPOF for garage sensors!
        link(r2, r7, 68, "Child", "Parent")   # Sauna repeater (offline)

        # End devices
        link(r3, "00:12:4b:00:00:00:02:01", 190, "Child", "Parent")
        link(r1, "00:12:4b:00:00:00:02:02", 215, "Child", "Parent")
        link(r2, "00:12:4b:00:00:00:02:03", 198, "Child", "Parent")
        link(r4, "00:12:4b:00:00:00:02:04", 148, "Child", "Parent")
        link(r6, "00:12:4b:00:00:00:02:05", 66, "Child", "Parent")
        link(r6, "00:12:4b:00:00:00:02:06", 54, "Child", "Parent")
        link(r5, "00:12:4b:00:00:00:02:07", 180, "Child", "Parent")
        link(r7, "00:12:4b:00:00:00:02:08", 40, "Child", "Parent")
        link(r2, "00:12:4b:00:00:00:02:09", 184, "Child", "Parent")
        link(r1, "00:12:4b:00:00:00:02:10", 35, "Child", "Parent")

        # Verified routes on coordinator
        devs[c].routes = [
            RouteEntry(dest_nwk="0x1004", next_hop="0x1003", route_status="Active"),
            RouteEntry(dest_nwk="0x1006", next_hop="0x1003", route_status="Active"),
            RouteEntry(dest_nwk="0x2005", next_hop="0x1003", route_status="Active"),
        ]
        devs[r3].routes = [
            RouteEntry(dest_nwk="0x2005", next_hop="0x1006", route_status="Active"),
            RouteEntry(dest_nwk="0x2006", next_hop="0x1006", route_status="Active"),
        ]

        # ---- Thread (OTBR + Matter-over-Thread) Demo Nodes ----
        t_br = "thread:br:5e3c02489a08827e"
        t_r1 = "matter:11"
        t_e1 = "matter:12"
        t_e2 = "matter:13"
        devs[t_br] = ZigbeeDevice(
            ieee=t_br,
            nwk="OTBR",
            name="Thread Border Router (ZBT-1)",
            protocol="thread",
            manufacturer="Nabu Casa",
            model="Connect ZBT-1 (OTBR)",
            device_type="BorderRouter",
            power_source="Mains",
            available=True,
            lqi=255,
            rssi=0,
            area_name="Utility Room",
            network_name="ha-thread-demo",
            mac_address="5e:3c:02:48:9a:08:82:7e",
            last_seen=iso(0),
        )
        devs[t_r1] = ZigbeeDevice(
            ieee=t_r1,
            nwk="M#11",
            name="Eve Energy Thread Plug",
            protocol="thread",
            manufacturer="Eve Systems",
            model="Eve Energy (Matter/Thread)",
            device_type="Router",
            power_source="Mains",
            available=True,
            lqi=218,
            rssi=-48,
            area_name="Living Room",
            network_name="ha-thread-demo",
            matter_node_id=11,
            fabrics=["Home Assistant", "Apple Home"],
            last_seen=iso(1),
            entities=[DeviceEntity(entity_id="switch.eve_energy_thread_plug", name="Eve Energy Plug", domain="switch", state="on")],
        )
        devs[t_e1] = ZigbeeDevice(
            ieee=t_e1,
            nwk="M#12",
            name="Nanoleaf Essentials Matter Bulb",
            protocol="thread",
            manufacturer="Nanoleaf",
            model="A19 Thread",
            device_type="Router",
            power_source="Mains",
            available=True,
            lqi=192,
            rssi=-55,
            area_name="Office",
            network_name="ha-thread-demo",
            matter_node_id=12,
            fabrics=["Home Assistant", "Google LLC"],
            last_seen=iso(2),
            entities=[DeviceEntity(entity_id="light.nanoleaf_matter_bulb", name="Nanoleaf Bulb", domain="light", state="on", attributes={"brightness": 210, "color_temp_kelvin": 3200, "min_color_temp_kelvin": 2700, "max_color_temp_kelvin": 6500})],
        )
        devs[t_e2] = ZigbeeDevice(
            ieee=t_e2,
            nwk="M#13",
            name="Aqara P2 Thread Door Sensor",
            protocol="thread",
            manufacturer="Aqara",
            model="DW-S02D (Thread)",
            device_type="EndDevice",
            power_source="Battery",
            available=True,
            lqi=174,
            rssi=-62,
            battery=88.0,
            area_name="Hallway",
            network_name="ha-thread-demo",
            matter_node_id=13,
            fabrics=["Home Assistant"],
            last_seen=iso(4),
            entities=[DeviceEntity(entity_id="binary_sensor.aqara_p2_door", name="Back Door", domain="binary_sensor", state="off")],
        )
        link(t_br, t_r1, 218, "Child", "Parent")
        link(t_br, t_e1, 192, "Child", "Parent")
        link(t_r1, t_e1, 204)
        link(t_r1, t_e2, 174, "Child", "Parent")

        # ---- Matter-over-Wi-Fi Demo Nodes ----
        m_hub = "matter:hub:server"
        m_w1 = "matter:21"
        m_w2 = "matter:22"
        devs[m_hub] = ZigbeeDevice(
            ieee=m_hub,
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
            area_name="Utility Room",
            last_seen=iso(0),
        )
        devs[m_w1] = ZigbeeDevice(
            ieee=m_w1,
            nwk="M#21",
            name="Kitchen Counter LED Strip",
            protocol="matter_wifi",
            manufacturer="Signify",
            model="Philips Color Strip (Matter)",
            device_type="EndDevice",
            power_source="Mains",
            available=True,
            lqi=204,
            rssi=-53,
            area_name="Kitchen",
            ip_addresses=["192.168.1.112"],
            mac_address="98:77:d5:5f:71:6a",
            network_name="HomeWiFi",
            matter_node_id=21,
            fabrics=["Home Assistant", "Google LLC"],
            last_seen=iso(1),
            entities=[DeviceEntity(entity_id="light.kitchen_counter_strip", name="Kitchen Counter Strip", domain="light", state="on", attributes={"brightness": 240})],
        )
        devs[m_w2] = ZigbeeDevice(
            ieee=m_w2,
            nwk="M#22",
            name="Sauna Accent Strip",
            protocol="matter_wifi",
            manufacturer="Signify",
            model="Philips Color Strip (Matter)",
            device_type="EndDevice",
            power_source="Mains",
            available=False,
            lqi=0,
            rssi=None,
            area_name="Sauna",
            mac_address="98:77:d5:59:c2:62",
            network_name="HomeWiFi",
            matter_node_id=22,
            fabrics=["Home Assistant"],
            last_seen=iso(1440),
            entities=[DeviceEntity(entity_id="light.sauna_accent_strip", name="Sauna Accent Strip", domain="light", state="unavailable")],
        )
        link(m_hub, m_w1, 204, "Child", "Parent")
        link(m_hub, m_w2, 40, "Child", "Parent")

        return list(devs.values())

    async def _emit_topology(self) -> None:
        if not self._on_topology:
            return
        net = NetworkInfo(
            source="demo",
            connected=True,
            coordinator_name="Home Assistant Connect ZBT-2 (Demo)",
            coordinator_ieee="00:12:4b:00:00:00:00:01",
            radio_type="EZSP + OTBR + Matter (Demo)",
            channel=15,
            pan_id="1A62",
            extended_pan_id="de:ad:be:ef:00:11:22:33",
            thread_channel=25,
            thread_network_name="ha-thread-demo",
            thread_border_router_name="Thread Border Router (ZBT-1)",
            thread_border_router_id="thread:br:5e3c02489a08827e",
            matter_hub_id="matter:hub:server",
            protocols_active=["zigbee", "thread", "matter_wifi"],
            last_updated=datetime.now(timezone.utc).isoformat(),
        )
        await self._on_topology(self._devices, net)

    async def _traffic_loop(self) -> None:
        online = [
            d for d in self._devices
            if d.available and d.device_type not in ("Coordinator", "BorderRouter", "MatterHub")
        ]
        sample_msgs = [
            ("uplink", "state_changed", "temperature: 21.4 °C"),
            ("uplink", "state_changed", "power: 142.8 W"),
            ("event", "zha_event", "ZHA toggle (cluster 6)"),
            ("downlink", "call_service", "Command light.turn_on"),
            ("uplink", "state_changed", "occupancy: detected"),
            ("uplink", "state_changed", "contact: closed"),
        ]
        while not self._stop_event.is_set():
            await asyncio.sleep(random.uniform(1.4, 3.2))
            if not self._on_packet or not online:
                continue
            dev = random.choice(online)
            direction, etype, summary = random.choice(sample_msgs)
            await self._on_packet(
                {
                    "device_ieee": dev.ieee,
                    "direction": direction,
                    "event_type": etype,
                    "summary": summary,
                    "entity_id": dev.entities[0].entity_id if dev.entities else None,
                }
            )
