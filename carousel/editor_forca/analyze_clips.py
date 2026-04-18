"""
Pipeline LOCAL de análise e edição inteligente de vídeos de academia.
Sem API externa — usa apenas OpenCV + MediaPipe + PySceneDetect + FFmpeg.

Uso:
    python analyze_clips.py <pasta_input> <overlay_png> <output_mp4>

Pipeline:
    1. Para cada vídeo (em ordem cronológica de nome de arquivo):
       a. PySceneDetect: divide em cenas
       b. Filtra cenas com motion baixo (setup/idle) via optical flow
       c. Filtra cenas com pose score baixo (sem pessoa ou pessoa fora de quadro)
       d. Seleciona melhor janela de CLIP_DURATION dentro de cada cena válida
    2. Garante ao menos CLIPS_PER_VIDEO clips por arquivo de vídeo
    3. Ordena clips SEMPRE cronologicamente: (arquivo, timestamp) — sem embaralhar por score
    4. Concatena e aplica overlay PNG

Regra de sequencialidade:
    - Sem instrução explícita, ordem = cronológica (arquivo em ordem alfabética → timestamp crescente)
    - Clips do mesmo arquivo ficam juntos e em ordem de aparição
    - Nunca volta a um arquivo/timestamp anterior
"""

import os
import sys
import json
import shutil
import subprocess
import glob
from pathlib import Path
from typing import Optional

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python as mp_tasks
from mediapipe.tasks.python import vision as mp_vision
# ──────────────────────────────────────────────
# CONFIG
# ──────────────────────────────────────────────
SAMPLE_FPS     = 4      # frames/seg para análise de pose e motion
CLIP_MIN  = 2.5   # duração mínima do clip (segundos)
CLIP_MAX  = 3.5   # duração máxima do clip (segundos)
OUTPUT_SIZE    = (1080, 1080)
OUTPUT_FPS     = 30     # FPS normalizado para evitar problemas no concat
ZOOM_FACTOR    = 0.75   # fração do menor lado usada no crop (< 1.0 = zoom in no sujeito)

# Regra: 1 clip por vídeo, sem exceção.
# n_clips = n_videos  →  duração total = n_videos × CLIP_DURATION

# Filtros de segmentação por atividade
IDLE_MOTION_THR  = 0.8    # optical flow abaixo disto = idle/setup
IDLE_MIN_SEC     = 1.5    # bloco idle mínimo para separar segmentos (segundos)
MIN_SEGMENT_DUR  = 3.0    # duração mínima de segmento ativo — deve ser >= CLIP_MIN
MIN_POSE_SCORE   = 0.30   # visibilidade média mínima dos keypoints


# ──────────────────────────────────────────────
# HELPERS
# ──────────────────────────────────────────────
def run(cmd, **kw):
    print(f"  $ {' '.join(str(c) for c in cmd)}")
    result = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', **kw)
    if result.returncode != 0:
        raise subprocess.CalledProcessError(result.returncode, cmd, result.stdout, result.stderr)
    return result


def get_video_info(path: str) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json",
         "-show_streams", "-show_format", path],
        capture_output=True, text=True, encoding='utf-8', errors='replace'
    )
    d = json.loads(result.stdout)
    v = next(s for s in d["streams"] if s["codec_type"] == "video")
    fps_parts = v["r_frame_rate"].split("/")
    fps = float(fps_parts[0]) / float(fps_parts[1])
    return {
        "duration": float(d["format"]["duration"]),
        "width": v["width"],
        "height": v["height"],
        "fps": fps,
    }


def build_pose_detector():
    model_path = r"C:\Users\jakiam\pose_landmarker.task"
    base_options = mp_tasks.BaseOptions(model_asset_path=model_path)
    pose_options = mp_vision.PoseLandmarkerOptions(
        base_options=base_options,
        running_mode=mp_vision.RunningMode.IMAGE,
        num_poses=1,
        min_pose_detection_confidence=0.4,
        min_pose_presence_confidence=0.4,
        min_tracking_confidence=0.4,
    )
    return mp_vision.PoseLandmarker.create_from_options(pose_options)


# ──────────────────────────────────────────────
# SEGMENTAÇÃO POR ATIVIDADE (motion valleys)
# ──────────────────────────────────────────────
def segment_by_activity(video_path: str, info: dict) -> list[tuple[float, float]]:
    """
    Segmenta o vídeo em blocos de atividade usando optical flow.
    Blocos idle (motion baixo por >= IDLE_MIN_SEC) separam segmentos.
    Retorna lista de (start_sec, end_sec) dos segmentos ATIVOS.
    """
    cap = cv2.VideoCapture(video_path)
    source_fps = info["fps"]
    step = max(1, int(source_fps / SAMPLE_FPS))
    prev_gray = None
    timeline = []  # (time, motion)

    frame_idx = 0
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        if frame_idx % step == 0:
            small = cv2.resize(frame, (320, 240))
            gray  = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            if prev_gray is not None:
                flow = cv2.calcOpticalFlowFarneback(
                    prev_gray, gray, None,
                    pyr_scale=0.5, levels=3, winsize=15,
                    iterations=3, poly_n=5, poly_sigma=1.2, flags=0
                )
                magnitude = np.sqrt(flow[..., 0]**2 + flow[..., 1]**2)
                mean_mag = float(magnitude.mean())

                # Detecta "camera shake": motion uniforme em todo o frame
                # Se o desvio padrão do flow é baixo = câmera se movendo uniformemente = setup/pan
                # Se desvio alto = sujeito se movendo em parte do frame = exercício
                std_mag = float(magnitude.std())
                uniformity = std_mag / (mean_mag + 1e-6)  # alto = localizado, baixo = uniforme
                # Penaliza frames com motion muito uniforme (câmera se movendo)
                effective_motion = mean_mag * min(1.0, uniformity / 0.5)

                timeline.append((frame_idx / source_fps, effective_motion))
            prev_gray = gray.copy()
        frame_idx += 1
    cap.release()

    if not timeline:
        return [(0.0, info["duration"])]

    # Identifica blocos idle (motion < threshold por tempo mínimo)
    idle_min_samples = max(1, int(IDLE_MIN_SEC * SAMPLE_FPS))

    # Suaviza motion com janela de 3 amostras
    times   = [t for t, _ in timeline]
    motions = [m for _, m in timeline]
    smoothed = []
    for i in range(len(motions)):
        w = motions[max(0,i-1):i+2]
        smoothed.append(sum(w)/len(w))

    # Ignora os primeiros e últimos 3s — sempre são setup/desligar câmera
    VIDEO_EDGE_SKIP = 3.0
    total_dur = info["duration"]

    # Separa ativo vs idle
    is_active = [m >= IDLE_MOTION_THR for m in smoothed]

    # Encontra segmentos ativos consecutivos
    segments = []
    in_seg = False
    seg_start = 0.0
    idle_count = 0

    for i, (t, active) in enumerate(zip(times, is_active)):
        if active:
            if not in_seg:
                seg_start = t
                in_seg = True
            idle_count = 0
        else:
            if in_seg:
                idle_count += 1
                if idle_count >= idle_min_samples:
                    # Fecha segmento atual
                    seg_end = times[i - idle_count + 1] if i >= idle_count else t
                    # Aplica edge skip: ignora segmentos que começam muito cedo ou terminam muito tarde
                    s_clipped = max(seg_start, VIDEO_EDGE_SKIP)
                    e_clipped = min(seg_end, total_dur - VIDEO_EDGE_SKIP)
                    if e_clipped - s_clipped >= MIN_SEGMENT_DUR:
                        segments.append((s_clipped, e_clipped))
                    in_seg = False
                    idle_count = 0

    # Fecha último segmento se aberto
    if in_seg:
        seg_end = times[-1]
        s_clipped = max(seg_start, VIDEO_EDGE_SKIP)
        e_clipped = min(seg_end, total_dur - VIDEO_EDGE_SKIP)
        if e_clipped - s_clipped >= MIN_SEGMENT_DUR:
            segments.append((s_clipped, e_clipped))

    # Fallback: se não encontrou nenhum, usa o vídeo com edge skip
    if not segments:
        s = VIDEO_EDGE_SKIP
        e = total_dur - VIDEO_EDGE_SKIP
        segments = [(s, e)] if e - s >= MIN_SEGMENT_DUR else [(0.0, total_dur)]
        print(f"  Sem segmentos por motion — usando vídeo inteiro")
    else:
        print(f"  {len(segments)} segmento(s) de atividade detectado(s)")

    return segments


# ──────────────────────────────────────────────
# ANÁLISE DE CENA: motion + pose
# ──────────────────────────────────────────────
def analyze_scene(video_path: str, start: float, end: float,
                  pose_detector, info: dict) -> Optional[dict]:
    """
    Analisa uma cena específica. Retorna dict com scores ou None se inválida.
    Amostras via SAMPLE_FPS. Filtra setup/idle por motion e pose.
    """
    cap = cv2.VideoCapture(video_path)
    source_fps = info["fps"]
    vid_w = info["width"]
    vid_h = info["height"]

    step = max(1, int(source_fps / SAMPLE_FPS))
    start_frame = int(start * source_fps)
    end_frame   = int(end * source_fps)

    cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

    motion_vals = []
    pose_scores = []
    subject_xs  = []
    subject_ys  = []
    inverted_count = 0
    total_frames = 0
    prev_gray = None

    frame_idx = start_frame
    while frame_idx < end_frame:
        ret, frame = cap.read()
        if not ret:
            break

        if (frame_idx - start_frame) % step == 0:
            small = cv2.resize(frame, (320, 240))
            gray  = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

            # Motion via optical flow
            if prev_gray is not None:
                flow = cv2.calcOpticalFlowFarneback(
                    prev_gray, gray, None,
                    pyr_scale=0.5, levels=3, winsize=15,
                    iterations=3, poly_n=5, poly_sigma=1.2, flags=0
                )
                magnitude = np.sqrt(flow[..., 0]**2 + flow[..., 1]**2)
                motion_vals.append(float(magnitude.mean()))
            prev_gray = gray.copy()

            # Pose
            mp_image = mp.Image(image_format=mp.ImageFormat.SRGB,
                                data=cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            pose_results = pose_detector.detect(mp_image)

            if pose_results.pose_landmarks:
                lms = pose_results.pose_landmarks[0]
                key_ids = [0, 11, 12, 23, 24]
                visible = [lms[i].visibility for i in key_ids if i < len(lms)]
                ps = float(np.mean(visible)) if visible else 0.0
                pose_scores.append(ps)

                xs = [lm.x * vid_w for lm in lms if lm.visibility > 0.3]
                ys = [lm.y * vid_h for lm in lms if lm.visibility > 0.3]
                if xs:
                    subject_xs.append(float(np.mean(xs)))
                    subject_ys.append(float(np.mean(ys)))

                if len(lms) > 24:
                    nose_y = lms[0].y
                    hip_y  = (lms[23].y + lms[24].y) / 2
                    if lms[0].visibility > 0.3 and lms[23].visibility > 0.2:
                        if nose_y > hip_y + 0.05:
                            inverted_count += 1
            else:
                pose_scores.append(0.0)

            total_frames += 1

        frame_idx += 1

    cap.release()

    if total_frames == 0:
        return None

    motion_mean = float(np.mean(motion_vals)) if motion_vals else 0.0
    pose_mean   = float(np.mean(pose_scores)) if pose_scores else 0.0

    # Filtra segmentos sem pessoa detectável (segmentação por motion já filtrou idle)
    if pose_mean < MIN_POSE_SCORE:
        return None

    is_inverted = inverted_count > total_frames * 0.5

    subj_x = float(np.mean(subject_xs)) if subject_xs else vid_w / 2
    subj_y = float(np.mean(subject_ys)) if subject_ys else vid_h / 2

    # Score composto (apenas para logging — não afeta ordenação final)
    score = pose_mean * 0.6 + min(motion_mean / 5.0, 1.0) * 0.4

    return {
        "start":      start,
        "end":        end,
        "duration":   end - start,
        "motion":     round(motion_mean, 3),
        "pose":       round(pose_mean, 3),
        "score":      round(score, 3),
        "inverted":   is_inverted,
        "subject_x":  round(subj_x, 1),
        "subject_y":  round(subj_y, 1),
    }


# ──────────────────────────────────────────────
# SELEÇÃO DO MELHOR TRECHO DENTRO DE UMA CENA
# ──────────────────────────────────────────────
def best_clip_in_scene(scene: dict) -> tuple[float, float]:
    """
    Dentro de uma cena válida, escolhe o melhor trecho entre CLIP_MIN e CLIP_MAX segundos.
    - Se a cena cabe em CLIP_MAX: usa a cena inteira (com margem de borda)
    - Se a cena é maior: usa CLIP_MAX centrado no meio da cena
    - Sempre pula 20% das bordas para evitar entrada/saída do exercício
    """
    dur = scene["duration"]
    margin = dur * 0.20

    # Janela disponível após cortar bordas
    avail_start = scene["start"] + margin
    avail_end   = scene["end"]   - margin * 0.5
    avail_dur   = avail_end - avail_start

    # Duração do clip: entre CLIP_MIN e CLIP_MAX, limitado ao disponível
    clip_dur = min(CLIP_MAX, max(CLIP_MIN, avail_dur))

    # Centraliza no meio da janela disponível
    mid = (avail_start + avail_end) / 2
    clip_start = max(avail_start, mid - clip_dur / 2)
    clip_end   = min(avail_end,   clip_start + clip_dur)

    # Ajusta se saiu dos limites
    if clip_end - clip_start < CLIP_MIN:
        clip_start = scene["start"]
        clip_end   = min(scene["end"], scene["start"] + CLIP_MIN)

    return clip_start, clip_end


# ──────────────────────────────────────────────
# EXTRAÇÃO DE CLIP
# ──────────────────────────────────────────────
def extract_clip(video_path: str, start: float, duration: float,
                 out_path: str, inverted: bool,
                 subject_x: float, subject_y: float,
                 vid_w: int, vid_h: int) -> bool:
    filters = []

    if inverted:
        filters.append("vflip,hflip")

    crop_side = int(min(vid_w, vid_h) * ZOOM_FACTOR)
    cx = int(np.clip(subject_x - crop_side / 2, 0, vid_w - crop_side))
    cy = int(np.clip(subject_y - crop_side / 2, 0, vid_h - crop_side))

    if vid_w != vid_h:
        filters.append(f"crop={crop_side}:{crop_side}:{cx}:{cy}")

    w, h = OUTPUT_SIZE
    filters.append(f"scale={w}:{h}")
    filters.append(f"fps={OUTPUT_FPS}")  # normaliza FPS para concat

    vf = ",".join(filters)

    try:
        run([
            "ffmpeg", "-y",
            "-ss", str(start),
            "-i", video_path,
            "-t", str(duration),
            "-vf", vf,
            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
            "-an",
            out_path
        ])
        return True
    except subprocess.CalledProcessError as e:
        print(f"    [!!] Erro ffmpeg: {e.stderr[-300:] if e.stderr else ''}")
        return False


# ──────────────────────────────────────────────
# CONCATENAÇÃO
# ──────────────────────────────────────────────
def concatenate_clips(clip_paths: list[str], out_path: str) -> bool:
    tmp_dir = Path(r"C:\Users\jakiam\_concat_tmp")
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    tmp_dir.mkdir()

    tmp_clips = []
    for i, p in enumerate(clip_paths):
        tmp_p = tmp_dir / f"clip_{i:02d}.mp4"
        shutil.copy2(p, tmp_p)
        tmp_clips.append(tmp_p)

    list_file = tmp_dir / "list.txt"
    with open(list_file, "w") as f:
        for p in tmp_clips:
            f.write(f"file '{p.as_posix()}'\n")

    tmp_out = tmp_dir / "concat.mp4"
    try:
        run([
            "ffmpeg", "-y",
            "-f", "concat", "-safe", "0", "-i", str(list_file),
            "-c", "copy",
            str(tmp_out)
        ])
        shutil.copy2(tmp_out, out_path)
        return True
    except subprocess.CalledProcessError as e:
        print(f"    [!!] Erro concat: {e.stderr[-300:] if e.stderr else ''}")
        return False


# ──────────────────────────────────────────────
# MAIN
# ──────────────────────────────────────────────
def main():
    if len(sys.argv) < 4:
        print("Uso: python analyze_clips.py <pasta_input> <overlay_png> <output_mp4>")
        sys.exit(1)

    input_dir   = sys.argv[1]
    overlay_png = sys.argv[2]
    output_mp4  = sys.argv[3]

    # Vídeos em ordem CRONOLÓGICA (nome de arquivo alfabético = ordem de gravação DJI)
    video_paths = sorted(set(
        glob.glob(f"{input_dir}/*.MP4") + glob.glob(f"{input_dir}/*.mp4") +
        glob.glob(f"{input_dir}/*.mov") + glob.glob(f"{input_dir}/*.MOV")
    ))
    video_paths = [p for p in video_paths if "_work" not in p.replace("\\", "/")]

    if not video_paths:
        print(f"Nenhum vídeo em {input_dir}")
        sys.exit(1)

    print(f"\n{len(video_paths)} vídeo(s) em ordem cronológica:")
    for v in video_paths:
        print(f"  {Path(v).name}")

    work_dir  = f"{input_dir}/_work"
    clips_dir = f"{work_dir}/clips"
    Path(clips_dir).mkdir(parents=True, exist_ok=True)

    pose_detector = build_pose_detector()

    # ── Processa cada vídeo em ordem cronológica — 1 clip por vídeo ──
    final_clips = []

    for video_idx, video_path in enumerate(video_paths):
        vname = Path(video_path).name
        print(f"\n{'='*60}")
        print(f"[{video_idx+1}/{len(video_paths)}] {vname}")

        info = get_video_info(video_path)
        print(f"  Duração: {info['duration']:.1f}s | {info['width']}x{info['height']} @ {info['fps']:.0f}fps")

        # Segmenta por atividade (motion valleys)
        scenes_raw = segment_by_activity(video_path, info)

        # Analisa e filtra cenas
        valid_scenes = []
        for s_start, s_end in scenes_raw:
            result = analyze_scene(video_path, s_start, s_end, pose_detector, info)
            if result:
                valid_scenes.append(result)

        print(f"  {len(valid_scenes)}/{len(scenes_raw)} cenas válidas (pose+motion ok)")

        if not valid_scenes:
            print(f"  [!!] Nenhuma cena válida em {vname} — pulando")
            continue

        # Pega o melhor segmento — 1 por vídeo, sem exceção
        best = max(valid_scenes, key=lambda s: s["score"])
        clip_start, clip_end = best_clip_in_scene(best)
        clip_dur = clip_end - clip_start
        clip_out = f"{clips_dir}/{Path(video_path).stem}_c01.mp4"

        print(f"\n  Melhor cena: {best['start']:.1f}s–{best['end']:.1f}s "
              f"| score={best['score']:.2f} | motion={best['motion']:.2f} | pose={best['pose']:.2f}"
              + (" [INVERTIDO]" if best["inverted"] else ""))
        print(f"  -> clip: {clip_start:.1f}s–{clip_end:.1f}s ({clip_dur:.1f}s)")

        ok = extract_clip(
            video_path, clip_start, clip_dur, clip_out,
            best["inverted"], best["subject_x"], best["subject_y"],
            info["width"], info["height"]
        )
        if ok:
            final_clips.append({
                "path":      clip_out,
                "score":     best["score"],
                "source":    vname,
                "video_idx": video_idx,
                "start":     clip_start,
                "clip_dur":  clip_dur,
            })

    if not final_clips:
        print("\nNenhum clip extraído.")
        sys.exit(1)

    # ORDENAÇÃO FINAL SEMPRE CRONOLÓGICA: (video_idx, timestamp)
    # 1 clip por vídeo — duração total = n_videos × CLIP_DURATION
    ordered_clips = sorted(final_clips, key=lambda c: (c["video_idx"], c["start"]))

    print(f"\n{'='*60}")
    print(f"Clips finais ({len(ordered_clips)}) em ordem cronológica:")
    for c in ordered_clips:
        print(f"  {Path(c['path']).name} | {c['source']} @ {c['start']:.1f}s | score={c['score']:.2f}")

    # Concatena
    concat_path = f"{work_dir}/concat.mp4"
    print("\nConcatenando...")
    ok = concatenate_clips([c["path"] for c in ordered_clips], concat_path)
    if not ok:
        sys.exit(1)

    # Overlay
    print("\nAplicando overlay...")
    Path(output_mp4).parent.mkdir(parents=True, exist_ok=True)

    tmp_dir     = Path(r"C:\Users\jakiam\_concat_tmp")
    tmp_overlay = tmp_dir / "overlay.png"
    tmp_video   = tmp_dir / "concat.mp4"
    tmp_final   = tmp_dir / "final.mp4"
    shutil.copy2(overlay_png, tmp_overlay)

    # movie filter: carrega PNG estático, replica por toda a duração, preserva alpha corretamente
    overlay_posix = tmp_overlay.as_posix().replace(":", "\\:")
    run([
        "ffmpeg", "-y",
        "-i", str(tmp_video),
        "-vf", f"movie='{overlay_posix}',scale=1080:1080,format=rgba[ov];[in][ov]overlay=0:0",
        "-c:v", "libx264", "-preset", "fast", "-crf", "18",
        str(tmp_final)
    ])
    shutil.copy2(tmp_final, output_mp4)

    # Metadados
    meta = {
        "input_dir":      input_dir,
        "overlay":        overlay_png,
        "output":         output_mp4,
        "ordering":       "chronological (video_idx, timestamp)",
        "clips":          ordered_clips,
        "total_duration": sum(c.get("duration", CLIP_MIN) for c in ordered_clips),
    }
    with open(output_mp4.replace(".mp4", "_meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)

    print(f"\n{'='*60}")
    print(f"PRONTO: {output_mp4}")
    total_dur = sum(c.get("clip_dur", CLIP_MIN) for c in ordered_clips)
    print(f"Duracao: {total_dur:.1f}s | {len(ordered_clips)} clips cronologicos")
    print(f"{'='*60}")


if __name__ == "__main__":
    main()
