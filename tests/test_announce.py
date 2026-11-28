"""Hlásič BUSE BS200 / hBUSE: database, IBIS commands, PID composition, the announcer peripheral."""
from busepanel.sim import announce as A
from busepanel.sim.engine import SimEngine
from busepanel.sim.route import Route

DB = """title: Test
verze: TEST-1
tabulky:
  G: {"0001": g1.wav, "0002": g2.wav}
  H: {"0002": pristi.wav, "0003": linka.wav, "0004": smer.wav, "0006": znameni.wav, "0007": konecna.wav,
      "0008": final.wav, "0010": pasmo.wav, "0012": metroB.wav, "0013": metroC.wav, "0016": vlak.wav}
  Z: {A: a.wav, B: b.wav, Cé: c.wav, "0042": d.wav}
  C: {"7": sedm.wav}
  M: {vyluka: vyluka.wav}
prototypy: {"6": Mxxxx}
"""
PID = {"prijezd": ["gong:1", "zastavka", "prestup_metro", "prestup_vlak"],
       "odjezd": ["gong:2", "H:0002", "pristi", "na_znameni"],
       "konecna": ["gong:1", "zastavka", "H:0007", "H:0008"],
       "zmena_pasma": {"zpozdeni": 20, "prvky": ["gong:1", "H:0010"]},
       "nevidomy": {"vystup": "d", "prvky": ["gong:1", "H:0003", "linka", "H:0004", "cil"]},
       "prednastavena": {"prvky": ["gong:2", "M:zprava"]}}


def _set(tmp_path, text=DB):
    d = tmp_path / "hlaseni" / "test"
    d.mkdir(parents=True)
    (d / "hlaseni.yaml").write_text(text, encoding="utf-8")
    (d / "a.wav").write_bytes(b"RIFF")
    (tmp_path / "tajne.wav").write_bytes(b"x")
    return A.load_sets(str(tmp_path))["test"]


def _route():
    return Route.from_dict({"line": "7", "stops": [
        {"name": "A", "zone": "P"}, {"name": "B", "zone": "P", "request": True, "icons": ["metro-C", "metro-B", "vlak"]},
        {"name": "Cé", "zone": "0"}], "messages": {"vyluka": "Výluka"}})


def test_commands_as_in_hbuse_manual(tmp_path):
    s = _set(tmp_path)
    assert s.version == "TEST-1" and s.code("Z", "B") and s.code("Z", "42") == "0042"
    b = s.code("Z", "B")
    # hW: gong + "příští zastávka" B + hlášení 0006
    r = s.play("hW" + chr(A.C3 | A.C4 | A.C2) + b + "0006")
    assert r["files"] == ["g1.wav", "pristi.wav", "b.wav", "znameni.wav"] and r["output"] == "do vozu"
    assert s.play("hE" + b + "0000")["files"] == ["pristi.wav", "b.wav"]
    r = s.play("hG0007" + "0042")                        # linka 7 směr zastávka 0042, outside
    assert r["files"] == ["linka.wav", "sedm.wav", "smer.wav", "d.wav"] and r["output"] == "ven z vozu"
    r = s.play("hUd" + "40001" + "1" + b)               # free sequence: gong 1 + stop B, outside
    assert r["files"] == ["g1.wav", "b.wav"] and r["output"] == "ven z vozu"
    assert s.path("a.wav") and s.path("../../tajne.wav") is None and s.path("hlaseni.yaml") is None


def test_pid_composition(tmp_path):
    s = _set(tmp_path)
    e = SimEngine(_route(), clock=lambda: 0.0)
    e.event("start"); e.event("depart")
    sit, ctx = A.situation(e, "depart")
    tels, missing = A.commands_for(s, PID, sit, ctx)
    assert [s.play(t)["files"] for t in tels] == [["g2.wav", "pristi.wav", "b.wav", "znameni.wav"]] and not missing
    e.event("arrive")
    sit, ctx = A.situation(e, "arrive")
    tels, _ = A.commands_for(s, PID, sit, ctx)        # metro ascending (B, C), then train
    assert s.play(tels[0])["files"] == ["g1.wav", "b.wav", "metroB.wav", "metroC.wav", "vlak.wav"]
    e.event("depart"); e.event("arrive")
    sit, ctx = A.situation(e, "arrive")
    assert sit == "konecna"
    assert s.play(A.commands_for(s, PID, sit, ctx)[0][0])["files"] == ["g1.wav", "c.wav", "konecna.wav", "final.wav"]


def _vehicle(tmp_path, s):
    from busepanel.sim.vehicle import Vehicle
    from busepanel.sim.universal_db import build_universal
    eng = SimEngine(_route(), {"hlaseni": PID}, clock=lambda: 0.0)
    cfg = {"panels": [{"name": "Vnitřní", "type": "BS120", "output": "virtual"},
                      {"name": "Hlásič", "type": "BS200", "role": "announcer", "database": "hlaseni/test"}]}
    return Vehicle.from_config(cfg, eng, build_universal(None), base_dir=str(tmp_path)), eng


def test_announcer_peripheral_on_the_bus(tmp_path):
    s = _set(tmp_path)
    veh, eng = _vehicle(tmp_path, s)
    ann = next(p for p in veh.panels if p.kind == "announcer")
    assert ann.aset.name == "test" and ann.status()["announce"]["seq"] == 0
    eng.event("start"); eng.event("depart")
    ann.announce(veh, "depart")
    st = ann.status()["announce"]
    assert st["seq"] == 1 and st["files"][-1] == "znameni.wav" and st["telegrams"][0].startswith("hUb4")
    veh.tick(virtual_only=True)                          # BS120 emulator on its bus ignores nothing it needs
    # blind passenger: hU outside with line 7 and the destination
    eng.event("arrive")
    ann.announce(veh, "blind")
    st = ann.status()["announce"]
    assert st["output"] == "ven z vozu" and st["files"] == ["g1.wav", "linka.wav", "sedm.wav", "smer.wav", "c.wav"]
    eng.event("message", key="vyluka")
    ann.announce(veh, "message")
    assert ann.status()["announce"]["files"] == ["g2.wav", "vyluka.wav"]


def test_fare_zone_change_after_20_s_and_before_arrival(tmp_path):
    s = _set(tmp_path)
    veh, eng = _vehicle(tmp_path, s)
    ann = next(p for p in veh.panels if p.kind == "announcer")
    eng.event("start"); eng.event("depart"); eng.event("arrive"); eng.event("depart")   # B (P) -> Cé (0)
    eng.since = 100.0
    ann.announce(veh, "depart")
    seq = ann.status()["announce"]["seq"]
    ann.update(veh, 110.0, True)
    assert ann.status()["announce"]["seq"] == seq                       # not yet
    ann.update(veh, 120.5, True)
    assert ann.status()["announce"]["files"] == ["g1.wav", "pasmo.wav"]
    # arriving before the 20 s: the zone change goes first
    eng.event("prev"); eng.event("depart")
    eng.since = 200.0
    ann.announce(veh, "depart")
    eng.event("arrive")
    st = ann.announce(veh, "arrive")
    assert len(st["telegrams"]) == 2
    assert st["files"] == ["g1.wav", "pasmo.wav", "g1.wav", "c.wav", "konecna.wav", "final.wav"]
