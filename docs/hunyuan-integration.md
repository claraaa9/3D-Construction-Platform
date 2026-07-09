# Hunyuan3D Integration

This project supports Hunyuan3D as the first real `image3d` route. The platform does not download model weights or run GPU jobs by itself; it calls a separately started service through the `hunyuan3d` adapter.

## Official Sources

- Official repo: <https://github.com/Tencent-Hunyuan/Hunyuan3D-2>
- Official API server command in README:

```bash
python api_server.py --host 0.0.0.0 --port 8080
```

The official README shows `/generate` accepting JSON with a base64 image and writing the response to a `.glb` file. It also documents code usage through `Hunyuan3DDiTFlowMatchingPipeline` and `Hunyuan3DPaintPipeline`.

## Runtime Modes

| Mode | Env | Meaning |
| --- | --- | --- |
| Platform JSON wrapper | `HUNYUAN3D_API_MODE=platform-json` or unset | Calls a wrapper/custom service that accepts the platform JSON contract and returns JSON artifacts. |
| Official sync | `HUNYUAN3D_API_MODE=official-sync` or `official` | Calls official `/generate`, sends base64 input, stores returned binary model as a run artifact. |
| Official async | `HUNYUAN3D_API_MODE=official-async` | Calls official `/send`, polls `/status/:uid`, decodes `model_base64`, and stores the GLB artifact. |

## Environment

```bash
HUNYUAN3D_API_URL=http://127.0.0.1:8080
HUNYUAN3D_API_MODE=official-sync
HUNYUAN3D_OUTPUT_TYPE=glb
HUNYUAN3D_ENABLE_TEXTURE=0
HUNYUAN3D_FORCE_QUALITY=detail
HUNYUAN3D_TIMEOUT_MS=1800000
node server/platform-api.mjs 8765
```

Optional:

```bash
HUNYUAN3D_GENERATE_PATH=/generate
HUNYUAN3D_SEND_PATH=/send
HUNYUAN3D_STATUS_PATH=/status
HUNYUAN3D_DEFAULT_QUALITY=detail
HUNYUAN3D_NUM_INFERENCE_STEPS=50
HUNYUAN3D_OCTREE_RESOLUTION=380
HUNYUAN3D_GUIDANCE_SCALE=5.0
HUNYUAN3D_NUM_CHUNKS=20000
HUNYUAN3D_POLL_INTERVAL_MS=1500
HUNYUAN3D_API_KEY=...
```

`HUNYUAN3D_API_KEY` is optional and only needed if the service is protected by a gateway. The adapter sends it as `Authorization: Bearer ...` and `X-API-Key`.

## Request Mapping

- First image upload -> `image: <base64>`
- Text prompt -> `text`, only when the Hunyuan service supports text-to-3D
- `generation.mode === "texture"` or `HUNYUAN3D_ENABLE_TEXTURE=1` -> `texture: true`
- Default output -> `type: "glb"`
- Quality mode -> explicit official API parameters:
  - `draft`: `num_inference_steps=5`, `octree_resolution=128`
  - `balanced`: `num_inference_steps=25`, `octree_resolution=256`
  - `detail`: `num_inference_steps=50`, `octree_resolution=380`
  - `texture`: `num_inference_steps=50`, `octree_resolution=380`, `face_count=40000`

The same values can be overridden with `HUNYUAN3D_FORCE_QUALITY`, `HUNYUAN3D_DEFAULT_QUALITY`, `HUNYUAN3D_NUM_INFERENCE_STEPS`, `HUNYUAN3D_OCTREE_RESOLUTION`, `HUNYUAN3D_GUIDANCE_SCALE`, `HUNYUAN3D_NUM_CHUNKS`, `HUNYUAN3D_FACE_COUNT`, and `HUNYUAN3D_SEED`. `HUNYUAN3D_FORCE_QUALITY=detail` is the recommended local setting when slow but feasible generation is preferred over quick drafts. `hunyuan_response.json` records the selected quality profile, quality source, input summary, and request parameters; failed official calls also write `hunyuan_failure_evidence.json`.

The adapter stores returned models under:

```text
artifacts/<projectId>/<runId>/hunyuan3d/
```

and attaches them to `WorkflowRun.artifacts` / `artifactIndex`.

For a textured result, the stored model artifact also carries:

```json
{
  "type": "mesh-glb",
  "texture": true,
  "materialMode": "hunyuan3d-paint",
  "qualityProfile": "texture"
}
```

The app displays `含纹理材质` on that result. This metadata records the requested and completed Paint route; final release QA should additionally parse the real GLB and require embedded `materials`, `textures`, and `images`.

## Resource Boundary

The official README says shape generation takes about 6GB VRAM and shape+texture about 16GB VRAM. Treat texture mode as a deliberate GPU/service decision. This Mac app process should not run large Hunyuan weights directly.

The vendored Paint implementation is CUDA-only: it compiles a CUDA rasterizer, defaults its renderer to `cuda`, and needs the separate Delight and Paint model folders. The current M2/MPS environment therefore cannot run this official texture path even if it is allowed more time.

## NVIDIA/CUDA Texture Worker

Use a separate Linux NVIDIA host. A 24GB-or-larger GPU is the safer target because the official documents contain both a 16GB combined estimate and larger model-specific memory figures.

Prepare the official environment on that host:

```bash
pip install -r external/Hunyuan3D-2/requirements.txt
cd external/Hunyuan3D-2/hy3dgen/texgen/custom_rasterizer
python setup.py install
cd ../differentiable_renderer
python setup.py install
```

Install or pre-stage `tencent/Hunyuan3D-2mini` shape weights plus the `hunyuan3d-delight-v2-0` and `hunyuan3d-paint-v2-0-turbo` folders. No project script downloads these heavy weights automatically.

After verifying the applicable Tencent Hunyuan license and territory:

```bash
HUNYUAN3D_LICENSE_CONFIRMED=1 scripts/start-hunyuan-cuda-texture.sh
```

On the Mac/platform host, point to that service:

```bash
HUNYUAN3D_API_URL=http://CUDA_WORKER:8081 scripts/start-platform-hunyuan-texture.sh
```

This route deliberately uses `official-sync` and GLB. Textured OBJ/glTF can have companion MTL/image/buffer files, while the platform artifact contract currently stores the returned model as one file.

The worker exposes `GET /health` with `capabilities.texture`. Before a textured request, the platform checks this endpoint when available and fails clearly if the configured service is shape-only.

After the first real generation, verify that Paint data is actually embedded:

```bash
node scripts/verify-textured-glb.mjs artifacts/<project>/<run>/hunyuan3d/hunyuan3d_result.glb
```

The command requires at least one material, texture, image, and an embedded image buffer/data URI. A geometry-only GLB fails instead of being mislabeled as textured.

License note: the current official Hunyuan 3D 2.0 and 2.1 community license text says it does not apply in the EU, United Kingdom, or South Korea. Confirm the actual worker/use territory or obtain an applicable license before running; this is a deployment gate, not a technical setting.

## Local Mac Shape-Only Install

Current verified local target:

- Machine: Apple M2 Pro MacBook Pro, 16GB unified memory, 16-core Apple GPU.
- Supported route: Hunyuan3D-2mini shape-only on Apple MPS.
- Avoid for now: Hunyuan3D-2.1, texture generation, PBR, training, or CUDA-specific installs.
- Official source downloaded to `external/Hunyuan3D-2`.
- Python environment lives in `.venv`.
- Minimum model weights live in `.models/hy3dgen/tencent/Hunyuan3D-2mini`.

Downloaded model files:

```text
.models/hy3dgen/tencent/Hunyuan3D-2mini/hunyuan3d-dit-v2-mini-turbo/config.yaml
.models/hy3dgen/tencent/Hunyuan3D-2mini/hunyuan3d-dit-v2-mini-turbo/model.fp16.safetensors
.models/hy3dgen/tencent/Hunyuan3D-2mini/hunyuan3d-vae-v2-mini-turbo/config.yaml
.models/hy3dgen/tencent/Hunyuan3D-2mini/hunyuan3d-vae-v2-mini-turbo/model.fp16.safetensors
```

Local size snapshot:

```text
external/Hunyuan3D-2                         79M
.venv                                       1.6G
.models/hy3dgen/tencent/Hunyuan3D-2mini     4.6G
```

Local Mac patch in `external/Hunyuan3D-2`:

- `hy3dgen/shapegen/__init__.py` lazily loads `pymeshlab` postprocessors so shape-only imports do not hang on plugin initialization.
- `api_server.py` imports `FloaterRemover`, `DegenerateFaceRemover`, and `FaceReducer` only inside the texture branch.
- `api_server.py` exposes texture capability through `/health` and returns a clear error if Paint was not enabled.

Because `external/` is intentionally excluded from Git, these changes are versioned as:

```bash
git apply patches/hunyuan3d-platform.patch
```

Start the local shape-only Hunyuan service:

```bash
scripts/start-hunyuan-local.sh
```

Then start the platform API with the local Hunyuan adapter settings:

```bash
scripts/start-platform-hunyuan-local.sh
```

The script applies these settings:

```bash
HUNYUAN3D_API_URL=http://127.0.0.1:8081
HUNYUAN3D_API_MODE=official-sync
HUNYUAN3D_ENABLE_TEXTURE=0
HUNYUAN3D_FORCE_QUALITY=detail
HUNYUAN3D_NUM_INFERENCE_STEPS=50
HUNYUAN3D_OCTREE_RESOLUTION=380
HUNYUAN3D_NUM_CHUNKS=20000
HUNYUAN3D_TIMEOUT_MS=1800000
```

Open `http://127.0.0.1:8765/` for real generation. Opening `index.html` through `file://` only enables browser-local fallback behavior and cannot execute Hunyuan backend adapters.

Verified:

```text
torch 2.12.1
MPS available outside sandbox: true
Hunyuan3D-2mini mini-turbo local load: load ok mps
```

Verified for geometry-only GLB:

- Platform artifacts are served with `model/gltf-binary`.
- PlayCanvas loads GLB/GLTF in the page and preserves embedded materials.

Not yet verified:

- A real CUDA Paint output with embedded `materials`, `textures`, and `images`. The current repository contains only geometry-only Hunyuan GLBs.

## Smoke Coverage

`node scripts/smoke-test.mjs` now verifies:

- existing platform JSON wrapper path
- fallback assets remain `review` / `local-fallback-mesh`
- official sync `/generate` binary GLB response
- official sync texture request parameters and textured artifact metadata
- official async `/send` + `/status/:uid` base64 GLB response
- persisted runs and artifact index after restart
