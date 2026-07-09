# First Execution Plan - 2026-07-01

## Decision

Start from the existing `/Users/lizitong/Documents/Project-3D construction` progress and continue work in this repository:

`/Users/lizitong/Documents/Platform-3D Construction`

The first real toolchain lane should be an `image3d` route compatible with the existing `HUNYUAN3D_API_URL` + `/generate` adapter contract. This is the shortest path because the platform already has:

- `GET /api/toolchains`
- `POST /api/projects/:projectId/runs/:runId/jobs/:worker/execute`
- `hunyuan3d` adapter slot
- `server/hunyuan-wrapper.mjs` protocol scaffold
- `WorkflowRun` / `ResultAsset` artifact attachment

## Why This Lane

- Hunyuan3D has an official repo, API server path, and model family for image-to-shape plus texture generation.
- The repo's published VRAM guidance makes self-hosting a deliberate decision: shape generation can be lighter, shape+texture is heavier.
- GraphDECO 3DGS remains important, but its official implementation expects CUDA and high VRAM, so it is better as an external GPU worker lane.
- SuperSplat is a strong viewer/export bridge for splat assets, not a replacement for 3DGS training.
- glTF-Validator is a good follow-up QA tool once GLB/glTF output exists.

References checked:

- Hunyuan3D-2 official repo: https://github.com/Tencent-Hunyuan/Hunyuan3D-2
- GraphDECO gaussian-splatting official repo: https://github.com/graphdeco-inria/gaussian-splatting
- PlayCanvas SuperSplat official repo: https://github.com/playcanvas/supersplat
- Khronos glTF-Validator official repo: https://github.com/KhronosGroup/glTF-Validator

## First Product Fix Completed

Fallback outputs are now visibly and structurally marked as fallback:

- `browser-relief` / `image_relief_model.obj`
- `browser-prompt` / `local_prompt_model.obj`
- `local-primitive` backend output
- protocol stub outputs

They display as `review` quality, not final `ready` output, and the UI explains that they are low-fidelity local fallback assets for preview/workflow validation.

## Hunyuan Adapter Progress

The adapter now supports three modes:

- `platform-json`: current no-weight wrapper/custom JSON protocol.
- `official-sync`: official Hunyuan `/generate` shape, base64 input, binary model response.
- `official-async`: official `/send` + `/status/:uid`, base64 GLB response.

Smoke tests cover all three without downloading model weights by using local mock services.

## Backend-Integrator Start Gate

Do not start real backend integration until these are true:

- User or leader confirms the first route: Hunyuan3D self-hosted, external API, or another image-to-3D service.
- Runtime is real, not `server/hunyuan-wrapper.mjs`.
- Endpoint, request shape, response shape, output format, and artifact storage path are known.
- User approves any heavy model download, Docker, GPU/cloud use, paid API, or API key handling.
- A real smoke input is available.

## Immediate Next Choices

1. Use external/self-hosted Hunyuan3D-compatible service first.
2. Improve viewer next: inline GLB/glTF preview and clearer splat handoff.
3. Add per-method input gating before generation.
4. Keep QA as a generated-asset action, not a primary dashboard.
