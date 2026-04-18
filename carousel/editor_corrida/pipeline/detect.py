"""
Detection primitives: motion segmentation, pose-based orientation,
scene analysis, clip selection within scene.

Pure analysis — no ffmpeg, no disk writes besides OpenCV reading video.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Optional

import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python as mp_tasks
from mediapipe.tasks.python import vision as mp_vision

from .config import PipelineConfig, POSE_MODEL_PATH


def get_video_info(path: str) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json",
         "-show_streams", "-show_format", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace"
    )
    d = json.loads(result.stdout)
    v = next(s for s in d["streams"] if s["codec_type"] == "video")
    fps_parts = v["r_frame_rate"].split("/")
    fps = float(fps_parts[0]) / float(fps_parts[1])
    rotation = int(v.get("tags", {}).get("rotate", 0))
    return {
        "duration": float(d["format"]["duration"]),
        "width":    v["width"],
        "height":   v["height"],
        "fps":      fps,
        "rotation": rotation,
    }


def build_pose_detector():
    base_options = mp_tasks.BaseOptions(model_asset_path=POSE_MODEL_PATH)
    pose_options = mp_vision.PoseLandmarkerOptions(
        base_options=base_options,
        running_mode=mp_vision.RunningMode.IMAGE,
        num_poses=1,
        min_pose_detection_confidence=0.3,
        min_pose_presence_confidence=0.3,
        min_tracking_confidence=0.3,
    )
    return mp_vision.PoseLandmarker.create_from_options(pose_options)


def _downsample_for_pose(frame, target: int = 256):
    """Resize frame so its longest side == target, preserving aspect.

    MediaPipe pose landmarks are normalized (0-1) so downscaling is free
    accuracy-wise for full-body shots. ~4-6x speedup per frame on CPU.
    """
    h, w = frame.shape[:2]
    if max(w, h) <= target:
        return frame
    if w >= h:
        nw = target
        nh = int(h * target / w)
    else:
        nh = target
        nw = int(w * target / h)
    return cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_AREA)


def _run_pose(frame, pose_detector, downscale: int = 256):
    small = _downsample_for_pose(frame, downscale)
    mp_img = mp.Image(image_format=mp.ImageFormat.SRGB,
                      data=cv2.cvtColor(small, cv2.COLOR_BGR2RGB))
    return pose_detector.detect(mp_img)


_FLOW_W, _FLOW_H = 160, 120
_FLOW_SCALE = 320 / _FLOW_W


def segment_by_activity(video_path: str, info: dict, cfg: PipelineConfig) -> list[tuple[float, float]]:
    cap = cv2.VideoCapture(video_path)
    source_fps = info["fps"]
    total_dur  = info["duration"]
    step = max(1, int(source_fps / cfg.SAMPLE_FPS))
    prev_gray = None
    timeline = []

    frame_idx = 0
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        if frame_idx % step == 0:
            small = cv2.resize(frame, (_FLOW_W, _FLOW_H))
            gray  = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            if prev_gray is not None:
                flow = cv2.calcOpticalFlowFarneback(
                    prev_gray, gray, None,
                    pyr_scale=0.5, levels=3, winsize=15,
                    iterations=3, poly_n=5, poly_sigma=1.2, flags=0
                )
                magnitude = np.sqrt(flow[..., 0]**2 + flow[..., 1]**2)
                mean_mag = float(magnitude.mean()) * _FLOW_SCALE
                # Strength profile: penalize uniform whole-frame motion
                # (camera shake) — favour localized subject motion.
                if cfg.DETECT_SHAKE:
                    std_mag = float(magnitude.std())
                    uniformity = std_mag / (mean_mag + 1e-6)
                    effective = mean_mag * min(1.0, uniformity / 0.5)
                else:
                    effective = mean_mag
                timeline.append((frame_idx / source_fps, effective))
            prev_gray = gray.copy()
        frame_idx += 1
    cap.release()

    if not timeline:
        return [(cfg.VIDEO_EDGE_SKIP, total_dur - cfg.VIDEO_EDGE_SKIP)]

    times   = [t for t, _ in timeline]
    motions = [m for _, m in timeline]

    smoothed = []
    for i in range(len(motions)):
        w = motions[max(0, i-1):i+2]
        smoothed.append(sum(w) / len(w))

    idle_min_samples = max(1, int(cfg.IDLE_MIN_SEC * cfg.SAMPLE_FPS))
    is_active = [m >= cfg.IDLE_MOTION_THR for m in smoothed]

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
                    seg_end = times[i - idle_count + 1] if i >= idle_count else t
                    s = max(seg_start, cfg.VIDEO_EDGE_SKIP)
                    e = min(seg_end, total_dur - cfg.VIDEO_EDGE_SKIP)
                    if e - s >= cfg.MIN_SEGMENT_DUR:
                        segments.append((s, e))
                    in_seg = False
                    idle_count = 0

    if in_seg:
        s = max(seg_start, cfg.VIDEO_EDGE_SKIP)
        e = min(times[-1], total_dur - cfg.VIDEO_EDGE_SKIP)
        if e - s >= cfg.MIN_SEGMENT_DUR:
            segments.append((s, e))

    if not segments:
        s = cfg.VIDEO_EDGE_SKIP
        e = total_dur - cfg.VIDEO_EDGE_SKIP
        segments = [(s, e)] if e - s >= cfg.MIN_SEGMENT_DUR else [(0.0, total_dur)]

    return segments


def detect_orientation(frames: list, pose_detector, cfg: PipelineConfig) -> tuple[int, bool, list]:
    """
    Returns (orient_code, is_inverted, pose_results):
        orient_code: 0=original, 1=90CW, 2=180, 3=90CCW
        pose_results: list of MediaPipe results for reuse downstream
    """
    sample_frames = frames[:6]
    pose_results = []

    cw_votes = ccw_votes = inv_votes = total = 0

    for frame in sample_frames:
        result = _run_pose(frame, pose_detector, cfg.POSE_DOWNSCALE)
        pose_results.append(result)
        if not result.pose_landmarks:
            continue
        lms = result.pose_landmarks[0]
        if len(lms) <= 24:
            continue

        total += 1
        l_sh, r_sh, nose = lms[11], lms[12], lms[0]
        l_hip, r_hip = lms[23], lms[24]

        if l_sh.visibility > 0.5 and r_sh.visibility > 0.5:
            dx = abs(l_sh.x - r_sh.x)
            dy = abs(l_sh.y - r_sh.y)
            shoulders_vertical = (dy > dx * 2.0) and (dy > 0.08)

            if nose.visibility > 0.4:
                sh_x_min = min(l_sh.x, r_sh.x)
                sh_x_max = max(l_sh.x, r_sh.x)
                margin = (sh_x_max - sh_x_min) * 0.3

                nose_lateral = (nose.x < sh_x_min - margin) or (nose.x > sh_x_max + margin)
                nose_above_midsh = nose.y < (l_sh.y + r_sh.y) / 2

                strong = shoulders_vertical and nose_lateral and nose_above_midsh

                if strong:
                    if l_sh.y > r_sh.y:
                        cw_votes += 1
                    else:
                        ccw_votes += 1

        if nose.visibility > 0.3 and l_hip.visibility > 0.2 and r_hip.visibility > 0.2:
            hip_y = (l_hip.y + r_hip.y) / 2
            if nose.y > hip_y + cfg.INVERSION_THR:
                inv_votes += 1

    if total == 0:
        return 0, False, pose_results

    rot_threshold = total * 0.65
    if total >= 3 and cw_votes >= rot_threshold:
        return 1, False, pose_results
    if total >= 3 and ccw_votes >= rot_threshold:
        return 3, False, pose_results
    inv_threshold = total * 0.5
    if inv_votes >= inv_threshold:
        return 0, True, pose_results
    return 0, False, pose_results


def analyze_scene(video_path: str, start: float, end: float,
                  pose_detector, info: dict, cfg: PipelineConfig) -> Optional[dict]:
    cap = cv2.VideoCapture(video_path)
    source_fps = info["fps"]
    vid_w = info["width"]
    vid_h = info["height"]

    step = max(1, int(source_fps / cfg.SAMPLE_FPS))
    start_frame = int(start * source_fps)
    end_frame   = int(end * source_fps)
    cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

    motion_vals = []
    sampled_frames = []
    total_frames = 0
    prev_gray = None

    frame_idx = start_frame
    while frame_idx < end_frame:
        ret, frame = cap.read()
        if not ret:
            break
        if (frame_idx - start_frame) % step == 0:
            small = cv2.resize(frame, (_FLOW_W, _FLOW_H))
            gray  = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

            if prev_gray is not None:
                flow = cv2.calcOpticalFlowFarneback(
                    prev_gray, gray, None,
                    pyr_scale=0.5, levels=3, winsize=15,
                    iterations=3, poly_n=5, poly_sigma=1.2, flags=0
                )
                magnitude = np.sqrt(flow[..., 0]**2 + flow[..., 1]**2)
                motion_vals.append(float(magnitude.mean()) * _FLOW_SCALE)
            prev_gray = gray.copy()
            sampled_frames.append(_downsample_for_pose(frame, cfg.POSE_DOWNSCALE))
            total_frames += 1
        frame_idx += 1
    cap.release()

    if total_frames == 0:
        return None

    motion_mean = float(np.mean(motion_vals)) if motion_vals else 0.0

    meta_rot = info.get("rotation", 0)
    meta_to_code = {90: 1, 180: 2, 270: 3}
    orient_poses = []
    if meta_rot in meta_to_code:
        orient_code = meta_to_code[meta_rot]
        is_inverted = False
    elif cfg.SKIP_POSE or pose_detector is None:
        orient_code = 0
        is_inverted = False
        orient_poses = []
    else:
        orient_code, is_inverted, orient_poses = detect_orientation(sampled_frames, pose_detector, cfg)

    rot_flags = [None, cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_180, cv2.ROTATE_90_COUNTERCLOCKWISE]

    pose_scores = []
    subject_xs  = []
    subject_ys  = []
    rot_flag = rot_flags[orient_code]

    if orient_code in (1, 3):
        eff_w, eff_h = vid_h, vid_w
    else:
        eff_w, eff_h = vid_w, vid_h

    if cfg.SKIP_POSE or pose_detector is None:
        if motion_mean < cfg.IDLE_MOTION_THR:
            return None
        motion_score = min(motion_mean / 3.0, 1.0)
        return {
            "start":       start,
            "end":         end,
            "duration":    end - start,
            "motion":      round(motion_mean, 3),
            "pose":        0.0,
            "score":       round(motion_score, 3),
            "orient_code": orient_code,
            "inverted":    is_inverted,
            "subject_x":   round(eff_w / 2, 1),
            "subject_y":   round(eff_h / 2, 1),
            "eff_w":       eff_w,
            "eff_h":       eff_h,
        }

    n_orient = len(orient_poses) if orient_code == 0 and not is_inverted else 0
    for i, frame in enumerate(sampled_frames):
        if i < n_orient and orient_poses[i].pose_landmarks:
            result = orient_poses[i]
        else:
            f = cv2.rotate(frame, rot_flag) if rot_flag is not None else frame
            result = _run_pose(f, pose_detector, cfg.POSE_DOWNSCALE)
        if result.pose_landmarks:
            lms = result.pose_landmarks[0]
            key_ids = [0, 11, 12, 23, 24]
            vis = [lms[i].visibility for i in key_ids if i < len(lms)]
            ps = float(np.mean(vis)) if vis else 0.0
            pose_scores.append(ps)
            xs = [lm.x * eff_w for lm in lms if lm.visibility > 0.2]
            ys = [lm.y * eff_h for lm in lms if lm.visibility > 0.2]
            if xs:
                subject_xs.append(float(np.mean(xs)))
                subject_ys.append(float(np.mean(ys)))
        else:
            pose_scores.append(0.0)

    pose_mean = float(np.mean(pose_scores)) if pose_scores else 0.0

    if motion_mean < cfg.IDLE_MOTION_THR and pose_mean < cfg.MIN_POSE_SCORE:
        return None

    subj_x = float(np.mean(subject_xs)) if subject_xs else eff_w / 2
    subj_y = float(np.mean(subject_ys)) if subject_ys else eff_h / 2

    motion_score = min(motion_mean / 3.0, 1.0)
    score = motion_score * cfg.SCORE_W_MOTION + pose_mean * cfg.SCORE_W_POSE

    return {
        "start":       start,
        "end":         end,
        "duration":    end - start,
        "motion":      round(motion_mean, 3),
        "pose":        round(pose_mean, 3),
        "score":       round(score, 3),
        "orient_code": orient_code,
        "inverted":    is_inverted,
        "subject_x":   round(subj_x, 1),
        "subject_y":   round(subj_y, 1),
        "eff_w":       eff_w,
        "eff_h":       eff_h,
    }


def best_clip_in_scene(scene: dict, cfg: PipelineConfig) -> tuple[float, float]:
    dur = scene["duration"]
    margin = dur * 0.15

    avail_start = scene["start"] + margin
    avail_end   = scene["end"]   - margin * 0.5
    avail_dur   = avail_end - avail_start

    clip_dur = min(cfg.CLIP_MAX, max(cfg.CLIP_MIN, avail_dur))

    mid = (avail_start + avail_end) / 2
    clip_start = max(avail_start, mid - clip_dur / 2)
    clip_end   = min(avail_end,   clip_start + clip_dur)

    if clip_end - clip_start < cfg.CLIP_MIN:
        clip_start = scene["start"]
        clip_end   = min(scene["end"], scene["start"] + cfg.CLIP_MIN)

    return clip_start, clip_end


def compute_crop(scene: dict, cfg: PipelineConfig, aspect: float = 1.0) -> dict:
    """Compute crop rect (w/h/x/y) in post-rotation coords for target aspect.

    `aspect` = out_w / out_h. 1.0 = square, 0.5625 = 9:16, 1.778 = 16:9.
    Crop is the largest rect with that aspect that fits inside the scene,
    scaled down by ZOOM_FACTOR, centered on (subject_x, subject_y).
    """
    eff_w = float(scene["eff_w"])
    eff_h = float(scene["eff_h"])
    subj_x = float(scene["subject_x"])
    subj_y = float(scene["subject_y"])

    # Largest rect with target aspect that fits inside the scene.
    if eff_w / eff_h > aspect:
        # scene is wider than target — height-limited
        max_h = eff_h
        max_w = eff_h * aspect
    else:
        max_w = eff_w
        max_h = eff_w / aspect

    cw = int(max_w * cfg.ZOOM_FACTOR)
    ch = int(max_h * cfg.ZOOM_FACTOR)

    cx = int(np.clip(subj_x - cw / 2, 0, eff_w - cw))
    cy = int(np.clip(subj_y - ch / 2, 0, eff_h - ch))
    return {"w": cw, "h": ch, "x": cx, "y": cy}
