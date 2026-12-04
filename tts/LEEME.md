# Voz para los stickers de texto (EXPERIMENTAL)

Los comandos `/brat-voz`, `/brat-mujer`, `/brat-es`, `/brat-robot`, `/brat-dora`, `/brat-alex` y `/brat-santa` crean el sticker de `/brat` con el texto leído en voz alta. La voz se genera **en tu PC** con dos motores libres; no se envía nada a internet:

- **[Piper](https://github.com/OHF-Voice/piper1-gpl):** rápido (menos de 1 s por audio una vez cargado).
- **[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M)** (con [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx)): más natural y con acento latinoamericano, pero tarda unas 2-3 veces la duración del audio (5-8 s por sticker en un Ryzen 3 2200G).

> 🧪 **Es una función experimental.** Puede fallar, tardar más de la cuenta o pronunciar mal algunas palabras. Si una voz no está instalada, su comando solo responde que la voz no está disponible; el resto del bot funciona igual.

## Instalar

Necesitas **Python 3.10 o superior**. Desde la carpeta del bot:

### Windows (PowerShell)

```powershell
python -m venv tts\venv
tts\venv\Scripts\python.exe -m pip install piper-tts kokoro-onnx
tts\venv\Scripts\python.exe -m piper.download_voices --download-dir tts\voces es_MX-ald-medium es_MX-claude-high es_ES-davefx-medium
mkdir tts\kokoro
curl.exe -L -o tts\kokoro\kokoro-v1.0.int8.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx
curl.exe -L -o tts\kokoro\voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
```

### Linux / macOS

```bash
python3 -m venv tts/venv
tts/venv/bin/python -m pip install piper-tts kokoro-onnx
tts/venv/bin/python -m piper.download_voices --download-dir tts/voces es_MX-ald-medium es_MX-claude-high es_ES-davefx-medium
mkdir -p tts/kokoro
curl -L -o tts/kokoro/kokoro-v1.0.int8.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx
curl -L -o tts/kokoro/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
```

Ocupa unos 600 MB en total: el entorno de Python, unos 60 MB por voz de Piper y unos 120 MB de Kokoro. Las carpetas `tts/venv/`, `tts/voces/` y `tts/kokoro/` no se suben a GitHub.

Kokoro es opcional. Si solo quieres Piper, instala `piper-tts` y omite las líneas de `kokoro`: los comandos `/brat-dora`, `/brat-alex` y `/brat-santa` avisarán que su voz no está instalada.

No hace falta reiniciar el bot: abre el proceso de voz con el primer pedido.

## Cómo funciona

- `voz_worker.py` es un proceso de Python que el bot abre al primer pedido. Deja los modelos cargados en memoria, así que los siguientes audios salen más rápido.
- Tras 10 minutos sin pedidos se cierra solo para liberar memoria (medido: unos 150 MB con una voz de Piper y unos 340 MB con Kokoro también cargado). Se cambia con `tts.idleMinutes` en `bot.config.js`.
- Los emojis no se leen en voz alta. Piper lee como máximo 300 caracteres y Kokoro 150, porque es más lento (`tts.maxChars` y `tts.kokoro.maxChars`).
- Kokoro usa pronunciación latinoamericana (`es-419`: "c" y "z" suenan como "s"). Se cambia a la de España con `tts.kokoro.lang: 'es'`.
- `/brat-robot` es la voz de hombre de Piper con un filtro de ffmpeg que la vuelve robótica. **No es la voz de Loquendo** ni la imita a partir de grabaciones suyas.

## Voces y licencias

| Comando | Motor y voz | Licencia de la voz, según su ficha |
|---|---|---|
| `/brat-voz`, `/brat-hombre`, `/brat-robot` | Piper `es_MX-ald-medium` (hombre, México) | [Unlicense](https://huggingface.co/datasets/rmcpantoja/Ald_Mexican_Spanish_speech_dataset) (dominio público); modelo base CC0 |
| `/brat-mujer` | Piper `es_MX-claude-high` (mujer, México) | Apache-2.0, según su [ficha](https://huggingface.co/rhasspy/piper-voices/tree/main/es/es_MX/claude/high). El origen de las grabaciones no está documentado: si vas a usarla fuera de pruebas, revísalo o cámbiala por otra voz |
| `/brat-es` | Piper `es_ES-davefx-medium` (hombre, España) | [CC0](https://github.com/OHF-Voice/voice-datasets) (dominio público) |
| `/brat-dora` | Kokoro `ef_dora` (mujer) | [Apache-2.0](https://huggingface.co/hexgrad/Kokoro-82M) |
| `/brat-alex` | Kokoro `em_alex` (hombre) | Apache-2.0 |
| `/brat-santa` | Kokoro `em_santa` (hombre) | Apache-2.0 |

Las fichas de Piper están en <https://huggingface.co/rhasspy/piper-voices/tree/main/es>.

Sobre Kokoro: su ficha dice que se entrenó solo con audio de dominio público, con licencias permisivas o **generado con servicios comerciales de voz**. Esa última parte no es un problema de derechos de autor, pero puede que no cumpla los términos de esos servicios. Para pruebas personales es razonable; tenlo en cuenta si el bot pasa a ser algo público o comercial.

Para cambiar una voz, descarga otro modelo y ponlo en `tts.voices` de `bot.config.js`. **Antes de usar otra voz, lee su ficha (`MODEL_CARD`)**:

- Hay voces que solo permiten uso **no comercial**, o que parten de voces base con licencia restringida (por ejemplo, las entrenadas a partir de *lessac*, como `es_AR-daniela-high`).
- No uses modelos que copien la voz de una persona real o de un producto comercial (por ejemplo, "clones" de Loquendo, Cortana o de famosos hechos por terceros) sin permiso de sus dueños.

## Licencias de los programas

- **Piper (`piper-tts`)**: GPL-3.0-or-later. Incluye espeak-ng (GPL-3.0).
- **kokoro-onnx**: MIT. Usa `phonemizer-fork` (GPL-3.0) y espeak-ng.
- **onnxruntime**: MIT.

El bot **no incluye ni modifica** estos programas: los ejecuta como un proceso aparte que cada persona instala con `pip`. Por eso la licencia MIT del bot no cambia.

Si redistribuyes una copia del bot **con** `tts/venv` dentro (por ejemplo, en un zip), estarías distribuyendo software GPL-3.0 y debes cumplir esa licencia: incluirla e indicar dónde conseguir el código fuente. Lo más simple es no incluir esa carpeta y que cada persona siga los pasos de "Instalar".
