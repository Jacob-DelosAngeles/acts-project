#!/usr/bin/env python3
"""ACTS pedestrian engine: multi-floor pedestrian counting from one camera.

The desktop app (gui/src/main/pedestrian.js) runs this as a child process.
Every message to the app is one JSON object per line on stdout; library
chatter goes to stderr, so the event stream is never corrupted.

Commands:
  check                    Report whether the detector stack is installed.
  probe VIDEO              Video size, fps, length and one still frame.
  run CONFIG.json          Detect + track, stream live positions per floor,
                           then write the analytics to the config's out_dir.
                           A line "stop" on stdin ends the run early; the
                           analytics still run on what was processed.

Each floor is drawn in the camera view as four corners. Those corners map to
a W x D metre rectangle (the floor plan), so the bottom-centre of each
person's box (their feet) lands at a position on that floor in metres.
"""

import argparse
import base64
import json
import os
import sys
import threading
import time

# Keep stdout for events only. Ultralytics, torch and pandas print freely.
EVENT_OUT = sys.stdout
sys.stdout = sys.stderr

# Floor colours, in order: the ACTS dataviz categorical palette (slots 1-6).
FLOOR_HEX = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17"]
OFF_FLOOR_BGR = (170, 170, 170)

DEFAULTS = {
    "model": "yolo26m.pt",
    "tracker": "botsort.yaml",
    "conf": 0.30,
    "iou": 0.60,
    "imgsz": 960,
    "stride": 1,
    "device": "",
    "pace": "realtime",            # realtime | fast
    "start_sec": 0.0,
    "end_sec": 0.0,                # 0 = to the end
    "video_start": "",             # ISO wall-clock time of frame 0, optional
    "blur_heads": True,
    "save_video": True,
    "live_fps": 12.0,              # live feed frames per second sent to the app
    "live_max_w": 960,
    "video_max_w": 1280,           # annotated.mp4 width cap (encoding cost)
    "bottom_margin_frac": 0.02,    # feet within this of the frame bottom are cut off
    "drop_clipped_feet": True,
    "min_floor_run_sec": 0.5,      # shorter floor flips are treated as noise
    "min_track_sec": 1.0,
    "max_speed_ms": 3.5,
    "smooth_window": 5,
    "min_zone_dwell_sec": 1.0,
    "line_debounce_sec": 1.0,
    "occupancy_bin_sec": 5,
    "heatmap_cell_m": 0.5,
    "plan_margin_m": 0.5,          # tolerance outside the floor rectangle
    "floors": [],                  # [{name, poly:[[u,v]x4], width_m, depth_m}]
    "zones": [],                   # [{name, poly:[[u,v]...]}]  camera pixels
    "lines": [],                   # [{name, a:[u,v], b:[u,v]}] camera pixels
}


def emit(obj):
    EVENT_OUT.write(json.dumps(obj, separators=(",", ":"), default=_jsonable))
    EVENT_OUT.write("\n")
    EVENT_OUT.flush()


def _jsonable(o):
    import numpy as np

    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.floating):
        return None if not np.isfinite(o) else float(o)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    return str(o)


def hex_to_bgr(h):
    h = h.lstrip("#")
    return (int(h[4:6], 16), int(h[2:4], 16), int(h[0:2], 16))


# ── check / probe ────────────────────────────────────────────────────────


def cmd_check():
    info, missing = {"python": sys.version.split()[0]}, []
    for mod in ("numpy", "cv2", "pandas", "torch", "ultralytics"):
        try:
            m = __import__(mod)
            info[mod] = getattr(m, "__version__", "?")
        except Exception as exc:  # noqa: BLE001 - report any import failure
            missing.append(f"{mod} ({exc.__class__.__name__})")
    if "torch" in info:
        import torch

        info["cuda"] = bool(torch.cuda.is_available())
        if info["cuda"]:
            info["gpu"] = torch.cuda.get_device_name(0)
    emit({"type": "check", "ok": not missing, "missing": missing, **info})


def cmd_probe(video):
    import cv2

    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        emit({"type": "error", "message": f"Could not open the video: {video}"})
        return 1
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    # A frame a little in, since some videos open on black.
    if n > 1:
        cap.set(cv2.CAP_PROP_POS_FRAMES, min(int(fps * 0.5), n - 1))
    ok, frame = cap.read()
    cap.release()
    if not ok:
        emit({"type": "error", "message": "The video has no readable frames."})
        return 1
    ok, jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 88])
    emit({
        "type": "probe", "width": w, "height": h, "fps": round(fps, 3),
        "frames": n, "duration": round(n / fps, 2) if n else None,
        "jpg": base64.b64encode(jpg.tobytes()).decode("ascii"),
    })
    return 0


# ── geometry ─────────────────────────────────────────────────────────────


def order_quad(pts):
    """Four clicked corners as far-left, far-right, near-right, near-left.

    "Far" is the pair higher up in the image. The plan keeps that edge at its
    top, so the plan reads the same way round as the camera view.
    """
    import numpy as np

    p = np.asarray(pts, dtype=np.float64)
    by_v = p[np.argsort(p[:, 1])]
    far = by_v[:2][np.argsort(by_v[:2, 0])]
    near = by_v[2:][np.argsort(by_v[2:, 0])]
    return np.array([far[0], far[1], near[1], near[0]])


def outline_quad(poly):
    """The four corners that stand for a floor outline of any shape.

    Four points are used as drawn. A longer outline (an L or a walkway
    around a void) is reduced to the quadrilateral that best follows its
    convex hull; that quad is what maps onto the W x D plan rectangle.
    """
    import cv2
    import numpy as np

    p = np.asarray(poly, dtype=np.float32)
    if len(p) == 4:
        return order_quad(p)
    hull = cv2.convexHull(p)
    peri = cv2.arcLength(hull, True)
    for frac in np.linspace(0.005, 0.2, 40):
        approx = cv2.approxPolyDP(hull, frac * peri, True)
        if len(approx) == 4:
            return order_quad(approx.reshape(-1, 2))
        if len(approx) < 4:
            break
    h = hull.reshape(-1, 2)
    s, d = h.sum(axis=1), h[:, 0] - h[:, 1]
    return order_quad([h[s.argmin()], h[d.argmax()], h[s.argmax()],
                       h[d.argmin()]])


class Floor:
    def __init__(self, i, spec):
        import cv2
        import numpy as np

        self.i = i
        self.name = str(spec.get("name") or f"Floor {i + 1}")
        self.w = float(spec.get("width_m") or 20.0)
        self.d = float(spec.get("depth_m") or 10.0)
        if len(spec.get("poly", [])) < 4:
            raise ValueError(f"{self.name}: its outline needs at least 4 "
                             "points")
        self.poly = np.asarray(spec["poly"], dtype=np.float64)
        self.quad = outline_quad(self.poly)
        dst = np.array([[0, 0], [self.w, 0], [self.w, self.d], [0, self.d]],
                       dtype=np.float32)
        self.H = cv2.getPerspectiveTransform(self.quad.astype(np.float32), dst)
        self.contour = self.poly.astype(np.float32).reshape(-1, 1, 2)
        self.area_px = poly_area(self.poly)
        self.plan_poly = self.to_plan(self.poly)
        self.area_m2 = poly_area(self.plan_poly)
        lo = np.minimum(self.plan_poly.min(axis=0), 0)
        hi = np.maximum(self.plan_poly.max(axis=0), [self.w, self.d])
        self.extent = (float(lo[0]), float(lo[1]), float(hi[0]), float(hi[1]))
        self.bgr = hex_to_bgr(FLOOR_HEX[i % len(FLOOR_HEX)])

    def contains(self, u, v):
        import cv2

        return cv2.pointPolygonTest(self.contour, (float(u), float(v)), False) >= 0

    def to_plan(self, uv):
        import cv2
        import numpy as np

        uv = np.asarray(uv, dtype=np.float64).reshape(-1, 1, 2)
        if not len(uv):
            return np.zeros((0, 2))
        return cv2.perspectiveTransform(uv, self.H).reshape(-1, 2)


def floor_at(floors, u, v):
    """The floor under a foot point. Outlines can overlap on screen (a lower
    level seen through a void); the smallest outline is the most specific."""
    hits = [f for f in floors if f.contains(u, v)]
    return min(hits, key=lambda f: f.area_px).i if hits else -1


def poly_area(p):
    import numpy as np

    p = np.asarray(p, dtype=np.float64)
    return 0.5 * abs(np.dot(p[:, 0], np.roll(p[:, 1], 1))
                     - np.dot(p[:, 1], np.roll(p[:, 0], 1)))


def side(a, b, p):
    import numpy as np

    p = np.atleast_2d(p)
    return np.sign((b[0] - a[0]) * (p[:, 1] - a[1])
                   - (b[1] - a[1]) * (p[:, 0] - a[0]))


def segment_crosses(a, b, p, q):
    """Whether step p->q crosses segment a-b (not just its extension)."""
    s1 = side(a, b, [p, q])
    if s1[0] == 0 or s1[1] == 0 or s1[0] == s1[1]:
        return 0
    s2 = side(p, q, [a, b])
    if s2[0] == s2[1]:
        return 0
    return int(s1[1])  # +1 forward, -1 backward


# ── detection ────────────────────────────────────────────────────────────


def fixed_camera_tracker(name, out_dir):
    """BoT-SORT without camera-motion compensation.

    BoT-SORT estimates camera motion with optical flow on every full frame,
    which halves throughput on 1080p video. A CCTV camera does not move, so
    the step only costs time. ByteTrack has no such step and is used as is.
    """
    import yaml
    import ultralytics

    if os.path.basename(name) != "botsort.yaml":
        return name
    src = os.path.join(os.path.dirname(ultralytics.__file__), "cfg",
                       "trackers", "botsort.yaml")
    with open(src, encoding="utf-8") as fh:
        spec = yaml.safe_load(fh)
    spec["gmc_method"] = "none"
    path = os.path.join(out_dir, "tracker_fixed_camera.yaml")
    with open(path, "w", encoding="utf-8") as fh:
        yaml.safe_dump(spec, fh)
    return path


def load_detector(name):
    from ultralytics import RTDETR
    from ultralytics import YOLO

    model = RTDETR(name) if "rtdetr" in os.path.basename(name).lower() \
        else YOLO(name)
    names = {int(k): str(v).lower() for k, v in model.names.items()}
    person = [k for k, v in names.items()
              if v in ("person", "pedestrian", "people")]
    return model, (person or None)


def blur_heads(img, boxes):
    import cv2

    for x1, y1, x2, y2 in boxes.astype(int):
        x1, y1 = max(x1, 0), max(y1, 0)
        x2 = min(x2, img.shape[1])
        y2 = min(y1 + max((y2 - y1) // 3, 4), img.shape[0])
        if x2 - x1 > 2 and y2 - y1 > 2:
            k = max(3, ((x2 - x1) // 3) | 1)
            img[y1:y2, x1:x2] = cv2.GaussianBlur(img[y1:y2, x1:x2], (k, k), 0)
    return img


def draw_overlay(img, floors, zones, lines, k=1.0):
    """Floor outlines, zones and counting lines; k scales video pixels to
    the (possibly smaller) image being drawn on."""
    import cv2
    import numpy as np

    t = max(1, int(round(img.shape[1] / 640)))
    fs = img.shape[1] / 2000
    for f in floors:
        cv2.polylines(img, [(f.poly * k).astype(np.int32)], True, f.bgr, t,
                      cv2.LINE_AA)
        x, y = (f.quad[0] * k).astype(int)
        cv2.putText(img, f.name, (x + 6, y + int(40 * fs)),
                    cv2.FONT_HERSHEY_SIMPLEX, fs, f.bgr, t, cv2.LINE_AA)
    for z in zones:
        cv2.polylines(img, [(np.asarray(z["poly"]) * k).astype(np.int32)],
                      True, (255, 255, 255), t, cv2.LINE_AA)
    for ln in lines:
        a = tuple(int(v * k) for v in ln["a"])
        b = tuple(int(v * k) for v in ln["b"])
        cv2.line(img, a, b, (255, 255, 255), t + 1, cv2.LINE_AA)
        cv2.putText(img, ln["name"], (a[0] + 4, a[1] - 6),
                    cv2.FONT_HERSHEY_SIMPLEX, fs * 0.9, (255, 255, 255), t,
                    cv2.LINE_AA)


def cmd_run(config_path):
    import cv2
    import numpy as np
    import pandas as pd

    with open(config_path, encoding="utf-8") as fh:
        cfg = {**DEFAULTS, **json.load(fh)}
    out_dir = cfg["out_dir"]
    os.makedirs(out_dir, exist_ok=True)

    floors = [Floor(i, s) for i, s in enumerate(cfg["floors"])]
    if not floors:
        raise ValueError("Draw at least one floor first.")
    zones = [z for z in cfg["zones"] if len(z.get("poly", [])) >= 3]
    lines = [ln for ln in cfg["lines"] if ln.get("a") and ln.get("b")]
    zone_contours = [np.asarray(z["poly"], np.float32).reshape(-1, 1, 2)
                     for z in zones]

    stop = threading.Event()

    def watch_stdin():
        for raw in sys.stdin:
            if raw.strip() == "stop":
                stop.set()
                return

    threading.Thread(target=watch_stdin, daemon=True).start()

    cap = cv2.VideoCapture(cfg["video"])
    if not cap.isOpened():
        raise ValueError(f"Could not open the video: {cfg['video']}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    n_meta = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    fw = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    fh_ = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    stride = max(1, int(cfg["stride"]))
    start_f = int(round(float(cfg["start_sec"]) * fps))
    end_f = int(round(float(cfg["end_sec"]) * fps)) \
        if float(cfg["end_sec"]) > 0 else None
    last_f = min(end_f or n_meta, n_meta) if n_meta else end_f
    if start_f:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_f)

    emit({"type": "status", "message": f"Loading {cfg['model']}…"})
    model, person_classes = load_detector(cfg["model"])
    tracker = fixed_camera_tracker(cfg["tracker"], out_dir)

    vs = min(1.0, float(cfg["video_max_w"]) / fw)
    vid_size = (int(round(fw * vs)), int(round(fh_ * vs)))
    writer = None
    if cfg["save_video"]:
        writer = cv2.VideoWriter(
            os.path.join(out_dir, "annotated.mp4"),
            cv2.VideoWriter_fourcc(*"mp4v"), fps / stride, vid_size)

    emit({
        "type": "started", "fps": fps, "frames": n_meta, "width": fw,
        "height": fh_, "start_frame": start_f, "last_frame": last_f,
        "floors": [{"name": f.name, "width_m": f.w, "depth_m": f.d,
                    "area_m2": round(f.area_m2, 1), "extent": f.extent,
                    "plan_poly": f.plan_poly.round(2).tolist()}
                   for f in floors],
        "out_dir": out_dir,
    })

    det_csv = os.path.join(out_dir, "detections.csv")
    if os.path.exists(det_csv):
        os.remove(det_csv)
    cols = ["frame", "t_sec", "time", "track_id", "conf", "x1", "y1", "x2",
            "y2", "foot_u", "foot_v", "foot_clipped", "floor", "x_m", "y_m",
            "zone"]
    t0_wall = pd.Timestamp(cfg["video_start"]) if cfg["video_start"] \
        else None

    rows, n_rows = [], 0

    def flush():
        nonlocal rows, n_rows
        if rows:
            pd.DataFrame(rows, columns=cols).to_csv(
                det_csv, mode="a", header=(n_rows == 0), index=False)
            n_rows += len(rows)
            rows = []

    # Live state, for the app only. The saved analytics are recomputed from
    # detections.csv afterwards, with cleaning the live view can't do.
    ema = {}                                    # tid -> (floor, x, y)
    seen = [set() for _ in floors]
    seen_any = set()
    last_side = {}                              # (tid, line) -> (sign, uv)
    line_counts = [[0, 0] for _ in lines]
    last_cross = {}                             # (tid, line) -> (t, dir)

    frame_idx, n_proc = start_f, 0
    tic = time.time()
    last_live = 0.0
    margin_v = fh_ * (1 - float(cfg["bottom_margin_frac"]))
    live_size = (int(round(fw * min(1.0, cfg["live_max_w"] / fw))),
                 int(round(fh_ * min(1.0, cfg["live_max_w"] / fw))))
    pace_rt = cfg["pace"] == "realtime"

    while not stop.is_set():
        ok, frame = cap.read()
        if not ok or (end_f is not None and frame_idx >= end_f):
            break
        if (frame_idx - start_f) % stride:
            frame_idx += 1
            continue
        t_sec = frame_idx / fps
        res = model.track(frame, persist=True, tracker=tracker,
                          classes=person_classes, conf=float(cfg["conf"]),
                          iou=float(cfg["iou"]), imgsz=int(cfg["imgsz"]),
                          device=cfg["device"] or None, verbose=False)[0]
        boxes = res.boxes
        xyxy = boxes.xyxy.cpu().numpy() if len(boxes) else np.zeros((0, 4))
        ids = boxes.id.int().cpu().numpy() if (
            boxes.id is not None and len(xyxy)) else np.zeros(0, int)
        confs = boxes.conf.cpu().numpy() if len(ids) else np.zeros(0)
        people, now = [], [0] * len(floors)
        box_floor = []
        for k in range(len(ids)):
            tid = int(ids[k])
            x1, y1, x2, y2 = (float(v) for v in xyxy[k])
            u, v = (x1 + x2) / 2, y2
            clipped = y2 >= margin_v
            fi = -1 if clipped else floor_at(floors, u, v)
            box_floor.append(fi)
            x_m = y_m = float("nan")
            if fi >= 0:
                x_m, y_m = floors[fi].to_plan([[u, v]])[0]
                prev = ema.get(tid)
                if prev and prev[0] == fi:
                    sx = 0.5 * x_m + 0.5 * prev[1]
                    sy = 0.5 * y_m + 0.5 * prev[2]
                else:
                    sx, sy = x_m, y_m
                ema[tid] = (fi, sx, sy)
                now[fi] += 1
                seen[fi].add(tid)
                seen_any.add(tid)
                people.append({"id": tid, "f": fi, "x": round(sx, 2),
                               "y": round(sy, 2)})
            zone = ""
            for z, c in zip(zones, zone_contours):
                if cv2.pointPolygonTest(c, (u, v), False) >= 0:
                    zone = z["name"]
                    break
            if not clipped:
                for li, ln in enumerate(lines):
                    key = (tid, li)
                    prev = last_side.get(key)
                    if prev is not None:
                        d = segment_crosses(ln["a"], ln["b"], prev, (u, v))
                        if d:
                            lc = last_cross.get(key)
                            if lc and lc[1] != d and \
                                    t_sec - lc[0] < cfg["line_debounce_sec"]:
                                line_counts[li][0 if lc[1] > 0 else 1] -= 1
                                last_cross.pop(key)
                            else:
                                line_counts[li][0 if d > 0 else 1] += 1
                                last_cross[key] = (t_sec, d)
                    last_side[key] = (u, v)
            rows.append({
                "frame": frame_idx, "t_sec": round(t_sec, 3),
                "time": (t0_wall + pd.Timedelta(seconds=t_sec)).isoformat()
                if t0_wall is not None else "",
                "track_id": tid, "conf": round(float(confs[k]), 3),
                "x1": round(x1, 1), "y1": round(y1, 1), "x2": round(x2, 1),
                "y2": round(y2, 1), "foot_u": round(u, 1),
                "foot_v": round(v, 1), "foot_clipped": bool(clipped),
                "floor": fi, "x_m": round(float(x_m), 3),
                "y_m": round(float(y_m), 3), "zone": zone,
            })

        want_live = time.time() - last_live >= 1.0 / float(cfg["live_fps"])
        vis = None
        if writer is not None or want_live:
            # Shrink first, then blur and draw on the small copy: the work
            # scales with the pixels touched.
            vis = cv2.resize(frame, vid_size, interpolation=cv2.INTER_LINEAR) \
                if vs < 1 else frame.copy()
            sb = xyxy * vs
            if cfg["blur_heads"] and len(sb):
                vis = blur_heads(vis, sb)
            draw_overlay(vis, floors, zones, lines, k=vs)
            th = max(1, int(round(vis.shape[1] / 640)))
            for k in range(len(ids)):
                x1, y1, x2, y2 = sb[k].astype(int)
                c = floors[box_floor[k]].bgr if box_floor[k] >= 0 \
                    else OFF_FLOOR_BGR
                cv2.rectangle(vis, (x1, y1), (x2, y2), c, th)
                cv2.circle(vis, (int((x1 + x2) / 2), y2), 2 + th, c, -1)
                cv2.putText(vis, str(int(ids[k])), (x1, max(y1 - 5, 12)),
                            cv2.FONT_HERSHEY_SIMPLEX, vis.shape[1] / 2600, c,
                            th, cv2.LINE_AA)
            if writer is not None:
                writer.write(vis)

        n_proc += 1
        if n_proc % 300 == 0:
            flush()

        if want_live:
            last_live = time.time()
            small = vis if vis.shape[1] <= live_size[0] else cv2.resize(
                vis, live_size, interpolation=cv2.INTER_LINEAR)
            ok, jpg = cv2.imencode(".jpg", small,
                                   [cv2.IMWRITE_JPEG_QUALITY, 78])
            span = (last_f - start_f) if last_f else 0
            emit({
                "type": "tick", "t": round(t_sec, 3), "frame": frame_idx,
                "progress": round((frame_idx - start_f) / span, 4)
                if span else None,
                "fps": round(n_proc / max(time.time() - tic, 1e-6), 1),
                "people": people, "now": now,
                "off_floor": int(len(ids) - sum(now)),
                "unique": [len(s) for s in seen], "unique_all": len(seen_any),
                "lines": line_counts,
                "jpg": base64.b64encode(jpg.tobytes()).decode("ascii")
                if ok else None,
            })

        if pace_rt:
            ahead = (frame_idx - start_f) / fps - (time.time() - tic)
            if ahead > 0:
                time.sleep(ahead)
        frame_idx += 1

    stopped = stop.is_set()
    flush()
    cap.release()
    if writer is not None:
        writer.release()
    elapsed = time.time() - tic
    emit({"type": "status",
          "message": f"Detection done: {n_proc} frames in {elapsed:.0f} s. "
                     "Computing the analytics…"})

    setup = {k: cfg[k] for k in cfg if k not in ("out_dir",)}
    setup["floors_resolved"] = [
        {"name": f.name, "width_m": f.w, "depth_m": f.d,
         "outline_px": f.poly.tolist(),
         "plan_corners_px_far_left_far_right_near_right_near_left":
             f.quad.tolist(),
         "outline_plan_m": f.plan_poly.round(3).tolist()}
        for f in floors]
    with open(os.path.join(out_dir, "setup.json"), "w", encoding="utf-8") as fh:
        json.dump(setup, fh, indent=2)

    meta = {"fps": fps, "stride": stride, "width": fw, "height": fh_,
            "start_frame": start_f, "end_frame": frame_idx,
            "frames_processed": n_proc, "elapsed_sec": round(elapsed, 1),
            "stopped_early": stopped, "detections": n_rows}
    summary = analyze(det_csv, cfg, meta, floors, zones, lines)
    summary["meta"] = meta
    summary["out_dir"] = out_dir
    with open(os.path.join(out_dir, "summary.json"), "w",
              encoding="utf-8") as fh:
        json.dump(summary, fh, indent=1, default=_jsonable)
    summary["files"] = sorted(os.listdir(out_dir))
    emit({"type": "done", "summary": summary})
    return 0


# ── analytics (the notebook's section 6, per floor) ──────────────────────


def analyze(det_csv, cfg, meta, floors, zones, lines):
    import numpy as np
    import pandas as pd

    out = cfg["out_dir"]
    fps, stride = meta["fps"], meta["stride"]
    dt = stride / fps
    span_sec = max((meta["end_frame"] - meta["start_frame"]) / fps, dt)
    names = [f.name for f in floors]
    empty = {
        "floors": [{"floor": n, "area_m2": round(f.area_m2, 1),
                    "unique_people": 0,
                    "visits": 0, "person_seconds": 0.0, "share_pct": 0.0,
                    "mean_present": 0.0, "peak_present": 0,
                    "peak_density_per_m2": 0.0, "median_dwell_sec": None,
                    "p90_dwell_sec": None, "median_walk_speed_ms": None}
                   for n, f in zip(names, floors)],
        "transitions": {"floors": names,
                        "matrix": [[0] * len(names) for _ in names]},
        "zones": [], "zone_od": {"zones": [z["name"] for z in zones],
                                 "matrix": []},
        "lines": [{"line": ln["name"], "forward": 0, "backward": 0,
                   "total": 0} for ln in lines],
        "series": {"t": [], "present": [[] for _ in floors]},
        "heatmaps": [], "trajectories": [[] for _ in floors],
        "totals": {"raw_track_ids": 0, "people_on_floors": 0,
                   "analysed_sec": round(span_sec, 1)},
    }
    if not os.path.exists(det_csv):
        return empty
    det = pd.read_csv(det_csv, keep_default_na=False,
                      na_values={"x_m": [""], "y_m": [""]})
    if det.empty:
        return empty
    det["zone"] = det["zone"].astype(str)
    raw_ids = int(det.track_id.nunique())
    if cfg["drop_clipped_feet"]:
        det = det[~det.foot_clipped.astype(bool)]

    # ---- per-track floor runs; short flips (railings, occlusion) dropped
    on = det[det.floor >= 0].sort_values(["track_id", "frame"]).copy()
    on["run"] = (on.floor != on.groupby("track_id").floor.shift()) | \
        (on.track_id != on.track_id.shift())
    on["run"] = on.run.cumsum()
    run_len = on.groupby("run").t_sec.agg(lambda s: s.iloc[-1] - s.iloc[0]
                                          + dt)
    on = on[on.run.map(run_len) >= float(cfg["min_floor_run_sec"])]

    margin = float(cfg["plan_margin_m"])
    win = int(cfg["smooth_window"])
    max_v = float(cfg["max_speed_ms"])

    def clean(g):
        x0, y0, x1, y1 = floors[int(g.floor.iloc[0])].extent
        g = g.sort_values("t_sec").copy()
        g["x"] = g.x_m.rolling(win, center=True, min_periods=1).median()
        g["y"] = g.y_m.rolling(win, center=True, min_periods=1).median()
        g = g[(g.x >= x0 - margin) & (g.x <= x1 + margin)
              & (g.y >= y0 - margin) & (g.y <= y1 + margin)]
        for _ in range(3):
            if len(g) < 2:
                break
            step = np.hypot(g.x.diff(), g.y.diff()) / g.t_sec.diff()
            bad = step > max_v
            if not bad.any():
                break
            g = g[~bad]
        g["x"] = g.x.clip(x0, x1)
        g["y"] = g.y.clip(y0, y1)
        return g

    parts = [clean(g) for _, g in on.groupby("run")]
    tracks = pd.concat([p for p in parts if len(p)], ignore_index=True) \
        if parts else pd.DataFrame(columns=list(on.columns) + ["x", "y"])
    if len(tracks):
        dur = tracks.groupby("track_id").t_sec.agg(lambda s: s.max() - s.min()
                                                   + dt)
        tracks = tracks[tracks.track_id.map(dur)
                        >= float(cfg["min_track_sec"])].copy()
    if tracks.empty:
        empty["totals"]["raw_track_ids"] = raw_ids
        return empty
    tracks["floor"] = tracks.floor.astype(int)
    tracks["floor_name"] = tracks.floor.map(dict(enumerate(names)))
    g_run = tracks.groupby("run")
    tracks["speed_ms"] = np.hypot(g_run.x.diff(), g_run.y.diff()) / \
        g_run.t_sec.diff()

    # ---- floor visits: runs of one floor; a short gap on the same floor
    # still counts as one visit
    visits = []
    for tid, g in tracks.sort_values("t_sec").groupby("track_id"):
        seq = []
        for _, r in g.groupby((g.floor != g.floor.shift()).cumsum()):
            fl, t_in, t_out = int(r.floor.iloc[0]), r.t_sec.iloc[0], \
                r.t_sec.iloc[-1] + dt
            if seq and seq[-1]["floor_i"] == fl:
                seq[-1]["t_out"] = t_out
            else:
                seq.append({"track_id": tid, "floor_i": fl,
                            "floor": names[fl], "t_in": t_in, "t_out": t_out})
        visits.extend(seq)
    visits = pd.DataFrame(visits, columns=["track_id", "floor_i", "floor",
                                           "t_in", "t_out"])
    visits["dwell_sec"] = visits.t_out - visits.t_in

    per_frame = tracks.groupby(["frame", "floor"]).track_id.nunique() \
        .unstack(fill_value=0).reindex(columns=range(len(floors)),
                                       fill_value=0)
    total_ps = float(len(tracks) * dt)
    floor_rows = []
    for f in floors:
        t = tracks[tracks.floor == f.i]
        v = visits[visits.floor_i == f.i]
        ps = float(len(t) * dt)
        walk = t.speed_ms[(t.speed_ms > 0.5) & np.isfinite(t.speed_ms)]
        peak = int(per_frame[f.i].max()) if len(per_frame) else 0
        floor_rows.append({
            "floor": f.name, "area_m2": round(f.area_m2, 1),
            "unique_people": int(t.track_id.nunique()), "visits": len(v),
            "person_seconds": round(ps, 1),
            "share_pct": round(100 * ps / total_ps, 1) if total_ps else 0.0,
            "mean_present": round(ps / span_sec, 2),
            "peak_present": peak,
            "peak_density_per_m2": round(peak / max(f.area_m2, 1e-6), 3),
            "median_dwell_sec": round(float(v.dwell_sec.median()), 1)
            if len(v) else None,
            "p90_dwell_sec": round(float(v.dwell_sec.quantile(0.9)), 1)
            if len(v) else None,
            "median_walk_speed_ms": round(float(walk.median()), 2)
            if len(walk) else None,
        })
    floor_summary = pd.DataFrame(floor_rows)

    trans = pd.DataFrame(0, index=names, columns=names)
    for _, g in visits.sort_values("t_in").groupby("track_id"):
        z = g.floor.tolist()
        for a, b in zip(z, z[1:]):
            if a != b:
                trans.loc[a, b] += 1
    trans.index.name = "from \\ to"

    # ---- zones (camera polygons inside the floors)
    zone_names = [z["name"] for z in zones]
    zvis = []
    for tid, g in tracks.sort_values("t_sec").groupby("track_id"):
        seq = []
        for _, r in g.groupby((g.zone != g.zone.shift()).cumsum()):
            zn, t_in, t_out = r.zone.iloc[0], r.t_sec.iloc[0], \
                r.t_sec.iloc[-1] + dt
            if zn and t_out - t_in >= float(cfg["min_zone_dwell_sec"]):
                if seq and seq[-1]["zone"] == zn:
                    seq[-1]["t_out"] = t_out
                else:
                    seq.append({"track_id": tid, "zone": zn, "t_in": t_in,
                                "t_out": t_out})
        zvis.extend(seq)
    zvis = pd.DataFrame(zvis, columns=["track_id", "zone", "t_in", "t_out"])
    zvis["dwell_sec"] = zvis.t_out - zvis.t_in
    zone_rows = []
    for z in zones:
        p = np.asarray(z["poly"], np.float64)
        c = p.mean(axis=0)
        host = next((f for f in floors if f.contains(*c)), None)
        area = round(poly_area(host.to_plan(p)), 1) if host else None
        v = zvis[zvis.zone == z["name"]]
        zone_rows.append({
            "zone": z["name"], "floor": host.name if host else "",
            "area_m2": area, "visits": len(v),
            "unique_people": int(v.track_id.nunique()),
            "median_dwell_sec": round(float(v.dwell_sec.median()), 1)
            if len(v) else None,
            "p90_dwell_sec": round(float(v.dwell_sec.quantile(0.9)), 1)
            if len(v) else None,
        })
    zone_od = pd.DataFrame(0, index=zone_names, columns=zone_names)
    for _, g in zvis.sort_values("t_in").groupby("track_id"):
        z = g.zone.tolist()
        for a, b in zip(z, z[1:]):
            if a != b:
                zone_od.loc[a, b] += 1
    zone_od.index.name = "from \\ to"

    # ---- counting lines, on camera foot points (smoothed per track)
    cross = []
    deb = float(cfg["line_debounce_sec"])
    for tid, g in det.sort_values("t_sec").groupby("track_id"):
        g = g.copy()
        g["u"] = g.foot_u.rolling(win, center=True, min_periods=1).median()
        g["v"] = g.foot_v.rolling(win, center=True, min_periods=1).median()
        p = g[["u", "v"]].to_numpy()
        ts = g.t_sec.to_numpy()
        for ln in lines:
            kept = []
            for i in range(len(p) - 1):
                d = segment_crosses(ln["a"], ln["b"], p[i], p[i + 1])
                if not d:
                    continue
                c = {"track_id": tid, "line": ln["name"], "t_sec": ts[i + 1],
                     "direction": "forward" if d > 0 else "backward"}
                if kept and kept[-1]["direction"] != c["direction"] and \
                        c["t_sec"] - kept[-1]["t_sec"] < deb:
                    kept.pop()
                else:
                    kept.append(c)
            cross.extend(kept)
    cross = pd.DataFrame(cross, columns=["track_id", "line", "t_sec",
                                         "direction"])
    line_rows = []
    for ln in lines:
        c = cross[cross.line == ln["name"]]
        fwd = int((c.direction == "forward").sum())
        bwd = int((c.direction == "backward").sum())
        line_rows.append({"line": ln["name"], "forward": fwd,
                          "backward": bwd, "total": fwd + bwd})

    # ---- occupancy per bin (CSV) and a finer series for the charts
    bin_s = max(1, int(cfg["occupancy_bin_sec"]))
    tracks["bin"] = (tracks.t_sec // bin_s * bin_s).astype(int)
    occ = tracks.groupby("bin").agg(unique_people=("track_id", "nunique"))
    pf = tracks.groupby(["bin", "frame"]).track_id.nunique() \
        .groupby("bin").mean().rename("mean_present")
    occ = occ.join(pf)
    zo = tracks.groupby(["bin", "floor", "frame"]).track_id.nunique() \
        .groupby(["bin", "floor"]).mean().unstack(fill_value=0) \
        .reindex(columns=range(len(floors)), fill_value=0)
    zo.columns = [f"present_{n}" for n in names]
    occ = occ.join(zo).fillna(0).reset_index().rename(
        columns={"bin": "t_start_sec"})
    if cfg["video_start"]:
        occ.insert(1, "time", [(pd.Timestamp(cfg["video_start"])
                                + pd.Timedelta(seconds=float(s))).isoformat()
                               for s in occ.t_start_sec])

    series_bin = max(dt, 0.5, round(span_sec / 150, 1))
    pf_all = per_frame.reindex(range(meta["start_frame"], meta["end_frame"],
                                     stride), fill_value=0)
    sb = ((pf_all.index - meta["start_frame"]) / fps // series_bin
          * series_bin)
    ser = pf_all.groupby(sb).mean()
    series = {"t": [round(float(meta["start_frame"] / fps + t), 2)
                    for t in ser.index],
              "present": [[round(float(v), 2) for v in ser[f.i]]
                          for f in floors],
              "bin_sec": round(float(series_bin), 2)}

    # ---- heatmaps: person-seconds per m2 on each floor plan
    heatmaps = []
    for f in floors:
        ex0, ey0, ex1, ey1 = f.extent
        cell = max(float(cfg["heatmap_cell_m"]), max(ex1 - ex0, ey1 - ey0) / 150)
        nx = max(1, int(np.ceil((ex1 - ex0) / cell)))
        ny = max(1, int(np.ceil((ey1 - ey0) / cell)))
        t = tracks[tracks.floor == f.i]
        grid, _, _ = np.histogram2d(
            t.y, t.x, bins=[ny, nx],
            range=[[ey0, ey0 + ny * cell], [ex0, ex0 + nx * cell]])
        grid = grid * dt / (cell * cell)
        heatmaps.append({"floor": f.name, "cell_m": round(cell, 3),
                         "x0": round(ex0, 3), "y0": round(ey0, 3),
                         "nx": nx, "ny": ny,
                         "max": round(float(grid.max()), 3),
                         "grid": np.round(grid, 3).tolist()})
        pd.DataFrame(
            [(r, c, round(ex0 + (c + 0.5) * cell, 2),
              round(ey0 + (r + 0.5) * cell, 2),
              round(float(grid[r, c]), 4))
             for r in range(ny) for c in range(nx) if grid[r, c] > 0],
            columns=["row", "col", "x_m", "y_m", "person_sec_per_m2"],
        ).to_csv(os.path.join(out, f"heatmap_{_slug(f.name)}.csv"),
                 index=False)

    # ---- trajectories for the plan view (downsampled)
    traj = [[] for _ in floors]
    for _, g in tracks.groupby("run"):
        fi = int(g.floor.iloc[0])
        if len(traj[fi]) >= 400 or len(g) < 2:
            continue
        step = max(1, len(g) // 60)
        traj[fi].append({"id": int(g.track_id.iloc[0]),
                         "pts": g[["x", "y"]].iloc[::step].round(2)
                         .to_numpy().tolist()})

    # ---- save (same file names as the notebook where they mean the same)
    tracks.drop(columns=["bin", "run"]).to_csv(
        os.path.join(out, "tracks.csv"), index=False)
    visits.drop(columns=["floor_i"]).to_csv(
        os.path.join(out, "floor_visits.csv"), index=False)
    floor_summary.to_csv(os.path.join(out, "floor_summary.csv"), index=False)
    trans.to_csv(os.path.join(out, "floor_transitions.csv"))
    zvis.to_csv(os.path.join(out, "zone_visits.csv"), index=False)
    pd.DataFrame(zone_rows, columns=["zone", "floor", "area_m2", "visits",
                                     "unique_people", "median_dwell_sec",
                                     "p90_dwell_sec"]).to_csv(
        os.path.join(out, "zone_summary.csv"), index=False)
    zone_od.to_csv(os.path.join(out, "zone_od.csv"))
    cross.to_csv(os.path.join(out, "line_crossings.csv"), index=False)
    pd.DataFrame(line_rows, columns=["line", "forward", "backward", "total"]) \
        .to_csv(os.path.join(out, "line_counts.csv"), index=False)
    occ.to_csv(os.path.join(out, "occupancy.csv"), index=False)

    return {
        "floors": floor_rows,
        "transitions": {"floors": names,
                        "matrix": trans.to_numpy().tolist()},
        "zones": zone_rows,
        "zone_od": {"zones": zone_names, "matrix": zone_od.to_numpy().tolist()},
        "lines": line_rows,
        "series": series,
        "heatmaps": heatmaps,
        "trajectories": traj,
        "totals": {"raw_track_ids": raw_ids,
                   "people_on_floors": int(tracks.track_id.nunique()),
                   "analysed_sec": round(span_sec, 1)},
    }


def _slug(s):
    return "".join(c if c.isalnum() else "_" for c in s).strip("_").lower() \
        or "floor"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check")
    p = sub.add_parser("probe")
    p.add_argument("video")
    r = sub.add_parser("run")
    r.add_argument("config")
    a = ap.parse_args()
    try:
        if a.cmd == "check":
            cmd_check()
            return 0
        if a.cmd == "probe":
            return cmd_probe(a.video)
        return cmd_run(a.config)
    except Exception as exc:  # noqa: BLE001 - the app shows the message
        import traceback

        traceback.print_exc()
        emit({"type": "error", "message": f"{exc.__class__.__name__}: {exc}"})
        return 1


if __name__ == "__main__":
    sys.exit(main())
