# GraphDECO Worker Scaffold

`server/graphdeco-worker.mjs` is a deployable protocol scaffold for a separate NVIDIA/CUDA machine. It is not meant to run GraphDECO training inside the local Apple Silicon Platform API process.

## Modes

```bash
node server/graphdeco-worker.mjs 8783
```

Default mode is `plan`: `POST /train` returns setup guidance and a `training_log.json` payload, but it does not run `train.py` or return a ready PLY.

For smoke tests only:

```bash
GRAPHDECO_WORKER_MODE=mock node server/graphdeco-worker.mjs 8783
```

Mock mode writes a tiny ASCII `point_cloud.ply` under the worker output root and returns it as a same-origin downloadable artifact. Do not use this as a product generation path.

For a real CUDA worker:

```bash
GRAPHDECO_WORKER_MODE=execute \
GRAPHDECO_WORKER_ALLOW_EXECUTE=true \
GRAPHDECO_REPO_DIR=/srv/gaussian-splatting \
GRAPHDECO_WORKER_DATA_ROOTS=/srv/datasets \
GRAPHDECO_WORKER_OUTPUT_ROOT=/srv/graphdeco-runs \
GRAPHDECO_WORKER_GPU_LABEL="NVIDIA CUDA" \
node server/graphdeco-worker.mjs 8783
```

`GRAPHDECO_REPO_DIR` must contain the official GraphDECO `train.py`. `GRAPHDECO_WORKER_DATA_ROOTS` bounds which dataset directories can be used. The request must provide `datasetPath`, `source.datasetPath`, or `source.datasetLocalPath` inside one of those roots.

## Platform Wiring

Start the Platform API with:

```bash
GRAPHDECO_3DGS_API_URL=http://127.0.0.1:8783 \
node server/platform-api.mjs 8765
```

The platform posts to `/train` by default. Override with `GRAPHDECO_3DGS_TRAIN_PATH` if the worker is behind another route. `GRAPHDECO_3DGS_API_KEY` is sent as both `Authorization: Bearer ...` and `X-API-Key`.

The worker response can return:

- `training_log.json` as object `content`;
- `point_cloud.ply` as base64 `data`;
- or a same-origin artifact URL with `download: true`.

The platform only marks the `graphdeco-3dgs` job `done` after it has a locally stored `.ply` artifact. URL-only references remain `review` unless they are explicitly downloaded and saved.

Download safety:

- only same-origin worker artifact URLs are downloaded;
- `GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES` caps each downloaded artifact, defaulting to 256MB;
- cross-origin or oversized downloads fall back to review with an adapter plan.

## Expected Dataset

The worker expects a GraphDECO/COLMAP-style dataset:

```text
dataset/
  images/
  sparse/
    0/
      cameras.bin
      images.bin
      points3D.bin
```

If raw captures need GraphDECO `convert.py`, set `GRAPHDECO_WORKER_RUN_CONVERT=true`; otherwise execute mode runs:

```bash
python train.py -s <datasetPath> -m <workerOutputRoot>/<projectId>/<runId>/graphdeco_model
```
