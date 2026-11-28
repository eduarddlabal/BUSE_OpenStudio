"""hBUSE functions for an announcer database (busepanel/sim/announce.py) – the editor in the gBUSE module.

From the hBUSE manual (Hbuse.doc):
  * a sound is named by its file: the first 25 characters, spaces replaced by "_"; names must not contain
    "=" or "+";
  * "smluvená jména": a letter + 4 digits (Z0012 = stop 12, H0002, G0001, C0007, K0003) – Nástroje/Automatika
    puts such files into the tables by themselves;
  * tables, items and prototypes can be saved to / loaded from text files (*.txt) "in the same form as shown
    in the table":  0012 = Kobylisy  /  0002 = gong+pristi_zastavka  /  4 = H0002+Zxxxx  (spaces around
    "=" and "+" are optional – the compact form leaves them out).
"""
from __future__ import annotations

import os
import re

import yaml

from .announce import AUDIO, STD_ITEMS, STD_PROTOTYPES

LETTERS = "ZHGCK"
NAME_RE = re.compile(r"^[A-Za-z0-9_\-]{1,40}$")


def sound_name(file: str) -> str:
    """hBUSE name of a sound: file name without extension, first 25 characters, spaces -> '_'."""
    return os.path.splitext(os.path.basename(file))[0].replace(" ", "_")[:25]


def sound_files(folder: str) -> list[str]:
    return sorted(f for f in os.listdir(folder) if f.lower().endswith(AUDIO)) if os.path.isdir(folder) else []


def _resolve(folder: str, name: str) -> str | None:
    """Sound name (or file name) -> file in the folder."""
    name = name.strip()
    files = sound_files(folder)
    if name in files:
        return name
    by_name = {sound_name(f).casefold(): f for f in files}
    return by_name.get(name.replace(" ", "_")[:25].casefold())


# ---- text tables -----------------------------------------------------------------------
def parse_txt(text: str) -> list[tuple[str, list[str]]]:
    """'KEY = a + b' lines -> [(key, [a, b])]; empty lines and lines without '=' are skipped."""
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if not line or "=" not in line or line.startswith(("#", ";")):
            continue
        key, _, val = line.partition("=")
        rows.append((key.strip(), [p.strip() for p in val.split("+") if p.strip()]))
    return rows


def table_txt(data: dict, part: str, compact: bool = False) -> str:
    """Export one table (Z/H/G/C/K/own letter), 'polozky' or 'prototypy' as hBUSE text."""
    eq, plus = ("=", "+") if compact else (" = ", " + ")
    lines = []
    if part in ("polozky", "prototypy"):
        rows = {**(STD_ITEMS if part == "polozky" else STD_PROTOTYPES), **{str(k): str(v) for k, v in (data.get(part) or {}).items()}}
        for k, v in sorted(rows.items()):
            lines.append(f"{k}{eq}{plus.join(x.strip() for x in v.split('+'))}")
        return "\n".join(lines) + "\n"
    rows = (data.get("tabulky") or {}).get(part) or {}
    for k, files in rows.items():
        files = [files] if isinstance(files, str) else files
        key = str(k).zfill(4) if str(k).isdigit() else str(k)
        lines.append(f"{key}{eq}{plus.join(sound_name(f) for f in files)}")
    return "\n".join(lines) + "\n"


def import_txt(data: dict, folder: str, part: str, text: str) -> list[str]:
    """Load a text table into the database (replaces that table). Returns problems (unknown sounds)."""
    problems = []
    rows = parse_txt(text)
    if part in ("polozky", "prototypy"):
        data[part] = {k: "+".join(v) for k, v in rows}
        return problems
    table = {}
    for key, names in rows:
        files = []
        for n in names:
            f = _resolve(folder, n)
            if f is None:
                problems.append(f"{part}{key}: zvuk {n} není ve složce")
            else:
                files.append(f)
        if files:
            table[key.zfill(4) if key.isdigit() else key] = files[0] if len(files) == 1 else files
    data.setdefault("tabulky", {})[part] = table
    return problems


def automatika(data: dict, folder: str, letters: str = LETTERS) -> list[str]:
    """Files with a 'smluvené jméno' (Z0012.mp3 …) go into their tables (only codes not there yet).
    Returns what was added."""
    added = []
    tables = data.setdefault("tabulky", {})
    for f in sound_files(folder):
        m = re.fullmatch(r"([A-Za-z])(\d{4})", sound_name(f))
        if not m or m.group(1).upper() not in letters.upper():
            continue
        letter, code = m.group(1).upper(), m.group(2)
        t = tables.setdefault(letter, {})
        if code not in {str(k).zfill(4) for k in t if str(k).isdigit()}:
            t[code] = f
            added.append(f"{letter}{code} = {f}")
    return added


def unused(data: dict, folder: str) -> list[str]:
    """Sound files no table refers to (Nástroje/Nepoužité)."""
    used = set()
    for rows in (data.get("tabulky") or {}).values():
        for files in (rows or {}).values():
            used.update([files] if isinstance(files, str) else files)
    return [f for f in sound_files(folder) if f not in used]


def standard(data: dict, which: str):
    """Buttons Standard hW / hG / hU: items 0–6 / 7–9, prototypes 1–5."""
    if which == "hU":
        data["prototypy"] = dict(STD_PROTOTYPES)
        return
    keys = [str(i) for i in range(7)] if which == "hW" else ["7", "8", "9"]
    items = {str(k): str(v) for k, v in (data.get("polozky") or {}).items()}
    for k in keys:
        items[k] = STD_ITEMS[k]
    data["polozky"] = items


def check(data: dict, folder: str) -> list[str]:
    """Problems: missing sound files, bad version string, codes that are not 4 digits."""
    out = []
    ver = str(data.get("verze") or "")
    if len(ver) > 15 or not re.fullmatch(r"[ -~]*", ver):
        out.append("verze dat: nejvýš 15 znaků, jen ASCII (bez diakritiky)")
    files = set(sound_files(folder))
    for letter, rows in (data.get("tabulky") or {}).items():
        for k, v in (rows or {}).items():
            for f in [v] if isinstance(v, str) else v:
                if f not in files:
                    out.append(f"{letter}{k}: soubor {f} chybí")
    return out


def save(folder: str, data: dict):
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "hlaseni.yaml")
    head = ""
    if os.path.exists(path):                     # keep the comment block at the top of the file
        with open(path, encoding="utf-8") as f:
            for line in f:
                if not line.startswith("#"):
                    break
                head += line
    with open(path, "w", encoding="utf-8") as f:
        f.write(head + yaml.safe_dump(data, allow_unicode=True, sort_keys=False, width=200))
