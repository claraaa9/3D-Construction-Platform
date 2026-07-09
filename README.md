# 3D Construction Platform

This repository starts a local-first prototype for a platform that coordinates several 3D modeling workflows:

- traditional photo scan reconstruction, including camera pose estimation, pixel/depth prediction, point-cloud fusion, meshing, and texture generation;
- 3D Gaussian Splatting, including posed image preparation, splat training, novel-view validation, and viewer packaging;
- AI image-to-3D generation, including single-image or few-image generation, asset QA, cleanup, optimization, and export;
- shared validation and optimization for generated assets, meshes, point clouds, and splat files.

Open `index.html` in a browser to use the lightweight local page, or run the platform API below for persisted uploads and backend adapter execution. The visible page is intentionally simple while the real reconstruction backends are being wired in.

To run the prototype with the local platform API:

```bash
node server/platform-api.mjs
```

Then open `http://127.0.0.1:8765/`. The same server serves the static app and the `/api` endpoints.

To test the Hunyuan adapter without installing model weights, start the lightweight wrapper in a second terminal:

```bash
node server/hunyuan-wrapper.mjs 8771
```

Then start the platform API with the wrapper URL:

```bash
HUNYUAN3D_API_URL=http://127.0.0.1:8771 node server/platform-api.mjs 8765
```

The wrapper exposes `GET /health`, `POST /generate`, and tiny generated stub artifacts under `/artifacts/...`. It is a protocol scaffold only; it writes a small OBJ and manifest so the platform can exercise the real adapter path without downloading Hunyuan3D weights.

To point the platform at an official Hunyuan3D API server instead of the local wrapper, start the Hunyuan service separately and run:

```bash
HUNYUAN3D_API_URL=http://127.0.0.1:8080 HUNYUAN3D_API_MODE=official-sync node server/platform-api.mjs 8765
```

The adapter also supports `HUNYUAN3D_API_MODE=official-async` for `/send` + `/status/:uid` services. See [`docs/hunyuan-integration.md`](docs/hunyuan-integration.md).

For the local Apple Silicon Hunyuan3D-2mini shape-only install used in this workspace, start both services from the project root:

```bash
scripts/start-hunyuan-local.sh
scripts/start-platform-hunyuan-local.sh
```

Then open `http://127.0.0.1:8765/`. Do not use `file://index.html` for real Hunyuan generation; the browser-only mode cannot execute backend adapters.

This local route is configured for feasibility over speed: shape-only Hunyuan3D-2mini on MPS, `detail` quality forced by default, 50 inference steps, `octree_resolution=380`, and a 30 minute adapter timeout.

For 3DGS, the platform includes a separate GraphDECO worker scaffold. It defaults to plan-only mode and should be moved to a CUDA machine before real training:

```bash
scripts/start-graphdeco-worker.sh
GRAPHDECO_3DGS_API_URL=http://127.0.0.1:8783 node server/platform-api.mjs 8765
```

See [`docs/graphdeco-worker.md`](docs/graphdeco-worker.md) for execute-mode environment variables and dataset requirements.

To run the smoke test:

```bash
node scripts/smoke-test.mjs
```

## Current Prototype

The visible product page is intentionally simple:

- choose a modeling method: photo scan, 3D Gaussian, AI image/text-to-3D, or existing-model processing;
- upload real input files, including images, short videos, GLB/OBJ/STL/PLY/Splat files, or small metadata files;
- enter a text prompt or generation brief when using AI image/text-to-3D;
- click **生成 3D 模型** to create a run;
- see saved generation runs and generated model assets;
- preview/download model files only when they were uploaded or returned by a backend adapter.

The page no longer displays sample datasets, fake assets, route-score boards, worker debug panels, or simulated failure controls as product UI. Those details still exist in code/docs where they are useful for development.

Current backend support:

- uploads are stored by the local API under `artifacts/<projectId>/_uploads/`;
- uploaded input assets can be deleted after generation; generated model artifacts remain attached to their runs;
- projects, uploads, runs, and the computed asset index are persisted to `data/platform-api-store.json`; existing `data/mock-api-store.json` files are still read as a one-round legacy fallback, and missing local input files are surfaced as `missing` instead of being offered as usable inputs;
- browser relief generation can turn an uploaded image or readable video frame into `image_relief_model.obj` by sampling real pixels into a height-field mesh; the app marks this as a local fallback/review asset, not a real reconstruction result;
- browser prompt generation can turn a pure text prompt into `local_prompt_model.obj` when the page is opened without a local API server; the app marks this as a local fallback/review asset, not a Hunyuan3D/Tripo-quality result;
- `local-primitive` is the backend version of that dependency-free fallback. It turns a text brief into a simple procedural OBJ when the platform API is running. It is useful for personal/offline end-to-end generation and preview, but it is not a replacement for Hunyuan3D/Tripo-quality AI generation; its model artifact is stored as `review` quality.
- `HUNYUAN3D_API_URL` can point to a separately started image/text-to-3D service; the included wrapper is only a no-weight protocol scaffold;
- 3D Gaussian training through GraphDECO is treated as an external GPU worker, not a job to run inside this Mac app process;
- completed GraphDECO outputs can also be manually imported: in 3D Gaussian mode upload `point_cloud.ply` plus optional `training_log.json`, or use path import for a server-side GraphDECO model directory, then copy them into the active run's generated artifacts;
- SuperSplat is kept as a viewer/export bridge for splat outputs;
- validation/QA is auxiliary post-processing for generated assets, not the purpose of the platform.

## Prototype Data Model

The product model is generation-first:

```text
Project
  ProjectConfig
  UploadedAsset[]
  WorkflowRun
    method: photo-scan | gaussian-splatting | image-to-3d | optimize
    config: source type, target output, capture count, overlap, GPU budget, quality target
    generation: mode, prompt/brief, source type, target output
    StageRun[]
    WorkerJob[]
    EventLog[]
    ResultAsset[]
    optional ValidationReport
```

`RouteAdvisor`, `ToolchainBridge`, `ValidationGate`, and adapter status are internal/development fields. They are documented so the backend can evolve safely, but they should not dominate the user-facing page.

The browser still stores a fallback under `3d-construction-platform.project.v1`, and the platform API now persists server-side project data to `data/platform-api-store.json`. See [`docs/api.md`](docs/api.md) for the standardized object contract. The same shape can move behind API endpoints such as:

- `GET /api/projects/:projectId`
- `PUT /api/projects/:projectId/config`
- `POST /api/projects/:projectId/sync`
- `POST /api/projects/:projectId/import`
- `GET /api/projects/:projectId/export`
- `GET /api/projects/:projectId/manifest`
- `GET /api/projects/:projectId/uploads`
- `POST /api/projects/:projectId/uploads`
- `DELETE /api/projects/:projectId/runs`
- `POST /api/projects/:projectId/runs`
- `POST /api/projects/:projectId/runs/:runId/advance`
- `POST /api/projects/:projectId/runs/:runId/fail`
- `POST /api/projects/:projectId/runs/:runId/retry`
- `DELETE /api/projects/:projectId/runs/:runId`
- `GET /api/projects/:projectId/runs/:runId/reports`
- `GET /api/projects/:projectId/runs/:runId/gates`
- `GET /api/projects/:projectId/runs/:runId/route-advisor`
- `GET /api/projects/:projectId/runs/:runId/artifacts`

See [`docs/backend-contract.md`](docs/backend-contract.md) for the current API and worker contract.

## Next Architecture Step

The front end is ready to connect to a backend with a simple job model:

```text
UploadedAsset[] + ProjectConfig -> WorkflowRun -> ResultAsset[]
                                      -> optional ValidationReport
```

Recommended backend services:

- `ingest`: stores uploaded photos, videos, masks, and existing 3D assets;
- `workflow`: schedules reconstruction/generation/validation jobs;
- `reconstruction`: wraps SfM, depth estimation, point-cloud fusion, and mesh generation;
- `gaussian`: wraps 3D Gaussian training and splat packaging;
- `image3d`: wraps image-to-3D generation models or APIs such as Hunyuan3D, Tripo/TripoSR, SF3D, or TRELLIS;
- `qa`: wraps glTF validation, trimesh checks, turntable rendering, mesh cleanup, and optimization.

Recommended first real integrations:

- `gaussian-service`: package the official GraphDECO `gaussian-splatting` training flow behind dataset and train workers. The worker should prepare a COLMAP-style dataset, run `python train.py -s <dataset> -m <model_path>` on a CUDA machine, and return the trained GraphDECO model directory plus `point_cloud/iteration_*/point_cloud.ply`.
- `viewer-service`: publish the trained GraphDECO PLY, exported `.splat`, or compatible compressed PLY output into the SuperSplat live editor first, then evolve toward a self-hosted PlayCanvas/SuperSplat viewer bundle.
- `image3d-service`: route image/prompt requests to Hunyuan3D for self-hosted generation, or Tripo-style external generation when speed is more important than full control.

## Lightweight Toolchain Mode

This project is intended as a personal or small-share utility, so the backend defaults to low-risk local behavior:

- Apple Silicon / non-CUDA machines should not run GraphDECO training or large Hunyuan3D weights inside the main app process.
- `GET /api/toolchains` reports the local runtime profile and which adapters are `ready`, `dry-run`, `external-required`, or `not-configured`.
- `POST /api/projects/:projectId/uploads` stores small uploaded assets. Single files are capped at 8MB to protect the local machine.
- `POST /api/projects/:projectId/runs/:runId/jobs/:worker/execute` runs the adapter behind one `WorkerJob`; include `adapterId` to select a specific route such as `local-primitive`, `hunyuan3d`, `qa-light`, or `supersplat`.
- `POST /api/projects/:projectId/runs/:runId/artifacts` stores generated browser-side artifacts such as `image_relief_model.obj` under the run, and can import uploaded or server-path GraphDECO `point_cloud.ply` / `training_log.json` files into `graphdeco-3dgs` run artifacts.
- GraphDECO server-path import is restricted to this workspace, the artifact root, or directories listed in `GRAPHDECO_IMPORT_ROOTS`; use that environment variable when the trained model lives elsewhere.
- Browser prompt generation can write `local_prompt_model.obj` without the API server; the `local-primitive` backend adapter writes `local_prompt_model.obj` plus `local_generation_manifest.json` when the API server is running. The product page can preview the OBJ immediately, but labels it as a local fallback/review asset.
- SuperSplat and lightweight QA can write local artifact manifests immediately. SuperSplat is a viewer/package bridge; it is not the GraphDECO training step.
- `graphdeco-3dgs` stays `external-required` until `GRAPHDECO_3DGS_API_URL` points to a separate CUDA worker. When configured, the platform posts the run to `/train` by default, or to `GRAPHDECO_3DGS_TRAIN_PATH` when set. The worker must return a trained `point_cloud.ply` for the adapter job to become `done`; failures or missing PLY output stay in `review` with an `adapter_plan.json`.
- `server/graphdeco-worker.mjs` is the worker-side scaffold for that route. It has `plan`, `mock`, and guarded `execute` modes; execute mode requires an explicit GraphDECO repo, dataset root allowlist, and CUDA worker machine.
- Hunyuan3D is held behind `HUNYUAN3D_API_URL`, so it can point to a separately started service later without changing the frontend. The adapter posts JSON to `/generate` by default; override with `HUNYUAN3D_GENERATE_PATH`.
- Set `HUNYUAN3D_API_MODE=official-sync` to call the official Hunyuan `/generate` endpoint and store the returned binary model locally. Set `HUNYUAN3D_API_MODE=official-async` for `/send` + `/status/:uid`.
- Hunyuan official requests now send explicit quality parameters from the run mode: `draft` uses 5 steps / 128 octree, `balanced` uses 25 / 256, and `detail` / `texture` use 50 / 380. `scripts/start-platform-hunyuan-local.sh` defaults to `HUNYUAN3D_FORCE_QUALITY=detail` so stale browser settings cannot silently fall back to the faster balanced path. Override with `HUNYUAN3D_FORCE_QUALITY`, `HUNYUAN3D_NUM_INFERENCE_STEPS`, `HUNYUAN3D_OCTREE_RESOLUTION`, `HUNYUAN3D_GUIDANCE_SCALE`, `HUNYUAN3D_NUM_CHUNKS`, `HUNYUAN3D_FACE_COUNT`, or `HUNYUAN3D_SEED`.
- Textured Hunyuan output uses a separate NVIDIA/CUDA Paint service. `scripts/start-hunyuan-cuda-texture.sh` starts the worker after CUDA extensions and Paint weights are installed; `scripts/start-platform-hunyuan-texture.sh` makes every Hunyuan request use `texture=true`, a 40k face budget, and single-file GLB output. The M2/MPS script remains shape-only.
- Before starting that worker, verify the applicable Tencent Hunyuan license and deployment territory. The current official 2.0/2.1 community license text excludes the EU, United Kingdom, and South Korea; the texture script requires an explicit `HUNYUAN3D_LICENSE_CONFIRMED=1` after that review.
- `server/hunyuan-wrapper.mjs` is the local no-weight wrapper scaffold for that endpoint. It receives uploaded assets plus `generation.mode` and `generation.brief`, then returns `hunyuan_response.json`, a stub OBJ URL, and a generation manifest so the frontend can test the full adapter flow.
- `qa-tools` is a plan-only optional adapter for glTF-Validator, trimesh, glTF-Transform, and meshoptimizer. Configure `GLTF_VALIDATOR_CMD`, `TRIMESH_PYTHON`, `GLTF_TRANSFORM_CMD`, or `MESHOPTIMIZER_CMD` when you are ready to wire real validators.
- Tripo is disabled until an API key is intentionally configured; the platform does not require it.

Local artifacts are written under `artifacts/<projectId>/<runId>/<adapterId>/`; uploaded project assets are written under `artifacts/<projectId>/_uploads/` until attached to a run.
Toolchain levels are documented in the API as `ready locally`, `stub/protocol`, `external GPU required`, or `future integration`.
