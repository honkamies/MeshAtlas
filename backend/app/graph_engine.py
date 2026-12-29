from __future__ import annotations

import heapq
import math
from datetime import datetime, timezone
from typing import Any, Optional

from .models import (
    HealthSummary,
    MeshLink,
    NetworkInfo,
    OutageSimulationResult,
    TopologySnapshot,
    ZigbeeDevice,
)


def normalize_nwk(nwk: Any) -> str:
    if nwk is None:
        return "0x0000"
    if isinstance(nwk, int):
        return f"0x{nwk:04X}"
    s = str(nwk).strip()
    try:
        if s.lower().startswith("0x"):
            return f"0x{int(s, 16):04X}"
        return f"0x{int(s):04X}"
    except ValueError:
        return s.upper()


def parse_age_seconds(iso_str: Optional[str]) -> Optional[float]:
    if not iso_str:
        return None
    try:
        s = iso_str.replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - dt).total_seconds()
        return max(0.0, age)
    except Exception:
        return None


def _lqi_cost(lqi: int) -> float:
    clamped = max(1, min(255, lqi if lqi > 0 else 40))
    # Strongly prefer high-LQI hops and fewer hops
    return 1.0 + ((255.0 - clamped) / 255.0) ** 2 * 6.0


def build_topology(
    devices: list[ZigbeeDevice],
    network: NetworkInfo,
    device_stats: dict[str, dict[str, Any]],
    msg_counts_1h: dict[str, int],
    messages_per_minute: float,
    active_incidents: int,
    weak_lqi_threshold: int = 80,
    low_battery_threshold: int = 20,
    stale_hours: float = 24.0,
) -> TopologySnapshot:
    by_ieee: dict[str, ZigbeeDevice] = {d.ieee: d for d in devices}
    by_nwk: dict[str, ZigbeeDevice] = {normalize_nwk(d.nwk): d for d in devices}

    coordinator = next((d for d in devices if d.protocol == "zigbee" and d.device_type == "Coordinator"), None)
    if not coordinator:
        coordinator = next((d for d in devices if d.device_type in ("Coordinator", "BorderRouter", "MatterHub")), None)
    if not coordinator and devices:
        coordinator = devices[0]
    coord_ieee = coordinator.ieee if coordinator else ""
    network.coordinator_ieee = coord_ieee
    if coordinator and not network.coordinator_name:
        network.coordinator_name = coordinator.name

    # Per-protocol hub lookup (Zigbee -> Coordinator, Thread -> BorderRouter, Matter Wi-Fi -> MatterHub)
    hub_by_protocol: dict[str, str] = {}
    for d in devices:
        if d.device_type in ("Coordinator", "BorderRouter", "MatterHub"):
            hub_by_protocol.setdefault(d.protocol, d.ieee)
    if coord_ieee:
        hub_by_protocol.setdefault("zigbee", coord_ieee)

    def hub_for(dev: ZigbeeDevice) -> str:
        return hub_by_protocol.get(dev.protocol) or coord_ieee

    def is_hub(dev: ZigbeeDevice) -> bool:
        return dev.device_type in ("Coordinator", "BorderRouter", "MatterHub")

    # Step 1: Build deduplicated links + adjacency map + parent map + routing table
    link_map: dict[tuple[str, str], MeshLink] = {}
    adj: dict[str, dict[str, int]] = {d.ieee: {} for d in devices}
    parent_of: dict[str, tuple[str, int]] = {}  # child_ieee -> (parent_ieee, lqi)
    route_table: dict[str, dict[str, str]] = {}  # router_ieee -> {dest_ieee: next_hop_ieee}

    def upsert_link(a: str, b: str, lqi: int, rel: str, is_route: bool = False) -> None:
        if a == b or a not in by_ieee or b not in by_ieee:
            return
        key = (a, b) if a < b else (b, a)
        existing = link_map.get(key)
        is_broken = (not by_ieee[a].available) or (not by_ieee[b].available)
        if existing:
            if a == existing.source:
                existing.lqi = max(existing.lqi, lqi)
            else:
                existing.reverse_lqi = max(existing.reverse_lqi or 0, lqi)
            best_lqi = max(existing.lqi, existing.reverse_lqi or 0)
            existing.lqi = best_lqi
            if rel == "Parent-Child":
                existing.relationship = "Parent-Child"
            elif existing.relationship == "Unknown" and rel != "Unknown":
                existing.relationship = rel
            if is_route:
                existing.is_active_route = True
            existing.is_weak = 0 < existing.lqi < weak_lqi_threshold
            existing.is_broken = is_broken
        else:
            proto = by_ieee[a].protocol if by_ieee[a].protocol == by_ieee[b].protocol else (
                by_ieee[a].protocol if by_ieee[a].protocol != "zigbee" else by_ieee[b].protocol
            )
            link_map[key] = MeshLink(
                id=f"{key[0]}--{key[1]}",
                source=key[0],
                target=key[1],
                protocol=proto,
                lqi=lqi,
                relationship=rel,
                is_active_route=is_route,
                is_weak=0 < lqi < weak_lqi_threshold,
                is_broken=is_broken,
            )
        # Update adjacency (bidirectional for mesh routing, max LQI)
        adj[a][b] = max(adj[a].get(b, 0), lqi or 60)
        adj[b][a] = max(adj[b].get(a, 0), lqi or 60)

    # Ingest neighbor tables
    for d in devices:
        for nb in d.neighbors:
            nb_ieee = nb.ieee
            if nb_ieee not in by_ieee and nb.nwk:
                mapped = by_nwk.get(normalize_nwk(nb.nwk))
                if mapped:
                    nb_ieee = mapped.ieee
            if nb_ieee not in by_ieee or nb_ieee == d.ieee:
                continue

            rel_raw = (nb.relationship or "Unknown").lower()
            if "child" in rel_raw:
                rel = "Parent-Child"
                prev = parent_of.get(nb_ieee)
                if not prev or nb.lqi > prev[1]:
                    parent_of[nb_ieee] = (d.ieee, nb.lqi)
            elif "parent" in rel_raw:
                rel = "Parent-Child"
                prev = parent_of.get(d.ieee)
                if not prev or nb.lqi > prev[1]:
                    parent_of[d.ieee] = (nb_ieee, nb.lqi)
            elif "sibling" in rel_raw:
                rel = "Sibling"
            else:
                rel = "Sibling"

            upsert_link(d.ieee, nb_ieee, nb.lqi, rel, is_route=False)

    # Ingest Zigbee routing tables (dest_nwk -> next_hop)
    for d in devices:
        for rt in d.routes:
            if (rt.route_status or "").lower() not in ("active", ""):
                continue
            dest_dev = by_nwk.get(normalize_nwk(rt.dest_nwk))
            hop_dev = by_nwk.get(normalize_nwk(rt.next_hop))
            if not dest_dev or not hop_dev:
                continue
            route_table.setdefault(d.ieee, {})[dest_dev.ieee] = hop_dev.ieee
            # Ensure next-hop link exists and mark active route
            hop_lqi = adj.get(d.ieee, {}).get(hop_dev.ieee) or hop_dev.lqi or d.lqi or 120
            upsert_link(d.ieee, hop_dev.ieee, hop_lqi, "Route", is_route=True)

    # Fallback: If a non-hub device has no neighbor entry, link to its protocol hub
    for d in devices:
        if is_hub(d):
            continue
        target_hub = hub_for(d)
        if not adj.get(d.ieee) and target_hub and target_hub != d.ieee:
            est_lqi = d.lqi if (d.lqi is not None and d.lqi > 0) else (160 if d.available else 0)
            rel_label = (
                "MatterWiFi"
                if d.protocol == "matter_wifi"
                else "ThreadMesh"
                if d.protocol == "thread"
                else "Parent-Child"
            )
            if d.available or d.protocol != "zigbee":
                upsert_link(d.ieee, target_hub, est_lqi, rel_label, is_route=d.available)
                parent_of.setdefault(d.ieee, (target_hub, est_lqi))

    # Step 2: Compute best route from each device -> its protocol hub
    def resolve_route(
        dev_ieee: str, excluded: set[str] | None = None
    ) -> tuple[list[str], str, Optional[int]]:
        excluded = excluded or set()
        dev_obj = by_ieee.get(dev_ieee)
        if not dev_obj or dev_ieee in excluded:
            return [], "unreachable", None
        target_hub = hub_for(dev_obj)
        if not target_hub:
            return [], "unreachable", None
        if dev_ieee == target_hub or is_hub(dev_obj):
            return [dev_ieee], "direct", 255

        # Strategy A: Walk hub routing table down to dev_ieee (if verified route exists)
        if not excluded and target_hub in route_table and dev_ieee in route_table[target_hub]:
            path_down = [target_hub]
            curr = target_hub
            visited = {curr}
            ok = True
            for _ in range(10):
                nxt = route_table.get(curr, {}).get(dev_ieee)
                if not nxt or nxt in visited or nxt in excluded or not by_ieee[nxt].available:
                    ok = False
                    break
                path_down.append(nxt)
                visited.add(nxt)
                if nxt == dev_ieee:
                    break
                curr = nxt
            if ok and path_down[-1] == dev_ieee:
                path_up = list(reversed(path_down))
                min_lqi = _path_min_lqi(path_up, adj)
                src = "direct" if len(path_up) == 2 else "routing_table"
                return path_up, src, min_lqi

        # Strategy B: Follow explicit Parent-Child tree up to protocol hub
        if dev_ieee in parent_of:
            path = [dev_ieee]
            curr = dev_ieee
            visited = {curr}
            ok = True
            for _ in range(10):
                if curr == target_hub:
                    break
                pinfo = parent_of.get(curr)
                if not pinfo:
                    ok = False
                    break
                p_ieee = pinfo[0]
                if p_ieee in visited or p_ieee in excluded:
                    ok = False
                    break
                if p_ieee != target_hub and not by_ieee[p_ieee].available:
                    ok = False
                    break
                path.append(p_ieee)
                visited.add(p_ieee)
                curr = p_ieee
            if ok and path[-1] == target_hub:
                min_lqi = _path_min_lqi(path, adj)
                src = "direct" if len(path) == 2 else "parent_tree"
                return path, src, min_lqi

        # Strategy C: LQI-weighted Dijkstra through available Routers/Hub of same protocol
        pq: list[tuple[float, str]] = [(0.0, dev_ieee)]
        dist: dict[str, float] = {dev_ieee: 0.0}
        prev_node: dict[str, str] = {}

        while pq:
            cost, u = heapq.heappop(pq)
            if cost > dist.get(u, math.inf):
                continue
            if u == target_hub:
                break
            if u != dev_ieee and by_ieee[u].device_type == "EndDevice":
                continue
            for v, lqi in adj.get(u, {}).items():
                if v in excluded:
                    continue
                if v != target_hub and not by_ieee[v].available:
                    continue
                if v != target_hub and by_ieee[v].device_type == "EndDevice":
                    continue
                ncost = cost + _lqi_cost(lqi)
                if ncost < dist.get(v, math.inf):
                    dist[v] = ncost
                    prev_node[v] = u
                    heapq.heappush(pq, (ncost, v))

        if target_hub in dist:
            path = [target_hub]
            curr = target_hub
            while curr != dev_ieee:
                curr = prev_node[curr]
                path.append(curr)
            path.reverse()
            min_lqi = _path_min_lqi(path, adj)
            src = "direct" if len(path) == 2 else "lqi_estimated"
            return path, src, min_lqi

        return [], "unreachable", None

    # Populate routes & mark active-route links
    for d in devices:
        d.last_seen_age_seconds = parse_age_seconds(d.last_seen)
        path, rsrc, min_lqi = resolve_route(d.ieee)
        d.route_path = path
        d.route_source = rsrc
        d.route_min_lqi = min_lqi
        d.hop_count = max(0, len(path) - 1) if path else None

        # Mark links used by verified routes
        if len(path) >= 2:
            for i in range(len(path) - 1):
                a, b = path[i], path[i + 1]
                key = (a, b) if a < b else (b, a)
                if key in link_map:
                    link_map[key].is_active_route = True

        # Enrich stats from DB
        st = device_stats.get(d.ieee, {})
        d.uptime_pct = st.get("uptime_pct", 100.0 if d.available else 0.0)
        d.outage_count_7d = st.get("outage_count_7d", 0)
        d.message_count_1h = msg_counts_1h.get(d.ieee, 0)

    # Step 3: SPOF (Single Point of Failure) analysis for online routers
    online_non_hub = [d for d in devices if d.available and not is_hub(d)]
    for r in devices:
        if r.device_type != "Router" or not r.available:
            continue
        orphans = 0
        for other in online_non_hub:
            if other.ieee == r.ieee or other.protocol != r.protocol:
                continue
            # Quick skip if r is not in other's current path
            if r.ieee not in other.route_path:
                continue
            alt_path, _, _ = resolve_route(other.ieee, excluded={r.ieee})
            if not alt_path:
                orphans += 1
        if orphans > 0:
            r.is_spof = True
            r.dependent_count = orphans

    # Step 4: Actionable diagnostic hints per device
    for d in devices:
        hints: list[str] = []
        if d.is_missing:
            hints.append("Device disappeared from Zigbee network since previous scan.")
        elif not d.available:
            # Check if parent or neighbors are offline
            pinfo = parent_of.get(d.ieee)
            if pinfo and not by_ieee[pinfo[0]].available:
                hints.append(f"Parent router '{by_ieee[pinfo[0]].name}' is also offline.")
            if d.battery is not None and d.battery <= low_battery_threshold:
                hints.append(f"Last reported battery was critically low ({d.battery:.0f}%).")
            if d.last_seen_age_seconds and d.last_seen_age_seconds > stale_hours * 3600:
                days = d.last_seen_age_seconds / 86400
                hints.append(f"Unresponsive for {days:.1f} days — check power/battery or re-pair.")
            if not hints:
                hints.append("Device is currently unreachable by the Zigbee coordinator.")
        else:
            if d.device_type != "Coordinator":
                if d.lqi is not None and 0 < d.lqi < weak_lqi_threshold:
                    hints.append(f"Weak signal (LQI {d.lqi}). Consider adding a Zigbee router nearby.")
                if d.route_min_lqi is not None and 0 < d.route_min_lqi < weak_lqi_threshold:
                    hints.append(f"Bottleneck hop on route to coordinator (min LQI {d.route_min_lqi}).")
                if d.hop_count and d.hop_count >= 4:
                    hints.append(f"Long mesh path ({d.hop_count} hops) may add latency or packet drops.")
                if d.battery is not None and d.battery <= low_battery_threshold:
                    hints.append(f"Low battery ({d.battery:.0f}%) — replace soon to prevent drop-offs.")
                if d.is_spof:
                    hints.append(
                        f"Single Point of Failure: {d.dependent_count} device(s) have no backup path if this router goes down."
                    )
        d.diagnostic_hints = hints

    # Step 5: Compute Health Summary
    links = list(link_map.values())
    online_devs = [d for d in devices if d.available and not d.is_missing]
    offline_devs = [d for d in devices if not d.available and not d.is_missing]
    missing_devs = [d for d in devices if d.is_missing]
    weak_links = [lk for lk in links if lk.is_weak and not lk.is_broken]
    spof_routers = [d for d in devices if d.is_spof]
    low_batt = [
        d for d in devices if d.battery is not None and d.battery <= low_battery_threshold and not d.is_missing
    ]
    lqi_vals = [d.lqi for d in online_devs if d.device_type != "Coordinator" and d.lqi is not None and d.lqi > 0]
    avg_lqi = round(sum(lqi_vals) / len(lqi_vals), 1) if lqi_vals else 0.0

    # Weighted 0..100 health score
    score = 100.0
    total_non_coord = max(1, len(devices) - 1)
    offline_ratio = (len(offline_devs) + len(missing_devs)) / total_non_coord
    score -= min(45.0, offline_ratio * 100.0 * 1.4)
    # Router outages weigh more
    offline_routers = sum(1 for d in offline_devs + missing_devs if d.device_type == "Router")
    score -= min(20.0, offline_routers * 6.0)
    # Weak links
    if links:
        score -= min(15.0, (len(weak_links) / len(links)) * 30.0)
    # SPOFs & low battery
    score -= min(10.0, len(spof_routers) * 2.5)
    score -= min(10.0, len(low_batt) * 2.0)
    channel_conflict = bool(
        network.channel is not None
        and network.thread_channel is not None
        and network.channel == network.thread_channel
    )
    if channel_conflict:
        score -= 4.0
    health_score = max(0, min(100, int(round(score))))

    health = HealthSummary(
        health_score=health_score,
        total_devices=len(devices),
        online_devices=len(online_devs),
        offline_devices=len(offline_devs),
        missing_devices=len(missing_devs),
        coordinators=sum(1 for d in devices if is_hub(d)),
        routers=sum(1 for d in devices if d.device_type == "Router"),
        end_devices=sum(1 for d in devices if d.device_type == "EndDevice"),
        zigbee_devices=sum(1 for d in devices if d.protocol == "zigbee"),
        thread_devices=sum(1 for d in devices if d.protocol == "thread"),
        matter_wifi_devices=sum(1 for d in devices if d.protocol == "matter_wifi"),
        channel_conflict=channel_conflict,
        total_links=len(links),
        weak_links=len(weak_links),
        spof_routers=len(spof_routers),
        low_battery_devices=len(low_batt),
        avg_lqi=avg_lqi,
        active_incidents=active_incidents,
        messages_per_minute=round(messages_per_minute, 1),
        offline_device_names=[d.name for d in offline_devs + missing_devs],
        low_battery_names=[f"{d.name} ({d.battery:.0f}%)" for d in low_batt],
        spof_router_names=[d.name for d in spof_routers],
    )

    return TopologySnapshot(network=network, health=health, devices=devices, links=links)


def simulate_outage(snapshot: TopologySnapshot, offline_ieees: list[str]) -> OutageSimulationResult:
    """Simulate taking one or more routers offline and see which devices orphan vs reroute."""
    excluded = set(offline_ieees)
    by_ieee = {d.ieee: d for d in snapshot.devices}
    coord = next((d for d in snapshot.devices if d.device_type == "Coordinator"), None)
    coord_ieee = coord.ieee if coord else ""

    adj: dict[str, dict[str, int]] = {d.ieee: {} for d in snapshot.devices}
    for lk in snapshot.links:
        adj.setdefault(lk.source, {})[lk.target] = lk.lqi or 60
        adj.setdefault(lk.target, {})[lk.source] = lk.lqi or 60

    def find_alt(start: str) -> list[str]:
        if start == coord_ieee or start in excluded or not coord_ieee:
            return []
        pq: list[tuple[float, str]] = [(0.0, start)]
        dist: dict[str, float] = {start: 0.0}
        prev_n: dict[str, str] = {}
        while pq:
            cost, u = heapq.heappop(pq)
            if cost > dist.get(u, math.inf):
                continue
            if u == coord_ieee:
                break
            if u != start and by_ieee[u].device_type == "EndDevice":
                continue
            for v, lqi in adj.get(u, {}).items():
                if v in excluded:
                    continue
                if v != coord_ieee and not by_ieee[v].available:
                    continue
                if v != coord_ieee and by_ieee[v].device_type == "EndDevice":
                    continue
                nc = cost + _lqi_cost(lqi)
                if nc < dist.get(v, math.inf):
                    dist[v] = nc
                    prev_n[v] = u
                    heapq.heappush(pq, (nc, v))
        if coord_ieee not in dist:
            return []
        p = [coord_ieee]
        c = coord_ieee
        while c != start:
            c = prev_n[c]
            p.append(c)
        p.reverse()
        return p

    orphaned: list[dict[str, Any]] = []
    rerouted: list[dict[str, Any]] = []
    unaffected = 0

    for d in snapshot.devices:
        if not d.available or d.ieee == coord_ieee or d.ieee in excluded:
            continue
        if not any(x in excluded for x in d.route_path):
            unaffected += 1
            continue
        alt = find_alt(d.ieee)
        if not alt:
            orphaned.append(
                {
                    "ieee": d.ieee,
                    "name": d.name,
                    "device_type": d.device_type,
                    "old_path": [by_ieee[x].name for x in d.route_path if x in by_ieee],
                }
            )
        else:
            rerouted.append(
                {
                    "ieee": d.ieee,
                    "name": d.name,
                    "device_type": d.device_type,
                    "old_hops": max(0, len(d.route_path) - 1),
                    "new_hops": max(0, len(alt) - 1),
                    "new_path": [by_ieee[x].name for x in alt if x in by_ieee],
                    "new_path_ieees": alt,
                }
            )

    return OutageSimulationResult(
        simulated_offline=list(excluded),
        orphaned_devices=orphaned,
        rerouted_devices=rerouted,
        unaffected_count=unaffected,
    )


def _path_min_lqi(path: list[str], adj: dict[str, dict[str, int]]) -> Optional[int]:
    if len(path) < 2:
        return 255
    vals = []
    for i in range(len(path) - 1):
        v = adj.get(path[i], {}).get(path[i + 1], 0)
        if v > 0:
            vals.append(v)
    return min(vals) if vals else None
