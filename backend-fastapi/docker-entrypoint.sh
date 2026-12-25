#!/bin/sh
set -eu

if [ "${SERVICE_NAME:-all}" = "worker" ]; then
  exec python -m app.worker.runner --interval "${WORKER_INTERVAL_SECONDS:-15}"
fi

exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}"
