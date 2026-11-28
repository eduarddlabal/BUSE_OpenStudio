"""Announcements (hlášení) modelled on the BUSE announcer BS200 and its editor hBUSE.

How the real system works (hBUSE manual, Hbuse.doc):
  * The announcer database consists of TABLES that map a 4-digit code to a sound or a sequence of sounds:
      Z zastávky, H standardní hlášení, G gongy, C čísla, K konečné (own letters allowed in BUSE Studio).
  * The on-board computer (BS100) sends IBIS commands; the announcer composes the announcement:
      hU x PNNNN PNNNN …      – free sequence; x = output (a řidič, b vůz, d ven …), P = prototype
                                (1 Z, 2 H, 3 C, 4 G, 5 K) – the terminal table K is used only by hU.
      hW C Z1-4 Z5-8          – into the vehicle; bits of C: C3 gong (item 3); first part C4 příští zastávka
                                (item 4) / C5 zastávka (item 5) / C6 hlášení (item 6) with Z1-4; second part
                                C0 / C1 / C2 (items 0 / 1 / 2) with Z5-8.
      hE Z1-4 Z5-8            – item 0 with Z1-4, then item 2 with Z5-8 when not 0000.
      hG 0 LLL ZZZZ           – blind-passenger announcement outside: item 7; hG60000001 = item 9 to the driver.
      hI Z                    – volume day (0) / night (1);  hV – version of the data (answer, ≤ 15 chars).
  * ITEMS (položky, for hW/hE/hG) and PROTOTYPES (for hU) are RELATIONS: "H0002+Zxxxx" – a concrete code
    (H0002) or a typed one (Zxxxx: the number comes from the command).

Standard H codes: 0001–0007 come from the hBUSE manual (zastávka, příští zastávka, linka číslo, směr,
pozor invalida, zastávka je na znamení, konečná zastávka); the rest is the BUSE Studio convention for the
PID standard (SK bus, příloha 2 – Akustické informace ve vozidle), see H_CODES.

A set is a folder hlaseni/<name>/ with the audio files and hlaseni.yaml (the "database" in YAML):

  title: …                         # name; verze: ≤ 15 ASCII chars (hV)
  tabulky:                         # letter -> {code or stop name: file or [files]}
    G: {"0001": gong1.wav, "0002": gong2.wav}
    H: {"0002": pristi_zastavka.wav, "0006": na_znameni.wav}
    Z: {Kobylisy: kobylisy.wav, "0012": hlavni_nadrazi.wav}
  polozky: {"4": "H0002+Zxxxx"}    # optional, standard hBUSE items otherwise
  prototypy: {"6": "Pxxxx"}        # optional, standard hBUSE prototypes otherwise
  hlasitosti: {vuz: [40, 30], ven: [40, 25], ridic: [30, 30]}   # day / night (0–56)
  pocitac: {…}                     # what the simulated on-board computer composes when the display
                                   # system has no `hlaseni` section (see DEFAULT_SEQ)

Names used as keys get automatic codes (9001, 9002 … per table) so every IBIS command carries 4 digits.
Audio files are the user's own (recordings are usually copyrighted) – they stay in the working folder.
"""
from __future__ import annotations

import os
import re

import yaml

DIR = "hlaseni"
AUDIO = (".wav", ".mp3", ".ogg", ".oga", ".m4a", ".opus", ".flac")

STD_ITEMS = {"0": "H0002+Zxxxx", "1": "Zxxxx", "2": "Hxxxx", "3": "G0001", "4": "H0002+Zxxxx", "5": "Zxxxx",
             "6": "Hxxxx", "7": "H0003+Cxxxx+H0004+Zxxxx", "8": "H0003+Cxxxx+H0004+Zxxxx", "9": "H0005"}
STD_PROTOTYPES = {"1": "Zxxxx", "2": "Hxxxx", "3": "Cxxxx", "4": "Gxxxx", "5": "Kxxxx"}
OUTPUTS = {"a": "k řidiči", "b": "do vozu", "c": "do vozu + k řidiči", "d": "ven z vozu", "e": "ven z vozu + k řidiči",
           "f": "do vozu + ven z vozu", "g": "do vozu + ven z vozu + k řidiči", "h": "vnější přední",
           "i": "vnější přední + k řidiči", "j": "vnější přední + do vozu", "o": "do vozu + ven z vozu + k řidiči"}
H_CODES = {   # standard announcements (0001–0007 hBUSE manual, others BUSE Studio / PID standard)
    "0001": "zastávka", "0002": "příští zastávka", "0003": "linka (číslo)", "0004": "směr",
    "0005": "pozor, invalida / nástup nevidomého", "0006": "zastávka je na znamení", "0007": "konečná zastávka, prosíme vystupte",
    "0008": "final stop, please leave the vehicle", "0010": "prosím pozor, změna tarifního pásma",
    "0011": "přestup na metro A", "0012": "přestup na metro B", "0013": "přestup na metro C", "0014": "přestup na metro D",
    "0016": "přestup na linky S a další vlakové spoje", "0017": "přestup na přívoz",
    "0018": "v této zastávce dochází ke změně tarifního systému", "0020": "vozidlo není určeno pro přepravu cestujících",
    "0021": "nástup nebo výstup nevidomého",
}
# hW bits of C
C0, C1, C2, C3, C4, C5, C6 = (1 << i for i in range(7))
# what the on-board computer composes when the display system has no `hlaseni` section
DEFAULT_SEQ = {"prijezd": ["zastavka"], "odjezd": ["H:0002", "pristi", "na_znameni"],
               "konecna": ["zastavka", "H:0007"], "nevidomy": {"vystup": "d", "prvky": ["H:0003", "linka", "H:0004", "cil"]},
               "zmena_pasma": {"zpozdeni": 20, "prvky": ["H:0010"]}, "prednastavena": {"prvky": ["M:zprava"]}}


def _norm(s) -> str:
    return " ".join(str(s or "").split()).casefold()


def _code(v) -> str:
    s = str(v).strip()
    return s.zfill(4) if s.isdigit() and len(s) <= 4 else s


class AnnouncementSet:
    """An announcer database (BS200): tables, items, prototypes, volumes, version."""

    def __init__(self, name: str, folder: str, data: dict):
        self.name, self.folder, self.data = name, folder, data
        self.title = str(data.get("title") or name)
        self.source = str(data.get("source") or "")
        self.version = str(data.get("verze") or "")[:15]
        self.tables: dict[str, dict[str, list[str]]] = {}     # letter -> code -> files
        self.alias: dict[str, dict[str, str]] = {}            # letter -> normalised name -> code
        self.names: dict[str, dict[str, str]] = {}            # letter -> code -> name (for display)
        for letter, rows in (data.get("tabulky") or {}).items():
            L = str(letter).upper()[:1]
            t, al, nm = self.tables.setdefault(L, {}), self.alias.setdefault(L, {}), self.names.setdefault(L, {})
            auto = 9001
            for key, files in (rows or {}).items():
                key = str(key).strip()
                if key.isdigit() and len(key) <= 4:
                    code = key.zfill(4)
                else:
                    while f"{auto:04d}" in t:
                        auto += 1
                    code = f"{auto:04d}"
                    auto += 1
                    al[_norm(key)] = code
                    nm[code] = key
                t[code] = [files] if isinstance(files, str) else [str(f) for f in files or []]
        self.items = {**STD_ITEMS, **{str(k): str(v) for k, v in (data.get("polozky") or {}).items()}}
        self.prototypes = {**STD_PROTOTYPES, **{str(k): str(v) for k, v in (data.get("prototypy") or {}).items()}}
        self.volumes = data.get("hlasitosti") or {"vuz": [40, 30], "ven": [40, 25], "ridic": [30, 30]}
        self.pc = data.get("pocitac") or {}

    @staticmethod
    def load(folder: str, name: str | None = None) -> "AnnouncementSet":
        with open(os.path.join(folder, "hlaseni.yaml"), encoding="utf-8") as f:
            data = yaml.safe_load(f) or {}
        return AnnouncementSet(name or os.path.basename(folder), folder, data)

    def info(self) -> dict:
        return {"name": self.name, "title": self.title, "source": self.source, "version": self.version,
                "clips": sum(len(t) for t in self.tables.values())}

    # ---- lookup --------------------------------------------------------------------
    def code(self, letter: str, key) -> str | None:
        """4-digit code of a key (code or name) in a table; None = not there."""
        L = letter.upper()
        k = str(key).strip()
        if k.isdigit() and len(k) <= 4:
            return k.zfill(4) if k.zfill(4) in self.tables.get(L, {}) else None
        return self.alias.get(L, {}).get(_norm(k))

    def has(self, letter: str, key) -> bool:
        return self.code(letter, key) is not None

    def proto_for(self, letter: str) -> str | None:
        """Prototype character whose relation is the typed relation of a table ("Zxxxx" -> "1")."""
        for p, rel in sorted(self.prototypes.items()):
            if rel.replace(" ", "").upper() == f"{letter.upper()}XXXX":
                return p
        return None

    def relation(self, rel: str, param=None) -> tuple[list[str], list[str]]:
        """'H0002+Zxxxx' with param -> (files, missing references)."""
        files, missing = [], []
        for part in str(rel).split("+"):
            part = part.strip()
            if not part:
                continue
            letter, code = part[0].upper(), part[1:]
            key = param if code.lower() == "xxxx" else code
            if key is None:
                continue
            c = self.code(letter, key)
            got = self.tables.get(letter, {}).get(c) if c else None
            if got:
                files += got
            else:
                missing.append(f"{letter}{_code(key)}")
        return files, missing

    def item(self, no, param=None):
        return self.relation(self.items.get(str(no), ""), param)

    # ---- the announcer: IBIS command -> sequence of sounds ------------------------
    def play(self, tel: str) -> dict:
        """Interpret one IBIS command (string) as the BS200 does -> {files, missing, output}."""
        files, missing, out = [], [], "do vozu"

        def add(r):
            files.extend(r[0])
            missing.extend(r[1])

        if tel.startswith("hU") and len(tel) >= 3:
            out = OUTPUTS.get(tel[2], tel[2])
            body = tel[3:]
            for i in range(0, len(body) - 4, 5):
                add(self.relation(self.prototypes.get(body[i], ""), body[i + 1:i + 5]))
        elif tel.startswith("hW") and len(tel) >= 11:
            c, z1, z2 = ord(tel[2]), tel[3:7], tel[7:11]
            if c & C3:
                add(self.item(3))
            for bit, no in ((C4, 4), (C5, 5), (C6, 6)):          # step 2: first part, Z1-Z4
                if c & bit:
                    add(self.item(no, z1))
                    break
            for bit, no in ((C0, 0), (C1, 1), (C2, 2)):          # step 3: second part, Z5-Z8
                if c & bit:
                    add(self.item(no, z2))
                    break
        elif tel.startswith("hE") and len(tel) >= 10:
            add(self.item(0, tel[2:6]))
            if tel[6:10] != "0000":
                add(self.item(2, tel[6:10]))
        elif tel.startswith("hG") and len(tel) >= 10:
            if tel[2:10] == "60000001":
                out = "k řidiči"
                add(self.item(9))
            else:
                out = "ven z vozu"
                no = 8 if tel[2] == "9" else 7
                for part in self.items.get(str(no), "").split("+"):
                    part = part.strip()
                    if part:
                        add(self.relation(part, tel[3:6] if part[0].upper() == "C" else tel[6:10]))
        return {"files": files, "missing": missing, "output": out}

    def path(self, file: str) -> str | None:
        """Absolute path of an audio file of this set (None = outside the set folder / missing)."""
        full = os.path.abspath(os.path.join(self.folder, file))
        base = os.path.abspath(self.folder)
        if os.path.commonpath([base, full]) != base or not full.lower().endswith(AUDIO) or not os.path.isfile(full):
            return None
        return full


def load_sets(workdir: str) -> dict[str, AnnouncementSet]:
    base = os.path.join(workdir, DIR)
    out = {}
    if os.path.isdir(base):
        for name in sorted(os.listdir(base)):
            folder = os.path.join(base, name)
            if os.path.isfile(os.path.join(folder, "hlaseni.yaml")):
                try:
                    out[name] = AnnouncementSet.load(folder, name)
                except (OSError, yaml.YAMLError):
                    continue
    return out


def load_set(workdir: str, ref: str) -> AnnouncementSet | None:
    """`hlaseni/<name>`, `<name>` or a folder path relative to the working folder."""
    if not ref:
        return None
    folder = os.path.join(workdir, ref) if os.path.isdir(os.path.join(workdir, ref)) else os.path.join(workdir, DIR, ref)
    if not os.path.isfile(os.path.join(folder, "hlaseni.yaml")):
        return None
    return AnnouncementSet.load(folder, os.path.basename(os.path.normpath(folder)))


# ---- the on-board computer: situation -> hU command ------------------------------------
def _stop_key(aset: AnnouncementSet, letter: str, stop) -> str | None:
    """Code of a stop in a table: its numeric code (stop `code:`) when known, else by its name."""
    code = str(getattr(stop, "code", "") or "")
    if re.fullmatch(r"\d{1,4}", code) and aset.has(letter, code):
        return code.zfill(4)
    return aset.code(letter, stop.name)


def _metro(stop) -> list[str]:
    out = []
    for i in getattr(stop, "icons", []) or []:
        base, _, sub = str(i).partition("-")
        if base.lower() == "metro" and sub.upper() in "ABCD" and sub and sub.upper() not in out:
            out.append(sub.upper())
    return sorted(out)


def _train(stop) -> bool:
    return any(str(i).split("-")[0].lower() == "vlak" or re.fullmatch(r"S\d*", str(i)) for i in getattr(stop, "icons", []) or [])


def compose(aset: AnnouncementSet, elements: list, ctx: dict) -> tuple[list[tuple[str, str]], list[str]]:
    """Elements of an announcement -> hU groups [(prototype, code)] + what could not be resolved.
    ctx: stop (current), next, dest (last stop), line, message (key), request (next stop on request)."""
    groups, missing = [], []

    def add(letter, key, label=None):
        if key is None:
            missing.append(label or letter)
            return
        p = aset.proto_for(letter)
        c = aset.code(letter, key) if not (str(key).isdigit() and len(str(key)) == 4) else (str(key) if aset.has(letter, key) else None)
        if p is None or c is None:
            missing.append(label or f"{letter}{key}")
            return
        groups.append((p, c))

    for el in elements or []:
        el = str(el).strip()
        name, _, arg = el.partition(":")
        low = name.lower()
        if low == "gong":
            add("G", (arg or "1").zfill(4), f"gong {arg or 1}")
        elif low in ("zastavka", "pristi", "cil"):
            st = {"zastavka": ctx.get("stop"), "pristi": ctx.get("next"), "cil": ctx.get("dest")}[low]
            if st is not None:
                add("Z", _stop_key(aset, "Z", st), f"Z {st.name}")
        elif low == "linka":
            add("C", ctx.get("line") and (aset.code("C", ctx["line"]) or None), f"C linka {ctx.get('line')}")
        elif low == "konecna":
            st = ctx.get("stop")
            if st is not None:
                add("K", _stop_key(aset, "K", st), f"K {st.name}")
        elif low == "prestup_metro" and ctx.get("stop") is not None:
            for m in _metro(ctx["stop"]):
                add("H", f"{10 + 'ABCD'.index(m) + 1:04d}", f"přestup na metro {m}")
        elif low == "prestup_vlak" and ctx.get("stop") is not None and _train(ctx["stop"]):
            add("H", "0016", "přestup na vlak")
        elif low == "prestup_privoz" and ctx.get("stop") is not None:
            if any(str(i).lower().startswith("privoz") for i in ctx["stop"].icons or []):
                add("H", "0017", "přestup na přívoz")
        elif low == "na_znameni":
            if ctx.get("request"):
                add("H", "0006", "zastávka na znamení")
        elif low == "doplnkove":
            extra = str(getattr(ctx.get("stop"), "announce", "") or "")
            for part in [p for p in extra.split("+") if p.strip()]:
                letter, code = part.strip()[0].upper(), part.strip()[1:]
                add(letter, code)
        elif len(name) == 1 and name.isalpha():                 # "H:0007", "P:pristi", "M:zprava"
            letter = name.upper()
            if arg in ("zastavka", "pristi", "cil"):
                st = {"zastavka": ctx.get("stop"), "pristi": ctx.get("next"), "cil": ctx.get("dest")}[arg]
                if st is not None:
                    add(letter, _stop_key(aset, letter, st), f"{letter} {st.name}")
            elif arg == "zprava":
                add(letter, ctx.get("message") and aset.code(letter, ctx["message"]), f"{letter} {ctx.get('message')}")
            elif arg == "linka":
                add(letter, ctx.get("line") and aset.code(letter, ctx["line"]), f"{letter} linka")
            else:
                add(letter, arg.zfill(4) if arg.isdigit() else aset.code(letter, arg), f"{letter}{arg}")
    return groups, missing


def hu(groups: list[tuple[str, str]], out: str = "b") -> str:
    return "hU" + out + "".join(p + c for p, c in groups)


def sequences(aset: AnnouncementSet, system: dict | None) -> dict:
    """Announcement composition: the display system's `hlaseni`, else the set's `pocitac`, else DEFAULT_SEQ."""
    seq = dict(DEFAULT_SEQ)
    seq.update(aset.pc or {})
    seq.update(system or {})
    return seq


def situation(engine, kind: str) -> tuple[str | None, dict]:
    """Event kind + engine state -> (situation name, ctx)."""
    st = engine.route.stops
    if not st:
        return None, {}
    pos, phase = engine.pos, engine.phase
    base = {"dest": st[-1], "line": engine.route.line, "message": getattr(engine, "message_key", None)}
    if kind == "message":
        return "prednastavena", {**base, "stop": st[pos]}
    if kind == "blind" and phase in ("at_stop", "idle"):
        return "nevidomy", {**base, "stop": st[pos]}
    if phase == "driving" and kind in ("depart", "next") and pos > 0:
        return "odjezd", {**base, "stop": st[pos - 1], "next": st[pos], "request": bool(st[pos].request)}
    if phase in ("at_stop", "ended") and kind in ("arrive", "next", "end"):
        final = pos == len(st) - 1
        return ("konecna" if final else "prijezd"), {**base, "stop": st[pos],
                                                        "next": st[pos + 1] if not final else None}
    return None, {}


def describe(sit: str, ctx: dict) -> str:
    s, n = ctx.get("stop"), ctx.get("next")
    return {"odjezd": f"odjezd ze zastávky {s.name if s else ''}, příští {n.name if n else ''}",
            "prijezd": f"příjezd do zastávky {s.name if s else ''}",
            "konecna": f"příjezd do konečné {s.name if s else ''}",
            "nevidomy": "hlášení pro nevidomého (linka a směr, ven z vozu)",
            "zmena_pasma": "změna tarifního pásma",
            "prednastavena": f"přednastavené hlášení {ctx.get('message') or ''}"}.get(sit, sit)


def commands_for(aset: AnnouncementSet, system: dict | None, sit: str, ctx: dict) -> tuple[list[str], list[str]]:
    """Situation -> IBIS telegrams (hU …) the on-board computer sends + missing references."""
    seq = sequences(aset, system).get(sit)
    if seq is None:
        return [], []
    out = "b"
    if isinstance(seq, dict):
        out = str(seq.get("vystup") or ("d" if sit == "nevidomy" else "b"))
        seq = seq.get("prvky") or []
    if sit == "konecna" and aset.has("K", (ctx.get("stop").name if ctx.get("stop") else "")) and "konecna" not in seq:
        seq = [e for e in seq if e not in ("zastavka",)] + ["konecna"]     # a recorded terminal announcement
    groups, missing = compose(aset, seq, ctx)
    return ([hu(groups, out)] if groups else []), missing


def tel_text(tel: str) -> str:
    """Readable command (hW carries a binary byte C)."""
    if tel.startswith("hW") and len(tel) >= 3:
        return f"hW[C={ord(tel[2]):02X}h]{tel[3:]}"
    return tel


# ---- the virtual announcer: what the browser plays -----------------------------------
class VirtualAnnouncer:
    """Emulator of a BS200 on the bus: interprets h… telegrams with its database and keeps the last
    announcement for the browser (seq grows with every announcement)."""
    kind = "announcer"

    def __init__(self, name: str, aset: AnnouncementSet | None):
        self.name, self.aset = name, aset
        self.sent = 0
        self.night = False
        self.last: dict = {"seq": 0}
        self.log: list[str] = []

    def send(self, *telegrams):
        """Commands sent together form one announcement (played one after another)."""
        files, missing, outs, tels = [], [], [], []
        for t in telegrams:
            s = t.decode("latin1") if isinstance(t, bytes) else str(t)
            if not s.startswith("h"):
                continue                         # telegrams for the panels
            self.sent += 1
            if s.startswith("hI") and len(s) >= 3:
                self.night = s[2] == "1"
                continue
            if self.aset is None or s.startswith("hV"):
                continue
            r = self.aset.play(s)
            files += r["files"]
            missing += r["missing"]
            outs.append(r["output"])
            tels.append(tel_text(s))
        if tels:
            self.last = {"seq": self.last.get("seq", 0) + 1, "set": self.aset.name, "files": files, "missing": missing,
                         "output": ", ".join(dict.fromkeys(outs)), "telegrams": tels}

    def status(self) -> dict:
        return {"name": self.name, "kind": "virtual", "sent": self.sent, "error": None}
