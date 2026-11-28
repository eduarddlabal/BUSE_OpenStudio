"""hBUSE in the gBUSE module: editor of announcer (BS200) databases in hlaseni/<name>/ of the working folder.

Everything stays inside the set folder; audio files are the user's own (not part of the repository).
"""
from __future__ import annotations

import base64
import os

import yaml
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from ..sim import announce as A
from ..sim import hbuse as H

router = APIRouter()


def _workdir() -> str:
    from .sim_api import SIM
    return SIM.workdir


def _folder(name: str, must_exist: bool = True) -> str:
    if not H.NAME_RE.fullmatch(name or ""):
        raise HTTPException(400, "název databáze: jen písmena bez diakritiky, číslice, _ a -")
    folder = os.path.join(_workdir(), A.DIR, name)
    if must_exist and not os.path.isfile(os.path.join(folder, "hlaseni.yaml")):
        raise HTTPException(404, f"databáze hlásiče {name} neexistuje")
    return folder


def _data(folder: str) -> dict:
    with open(os.path.join(folder, "hlaseni.yaml"), encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _file(folder: str, file: str) -> str:
    full = os.path.abspath(os.path.join(folder, os.path.basename(file)))
    if not full.lower().endswith(A.AUDIO):
        raise HTTPException(400, "podporované zvuky: " + ", ".join(A.AUDIO))
    return full


def _info(name: str) -> dict:
    folder = _folder(name)
    data = _data(folder)
    return {"name": name, "data": data, "files": H.sound_files(folder), "check": H.check(data, folder),
            "unused": H.unused(data, folder), "std_items": A.STD_ITEMS, "std_prototypes": A.STD_PROTOTYPES,
            "h_codes": A.H_CODES, "outputs": A.OUTPUTS}


class NameReq(BaseModel):
    name: str


class NewReq(BaseModel):
    name: str
    title: str = ""


class SaveReq(BaseModel):
    name: str
    data: dict


class UploadReq(BaseModel):
    name: str
    filename: str
    content: str                 # base64


class FileReq(BaseModel):
    name: str
    file: str


class TxtReq(BaseModel):
    name: str
    part: str
    text: str


class StdReq(BaseModel):
    name: str
    which: str                   # hW | hG | hU


class PlayReq(BaseModel):
    name: str
    telegram: str


@router.get("/api/hbuse/sets")
def sets():
    return {"sets": [a.info() for a in A.load_sets(_workdir()).values()]}


@router.get("/api/hbuse/set")
def get_set(name: str):
    return _info(name)


@router.post("/api/hbuse/new")
def new_set(r: NewReq):
    folder = _folder(r.name, must_exist=False)
    if os.path.exists(os.path.join(folder, "hlaseni.yaml")):
        raise HTTPException(400, f"databáze {r.name} už existuje")
    H.save(folder, {"title": r.title or r.name, "verze": r.name.upper()[:15], "tabulky": {k: {} for k in "ZHGCK"}})
    return _info(r.name)


@router.post("/api/hbuse/save")
def save_set(r: SaveReq):
    folder = _folder(r.name)
    data = dict(r.data or {})
    data["verze"] = str(data.get("verze") or "")[:15]
    H.save(folder, data)
    return _info(r.name)


@router.post("/api/hbuse/upload")
def upload(r: UploadReq):
    folder = _folder(r.name)
    full = _file(folder, r.filename)
    try:
        raw = base64.b64decode(r.content, validate=True)
    except ValueError:
        raise HTTPException(400, "obsah souboru není base64")
    if len(raw) > 30 * 1024 * 1024:
        raise HTTPException(400, "soubor je větší než 30 MB")
    with open(full, "wb") as f:
        f.write(raw)
    return _info(r.name)


@router.post("/api/hbuse/delete-file")
def delete_file(r: FileReq):
    folder = _folder(r.name)
    full = _file(folder, r.file)
    if not os.path.isfile(full):
        raise HTTPException(404, "soubor neexistuje")
    os.remove(full)
    return _info(r.name)


@router.get("/api/hbuse/file")
def get_file(name: str, file: str):
    full = _file(_folder(name), file)
    if not os.path.isfile(full):
        raise HTTPException(404, "soubor neexistuje")
    return FileResponse(full)


@router.post("/api/hbuse/auto")
def auto(r: NameReq):
    folder = _folder(r.name)
    data = _data(folder)
    added = H.automatika(data, folder)
    H.save(folder, data)
    return {**_info(r.name), "added": added}


@router.post("/api/hbuse/standard")
def standard(r: StdReq):
    if r.which not in ("hW", "hG", "hU"):
        raise HTTPException(400, "Standard: hW, hG nebo hU")
    folder = _folder(r.name)
    data = _data(folder)
    H.standard(data, r.which)
    H.save(folder, data)
    return _info(r.name)


@router.get("/api/hbuse/txt", response_class=PlainTextResponse)
def export_txt(name: str, part: str, compact: bool = False):
    return H.table_txt(_data(_folder(name)), part, compact)


@router.post("/api/hbuse/txt")
def import_txt(r: TxtReq):
    folder = _folder(r.name)
    data = _data(folder)
    problems = H.import_txt(data, folder, r.part, r.text)
    H.save(folder, data)
    return {**_info(r.name), "problems": problems}


@router.post("/api/hbuse/play")
def play(r: PlayReq):
    """Zkouška povelu: hW…/hE…/hU…/hG… -> sounds (hW: byte C written as [C=XXh])."""
    import re
    folder = _folder(r.name)
    tel = r.telegram.strip()
    m = re.match(r"hW\[C=([0-9A-Fa-f]{2})h?\](.*)", tel)
    if m:
        tel = "hW" + chr(int(m.group(1), 16)) + m.group(2).replace(" ", "")
    elif tel.startswith("hU"):
        tel = tel[:3] + tel[3:].replace(" ", "")
    else:
        tel = tel.replace(" ", "")
    aset = A.AnnouncementSet.load(folder, r.name)
    return {"telegram": A.tel_text(tel), **aset.play(tel)}
