"""Proceso de voz para los comandos /brat con audio. EXPERIMENTAL.

Usa dos motores libres, los dos en el equipo y sin internet:
- Piper (piper-tts): rápido.
- Kokoro (kokoro-onnx): más natural, pero bastante más lento. Es opcional: solo se carga si se pide.

El bot lo abre una vez y le manda pedidos por stdin, uno por línea, en JSON:
    {"id": 1, "engine": "piper", "text": "hola", "model": "ruta/voz.onnx", "out": "ruta/salida.wav"}
    {"id": 2, "engine": "kokoro", "text": "hola", "model": "ruta/kokoro.onnx",
     "voices": "ruta/voices.bin", "voice": "ef_dora", "lang": "es-419", "out": "ruta/salida.wav"}
y recibe la respuesta por stdout, también una por línea:
    {"id": 1, "ok": true}    o    {"id": 1, "ok": false, "error": "..."}

Los modelos se cargan la primera vez que se piden y quedan en memoria. El proceso
termina cuando el bot cierra stdin (por inactividad o al apagarse).
"""

import json
import sys
import wave

# Windows no usa UTF-8 por defecto en las tuberías: sin esto, las tildes y la ñ se leen mal.
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

piper_voices = {}
kokoro_models = {}


def synthesize_piper(request):
    try:
        from piper_tts import PiperVoice, SynthesisConfig
    except ImportError:  # piper-tts < 1.4 usaba el nombre "piper"
        from piper import PiperVoice, SynthesisConfig

    model_path = request["model"]
    voice = piper_voices.get(model_path)
    if voice is None:
        voice = PiperVoice.load(model_path)
        piper_voices[model_path] = voice
    config = SynthesisConfig(length_scale=request.get("length_scale"))
    with wave.open(request["out"], "wb") as wav_file:
        voice.synthesize_wav(request["text"], wav_file, syn_config=config)


def synthesize_kokoro(request):
    import numpy as np
    from kokoro_onnx import Kokoro

    key = (request["model"], request["voices"])
    model = kokoro_models.get(key)
    if model is None:
        model = Kokoro(request["model"], request["voices"])
        kokoro_models[key] = model
    samples, sample_rate = model.create(
        request["text"],
        voice=request["voice"],
        speed=float(request.get("speed") or 1.0),
        lang=request.get("lang") or "es",
    )
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype(np.int16)
    with wave.open(request["out"], "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(pcm.tobytes())


ENGINES = {"piper": synthesize_piper, "kokoro": synthesize_kokoro}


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
        engine = ENGINES.get(request.get("engine") or "piper")
        if engine is None:
            raise ValueError(f"motor de voz desconocido: {request.get('engine')}")
        engine(request)
        reply({"id": request_id, "ok": True})
    except Exception as err:  # el bot decide qué decirle a la persona
        reply({"id": request_id, "ok": False, "error": f"{type(err).__name__}: {err}"})
