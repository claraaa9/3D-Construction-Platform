#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

export HY3DGEN_MODELS="${HY3DGEN_MODELS:-$PWD/.models/hy3dgen}"
export PYTORCH_ENABLE_MPS_FALLBACK="${PYTORCH_ENABLE_MPS_FALLBACK:-1}"
export TOKENIZERS_PARALLELISM="${TOKENIZERS_PARALLELISM:-false}"

PORT="${HUNYUAN3D_PORT:-8081}"
DEVICE="${HUNYUAN3D_DEVICE:-mps}"

exec .venv/bin/python external/Hunyuan3D-2/api_server.py \
  --host 127.0.0.1 \
  --port "$PORT" \
  --model_path tencent/Hunyuan3D-2mini \
  --device "$DEVICE" \
  --limit-model-concurrency 1
