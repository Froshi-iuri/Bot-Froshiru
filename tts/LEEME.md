# Voz para los stickers de texto (EXPERIMENTAL)

Los comandos `/brat-voz`, `/brat-mujer`, `/brat-es` y `/brat-robot` crean el sticker de `/brat` con el texto leído en voz alta. La voz se genera **en tu PC** con [Piper](https://github.com/OHF-Voice/piper1-gpl): no se envía nada a internet.

> 🧪 **Es una función experimental.** Puede fallar, tardar más de la cuenta o pronunciar mal algunas palabras. Si Piper no está instalado, esos comandos solo responden que la voz no está disponible; el resto del bot funciona igual.

## Instalar

Necesitas **Python 3.10 o superior**. Desde la carpeta del bot:

### Windows (PowerShell)

```powershell
python -m venv tts\venv
tts\venv\Scripts\python.exe -m pip install piper-tts
tts\venv\Scripts\python.exe -m piper.download_voices --download-dir tts\voces es_MX-ald-medium es_MX-claude-high es_ES-davefx-medium
```

### Linux / macOS

```bash
python3 -m venv tts/venv
tts/venv/bin/python -m pip install piper-tts
tts/venv/bin/python -m piper.download_voices --download-dir tts/voces es_MX-ald-medium es_MX-claude-high es_ES-davefx-medium
```

Ocupa unos 450 MB en total (el entorno de Python y unos 60 MB por voz). Las carpetas `tts/venv/` y `tts/voces/` no se suben a GitHub.

No hace falta reiniciar nada más: el bot abre el proceso de voz con el primer pedido.

## Cómo funciona

- `piper_worker.py` es un proceso de Python que el bot abre al primer pedido. Deja las voces cargadas en memoria, así que los siguientes audios tardan menos de medio segundo.
- Tras 10 minutos sin pedidos se cierra solo para liberar memoria (unos 150 MB por voz cargada). Se cambia con `tts.idleMinutes` en `bot.config.js`.
- Los emojis no se leen en voz alta. Se leen como máximo 300 caracteres (`tts.maxChars`).
- `/brat-robot` es la voz de hombre pasada por un filtro de ffmpeg que la vuelve robótica. **No es la voz de Loquendo** ni la imita a partir de grabaciones suyas.

## Voces y licencias

| Comando | Modelo | Licencia de los datos de la voz, según su ficha |
|---|---|---|
| `/brat-voz`, `/brat-hombre`, `/brat-robot` | `es_MX-ald-medium` | [Unlicense](https://huggingface.co/datasets/rmcpantoja/Ald_Mexican_Spanish_speech_dataset) (dominio público); modelo base CC0 |
| `/brat-mujer` | `es_MX-claude-high` | Apache-2.0, según su [ficha](https://huggingface.co/rhasspy/piper-voices/tree/main/es/es_MX/claude/high). El origen de las grabaciones no está documentado: si vas a usarla fuera de pruebas, revísalo o cámbiala por otra voz |
| `/brat-es` | `es_ES-davefx-medium` | [CC0](https://github.com/OHF-Voice/voice-datasets) (dominio público) |

Las fichas completas están en <https://huggingface.co/rhasspy/piper-voices/tree/main/es>.

Para cambiar una voz, descarga otro modelo y pon su nombre en `tts.voices` de `bot.config.js`. **Antes de usar otra voz, lee su ficha (`MODEL_CARD`)**:

- Hay voces que solo permiten uso **no comercial**, o que parten de voces base con licencia restringida (por ejemplo, las entrenadas a partir de *lessac*, como `es_AR-daniela-high`).
- No uses modelos que copien la voz de una persona real o de un producto comercial (por ejemplo, "clones" de Loquendo hechos por terceros) sin permiso de sus dueños.

## Licencia de Piper

Piper (`piper-tts`) es software libre bajo **GPL-3.0-or-later** e incluye espeak-ng (también GPL-3.0). El bot **no lo incluye ni lo modifica**: lo ejecuta como un programa aparte que cada persona instala con `pip`. Por eso la licencia MIT del bot no cambia.

Si redistribuyes una copia del bot **con** `tts/venv` dentro (por ejemplo, en un zip), estarías distribuyendo Piper y debes cumplir la GPL-3.0: incluir su licencia e indicar dónde conseguir su código fuente. Lo más simple es no incluir esa carpeta y que cada persona siga los pasos de "Instalar".
