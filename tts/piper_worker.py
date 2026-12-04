"""Proceso de voz (Piper) para los comandos /brat con audio. EXPERIMENTAL.

El bot lo abre una vez y le manda pedidos por stdin, uno por línea, en JSON:
    {"id": 1, "text": "hola", "model": "ruta/voz.onnx", "out": "ruta/salida.wav"}
y recibe la respuesta por stdout, también una por línea:
    {"id": 1, "ok": true}    o    {"id": 1, "ok": false, "error": "..."}

Las voces se cargan la primera vez que se piden y quedan en memoria. El proceso
termina cuando el bot cierra stdin (por inactividad o al apagarse).
"""

import json
import sys
import wave

try:
    from piper_tts import PiperVoice, SynthesisConfig
except ImportError:  # piper-tts < 1.4 usaba el nombre "piper"
    from piper import PiperVoice, SynthesisConfig

# Windows no usa UTF-8 por defecto en las tuberías: sin esto, las tildes y la ñ se leen mal.
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

voices = {}


def get_voice(model_path):
    voice = voices.get(model_path)
    if voice is None:
        voice = PiperVoice.load(model_path)
        voices[model_path] = voice
    return voice


def reply(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    request_id = None
    try:
        request = json.loads(line)
        request_id = request.get("id")
        voice = get_voice(request["model"])
        config = SynthesisConfig(length_scale=request.get("length_scale"))
        with wave.open(request["out"], "wb") as wav_file:
            voice.synthesize_wav(request["text"], wav_file, syn_config=config)
        reply({"id": request_id, "ok": True})
    except Exception as err:  # el bot decide qué decirle a la persona
        reply({"id": request_id, "ok": False, "error": f"{type(err).__name__}: {err}"})
