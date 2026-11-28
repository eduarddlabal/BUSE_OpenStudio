"""Announcer BUSE BS200 (hlásič) as a peripheral of the vehicle – like an exterior panel it sits on an IBIS
bus: the simulated on-board computer sends h… commands (busepanel/sim/announce.py) to the real announcer
(COM port / ESP) and to the virtual one, whose announcement the browser plays.

Vehicle YAML:  - {name: Hlásič, type: BS200, role: announcer, database: hlaseni/metro_c_2004, output: virtual}

What is announced when comes from the display system (`hlaseni:` section, PID standard), else from the
database (`pocitac:`), else announce.DEFAULT_SEQ. Change of the fare zone: `zmena_pasma.zpozdeni` seconds
after leaving the last stop of a zone (PID: 20 s); when the vehicle arrives earlier it is announced first.
The byte encoding of hW / the real BS200 is not verified (no hardware) – the computer uses hU (plain ASCII).
"""
from __future__ import annotations

import time

from ..sim import announce as A
from .base import Peripheral


class AnnouncerSlot(Peripheral):
    kind = "announcer"

    def __init__(self, name, role, aset, bus, params=None):
        emulator = A.VirtualAnnouncer(name, aset)
        super().__init__(name, role, bus, emulator, params)
        self.aset = aset
        self.zone_pending = None          # (engine.since, pos) of a fare-zone change still to announce
        self.zone_done = None

    # ---- what to announce -------------------------------------------------------
    def _system(self, vehicle) -> dict:
        eng = vehicle.engine
        return (getattr(eng, "settings", None) or {}).get("hlaseni") or {}

    def announce(self, vehicle, kind: str, virtual_only: bool = False) -> dict | None:
        """Event of the ride -> commands on the bus. Returns a description for the log / page."""
        if self.aset is None:
            return None
        eng = vehicle.engine
        sit, ctx = A.situation(eng, kind)
        if sit is None:
            return None
        tels, missing = [], []
        if sit in ("prijezd", "konecna") and self.zone_pending is not None:      # zone change has priority
            t, m = self._zone(vehicle)
            tels += t
            missing += m
        if sit == "odjezd":
            self._plan_zone(eng)
        t, m = A.commands_for(self.aset, self._system(vehicle), sit, ctx)
        tels += t
        missing += m
        return self._send(vehicle, tels, missing, A.describe(sit, ctx), virtual_only)

    def _plan_zone(self, eng):
        st, pos = eng.route.stops, eng.pos
        prev, nxt = st[pos - 1], st[pos]
        self.zone_pending = None
        if (prev.zone or nxt.zone) and prev.zone != nxt.zone:
            self.zone_pending = (eng.since, pos)

    def _zone(self, vehicle):
        self.zone_done, self.zone_pending = self.zone_pending, None
        eng = vehicle.engine
        return A.commands_for(self.aset, self._system(vehicle), "zmena_pasma", {"stop": eng.route.stops[eng.pos]})

    def update(self, vehicle, now, virtual_only):
        """Fare-zone change N seconds after the departure (PID: 20 s)."""
        if self.zone_pending is None:
            return
        eng = vehicle.engine
        since, pos = self.zone_pending
        if eng.phase != "driving" or eng.pos != pos or eng.since != since:
            if eng.phase == "driving":
                self.zone_pending = None
            return
        cfg = A.sequences(self.aset, self._system(vehicle)).get("zmena_pasma") or {}
        delay = float(cfg.get("zpozdeni", 20)) if isinstance(cfg, dict) else 20.0
        if (now if now is not None else time.time()) - since >= delay:
            t, m = self._zone(vehicle)
            self._send(vehicle, t, m, A.describe("zmena_pasma", {}), virtual_only)

    def _send(self, vehicle, tels, missing, text, virtual_only):
        if tels and self.bus is not None:
            self.bus.send(*[t.encode("latin1") for t in tels], virtual_only=virtual_only)
        last = self.emulator.last
        info = {"text": text, "telegrams": [A.tel_text(t) for t in tels], "missing": missing}
        if tels:
            last.update(info)
        else:                                 # nothing to play – the page says so
            self.emulator.last = last = {**{k: v for k, v in last.items() if k not in ("files", "telegram")},
                                         "seq": last.get("seq", 0) + 1, "files": [], **info}
        vehicle.log(f"{self.name}: " + ("  ".join(info["telegrams"]) or "–") + f"  → {text}"
                    + (f" (chybí {', '.join(missing)})" if missing else ""))
        return last

    # ---- state -----------------------------------------------------------------------
    def frame(self, now=None):
        return None

    def status(self) -> dict:
        st = super().status()
        st["announce"] = self.emulator.last
        st["database"] = self.aset.name if self.aset else None
        if self.aset is None:
            st["error"] = st.get("error") or f"databáze hlásiče {self.params.get('database') or '(nezadána)'} nenalezena"
        return st
