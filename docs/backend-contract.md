# Backend Contract

This platform is currently local-first, but the browser state is shaped so it can move behind a backend without changing the product model. The product model is not a 3D model evaluation dashboard: users provide images, videos, text, or existing assets, choose a modeling method, and receive generated 3D model files. QA/validation is only an optional post-processing adapter.

The current repository also includes a dependency-free local platform API server:

```bash
node server/platform-api.mjs
```

It serves the static frontend and local `/api` endpoints on `http://127.0.0.1:8765/`.

The repository also includes a no-weight Hunyuan wrapper scaffold:

```bash
node server/hunyuan-wrapper.mjs 8771
HUNYUAN3D_API_URL=http://127.0.0.1:8771 node server/platform-api.mjs 8765
```

The wrapper is intentionally a protocol test service. It does not download or load Hunyuan3D weights; it writes a tiny OBJ stub and manifest so the main platform can exercise the same adapter path used by a future GPU service. Without a running API server, the browser can still write two lightweight real OBJ results: `image_relief_model.obj` from image/video pixels and `local_prompt_model.obj` from a text prompt. These local outputs are fallback/review assets for workflow validation and preview; they must not be presented as real Hunyuan3D, Tripo, photo-scan, or 3DGS results.

For official Hunyuan3D API servers, use:

```bash
HUNYUAN3D_API_URL=http://127.0.0.1:8080 HUNYUAN3D_API_MODE=official-sync node server/platform-api.mjs 8765
```

Supported Hunyuan modes:

- `platform-json`: current wrapper/custom JSON protocol.
- `official-sync`: official `/generate`, base64 input, binary model response saved under `artifacts/<projectId>/<runId>/hunyuan3d/`.
- `official-async`: official `/send` + `/status/:uid`, base64 GLB decoded and saved under the same artifact root.

Official Hunyuan requests send explicit quality parameters so the local mini route does not silently fall back to the API server's low-step defaults. `detail` and `texture` use 50 diffusion steps with `octree_resolution=380`; `balanced` uses 25 / 256; `draft` uses 5 / 128. The local startup script defaults to `HUNYUAN3D_FORCE_QUALITY=detail` and a 30 minute timeout for slow-but-feasible shape generation. The adapter records these parameters and the quality source in `hunyuan_response.json`, and writes `hunyuan_failure_evidence.json` when the official service returns an error.

Texture is an external CUDA capability, not a Mac quality preset. `scripts/start-hunyuan-cuda-texture.sh` starts an official service with `--enable_tex`; `scripts/start-platform-hunyuan-texture.sh` forces `texture=true`, `type=glb`, and `face_count=40000`. The platform probes `/health` when available and refuses a texture request when the service reports `capabilities.texture=false`. Successful textured model artifacts retain `texture`, `materialMode`, and `qualityProfile` metadata.

The platform API persists projects to `data/platform-api-store.json` by default. Override with `PLATFORM_API_STORE_FILE=/path/to/store.json`. Existing `MOCK_API_STORE_FILE` and `data/mock-api-store.json` are still accepted as a legacy fallback. Project responses include a computed `artifactIndex` for uploads and run outputs. See [`api.md`](api.md) for the standardized object contract.

For 3DGS work before a CUDA worker is available, the platform can manually import completed GraphDECO outputs through the same run artifact contract: upload `point_cloud.ply` plus optional `training_log.json`, or pass a server-side GraphDECO model directory/path to `/api/projects/:projectId/runs/:runId/artifacts` with `source: "graphdeco-3dgs-import"`. The imported PLY becomes a ready `graphdeco-3dgs` result artifact and can feed SuperSplat packaging or lightweight QA. Server-side path import is restricted to the workspace, artifact root, or directories listed in `GRAPHDECO_IMPORT_ROOTS`.

## Core Objects

```text
Project
  id
  title
  AssetInput[]
  AssetManifest
  ProjectConfig
  UploadedAsset[]
  WorkflowRun[]
  ArtifactIndex[]

ProjectConfig
  method: scan | gaussian | image3d | optimize
  density: compact | detailed
  preview: auto | quality
  sourceType
  targetOutput: web | print | scan | splat
  photoCount
  overlap
  gpuMemory
  qualityTarget
  generationMode: draft | balanced | detail | texture
  generationBrief

AssetInput
  title
  requirement: required | recommended | optional
  detail

UploadedAsset
  id
  name
  storedName
  type: image | mesh | point-cloud | splat | metadata | asset
  mime
  size
  path
  status: ready | review | missing
  source: upload | browser-local
  runId
  uploadedAt

WorkflowRun
  id
  method: scan | gaussian | image3d | optimize
  adapter
  service
  config
  ToolchainBridge
  assetInputs[]
  inputArtifacts[]
  AssetManifest
  StageRun[]
  WorkerJob[]
  EventLog[]
  RouteAdvisor
  ValidationGate[]
  ValidationReport
  ExportArtifact[]

WorkerJob
  endpoint
  worker
  resource
  output
  contract
  status: queued | running | review | failed | done
  progress
  retryCount
  error
  adapterJob

EventLog
  time
  type: run.created | worker.started | worker.progress | worker.completed | worker.reviewed | worker.failed | worker.retrying | toolchain.adapter.started | toolchain.adapter.completed | run.completed
  title
  detail

AssetManifest
  score
  label
  ready
  review
  missing
  items[]
    id
    label
    type
    quantity
    status: ready | review | missing
    stage
    detail

RouteAdvisor
  recommendedMethod: scan | gaussian | image3d | optimize
  recommendedTitle
  selectedMethodRank
  candidates[]
    method
    title
    score
    status: 推荐 | 可行 | 复核 | 不建议
    reason

ToolchainBridge
  service
  layers[]
    layer: Frontend | Toolchain | Backend | Viewer
    title
    detail
  tools[]
    layer
    name
    kind
    url
    detail
    io
  viewer
    name
    launchUrl
    repoUrl
    docsUrl
    embedMode
    acceptedInputs[]
    detail
    output

ValidationGate
  id
  label
  threshold
  score
  state: pass | review | blocked
  detail
```

## Method Routes

| Method | Worker | Endpoint | Primary output |
| --- | --- | --- | --- |
| Photo scan | `sfm-pose-worker` | `POST /api/reconstruction/pose-estimation` | `camera_poses.json` |
| Photo scan | `depth-fusion-worker` | `POST /api/reconstruction/depth-fusion` | `depth_maps/`, `fused_cloud.ply` |
| Photo scan | `mesh-texture-worker` | `POST /api/reconstruction/mesh-texture` | `reconstruction.glb` |
| 3D Gaussian | `gs-dataset-worker` | `POST /api/gaussian/prepare-dataset` | `posed_dataset/` |
| 3D Gaussian | `gs-train-worker` | `POST /api/gaussian/train` | `graphdeco_model/`, `point_cloud/iteration_*/point_cloud.ply` through GraphDECO gaussian-splatting |
| 3D Gaussian | manual import | `POST /api/projects/:projectId/runs/:runId/artifacts` | uploaded or server-path `point_cloud.ply` copied into `graphdeco-3dgs` run artifacts |
| 3D Gaussian | `splat-package-worker` | `POST /api/gaussian/package-viewer` | `viewer_manifest.json` now, later `viewer_bundle/` or exported `.splat` for SuperSplat demo |
| AI image-to-3D | `image-mask-worker` | `POST /api/image3d/segment` | `mask.png` |
| AI image/text-to-3D | `image-to-3d-worker` | `POST /api/image3d/generate` | `image_relief_model.obj`, `local_prompt_model.obj`, or `draft_mesh.obj` through Hunyuan3D/Tripo when configured |
| AI image-to-3D | `asset-qa-optimize-worker` | `POST /api/mesh/qa-optimize` | `optimized_model.glb` |
| Asset QA | `asset-validator-worker` | `POST /api/assets/validate` | `validation_report.json` |
| Asset QA | `mesh-repair-worker` | `POST /api/assets/repair-optimize` | `optimized_asset.glb` |
| Asset QA | `render-compare-worker` | `POST /api/assets/turntable-compare` | `turntable_compare.mp4` |

## Dispatch Payload

```json
{
  "projectId": "project-3d-construction-lab",
  "method": "scan",
  "adapter": "SfM + depth fusion",
  "service": "reconstruction-service",
  "toolchain": {
    "service": "reconstruction-service",
    "tools": [],
    "viewer": {}
  },
  "sourceType": "multi-photo",
  "targetOutput": "web",
  "config": {
    "captureViews": 80,
    "overlap": 72,
    "gpuMemoryGb": 12,
    "qualityTarget": 78
  },
  "assetInputs": [],
  "assetManifest": {
    "score": 91,
    "label": "Ready",
    "ready": 2,
    "review": 1,
    "missing": 0,
    "items": []
  },
  "workerRoutes": [],
  "validationGates": [],
  "qualityGate": {
    "score": 80,
    "label": "Review"
  },
  "routeAdvisor": {
    "recommendedMethod": "scan",
    "recommendedTitle": "拍照扫描",
    "selectedMethodRank": 1,
    "candidates": [
      {
        "method": "scan",
        "title": "拍照扫描",
        "score": 88,
        "status": "推荐",
        "reason": "真实物体、高保真几何、可量测模型"
      }
    ]
  },
  "expectedArtifacts": []
}
```

## Project API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Check platform API status, project count, and store file path. |
| `GET` | `/api/toolchains` | Read local runtime profile, registered tool adapters, and configuration status. |
| `GET` | `/api/projects/:projectId` | Read the current project snapshot. |
| `PUT` | `/api/projects/:projectId/config` | Update project config. |
| `POST` | `/api/projects/:projectId/sync` | Store a full frontend project snapshot. |
| `POST` | `/api/projects/:projectId/import` | Replace the stored project from an imported snapshot. |
| `GET` | `/api/projects/:projectId/export` | Return the stored project export payload. |
| `GET` | `/api/projects/:projectId/manifest` | Return the current `AssetManifest`. |
| `GET` | `/api/projects/:projectId/uploads` | Read project-level uploaded assets. |
| `POST` | `/api/projects/:projectId/uploads` | Store small base64-encoded uploaded assets, optionally attached to a run. |
| `DELETE` | `/api/projects/:projectId/uploads/:uploadId` | Delete one uploaded input asset and remove it from run inputs while preserving generated result artifacts. |
| `POST` | `/api/projects/:projectId/runs` | Upsert one `WorkflowRun`. |
| `DELETE` | `/api/projects/:projectId/runs` | Delete all persisted run records, set `activeRunId` to `null`, and remove run outputs from the computed `artifactIndex`. Artifact files on disk are left in place. |
| `GET` | `/api/projects/:projectId/runs/:runId` | Read one run. |
| `DELETE` | `/api/projects/:projectId/runs/:runId` | Delete one persisted run record, choose the next active run if available, and remove that run's outputs from the computed `artifactIndex`. Artifact files on disk are left in place. |
| `POST` | `/api/projects/:projectId/runs/:runId/advance` | Advance the next queued, running, or review `WorkerJob` and return the updated run. |
| `POST` | `/api/projects/:projectId/runs/:runId/jobs/:worker/execute` | Execute the registered backend adapter for one worker and attach adapter artifacts. Body may include `adapterId` to choose a specific route when multiple adapters share a worker. |
| `POST` | `/api/projects/:projectId/runs/:runId/artifacts` | Store generated browser-side artifacts, such as `image_relief_model.obj`, under the run. |
| `POST` | `/api/projects/:projectId/runs/:runId/fail` | Mark the next active worker as failed and block export readiness. |
| `POST` | `/api/projects/:projectId/runs/:runId/retry` | Move the failed worker back to running and increment `retryCount`. |
| `GET` | `/api/projects/:projectId/runs/:runId/reports` | Read validation report rows. |
| `GET` | `/api/projects/:projectId/runs/:runId/gates` | Read validation gates. |
| `GET` | `/api/projects/:projectId/runs/:runId/artifacts` | Read export artifacts. |

## Hunyuan Wrapper Contract

The local wrapper listens on `http://127.0.0.1:8771/` by default and exposes:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Report wrapper status, mode, and output root. |
| `POST` | `/generate` | Accept the platform Hunyuan adapter request and return generated artifact references. |
| `GET` | `/artifacts/:projectId/:runId/:fileName` | Serve tiny stub artifacts written by the wrapper. |

`POST /generate` receives the same shape sent by the platform adapter:

```json
{
  "projectId": "project-3d-construction-lab",
  "runId": "IMAGE3D-001",
  "method": "image3d",
  "inputs": [],
  "generation": {
    "mode": "balanced",
    "brief": "白色陶瓷茶壶，圆润壶身，木质手柄",
    "sourceType": "single-image",
    "targetOutput": "web"
  },
  "expectedOutput": "draft_mesh.obj",
  "requestedAt": "2026-06-30T00:00:00.000Z"
}
```

The wrapper returns:

```json
{
  "status": "done",
  "provider": "hunyuan-wrapper",
  "mode": "stub",
  "manifest": {
    "generation": {
      "mode": "balanced",
      "brief": "白色陶瓷茶壶，圆润壶身，木质手柄"
    }
  },
  "artifactName": "hunyuan_stub_mesh.obj",
  "artifactType": "mesh-stub",
  "artifactUrl": "http://127.0.0.1:8771/artifacts/project-3d-construction-lab/IMAGE3D-001/hunyuan_stub_mesh.obj",
  "artifacts": []
}
```

The platform stores the full response as `hunyuan_response.json` and attaches returned `artifacts[]` to the `WorkflowRun`.

## Project Export Payload

```json
{
  "schemaVersion": "3d-construction-platform.project.v2",
  "prototypeVersion": "v0.20",
  "projectId": "project-3d-construction-lab",
  "exportedAt": "2026-06-26T00:00:00.000Z",
  "config": {
    "method": "scan",
    "density": "compact",
    "preview": "auto",
    "sourceType": "multi-photo",
    "targetOutput": "web",
    "photoCount": 80,
    "overlap": 72,
    "gpuMemory": 12,
    "qualityTarget": 78,
    "generationMode": "balanced",
    "generationBrief": ""
  },
  "activeRunId": "SCAN-001",
  "runs": [],
  "assetManifest": {
    "score": 91,
    "label": "Ready",
    "ready": 2,
    "review": 1,
    "missing": 0,
    "items": []
  },
  "toolchain": {
    "service": "gaussian-service",
    "tools": [
      {
        "name": "GraphDECO gaussian-splatting",
        "kind": "open-source",
        "io": "COLMAP posed_dataset/ -> graphdeco_model/point_cloud.ply"
      }
    ],
    "viewer": {
      "name": "PlayCanvas SuperSplat bridge",
      "launchUrl": "https://superspl.at/editor",
      "repoUrl": "https://github.com/playcanvas/supersplat",
      "docsUrl": "https://developer.playcanvas.com/user-manual/gaussian-splatting/editing/supersplat/",
      "embedMode": "external live editor now, self-hosted viewer later",
      "acceptedInputs": ["point_cloud.ply", "scene.splat", "compressed.ply", "viewer_bundle/"],
      "output": "viewer_bundle/"
    }
  },
  "routeAdvisor": {
    "recommendedMethod": "scan",
    "recommendedTitle": "拍照扫描",
    "selectedMethodRank": 1,
    "candidates": []
  },
  "activeDispatch": {}
}
```

## Backend Services

- `ingest`: stores uploaded photos, videos, masks, point clouds, meshes, and splat assets.
- `workflow`: creates `WorkflowRun`, expands `WorkerJob`, persists status, and retries failed jobs.
- `reconstruction`: owns pose estimation, depth prediction, point-cloud fusion, meshing, and texture baking.
- `gaussian`: owns dataset preparation, GraphDECO 3D Gaussian training, splat pruning, and SuperSplat viewer packaging.
- `image3d`: owns subject segmentation, Hunyuan3D/Tripo-style model routing, draft asset generation, and generated asset handoff.
- `qa`: owns validation, geometry cleanup, optimization, turntable comparison, and final export.

## Adapter Runtime Policy

The current personal-tool backend uses lightweight adapters first:

| Adapter | Worker | Local status | Notes |
| --- | --- | --- | --- |
| browser relief generation | browser-side run artifact writer | `fallback/review` | Samples a readable image or video frame into `image_relief_model.obj`, then stores it through `/runs/:runId/artifacts`. |
| browser prompt generation | browser-side run artifact writer | `fallback/review` | Turns a text prompt into `local_prompt_model.obj` when the page is opened without the platform API server. |
| `local-primitive` | `image-to-3d-worker` | `fallback/review` | Dependency-free fallback that writes `local_prompt_model.obj` from prompt keywords. It is useful for local end-to-end generation, but not a replacement for Hunyuan3D/Tripo-quality AI output. |
| `hunyuan3d` | `image-to-3d-worker` | `external service required` | Supports platform JSON wrapper mode plus official sync/async Hunyuan3D API modes. The platform stores returned model binaries locally. |
| `supersplat` | `splat-package-worker` | `ready` | Writes `viewer_manifest.json` and links to the SuperSplat live editor. |
| `qa-light` | `asset-validator-worker` | `ready` | Writes a dependency-free `validation_report.json`; real validators can be added later. |
| `qa-tools` | `asset-qa-optimize-worker` | `not-configured` until tool commands are set | Plan-only slot for glTF-Validator, trimesh, glTF-Transform, and meshoptimizer. |
| `hunyuan3d` | `image-to-3d-worker` | `not-configured` until `HUNYUAN3D_API_URL` exists | Intended to call a separately hosted Hunyuan3D service; defaults to `/generate` and can be tested with `server/hunyuan-wrapper.mjs`. |
| `graphdeco-3dgs` | `gs-train-worker` | `external-required` until `GRAPHDECO_3DGS_API_URL` is set | Calls a separate NVIDIA/CUDA worker; never trains inside the local Apple Silicon API process. |
| `tripo` | `image-to-3d-worker` | `not-configured` until `TRIPO_API_KEY` exists | Optional external service route; not required for this platform. |

### GraphDECO 3DGS External Worker Contract

The official GraphDECO `gaussian-splatting` repository is the canonical 3DGS training reference. The platform must not run this training path inside the local Apple Silicon API process.

Configuration:

- `GRAPHDECO_3DGS_API_URL`: base URL for a separate CUDA worker.
- `GRAPHDECO_3DGS_TRAIN_PATH`: optional path override, defaults to `/train`.
- `GRAPHDECO_3DGS_API_KEY`: optional bearer / `X-API-Key` header for gateway workers.
- `GRAPHDECO_3DGS_TIMEOUT_MS`: optional request timeout, defaults to 15 minutes.
- `GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES`: optional cap for downloaded worker artifacts, defaults to 256MB.
- `GRAPHDECO_3DGS_DOWNLOAD_ARTIFACTS=true`: optional global opt-in to download URL artifacts; otherwise a worker can set `download: true` per artifact.

The worker request boundary should look like this:

```json
{
  "projectId": "project-3d-construction-lab",
  "runId": "GS-001",
  "source": {
    "inputUploadIds": ["upload-1", "upload-2"],
    "datasetUrl": "/artifacts/project-3d-construction-lab/GS-001/gs-dataset/posed_dataset.zip"
  },
  "graphdeco": {
    "repo": "https://github.com/graphdeco-inria/gaussian-splatting",
    "datasetShape": "images/ plus sparse/0/cameras.bin, images.bin, points3D.bin",
    "convertCommand": "python convert.py -s <dataset> [--resize]",
    "trainCommand": "python train.py -s <dataset> -m <model_path>",
    "output": "graphdeco_model/point_cloud/iteration_*/point_cloud.ply"
  }
}
```

The worker response should attach:

- `training_log.json` with command, GPU/runtime summary, iterations, and warnings;
- `point_cloud.ply` as base64 data, object/text content, or a same-origin artifact URL with `download: true`;
- optional `renders/` or `metrics.json` if `--eval` / render metrics are requested;
- no `ready` 3DGS asset unless a real CUDA worker completed training.

The local adapter stores worker-returned artifacts under `artifacts/<projectId>/<runId>/graphdeco-3dgs/`, sanitizes artifact filenames, and marks the job `done` only when the response includes a locally stored PLY artifact. URL-only PLY references can be recorded for review, but they do not make the job `done`. Same-origin `download: true` URLs can be fetched and stored locally; cross-origin or oversized downloads remain `review`. Worker errors or missing PLY output remain `review` and write `adapter_plan.json`.

`server/graphdeco-worker.mjs` is the worker-side scaffold for this contract:

- `GET /health`: reports mode, repo readiness, output root, data roots, and endpoint shape.
- `POST /train`: accepts the platform GraphDECO request body.
- `GET /artifacts/...`: serves worker-written PLY/log files for same-origin download.

Worker modes:

- `GRAPHDECO_WORKER_MODE=plan`: default, returns setup guidance and never trains.
- `GRAPHDECO_WORKER_MODE=mock`: smoke-only tiny PLY response.
- `GRAPHDECO_WORKER_MODE=execute`: requires `GRAPHDECO_WORKER_ALLOW_EXECUTE=true`, `GRAPHDECO_REPO_DIR`, `GRAPHDECO_WORKER_DATA_ROOTS`, and a CUDA machine.

## Reference Toolchain Slots

| Slot | Candidate | Role |
| --- | --- | --- |
| 3DGS training | [GraphDECO gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting) | Train and optimize Gaussian splat scene assets from COLMAP/SfM imagery on an external CUDA worker. |
| 3DGS viewer | [PlayCanvas SuperSplat](https://github.com/playcanvas/supersplat) + [live editor](https://superspl.at/editor) | Browser demo, inspection, and publishing bridge for GraphDECO PLY or splat assets. |
| AI image-to-3D | [Tencent Hunyuan3D-2](https://github.com/Tencent-Hunyuan/Hunyuan3D-2) | Self-hosted generation backend for image/prompt-to-3D workflows. |
| AI image-to-3D | [TripoSR](https://github.com/VAST-AI-Research/TripoSR) or Tripo service route | Fast single-image draft mesh generation before platform QA. |
