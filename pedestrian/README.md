# ACTS Pedestrian: counting & mapping (prototype)

Indoor pedestrian counting and movement mapping from CCTV, for mall and
building planning. It is the indoor counterpart of ACTS's travel-demand side:
instead of survey trips across a city, it measures how people move between
zones of a floor plan. It is a separate component: nothing here imports from
`core/`, `api/` or `gui/`.

## In the desktop app: Pedestrian Twin

The pipeline also runs inside ACTS (**Pedestrian Twin** button on the map
screen), built for one fixed camera that sees several floors, such as a mall
atrium:

1. Choose a video (a fixed CCTV view).
2. Say how many floors are in view (1 to 6).
3. Outline each floor's walkable area in the still frame (4 or more points;
   drag points to adjust), and give its rough real size in metres. Optional:
   zones (visits, dwell) and counting lines (crossings each way).
4. **Start monitoring.** The annotated feed, people on each floor now, a
   running chart and the floor plans side by side update live. Stop at any
   time; the analytics still run on what was seen.

A person is placed on the floor whose outline contains the bottom-centre of
their box (their feet). Outlines can overlap on screen, for example a lower
floor seen through a void; the smaller outline wins. Each outline is reduced to
four corners, mapped onto a width × depth rectangle in metres. That gives the
floor plan, walking speeds and densities.

Results are per floor:
- share of person-time ("which floor holds people")
- people present over time
- people tracked, visits and dwell
- peak density and walking speed
- heatmaps and walking paths
- moves between floors
- zone and counting-line tables
- a manual-count check

Every run writes CSVs, `summary.json` and the head-blurred `annotated.mp4` to
`Documents\ACTS Pedestrian\<date>_<video>\`.

The engine is [`engine/acts_pedestrian.py`](engine/acts_pedestrian.py): a
command-line program that the app runs as a child process (`check`, `probe
VIDEO`, `run CONFIG.json`). It streams one JSON event per line on stdout. It
needs a Python with ultralytics, torch, OpenCV and pandas. Pick it once with
the engine button at the top right of the window. Alternatively, set
`ACTS_PED_PYTHON`, or create `pedestrian/.venv`.

On a fixed camera, BoT-SORT's camera-motion compensation is switched off. It
only costs time there: about 23 fps with it and 40 fps without, for yolo26m on
1080p with an RTX 5060.

## The notebook

`Pedestrian_Counting_Mapping_V1.ipynb` runs on Google Colab (T4) or local
Jupyter. Out of the box it runs on a public shopping-centre clip (CAVIAR, see
below), so the whole pipeline can be tried before any mall footage exists.

```
CCTV video → person detector → tracker → foot point → floor-plan homography
          → trajectories in metres → line counts · zone visits & dwell ·
            occupancy · zone-to-zone OD / desire lines · heatmap · ACTS OD export
```

Tested end to end on 2026-12-08 on two CAVIAR corridor clips (RTX 5060 laptop
GPU): yolo26m + BoT-SORT at about 30 fps, yolo26n + ByteTrack at about 45 fps,
with all outputs written. The counts have **not** been checked against a hand
count yet. Do that (section 9 of the notebook) before quoting any number.

## Choice of detector and tracker

| Option | Use when | Notes |
|---|---|---|
| **YOLO26 (n/s/m/l)** | default | Current Ultralytics generation, already used in the DAAN notebooks. `m` balances speed and accuracy. |
| **RT-DETR-L** | crowded scenes, small or distant people | Most accurate in the 2026 indoor and MOT benchmarks below, about 3× slower. |
| YOLO11 | compatibility | Previous generation. |
| **BoT-SORT** (default) / ByteTrack | tracking | Benchmarks find detector choice matters more than tracker choice. BoT-SORT handles camera shake better. |
| Point-based crowd counters (P2PNet, APGCC) | very dense crowds (events, queues) | Count heads per frame without tracks. Not in V1. P2PNet has official code. APGCC over-counts in sparse scenes. |

Evidence:
- [IndoorCrowd (CVPR 2026 workshop)](https://openaccess.thecvf.com/content/CVPR2026W/DataCV/html/Nae_IndoorCrowd_A_Multi-Scene_Dataset_for_Human_Detection_Segmentation_and_Tracking_CVPRW_2026_paper.html)
  compares YOLOv8n, YOLO26n and RT-DETR-L with ByteTrack, BoT-SORT and OC-SORT
  indoors. RT-DETR-L had the best accuracy; the detector mattered more than the
  tracker. The data is on [Hugging Face](https://huggingface.co/datasets/sebnae/IndoorCrowd).
- [Detector architecture, scale and density in multi-pedestrian tracking (arXiv 2610.19369)](https://arxiv.org/pdf/2610.19369)
  covers YOLO11, RT-DETR and YOLO26 on MOT17, MOT20 and SOMPT22. RT-DETR leads
  on HOTA, and YOLO26-L gives the best quality for its speed.
- Fine-tuning data for dense crowds: [CrowdHuman (YOLO format)](https://platform.ultralytics.com/juliet-heath/datasets/crowdhuman-yolo-full).
  Point counters: [P2PNet](https://arxiv.org/abs/2107.12746), [APGCC](https://arxiv.org/pdf/2405.10589),
  and the [HAJJv2 zero-shot benchmark](https://arxiv.org/pdf/2607.07322).

## Test data: public mall footage and maps

No public CCTV footage of a Philippine mall was found, and none should be
scraped. Real footage has to come from the mall under an agreement (see
Privacy). For prototyping:

| Dataset | What it is | Licence | Fit |
|---|---|---|---|
| **[CAVIAR, 2nd set](https://homepages.inf.ed.ac.uk/rbf/CAVIARDATA1/)** | Lisbon shopping-centre corridor, 2 synchronised views, 384×288, 25 fps, with a **published floor calibration** | CC BY-SA. Credit "EC Funded CAVIAR project/IST 2001 37540" | **Used as the notebook demo.** Old and low resolution, but real mall CCTV with ground truth. |
| [Mall dataset (CUHK)](https://personal.ie.cuhk.edu.hk/~ccloy/downloads_mall_dataset.html) | 2,000 frames from a mall surveillance camera, every head annotated, with perspective map | Research only, not commercial | Ground truth for checking **counts**. |
| [ATC shopping center (ATR, Osaka)](https://dil.atr.jp/crest2010_HRI/ATC_dataset/) | About 1 year of tracked pedestrian **trajectories** with an occupancy-grid **map** of the mall | Check the page. The group subset is research only. | No video, but ideal for building and stress-testing the **analytics and mapping** at mall scale. |
| [MMPTRACK](https://iccv2021-mmp.github.io/subpage/dataset.html) | Multi-camera indoor "retail" set with full camera calibration and top-down ground truth | Research only, agreement required | For the **multi-camera** step (V2). |

**Floor plans.** No official floor plan was found for any Quezon City mall.
[Malls.com](https://www.malls.com/city/quezon-city/) has third-party
directory maps (SM North EDSA, Ayala Malls Vertis North and others), good
enough for a mock-up but not to scale. For the real study, ask the mall's
engineering or admin office for the CAD or fire-exit plan of the covered
floor. The notebook needs only an image and one known length to set the
scale (`PLAN_M_PER_PX`).

## Privacy

Mall CCTV is personal data under the Data Privacy Act.
[NPC Circular No. 2024-02](https://privacy.gov.ph/wp-content/uploads/2024/08/NPC-Circular-No.-2024-02-CCTV-Systems.pdf)
treats the capture, use, retention and destruction of CCTV footage as
processing, and defines masking, such as blurring faces. Work under a written
data-sharing agreement with the mall. Keep raw video out of git (see
`.gitignore`) and off shared drives. Share only the CSVs, which contain no
images, and the head-blurred `annotated.mp4`.

## V1 limits and next steps

1. **Validate** each camera against a 5–10 minute hand count (notebook §9).
2. **Multi-camera fusion.** Merge per-camera tracks on the shared floor plan
   (position and time where cameras overlap, appearance re-ID where they
   don't) to get mall-wide paths without double counting.
3. **Several floor levels.** Run one calibration per level, and treat
   escalators and lifts as zones that link the levels.
4. **Into ACTS.** `acts_od.csv` already uses the GUI's Origin-Destination
   columns once `GEOREF_POINTS` is set. A GUI layer for indoor heatmaps would
   come after that.
