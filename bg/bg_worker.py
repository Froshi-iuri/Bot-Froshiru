"""Worker persistente para quitar el fondo de una imagen con ONNX Runtime (CPU).

Usa onnxruntime y numpy ya instalados en tts/venv, manteniendo la sesión cargada en
memoria para evitar el arranque de Python en cada pedido. Se cierra tras inactividad.

Protocolo JSON por líneas en stdin/stdout:
  Entrada: {"id": 1, "model": ".../silueta.onnx", "in_rgb": ".../in.rgb", "out_mask": ".../out.mask", "size": 320}
  Salida:  {"id": 1, "ok": true}  o  {"id": 1, "ok": false, "error": "..."}
"""

import json
import os
import sys

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

import numpy as np
import onnxruntime as ort

MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)

sessions = {}


def get_session(model_path):
    sess = sessions.get(model_path)
    if sess is None:
        opts = ort.SessionOptions()
        # Limita hilos para no saturar CPUs de 4 hilos como Ryzen 3 2200G mientras FFmpeg trabaja
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        sess = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
        sessions[model_path] = sess
    return sess


def remove_bg_mask(request):
    model_path = request["model"]
    in_rgb_path = request["in_rgb"]
    out_mask_path = request["out_mask"]
    size = int(request.get("size") or 320)

    raw = np.fromfile(in_rgb_path, dtype=np.uint8)
    expected = size * size * 3
    if raw.size != expected:
        raise ValueError(f"Tamaño de entrada inválido: {raw.size} != {expected}")

    img = raw.reshape(size, size, 3).astype(np.float32)
    max_val = float(np.max(img))
    if max_val > 0.0:
        img /= max_val
    img = (img - MEAN) / STD
    # HWC -> NCHW [1, 3, H, W]
    inp = np.transpose(img, (2, 0, 1))[np.newaxis, ...].astype(np.float32, copy=False)

    sess = get_session(model_path)
    input_name = sess.get_inputs()[0].name
    outputs = sess.run(None, {input_name: inp})
    pred = np.squeeze(outputs[0]).astype(np.float32)

    if pred.ndim > 2:
        pred = pred[0]

    ma = float(np.max(pred))
    mi = float(np.min(pred))
    if ma > mi:
        norm = (pred - mi) / (ma - mi)
    else:
        norm = np.zeros_like(pred, dtype=np.float32)

    mask = np.clip(norm * 255.0, 0, 255).astype(np.uint8)
    if mask.shape != (size, size):
        raise ValueError(f"Salida inesperada del modelo: {mask.shape}")

    os.makedirs(os.path.dirname(os.path.abspath(out_mask_path)), exist_ok=True)
    mask.tofile(out_mask_path)


def reply(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    request_id = None
    try:
        req = json.loads(line)
        request_id = req.get("id")
        remove_bg_mask(req)
        reply({"id": request_id, "ok": True})
    except Exception as err:
        reply({"id": request_id, "ok": False, "error": f"{type(err).__name__}: {err}"})
