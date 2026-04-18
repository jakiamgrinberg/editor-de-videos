"""
Biblioteca global de clips renderizados.

Responsabilidades:
  - Cache de análise: evita re-processar mesmo vídeo
  - Armazenamento de clips renderizados (sem overlay)
  - Índice com metadados ricos (data, sport, score, dia da semana...)
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
from datetime import datetime
from pathlib import Path
from typing import Optional

LIBRARY_DIR_NAME = "_clip_library"
INDEX_FILE = "index.json"

# Campos de config que afetam o resultado da análise (usados na chave de cache)
_CACHE_CFG_KEYS = [
    "SAMPLE_FPS", "IDLE_MOTION_THR", "IDLE_MIN_SEC", "MIN_SEGMENT_DUR",
    "VIDEO_EDGE_SKIP", "DETECT_SHAKE", "SKIP_POSE", "SCORE_W_MOTION",
    "SCORE_W_POSE", "INVERSION_THR", "POSE_DOWNSCALE", "ZOOM_FACTOR",
    "CLIP_MIN", "CLIP_MAX",
]


# ─── Paths ───────────────────────────────────────────────────────────────────

def library_dir(input_root: str) -> Path:
    return Path(input_root) / LIBRARY_DIR_NAME

def clips_dir(lib: Path) -> Path:
    return lib / "clips"

def analysis_dir(lib: Path) -> Path:
    return lib / "analysis"


# ─── Cache de análise ────────────────────────────────────────────────────────

def _analysis_key(video_path: str, profile: str, cfg: dict) -> str:
    """Chave estável: (nome + tamanho + mtime) + profile + hash dos params relevantes.

    Não lemos conteúdo do arquivo — nome+tamanho+mtime é suficientemente estável
    e O(1) mesmo para vídeos 4K de vários GB.
    """
    st = os.stat(video_path)
    sig = f"{os.path.basename(video_path)}|{st.st_size}|{int(st.st_mtime)}"
    cfg_sub = {k: cfg.get(k) for k in _CACHE_CFG_KEYS if k in cfg}
    cfg_hash = hashlib.sha1(
        json.dumps(cfg_sub, sort_keys=True).encode()
    ).hexdigest()[:12]
    full = f"{sig}|{profile}|{cfg_hash}"
    return hashlib.sha1(full.encode()).hexdigest()


def get_analysis(lib: Path, video_path: str, profile: str, cfg: dict) -> Optional[dict]:
    """Retorna resultado de análise cacheado, ou None se não existir."""
    key = _analysis_key(video_path, profile, cfg)
    f = analysis_dir(lib) / f"{key}.json"
    if f.exists():
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            return None
    return None


def put_analysis(lib: Path, video_path: str, profile: str, cfg: dict, result: dict) -> None:
    """Persiste resultado de análise no cache."""
    d = analysis_dir(lib)
    d.mkdir(parents=True, exist_ok=True)
    key = _analysis_key(video_path, profile, cfg)
    tmp = d / f"{key}.tmp"
    tmp.write_text(
        json.dumps(result, ensure_ascii=False, default=str),
        encoding="utf-8",
    )
    tmp.replace(d / f"{key}.json")


# ─── Índice de clips ─────────────────────────────────────────────────────────

def load_index(lib: Path) -> dict:
    """Carrega o índice geral. Retorna estrutura vazia se não existir."""
    f = lib / INDEX_FILE
    if f.exists():
        try:
            return json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"version": 1, "clips": []}


def save_index(lib: Path, index: dict) -> None:
    """Salva o índice de forma atômica (via arquivo .tmp)."""
    lib.mkdir(parents=True, exist_ok=True)
    tmp = lib / f"{INDEX_FILE}.tmp"
    tmp.write_text(
        json.dumps(index, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    tmp.replace(lib / INDEX_FILE)


# ─── Helpers de metadados ─────────────────────────────────────────────────────

def _extract_datetime(filename: str) -> tuple[Optional[str], Optional[str]]:
    """Extrai date=YYYY-MM-DD e time=HH:MM:SS do padrão DJI_YYYYMMDDHHMMSS_..."""
    m = re.search(r'(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})', filename)
    if m:
        Y, M, D, h, mi, s = m.groups()
        return f"{Y}-{M}-{D}", f"{h}:{mi}:{s}"
    return None, None


# ─── Registro de clip na biblioteca ──────────────────────────────────────────

def register_clip(
    lib: Path,
    clip_mp4_src: Path,
    video_entry: dict,
    session_id: str,
    output_format: str,
) -> str:
    """
    Copia o clip renderizado (sem overlay) para a biblioteca e registra no índice.
    Retorna clip_id gerado.

    `clip_mp4_src` deve ser o MP4 extraído **antes** de aplicar overlay.
    """
    clip_id = hashlib.sha1(
        f"{session_id}_{video_entry['source']}_{video_entry['video_idx']}".encode()
    ).hexdigest()[:16]

    dest = clips_dir(lib) / f"{clip_id}.mp4"
    clips_dir(lib).mkdir(parents=True, exist_ok=True)
    shutil.copy2(str(clip_mp4_src), str(dest))

    c = video_entry.get("clip") or {}
    date, time_str = _extract_datetime(video_entry.get("source", ""))

    entry = {
        "clip_id":      clip_id,
        "file":         f"clips/{clip_id}.mp4",
        "source_session": session_id,
        "source_file":  video_entry.get("source", ""),
        "date":         date,
        "time":         time_str,
        "day":          video_entry.get("day"),
        "sport_type":   video_entry.get("profile", "running"),
        "duration":     round(c.get("end", 0) - c.get("start", 0), 2),
        "score":        round(float(c.get("score", 0)), 3),
        "motion":       round(float(c.get("motion", 0)), 3),
        "pose":         round(float(c.get("pose", 0)), 3),
        "orient_code":  c.get("orient_code", 0),
        "output_format": output_format,
        "added_at":     datetime.utcnow().isoformat(),
    }

    index = load_index(lib)
    # Remove entrada anterior do mesmo clip_id se existir
    index["clips"] = [x for x in index["clips"] if x["clip_id"] != clip_id]
    index["clips"].append(entry)
    save_index(lib, index)
    return clip_id


def remove_clip(lib: Path, clip_id: str) -> bool:
    """Remove clip MP4 e entrada do índice. Retorna True se encontrado."""
    index = load_index(lib)
    before = len(index["clips"])
    index["clips"] = [x for x in index["clips"] if x["clip_id"] != clip_id]
    if len(index["clips"]) == before:
        return False
    # Apaga arquivo se existir
    mp4 = clips_dir(lib) / f"{clip_id}.mp4"
    if mp4.exists():
        mp4.unlink(missing_ok=True)
    save_index(lib, index)
    return True


def clear_analysis_cache(lib: Path) -> int:
    """Remove todos os JSONs de análise cacheados. Retorna contagem removida."""
    d = analysis_dir(lib)
    if not d.exists():
        return 0
    count = 0
    for f in d.glob("*.json"):
        f.unlink(missing_ok=True)
        count += 1
    return count


def list_clips(lib: Path, filters: Optional[dict] = None) -> list[dict]:
    """Retorna lista de clips do índice, opcionalmente filtrados.

    Filtros suportados:
      day         — "seg", "ter", etc.
      sport_type  — "running", "strength"
      date_from   — "YYYY-MM-DD" (inclusive)
      date_to     — "YYYY-MM-DD" (inclusive)
    """
    index = load_index(lib)
    clips = index.get("clips", [])
    if not filters:
        return clips

    result = []
    for c in clips:
        if "day" in filters and filters["day"] and c.get("day") != filters["day"]:
            continue
        if "sport_type" in filters and filters["sport_type"] and c.get("sport_type") != filters["sport_type"]:
            continue
        if "date_from" in filters and filters["date_from"]:
            d = c.get("date") or ""
            if d < filters["date_from"]:
                continue
        if "date_to" in filters and filters["date_to"]:
            d = c.get("date") or "9999"
            if d > filters["date_to"]:
                continue
        result.append(c)
    return result
