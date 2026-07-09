# API Standard

This document freezes the current local-first API shape so a future production backend can replace the local platform API without changing the frontend model. The product goal is generation: inputs go into a selected modeling method and produce `ResultAsset` model files. Validation/report objects are auxiliary post-processing data, not the main user workflow. The browser can already create lightweight OBJ outputs from image/video pixels (`image_relief_model.obj`) or text prompts (`local_prompt_model.obj`); the API stores those browser-generated files under the active run when the platform API is running. These lightweight browser/local outputs must be marked as fallback/review assets, not as final Hunyuan3D, Tripo, photo-scan, or 3DGS results.

## Runtime

| Endpoint | Method | Returns |
| --- | --- | --- |
| `/api/health` | `GET` | Service health, project count, and JSON store file path. |
| `/api/toolchains` | `GET` | Local runtime profile and adapter registry. |

Adapter levels:

| Level | Meaning |
| --- | --- |
| `ready locally` | Safe to run inside the local platform API process. |
| `stub/protocol` | Protocol is wired, but the real model/service is not bundled. |
| `official Hunyuan3D /generate configured` | `HUNYUAN3D_API_MODE=official-sync`; adapter stores the official binary model response locally. |
| `official Hunyuan3D /send + /status configured` | `HUNYUAN3D_API_MODE=official-async`; adapter polls for a base64 GLB and stores it locally. |
| `external GPU required` | Dispatch to a CUDA/NVIDIA worker or remote service. |
| `future integration` | Slot is documented but disabled until credentials/tools are configured. |

For `graphdeco-3dgs`, `external GPU required` is deliberate: the official GraphDECO reference uses PyTorch plus CUDA extensions. The local Platform API may create a run, persist inputs, and write an `adapter_plan.json`, but it must not mark a 3DGS asset `ready` unless an external CUDA worker actually returns trained artifacts.

Set `GRAPHDECO_3DGS_API_URL` only when a separate CUDA worker is available. The adapter posts to `/train` by default; override the path with `GRAPHDECO_3DGS_TRAIN_PATH`. `GRAPHDECO_3DGS_API_KEY` is optional for a gateway worker.

## Core Objects

```ts
type Project = {
  schemaVersion: "3d-construction-platform.project.v2";
  prototypeVersion: string;
  projectId: string;
  config: ProjectConfig | null;
  activeRunId: string | null;
  runs: WorkflowRun[];
  uploads: UploadedAsset[];
  artifactIndex: ResultAsset[];
  assetManifest?: AssetManifest | null;
  routeAdvisor?: unknown;
  activeDispatch?: unknown;
  updatedAt: string;
};

type ProjectConfig = {
  method: "scan" | "gaussian" | "image3d" | "optimize";
  density: "compact" | "detailed";
  preview: "auto" | "quality";
  sourceType: string;
  targetOutput: "web" | "print" | "scan" | "splat";
  photoCount: number;
  overlap: number;
  gpuMemory: number;
  qualityTarget: number;
  generationMode: "draft" | "balanced" | "detail" | "texture";
  generationBrief: string;
};

type WorkflowRun = {
  id: string;
  method: ProjectConfig["method"];
  title: string;
  adapter: string;
  service: string;
  readiness: number;
  exportReadiness: "ready" | "review" | "blocked";
  generation?: {
    mode: ProjectConfig["generationMode"];
    brief: string;
    sourceType: string;
    targetOutput: string;
  };
  inputArtifacts: ResultAsset[];
  artifacts: ResultAsset[];
  workerJobs: WorkerJob[];
  validationGates: ValidationGate[];
  validationReport: ValidationReportRow[];
  eventLog: EventLog[];
};

type WorkerJob = {
  worker: string;
  endpoint: string;
  resource: string;
  output: string;
  contract: string;
  status: "queued" | "running" | "review" | "failed" | "done";
  progress: number;
  retryCount?: number;
  logs?: string[];
  adapterJob?: AdapterJob;
};

type AdapterJob = {
  id: string;
  adapterId: string;
  tool: string;
  worker: string;
  mode: "ready" | "dry-run" | "not-configured" | "external-required" | "endpoint-error" | string;
  status: "running" | "review" | "failed" | "done";
  progress: number;
  logs: string[];
  artifacts: ResultAsset[];
  report?: {
    status: "ready" | "review";
    score: number;
    checks: Array<{ id: string; label: string; result: "pass" | "review"; detail: string }>;
  };
};

type UploadedAsset = ResultAsset & {
  storedName: string;
  mime: string;
  uploadedAt: string;
};

type ResultAsset = {
  id?: string;
  name: string;
  type?: string;
  status?: "pending" | "draft" | "ready" | "review" | "versioned" | "input";
  version?: string;
  runId?: string | null;
  size?: number;
  path?: string | null;
  url?: string | null;
  source?: string;
  updatedAt?: string;
};

type ValidationGate = {
  id: string;
  label: string;
  threshold: number;
  score: number;
  state: "pass" | "review" | "blocked";
  detail: string;
};

type ValidationReportRow = {
  label: string;
  score: number | string;
  result: string;
  detail?: string;
};

type EventLog = {
  time: string;
  type: string;
  title: string;
  detail: string;
};
```

## Project Endpoints

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/projects/:projectId` | `GET` | Read project with computed `artifactIndex`. |
| `/api/projects/:projectId/config` | `PUT` | Persist project config. |
| `/api/projects/:projectId/sync` | `POST` | Store a full frontend project snapshot. |
| `/api/projects/:projectId/export` | `GET` | Return persisted project export. |
| `/api/projects/:projectId/uploads` | `GET` | List uploaded assets. |
| `/api/projects/:projectId/uploads` | `POST` | Store base64 assets, capped at 8MB per file. |
| `/api/projects/:projectId/uploads/:uploadId` | `DELETE` | Delete one uploaded input asset, remove run input references, and leave generated model artifacts intact. |
| `/api/projects/:projectId/runs` | `POST` | Upsert one `WorkflowRun`. |
| `/api/projects/:projectId/runs` | `DELETE` | Delete all persisted run records and set `activeRunId` to `null`; uploaded inputs and artifact files on disk are not removed. |
| `/api/projects/:projectId/runs/:runId` | `GET` | Read one run. |
| `/api/projects/:projectId/runs/:runId` | `DELETE` | Delete one persisted run record, update `activeRunId`, and remove its generated assets from the computed `artifactIndex`; artifact files on disk are not removed. |
| `/api/projects/:projectId/runs/:runId/advance` | `POST` | Advance local queue simulation. |
| `/api/projects/:projectId/runs/:runId/fail` | `POST` | Mark next active worker failed. |
| `/api/projects/:projectId/runs/:runId/retry` | `POST` | Retry failed worker. |
| `/api/projects/:projectId/runs/:runId/jobs/:worker/execute` | `POST` | Execute adapter. Body can include `adapterId`. |
| `/api/projects/:projectId/runs/:runId/reports` | `GET` | Return validation report rows. |
| `/api/projects/:projectId/runs/:runId/gates` | `GET` | Return validation gates. |
| `/api/projects/:projectId/runs/:runId/artifacts` | `GET` | Return run result assets. |
| `/api/projects/:projectId/runs/:runId/artifacts` | `POST` | Store generated browser-side or manually imported result assets, capped by the same local file limit. |

## Hunyuan Wrapper

`server/hunyuan-wrapper.mjs` is a no-weight protocol service.

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Wrapper status and output root. |
| `/generate` | `POST` | Accept `projectId`, `runId`, `inputs`, `generation`, and `expectedOutput`. |
| `/artifacts/:projectId/:runId/:fileName` | `GET` | Serve tiny stub outputs. |

For official Hunyuan3D API servers, set `HUNYUAN3D_API_MODE=official-sync` to call `/generate` and store the returned binary GLB/OBJ/PLY artifact. Set `HUNYUAN3D_API_MODE=official-async` to call `/send`, poll `/status/:uid`, decode `model_base64`, and store the result as a run artifact.

Official Hunyuan requests include explicit quality parameters from the run mode, so `detail` and `texture` do not silently use low-step API defaults. `HUNYUAN3D_FORCE_QUALITY=detail` can override stale browser settings for the local slow-but-feasible route. The adapter records the chosen profile, quality source, and redacted input/request evidence in `hunyuan_response.json`; official failures also attach `hunyuan_failure_evidence.json`.

For texture mode, use a CUDA Hunyuan service started with `--enable_tex` and keep `HUNYUAN3D_OUTPUT_TYPE=glb`. The platform sends `texture=true` and `face_count=40000`, checks `/health` texture capability when the service exposes it, and stores successful output metadata as `texture=true`, `materialMode=hunyuan3d-paint`, and `qualityProfile=texture`.

## GraphDECO 3DGS Adapter

The platform uses the same adapter execution endpoint for the 3DGS train stage:

```http
POST /api/projects/:projectId/runs/:runId/jobs/gs-train-worker/execute
```

```json
{
  "adapterId": "graphdeco-3dgs",
  "run": {
    "method": "gaussian",
    "inputArtifacts": [
      {
        "name": "posed_dataset.zip",
        "type": "dataset",
        "status": "ready"
      }
    ],
    "generation": {
      "sourceType": "capture-set",
      "targetOutput": "splat"
    }
  }
}
```

Until a CUDA worker is configured, the local adapter response is a review plan:

```json
{
  "adapterJob": {
    "adapterId": "graphdeco-3dgs",
    "status": "review",
    "artifacts": [
      {
        "name": "adapter_plan.json",
        "type": "adapter-plan"
      }
    ]
  }
}
```

When `GRAPHDECO_3DGS_API_URL` is configured, the external worker request includes project/run IDs, input artifact metadata, the official GraphDECO repo URL, expected COLMAP dataset shape, and the canonical `convert.py` / `train.py` commands. A successful worker response should look like:

```json
{
  "status": "done",
  "runtime": "cuda-worker",
  "gpu": "NVIDIA CUDA device",
  "iterations": 7000,
  "metrics": {
    "psnr": 31.5
  },
  "artifacts": [
    {
      "name": "training_log.json",
      "type": "training-log",
      "content": {
        "command": "python train.py -s <dataset> -m <model_path>"
      }
    },
    {
      "name": "point_cloud.ply",
      "type": "point-cloud",
      "data": "<base64 PLY bytes>"
    },
    {
      "name": "point_cloud.ply",
      "type": "point-cloud",
      "url": "http://worker-host/artifacts/project/run/point_cloud.ply",
      "download": true
    }
  ]
}
```

The platform stores returned artifacts under `artifacts/<projectId>/<runId>/graphdeco-3dgs/`, sanitizes filenames, and only marks the adapter job `done` when a PLY artifact is present locally. A URL-only `point_cloud.ply` reference is recorded for review, but it is not enough to make the 3DGS run `done`. If a worker returns `download: true`, the platform downloads only same-origin worker artifact URLs and applies `GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES` before marking the PLY local. Error responses, cross-origin downloads, oversized downloads, or missing PLY output remain `review`.

### Manual GraphDECO Output Import

Before a real CUDA worker exists, completed GraphDECO outputs can enter the same run artifact contract through the generic artifact endpoint. Small result files can be uploaded through `/uploads`, then imported by upload ID:

```http
POST /api/projects/:projectId/runs/:runId/artifacts
```

```json
{
  "source": "graphdeco-3dgs-import",
  "uploadIds": ["<point_cloud upload id>", "<training_log upload id>"]
}
```

Large local result files can bypass the JSON/base64 body by passing a server-side path:

```json
{
  "source": "graphdeco-3dgs-import",
  "graphdecoOutputPath": "/path/to/graphdeco/model"
}
```

For explicit files instead of a model directory:

```json
{
  "source": "graphdeco-3dgs-import",
  "localPaths": ["/path/to/point_cloud.ply", "/path/to/training_log.json"]
}
```

Directory import looks for `point_cloud.ply`, `point_cloud/iteration_*/point_cloud.ply`, and `training_log.json`. The import requires at least one `.ply` file, copies files into `artifacts/<projectId>/<runId>/graphdeco-3dgs/`, preserves source upload records when upload IDs are used, and marks `point_cloud.ply` as `type: "point-cloud"` / `status: "ready"`. `training_log.json` is stored as `type: "training-log"`. Server-side path import is restricted to the workspace, the artifact root, or directories listed in `GRAPHDECO_IMPORT_ROOTS`.

The external worker should follow the official GraphDECO path:

- prepare a COLMAP-style dataset containing `images/` and `sparse/0/cameras.bin`, `images.bin`, `points3D.bin`;
- optionally run `python convert.py -s <dataset> [--resize]` for raw capture folders;
- run `python train.py -s <dataset> -m <model_path>`;
- return `graphdeco_model/`, `point_cloud/iteration_*/point_cloud.ply`, and `training_log.json`.

`.splat` belongs to the later SuperSplat/export step; it is not the native first output of GraphDECO training.

The real Hunyuan service should keep this response shape:

```json
{
  "status": "done",
  "provider": "hunyuan-wrapper",
  "mode": "stub",
  "artifactName": "hunyuan_stub_mesh.obj",
  "artifactType": "mesh-stub",
  "artifactUrl": "http://127.0.0.1:8771/artifacts/project/run/hunyuan_stub_mesh.obj",
  "artifacts": [
    { "name": "hunyuan_stub_mesh.obj", "type": "mesh-stub", "url": "http://127.0.0.1:8771/artifacts/project/run/hunyuan_stub_mesh.obj" }
  ],
  "logs": []
}
```
