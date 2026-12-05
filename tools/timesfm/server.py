"""Local TimesFM 2.5 sidecar for Kai (ported from timeline-sim-next).

POST /forecast {"model": "timesfm-2.5", "history": [floats], "horizon": int}
  -> {"model", "checkpoint", "license", "p10": [...], "p50": [...], "p90": [...]}
GET /health -> {"ok": true, "loaded": [...]}

Binds 127.0.0.1 only: price history never leaves the machine. Weights download once from Hugging Face into the
HF cache (~800 MB). Only TimesFM 2.5 is served: its weights are Apache-2.0. TimesFM 3.0 weights are non-commercial
and are refused.
"""

from __future__ import annotations

import json
import math
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

HOST = "127.0.0.1"
PORT = int(os.environ.get("KAI_TIMESFM_PORT", "4811"))
MAX_CONTEXT = 2048
MAX_HORIZON = 256
MAX_BODY = 256 * 1024
MODEL = "timesfm-2.5"
CHECKPOINT = "google/timesfm-2.5-200m-pytorch"
LICENSE = "Apache-2.0"

_model: object | None = None
_lock = threading.Lock()


def _load():
    global _model
    with _lock:
        if _model is not None:
            return _model
        import timesfm  # heavy import, only once

        instance = timesfm.TimesFM_2p5_200M_torch.from_pretrained(CHECKPOINT)
        instance.compile(
            timesfm.ForecastConfig(
                max_context=1024,
                max_horizon=MAX_HORIZON,
                normalize_inputs=True,
                use_continuous_quantile_head=True,
                force_flip_invariance=True,
                infer_is_positive=True,
                fix_quantile_crossing=True,
            )
        )
        _model = instance
        return instance


def _deciles(history: np.ndarray, horizon: int) -> tuple[list[float], list[float], list[float]]:
    _, quantiles = _load().forecast(horizon=horizon, inputs=[history])  # (1, horizon, 10): mean, then q10..q90
    q = np.asarray(quantiles)[0]
    offset = 1 if q.shape[-1] == 10 else 0
    p10, p50, p90 = q[:, offset + 0], q[:, offset + 4], q[:, offset + 8]
    return [float(v) for v in p10], [float(v) for v in p50], [float(v) for v in p90]


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:  # quiet, no request bodies in logs
        print(f"[timesfm] {self.command} {self.path} {args[1] if len(args) > 1 else ''}")

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send(200, {"ok": True, "loaded": [MODEL] if _model is not None else []})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/forecast":
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(413, {"error": "body too large or empty"})
            return
        try:
            request = json.loads(self.rfile.read(length))
            model = request.get("model", MODEL)
            history = request["history"]
            horizon = int(request["horizon"])
        except (ValueError, KeyError, TypeError, AttributeError):
            self._send(400, {"error": "expected {model, history, horizon}"})
            return
        if model != MODEL:
            self._send(400, {"error": f"only {MODEL} is served (TimesFM 3.0 weights are non-commercial)"})
            return
        if not (1 <= horizon <= MAX_HORIZON) or not isinstance(history, list) or not (30 <= len(history) <= MAX_CONTEXT):
            self._send(400, {"error": f"horizon 1..{MAX_HORIZON}, history 30..{MAX_CONTEXT} points"})
            return
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in history):
            self._send(400, {"error": "history must be finite numbers"})
            return
        try:
            p10, p50, p90 = _deciles(np.asarray(history, dtype=np.float32), horizon)
        except Exception as error:  # model errors go back to the caller, not a stack trace
            self._send(500, {"error": f"{type(error).__name__}: {error}"[:300]})
            return
        self._send(200, {"model": MODEL, "checkpoint": CHECKPOINT, "license": LICENSE, "p10": p10, "p50": p50, "p90": p90})


if __name__ == "__main__":
    print(f"[timesfm] Kai sidecar on http://{HOST}:{PORT} (the model loads on the first request)")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
