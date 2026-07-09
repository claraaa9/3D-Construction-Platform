# 3DGS GraphDECO Execution Plan - 2026-07-03

## Decision

Use the official GraphDECO repository as the canonical 3D Gaussian Splatting reference:

`https://github.com/graphdeco-inria/gaussian-splatting`

This platform should treat GraphDECO training as an external CUDA worker lane, not as a local Apple Silicon job inside `server/platform-api.mjs`.

## Official Reference Facts

- The official repo is the authors' reference implementation for "3D Gaussian Splatting for Real-Time Radiance Field Rendering".
- The optimizer is a PyTorch + CUDA-extension pipeline.
- The official training entrypoint is:

```bash
python train.py -s <path to COLMAP or NeRF Synthetic dataset>
```

- The expected real-scene dataset shape is:

```text
<dataset>/
  images/
    <image files>
  sparse/
    0/
      cameras.bin
      images.bin
      points3D.bin
```

- For raw captures, GraphDECO provides `convert.py` to create undistorted COLMAP-ready data from images placed under `<dataset>/input`.
- Training produces a GraphDECO model directory. The Gaussian asset to hand to a viewer/export step is the trained point cloud PLY, not a native `.splat` file.

## Platform Boundary

The current Mac should orchestrate, store artifacts, and preview/package results. It should not directly:

- clone or build GraphDECO with submodules without explicit approval;
- install Conda/CUDA/C++ build dependencies;
- run `train.py` locally on Apple Silicon;
- download large benchmark datasets or pre-trained model bundles;
- pretend that a local plan artifact is a generated 3DGS result.

## Worker Contract

The first real 3DGS lane should keep the existing platform route shape:

```text
UploadedAsset[] + ProjectConfig -> WorkflowRun -> WorkerJob[] -> ResultAsset[]
```

Minimum external worker stages:

1. `gs-dataset-worker`
   - Input: uploaded photos or phone-video frames.
   - Output: `posed_dataset/` with `images/` and `sparse/0/*.bin`.
   - Tooling: COLMAP / GraphDECO `convert.py`.

2. `gs-train-worker`
   - Input: `posed_dataset/`.
   - Output: `graphdeco_model/`, `point_cloud.ply`, `training_log.json`, optional render metrics.
   - Tooling: GraphDECO `python train.py -s <dataset> -m <model_path>`.

3. `splat-package-worker`
   - Input: trained GraphDECO PLY or compatible splat asset.
   - Output: `viewer_manifest.json` now; later `viewer_bundle/` or compressed `.splat`.
   - Tooling: PlayCanvas SuperSplat bridge.

## Immediate Implementation Order

1. Update docs and UI copy so GraphDECO output is described as trained model / PLY, while `.splat` belongs to packaging/viewer export. Status: `DONE`.
2. Keep `graphdeco-3dgs` status as `external-required` until an NVIDIA/CUDA worker URL or machine exists. Status: `DONE`.
3. Keep `supersplat` as locally ready only for viewer manifest generation, not training. Status: `DONE`.
4. Add smoke coverage that `graphdeco-3dgs` returns a review/plan artifact and `supersplat` returns `viewer_manifest.json`. Status: `DONE`.
5. Define an external 3DGS worker API envelope before wiring any GPU machine. Status: `DONE for contract and mock smoke`.
6. Add a manual import path for completed GraphDECO outputs so real `point_cloud.ply` and optional `training_log.json` can enter the same run artifact contract before a CUDA worker exists. Status: `DONE`.
7. Add a worker-side GraphDECO scaffold that can be deployed to a CUDA machine and connected through `GRAPHDECO_3DGS_API_URL`. Status: `DONE for scaffold, TODO for real CUDA deployment`.

## Implemented Platform Contract

The Platform API now supports the first external worker layer:

- `GRAPHDECO_3DGS_API_URL`: marks `graphdeco-3dgs` as ready and calls the external worker.
- `GRAPHDECO_3DGS_TRAIN_PATH`: optional path override, default `/train`.
- `GRAPHDECO_3DGS_API_KEY`: optional gateway key.
- `GRAPHDECO_3DGS_TIMEOUT_MS`: optional request timeout.

If no URL is configured, `graphdeco-3dgs` still returns a review `adapter_plan.json` and does not produce a ready 3DGS artifact. If a worker is configured, the platform saves returned artifacts under:

```text
artifacts/<projectId>/<runId>/graphdeco-3dgs/
```

The adapter job becomes `done` only when the worker response includes a PLY artifact.

The repository includes `server/graphdeco-worker.mjs` for the worker side of this contract. It defaults to plan-only mode. Smoke can run `GRAPHDECO_WORKER_MODE=mock`; real training requires `GRAPHDECO_WORKER_MODE=execute`, `GRAPHDECO_WORKER_ALLOW_EXECUTE=true`, `GRAPHDECO_REPO_DIR`, `GRAPHDECO_WORKER_DATA_ROOTS`, and an actual CUDA machine. The Platform API still only orchestrates and stores artifacts.

The Platform API also supports manual GraphDECO result import through:

```text
POST /api/projects/:projectId/runs/:runId/artifacts
source: graphdeco-3dgs-import
uploadIds: [point_cloud.ply upload id, training_log.json upload id]
```

This copies uploaded results into `artifacts/<projectId>/<runId>/graphdeco-3dgs/`, requires at least one `.ply`, preserves source uploads, records provenance, and lets the imported PLY feed SuperSplat packaging or QA.

For full-size local GraphDECO outputs, the same endpoint accepts server-side paths:

```text
graphdecoOutputPath: /path/to/graphdeco/model
localPaths: [/path/to/point_cloud.ply, /path/to/training_log.json]
```

Directory import resolves `point_cloud.ply`, `point_cloud/iteration_*/point_cloud.ply`, and `training_log.json`. Path import is intentionally bounded to the workspace, artifact root, or directories listed in `GRAPHDECO_IMPORT_ROOTS`.

## User Decision Needed Later

Before real training:

- provide or approve a CUDA/NVIDIA machine, cloud GPU, or remote worker;
- approve cloning/building GraphDECO and dependencies on that machine;
- provide a small photo set or video clip suitable for COLMAP;
- choose whether the next step should be a custom CUDA worker API or a richer streaming import UI for full-size GraphDECO outputs.
