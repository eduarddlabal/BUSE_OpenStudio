"""Peripherals of a simulated vehicle – reusable, any number, each with its own parameters.

Vehicle YAML (vozidla/*.yaml):

  panels:
    - {name: Vnitřní, type: BS120, role: interior, output: serial, port: "", address: 10}
    - {name: Čelní, type: BS210, variant: v1, role: front, output: serial, port: ""}
    - {name: Boční, type: BS210, variant: v2, stop_field: bottom, role: side, output: virtual}
    - {name: Zadní, type: BS210, variant: v4, role: rear, output: esp, device: zadni,
       database: databaze/vnejsi/zadni.hex, control: code}
    - {name: LCD, type: LCD, role: interior, http_port: 8091}
    - {name: Hlásič, type: BS200, role: announcer, database: hlaseni/metro_c_2004, output: virtual}

scroll_ms (interior panels): running-text speed in ms per column, overrides the profile (calibration).
output: serial (physical panel on a COM port, IBIS address) | esp (on the network) | virtual (preview).
Peripherals on the same COM port or ESP device share one IBIS line (an internal bus). Optional
`buses: {name: {output…}}` + `bus: name` name such a line explicitly (not shown in the UI).
Types: see TYPES; new types register there.
"""
from __future__ import annotations

import dataclasses
import os

from .announcer import AnnouncerSlot
from .base import Bus, Peripheral
from .exterior import VARIANTS, ExteriorSlot, ROLE_VARIANT, variant_database
from .interior import PanelSlot
from .lcd import LcdSlot

TYPES = {
    "BS120": {"title": "BS 120.0A – vnitřní jednořádkový 8×135 (LED, volný text)", "class": "interior"},
    "BS220": {"title": "BS 220 – vnitřní dvouřádkový 16×128 (odhad)", "class": "interior"},
    "BS210": {"title": "BS 210 – vnější DOT-LED (gBUSE0; 210.0C čelní, 210.0B boční, 210.0A zadní)", "class": "exterior"},
    "LCD": {"title": "LCD panel – webová stránka (doplněk)", "class": "lcd"},
    "BS200": {"title": "BS 200 – hlásič zastávek (hBUSE)", "class": "announcer"},
}


def _norm(t) -> str:
    return str(t or "").upper().replace(" ", "")


def model_variant(t) -> str | None:
    """Variant of an exact model mark: "BS 210.0C" / "BS210.C" -> "v1" (also BS 110 of the same size)."""
    t = _norm(t)
    for k, v in VARIANTS.items():
        m = _norm(v.get("model"))
        if m and t in (m, m.replace(".0", ".")):
            return k
    size = t.split(".", 1)[1] if t.startswith("BS110.") else ""     # BS 110.19-140-1 = rows-columns-?
    for k, v in VARIANTS.items():
        if size.startswith(f"{v['rows']}-{v['columns']:03d}"):
            return k
    return None


def peripheral_type(p: dict) -> str:
    t = _norm(p.get("type"))
    if t in TYPES:
        return t
    if t.startswith(("BS210", "BS110")):
        return "BS210"
    if t.startswith("BS200") or p.get("role") == "announcer":
        return "BS200"
    if p.get("output") == "lcd":
        return "LCD"
    prof = str(p.get("profile") or "BS120").upper().replace(" ", "")
    if prof.startswith(("BS210", "BS110")):
        return "BS210"
    return prof if prof in TYPES else "BS120"


def _output(cfg: dict, name: str, project):
    from ..sim.vehicle import make_output
    return make_output({**cfg, "name": name}, project)


def _bus_key(p: dict) -> str | None:
    out = p.get("output", "virtual")
    if out == "serial":
        return "serial:" + (p.get("port") or "auto")
    if out == "esp":
        return "esp:" + str(p.get("device") or p.get("name", ""))
    return None


def build_peripherals(cfg: dict, project, base_dir: str = ".", line_map: dict | None = None,
                      log=None) -> tuple[list[Peripheral], dict]:
    """-> (peripherals, buses by name)"""
    from ..outputs.virtual import VirtualPanel
    from ..panels.profile import profile as get_profile
    buses: dict[str, Bus] = {}
    for bname, bcfg in (cfg.get("buses") or {}).items():
        bcfg = dict(bcfg or {})
        out = None if bcfg.get("output", "virtual") == "virtual" else _output(bcfg, bname, project)
        if out is not None:
            out.fonts = project.fonts
        buses[bname] = Bus(bname, out)
    items = cfg.get("panels") or cfg.get("peripherals") or [{"name": "náhled", "role": "interior", "output": "virtual"}]
    result = []
    for p in items:
        p = dict(p)
        name = p.get("name") or p.get("role", "panel")
        role = p.get("role", "interior")
        ptype = peripheral_type(p)
        kind = TYPES[ptype]["class"]
        if kind == "lcd":
            out = _output(p, name, project)
            out.fonts = project.fonts
            result.append(LcdSlot(name, role, out, p))
            continue
        bus = buses.get(p.get("bus") or "")
        if bus is None:
            key = _bus_key(p)
            if key and key in buses:
                bus = buses[key]
            elif key:
                out = _output(p, name, project)
                out.fonts = project.fonts
                bus = buses[key] = Bus(key, out)
            else:
                bus = buses[f"náhled:{name}"] = Bus(f"náhled:{name}")
        if kind == "announcer":
            from ..sim.announce import load_set
            result.append(AnnouncerSlot(name, role if role != "interior" else "announcer",
                                        load_set(base_dir, str(p.get("database") or "")), bus, p))
            continue
        if kind == "exterior":
            db = _exterior_db(p, role, base_dir)
            result.append(ExteriorSlot(name, role, db, bus, p, line_map=line_map))
        else:
            prof = get_profile(p.get("profile") or ptype)
            if p.get("columns") and int(p["columns"]) != prof.geometry.columns:   # e.g. BS120 8×120 in buses
                from ..panels.profile import geometry_for
                prof = dataclasses.replace(prof, geometry=geometry_for(prof.name, int(p["columns"])))
            if p.get("scroll_ms"):           # running-text speed calibrated for this panel [ms per column]
                prof = dataclasses.replace(prof, geometry=dataclasses.replace(prof.geometry, scroll_ms=int(p["scroll_ms"])))
            emu = VirtualPanel(name if not bus.real else name + " (náhled)", project, prof)
            emu.fonts = project.fonts
            result.append(PanelSlot(name, role, prof, shadow=emu, bus=bus, params=p))
    return result, buses


def _exterior_db(p: dict, role: str, base_dir: str):
    path = p.get("database")
    if path:
        full = path if os.path.isabs(path) else os.path.join(base_dir, path)
        low = full.lower()
        if low.endswith((".yaml", ".yml")):
            from ..core.bundle import ProjectBundle
            from ..core.project import Project
            if ProjectBundle.is_bundle_yaml(full):
                b = ProjectBundle.load(full)
                pid = p.get("panel_id")
                pe = b.panel(str(pid)) if pid else None
                if pe is None or pe.format != "gbuse0" or pe.project is None:
                    pe = next((x for x in b.panels if x.role == role and x.format == "gbuse0" and x.project is not None), None)
                if pe is None:
                    pe = next((x for x in b.panels if x.format == "gbuse0" and x.project is not None), None)
                if pe is None or pe.project is None:
                    raise ValueError(f"projekt {path} neobsahuje žádný gBUSE0 panel pro roli {role}")
                return pe.project.to_gbuse0()[0]
            return Project.load(full).to_gbuse0()[0]
        if low.endswith(".bin"):
            from ..gbuse0.database import load_bin
            return load_bin(full)
        from ..gbuse0.database import load_hex
        return load_hex(full)
    variant = p.get("variant") or model_variant(p.get("type")) or ROLE_VARIANT.get(role, "v1")
    return variant_database(variant, p.get("stop_field"), p.get("columns"), p.get("rows"), p.get("stop_rows"))


def describe() -> dict:
    """Types and variants for the UI."""
    return {"types": {k: v["title"] for k, v in TYPES.items()},
            "variants": {k: v.get("title", k) for k, v in VARIANTS.items()}}


__all__ = ["Bus", "Peripheral", "PanelSlot", "ExteriorSlot", "LcdSlot", "AnnouncerSlot", "TYPES", "build_peripherals", "describe",
           "model_variant"]
