#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

PYTHON_BIN="${HUNYUAN3D_PYTHON:-.venv/bin/python}"
PORT="${HUNYUAN3D_PORT:-8081}"
MODEL_PATH="${HUNYUAN3D_MODEL_PATH:-tencent/Hunyuan3D-2mini}"
TEXTURE_MODEL_PATH="${HUNYUAN3D_TEXTURE_MODEL_PATH:-tencent/Hunyuan3D-2}"

if [[ "${HUNYUAN3D_LICENSE_CONFIRMED:-0}" != "1" ]]; then
  echo "Hunyuan texture worker was not started: verify that the deployment territory and use comply with the Tencent Hunyuan license." >&2
  echo "After that review, set HUNYUAN3D_LICENSE_CONFIRMED=1 explicitly." >&2
  exit 1
fi

if [[ ! -x "$PYTHON_BIN" ]]; then
  echo "Hunyuan texture worker: Python executable not found at $PYTHON_BIN." >&2
  exit 1
fi

if ! "$PYTHON_BIN" -c 'import torch, custom_rasterizer; raise SystemExit(0 if torch.cuda.is_available() else 1)' >/dev/null 2>&1; then
  echo "Hunyuan texture worker requires an NVIDIA/CUDA PyTorch runtime and the compiled custom_rasterizer extension." >&2
  echo "Install the official texture dependencies on a CUDA host before starting this worker." >&2
  exit 1
fi

export HY3DGEN_MODELS="${HY3DGEN_MODELS:-$PWD/.models/hy3dgen}"
export TOKENIZERS_PARALLELISM="${TOKENIZERS_PARALLELISM:-false}"

exec "$PYTHON_BIN" external/Hunyuan3D-2/api_server.py \
  --host "${HUNYUAN3D_HOST:-0.0.0.0}" \
  --port "$PORT" \
  --model_path "$MODEL_PATH" \
  --tex_model_path "$TEXTURE_MODEL_PATH" \
  --device cuda \
  --limit-model-concurrency 1 \
  --enable_tex
