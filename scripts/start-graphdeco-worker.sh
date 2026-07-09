#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="${NODE_BIN:-node}"
PORT="${GRAPHDECO_WORKER_PORT:-8783}"

cd "$ROOT_DIR"

echo "Starting GraphDECO worker scaffold on http://127.0.0.1:${PORT}/"
echo "Mode: ${GRAPHDECO_WORKER_MODE:-plan}"
echo "Set GRAPHDECO_WORKER_MODE=execute, GRAPHDECO_WORKER_ALLOW_EXECUTE=true, GRAPHDECO_REPO_DIR, and GRAPHDECO_WORKER_DATA_ROOTS on a CUDA machine to run training."

exec "$NODE_BIN" server/graphdeco-worker.mjs "$PORT"
