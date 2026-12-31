from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from .models import FloorplanRecord, IncidentRecord


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class AtlasDatabase:
    """SQLite persistence for device history, incidents/outages, LQI trends, and floorplans."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.floorplans_dir = self.data_dir / "floorplans"
        self.floorplans_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "zigbee_atlas.db"
        self._lock = threading.RLock()
        self._init_schema()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _init_schema(self) -> None:
        with self._lock, self._conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS known_devices (
                    ieee TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    manufacturer TEXT DEFAULT 'Unknown',
                    model TEXT DEFAULT 'Unknown',
                    device_type TEXT DEFAULT 'EndDevice',
                    power_source TEXT DEFAULT 'Unknown',
                    area_name TEXT,
                    first_seen TEXT NOT NULL,
                    last_seen_online TEXT,
                    last_available INTEGER DEFAULT 1,
                    present_in_last_scan INTEGER DEFAULT 1,
                    total_checks INTEGER DEFAULT 0,
                    online_checks INTEGER DEFAULT 0,
                    last_lqi INTEGER,
                    last_rssi INTEGER,
                    last_battery REAL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS incidents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ieee TEXT NOT NULL,
                    device_name TEXT NOT NULL,
                    device_type TEXT DEFAULT 'EndDevice',
                    kind TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    resolved_at TEXT,
                    details TEXT DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_incidents_open ON incidents(ieee, kind, resolved_at);
                CREATE INDEX IF NOT EXISTS idx_incidents_started ON incidents(started_at DESC);

                CREATE TABLE IF NOT EXISTS lqi_samples (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ieee TEXT NOT NULL,
                    ts INTEGER NOT NULL,
                    lqi INTEGER,
                    rssi INTEGER,
                    available INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_lqi_ieee_ts ON lqi_samples(ieee, ts DESC);

                CREATE TABLE IF NOT EXISTS floorplans (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    width INTEGER DEFAULT 1200,
                    height INTEGER DEFAULT 800,
                    floor_order INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS floorplan_placements (
                    floorplan_id TEXT NOT NULL,
                    ieee TEXT NOT NULL,
                    x REAL NOT NULL,
                    y REAL NOT NULL,
                    PRIMARY KEY (floorplan_id, ieee),
                    FOREIGN KEY (floorplan_id) REFERENCES floorplans(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )

    # ---------- Settings ----------
    def get_setting(self, key: str, default: Any = None) -> Any:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
            if not row:
                return default
            try:
                return json.loads(row["value"])
            except Exception:
                return row["value"]

    def set_setting(self, key: str, value: Any) -> None:
        with self._lock, self._conn() as conn:
            conn.execute(
                "INSERT INTO app_settings(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps(value)),
            )

    # ---------- Device Tracking & Incident Recording ----------
    def record_scan(
        self,
        devices: list[dict[str, Any]],
        weak_lqi_threshold: int = 80,
        low_battery_threshold: int = 20,
    ) -> list[dict[str, Any]]:
        """Update known devices, record LQI samples, open/resolve incidents, and return missing devices."""
        now_iso = utc_now_iso()
        now_ts = int(time.time())
        seen_ieees: set[str] = set()

        with self._lock, self._conn() as conn:
            for d in devices:
                ieee = d["ieee"]
                seen_ieees.add(ieee)
                avail = 1 if d.get("available", True) else 0
                name = d.get("name") or ieee
                dtype = d.get("device_type", "EndDevice")
                lqi = d.get("lqi")
                rssi = d.get("rssi")
                battery = d.get("battery")

                existing = conn.execute("SELECT * FROM known_devices WHERE ieee = ?", (ieee,)).fetchone()
                if existing:
                    total_checks = int(existing["total_checks"]) + 1
                    online_checks = int(existing["online_checks"]) + avail
                    last_seen_online = now_iso if avail else existing["last_seen_online"]
                    conn.execute(
                        """
                        UPDATE known_devices SET
                            name = ?, manufacturer = ?, model = ?, device_type = ?,
                            power_source = ?, area_name = ?, last_seen_online = ?,
                            last_available = ?, present_in_last_scan = 1,
                            total_checks = ?, online_checks = ?,
                            last_lqi = ?, last_rssi = ?, last_battery = ?, updated_at = ?
                        WHERE ieee = ?
                        """,
                        (
                            name,
                            d.get("manufacturer", "Unknown"),
                            d.get("model", "Unknown"),
                            dtype,
                            d.get("power_source", "Unknown"),
                            d.get("area_name"),
                            last_seen_online,
                            avail,
                            total_checks,
                            online_checks,
                            lqi,
                            rssi,
                            battery,
                            now_iso,
                            ieee,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO known_devices(
                            ieee, name, manufacturer, model, device_type, power_source,
                            area_name, first_seen, last_seen_online, last_available,
                            present_in_last_scan, total_checks, online_checks,
                            last_lqi, last_rssi, last_battery, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)
                        """,
                        (
                            ieee,
                            name,
                            d.get("manufacturer", "Unknown"),
                            d.get("model", "Unknown"),
                            dtype,
                            d.get("power_source", "Unknown"),
                            d.get("area_name"),
                            now_iso,
                            now_iso if avail else d.get("last_seen"),
                            avail,
                            avail,
                            lqi,
                            rssi,
                            battery,
                            now_iso,
                        ),
                    )

                # Sample LQI at most once every 60s per device to keep DB lean
                last_sample = conn.execute(
                    "SELECT ts FROM lqi_samples WHERE ieee = ? ORDER BY ts DESC LIMIT 1",
                    (ieee,),
                ).fetchone()
                if not last_sample or (now_ts - int(last_sample["ts"])) >= 60:
                    conn.execute(
                        "INSERT INTO lqi_samples(ieee, ts, lqi, rssi, available) VALUES (?, ?, ?, ?, ?)",
                        (ieee, now_ts, lqi, rssi, avail),
                    )

                # Resolve "missing" incident if device reappeared
                self._resolve_incident(conn, ieee, "missing", now_iso)

                # Offline incident tracking
                offline_kind = "router_down" if dtype == "Router" else "offline"
                if not avail:
                    sev = "critical" if dtype in ("Coordinator", "Router") else "warning"
                    last_s = d.get("last_seen") or "unknown"
                    self._ensure_incident(
                        conn,
                        ieee,
                        name,
                        dtype,
                        offline_kind,
                        sev,
                        now_iso,
                        f"{dtype} unavailable (last seen: {last_s})",
                    )
                else:
                    self._resolve_incident(conn, ieee, "offline", now_iso)
                    self._resolve_incident(conn, ieee, "router_down", now_iso)

                # Low battery tracking
                if battery is not None and battery <= low_battery_threshold:
                    sev = "critical" if battery <= 10 else "warning"
                    self._ensure_incident(
                        conn,
                        ieee,
                        name,
                        dtype,
                        "low_battery",
                        sev,
                        now_iso,
                        f"Battery level at {battery:.0f}%",
                    )
                elif battery is not None and battery > low_battery_threshold + 5:
                    self._resolve_incident(conn, ieee, "low_battery", now_iso)

                # Weak signal tracking (skip coordinator)
                if avail and dtype != "Coordinator" and lqi is not None and 0 < lqi < weak_lqi_threshold:
                    self._ensure_incident(
                        conn,
                        ieee,
                        name,
                        dtype,
                        "weak_signal",
                        "warning",
                        now_iso,
                        f"Weak link quality (LQI {lqi} < {weak_lqi_threshold})",
                    )
                elif avail and lqi is not None and lqi >= weak_lqi_threshold + 10:
                    self._resolve_incident(conn, ieee, "weak_signal", now_iso)

            # Detect previously known devices that vanished completely from network scan
            missing_rows: list[dict[str, Any]] = []
            if seen_ieees:
                all_known = conn.execute("SELECT * FROM known_devices").fetchall()
                for row in all_known:
                    if row["ieee"] not in seen_ieees:
                        conn.execute(
                            "UPDATE known_devices SET present_in_last_scan = 0, last_available = 0, "
                            "total_checks = total_checks + 1, updated_at = ? WHERE ieee = ?",
                            (now_iso, row["ieee"]),
                        )
                        self._ensure_incident(
                            conn,
                            row["ieee"],
                            row["name"],
                            row["device_type"],
                            "missing",
                            "critical",
                            now_iso,
                            f"Device disappeared from Zigbee network (last seen online: {row['last_seen_online'] or 'unknown'})",
                        )
                        missing_rows.append(dict(row))

            # Prune LQI samples older than 7 days
            cutoff = now_ts - 7 * 86400
            conn.execute("DELETE FROM lqi_samples WHERE ts < ?", (cutoff,))

        return missing_rows

    def _ensure_incident(
        self,
        conn: sqlite3.Connection,
        ieee: str,
        device_name: str,
        device_type: str,
        kind: str,
        severity: str,
        started_at: str,
        details: str,
    ) -> None:
        open_row = conn.execute(
            "SELECT id FROM incidents WHERE ieee = ? AND kind = ? AND resolved_at IS NULL",
            (ieee, kind),
        ).fetchone()
        if open_row:
            conn.execute(
                "UPDATE incidents SET device_name = ?, severity = ?, details = ? WHERE id = ?",
                (device_name, severity, details, open_row["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO incidents(ieee, device_name, device_type, kind, severity, started_at, details) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (ieee, device_name, device_type, kind, severity, started_at, details),
            )

    def _resolve_incident(self, conn: sqlite3.Connection, ieee: str, kind: str, resolved_at: str) -> None:
        conn.execute(
            "UPDATE incidents SET resolved_at = ? WHERE ieee = ? AND kind = ? AND resolved_at IS NULL",
            (resolved_at, ieee, kind),
        )

    def forget_missing_device(self, ieee: str) -> bool:
        with self._lock, self._conn() as conn:
            cur = conn.execute("DELETE FROM known_devices WHERE ieee = ? AND present_in_last_scan = 0", (ieee,))
            conn.execute(
                "UPDATE incidents SET resolved_at = ? WHERE ieee = ? AND resolved_at IS NULL",
                (utc_now_iso(), ieee),
            )
            return cur.rowcount > 0

    def delete_known_device(self, ieee: str) -> None:
        """Remove a device intentionally deleted by the user so it is not flagged as missing."""
        with self._lock, self._conn() as conn:
            conn.execute("DELETE FROM known_devices WHERE ieee = ?", (ieee,))
            conn.execute(
                "UPDATE incidents SET resolved_at = ? WHERE ieee = ? AND resolved_at IS NULL",
                (utc_now_iso(), ieee),
            )

    def get_device_stats(self) -> dict[str, dict[str, Any]]:
        seven_days_ago = datetime.fromtimestamp(time.time() - 7 * 86400, tz=timezone.utc).isoformat()
        with self._lock, self._conn() as conn:
            rows = conn.execute("SELECT ieee, total_checks, online_checks FROM known_devices").fetchall()
            outage_rows = conn.execute(
                "SELECT ieee, COUNT(*) as cnt FROM incidents "
                "WHERE kind IN ('offline', 'router_down', 'missing') AND started_at >= ? GROUP BY ieee",
                (seven_days_ago,),
            ).fetchall()
            outages = {r["ieee"]: int(r["cnt"]) for r in outage_rows}
            stats: dict[str, dict[str, Any]] = {}
            for r in rows:
                total = max(int(r["total_checks"]), 1)
                uptime = round((int(r["online_checks"]) / total) * 100.0, 1)
                stats[r["ieee"]] = {
                    "uptime_pct": uptime,
                    "outage_count_7d": outages.get(r["ieee"], 0),
                }
            return stats

    def get_lqi_history(self, ieee: str, hours: int = 24) -> list[dict[str, Any]]:
        cutoff = int(time.time()) - hours * 3600
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                "SELECT ts, lqi, rssi, available FROM lqi_samples WHERE ieee = ? AND ts >= ? ORDER BY ts ASC",
                (ieee, cutoff),
            ).fetchall()
            return [
                {
                    "timestamp": datetime.fromtimestamp(r["ts"], tz=timezone.utc).isoformat(),
                    "lqi": r["lqi"],
                    "rssi": r["rssi"],
                    "available": bool(r["available"]),
                }
                for r in rows
            ]

    def get_incidents(self, active_only: bool = False, limit: int = 200) -> list[IncidentRecord]:
        now = datetime.now(timezone.utc)
        with self._lock, self._conn() as conn:
            if active_only:
                rows = conn.execute(
                    "SELECT * FROM incidents WHERE resolved_at IS NULL ORDER BY started_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM incidents ORDER BY (resolved_at IS NOT NULL), started_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()

            result: list[IncidentRecord] = []
            for r in rows:
                dur: Optional[float] = None
                try:
                    t0 = datetime.fromisoformat(r["started_at"].replace("Z", "+00:00"))
                    t1 = (
                        datetime.fromisoformat(r["resolved_at"].replace("Z", "+00:00"))
                        if r["resolved_at"]
                        else now
                    )
                    dur = max(0.0, (t1 - t0).total_seconds())
                except Exception:
                    pass
                result.append(
                    IncidentRecord(
                        id=r["id"],
                        ieee=r["ieee"],
                        device_name=r["device_name"],
                        device_type=r["device_type"],
                        kind=r["kind"],
                        severity=r["severity"],
                        started_at=r["started_at"],
                        resolved_at=r["resolved_at"],
                        duration_seconds=dur,
                        details=r["details"] or "",
                    )
                )
            return result

    def count_active_incidents(self) -> int:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT COUNT(*) AS c FROM incidents WHERE resolved_at IS NULL").fetchone()
            return int(row["c"]) if row else 0

    # ---------- Floorplans ----------
    def list_floorplans(self) -> list[FloorplanRecord]:
        with self._lock, self._conn() as conn:
            fps = conn.execute(
                "SELECT * FROM floorplans ORDER BY floor_order ASC, created_at ASC"
            ).fetchall()
            placements_rows = conn.execute("SELECT * FROM floorplan_placements").fetchall()
            pmap: dict[str, dict[str, dict[str, float]]] = {}
            for p in placements_rows:
                pmap.setdefault(p["floorplan_id"], {})[p["ieee"]] = {
                    "x": float(p["x"]),
                    "y": float(p["y"]),
                }
            return [
                FloorplanRecord(
                    id=f["id"],
                    name=f["name"],
                    filename=f["filename"],
                    image_url=f"/api/floorplans/{f['id']}/image",
                    width=int(f["width"]),
                    height=int(f["height"]),
                    floor_order=int(f["floor_order"]),
                    created_at=f["created_at"],
                    placements=pmap.get(f["id"], {}),
                )
                for f in fps
            ]

    def get_floorplan(self, floorplan_id: str) -> Optional[FloorplanRecord]:
        for fp in self.list_floorplans():
            if fp.id == floorplan_id:
                return fp
        return None

    def create_floorplan(
        self,
        floorplan_id: str,
        name: str,
        filename: str,
        width: int,
        height: int,
        floor_order: Optional[int] = None,
    ) -> FloorplanRecord:
        now = utc_now_iso()
        with self._lock, self._conn() as conn:
            if floor_order is None:
                row = conn.execute("SELECT COALESCE(MAX(floor_order), -1) + 1 AS nxt FROM floorplans").fetchone()
                order = int(row["nxt"]) if row else 0
            else:
                order = int(floor_order)
            conn.execute(
                "INSERT INTO floorplans(id, name, filename, width, height, floor_order, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (floorplan_id, name, filename, width, height, order, now),
            )
        return FloorplanRecord(
            id=floorplan_id,
            name=name,
            filename=filename,
            image_url=f"/api/floorplans/{floorplan_id}/image",
            width=width,
            height=height,
            floor_order=order,
            created_at=now,
            placements={},
        )

    def update_floorplan(
        self,
        floorplan_id: str,
        name: Optional[str] = None,
        floor_order: Optional[int] = None,
    ) -> bool:
        updates: list[str] = []
        params: list[Any] = []
        if name is not None:
            updates.append("name = ?")
            params.append(name)
        if floor_order is not None:
            updates.append("floor_order = ?")
            params.append(int(floor_order))
        if not updates:
            return False
        params.append(floorplan_id)
        with self._lock, self._conn() as conn:
            cur = conn.execute(
                f"UPDATE floorplans SET {', '.join(updates)} WHERE id = ?",
                tuple(params),
            )
            return cur.rowcount > 0

    def rename_floorplan(self, floorplan_id: str, name: str) -> bool:
        return self.update_floorplan(floorplan_id, name=name)

    def reorder_floorplans(self, ordered_ids: list[str]) -> None:
        """Persist explicit floor_order (0 = lowest level, N-1 = highest level)."""
        with self._lock, self._conn() as conn:
            for idx, fp_id in enumerate(ordered_ids):
                conn.execute(
                    "UPDATE floorplans SET floor_order = ? WHERE id = ?",
                    (idx, fp_id),
                )

    def update_floorplan_image(
        self,
        floorplan_id: str,
        filename: str,
        width: int,
        height: int,
        name: Optional[str] = None,
    ) -> Optional[str]:
        """Replace a floorplan's stored image while preserving all device placements. Returns old filename."""
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT filename FROM floorplans WHERE id = ?", (floorplan_id,)).fetchone()
            if not row:
                return None
            old_filename = row["filename"]
            if name is not None:
                conn.execute(
                    "UPDATE floorplans SET filename = ?, width = ?, height = ?, name = ? WHERE id = ?",
                    (filename, width, height, name, floorplan_id),
                )
            else:
                conn.execute(
                    "UPDATE floorplans SET filename = ?, width = ?, height = ? WHERE id = ?",
                    (filename, width, height, floorplan_id),
                )
            return old_filename

    def delete_floorplan(self, floorplan_id: str) -> Optional[str]:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT filename FROM floorplans WHERE id = ?", (floorplan_id,)).fetchone()
            if not row:
                return None
            filename = row["filename"]
            conn.execute("DELETE FROM floorplans WHERE id = ?", (floorplan_id,))
            return filename

    def upsert_placement(
        self,
        floorplan_id: str,
        ieee: str,
        x: float,
        y: float,
        exclusive: bool = True,
    ) -> None:
        x_c = max(0.0, min(1.0, float(x)))
        y_c = max(0.0, min(1.0, float(y)))
        with self._lock, self._conn() as conn:
            if exclusive:
                conn.execute(
                    "DELETE FROM floorplan_placements WHERE ieee = ? AND floorplan_id != ?",
                    (ieee, floorplan_id),
                )
            conn.execute(
                "INSERT INTO floorplan_placements(floorplan_id, ieee, x, y) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(floorplan_id, ieee) DO UPDATE SET x = excluded.x, y = excluded.y",
                (floorplan_id, ieee, x_c, y_c),
            )

    def delete_placement(self, floorplan_id: str, ieee: str) -> None:
        with self._lock, self._conn() as conn:
            conn.execute(
                "DELETE FROM floorplan_placements WHERE floorplan_id = ? AND ieee = ?",
                (floorplan_id, ieee),
            )

    def export_placements(self) -> dict[str, Any]:
        return {"floorplans": [fp.model_dump() for fp in self.list_floorplans()]}
