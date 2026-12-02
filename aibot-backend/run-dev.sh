#!/bin/bash
# Dev runner for the AI Assistant backend (FastAPI). Binds to localhost only —
# the admin app reaches it through admin-backend's authenticated proxy.
cd "$(dirname "$0")"
exec .venv/bin/uvicorn main:app --host 127.0.0.1 --port "${PORT:-8000}" --reload
