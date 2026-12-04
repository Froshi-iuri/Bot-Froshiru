# Aviso legal

Este documento explica bajo qué condiciones se comparte este proyecto y qué responsabilidades tiene quien lo usa. **No es asesoría legal.** Si vas a usar el bot para algo más que pruebas personales, consulta con un profesional de tu país.

## 1. Qué es este proyecto

- Es un proyecto **personal, sin fines comerciales y hecho para pruebas y aprendizaje**.
- Se publica **"tal cual", sin garantía de ningún tipo**, bajo la [licencia MIT](LICENSE). Los autores no responden por daños, pérdidas, suspensiones de cuentas ni por el uso que otras personas le den.
- **No está afiliado, respaldado ni patrocinado** por WhatsApp, Meta, TikTok, ByteDance, YouTube, Google, Instagram, X, Facebook, Reddit, Pinterest ni ninguna otra empresa o artista que se mencione.

## 2. Marcas

WhatsApp, TikTok, YouTube, Instagram, X, Facebook, Reddit, Pinterest y Loquendo son marcas de sus respectivos dueños. Aquí se nombran solo para decir con qué servicios funciona el bot (uso descriptivo). El nombre del comando `/brat` describe un estilo de texto popular y no tiene relación con ningún artista ni marca.

## 3. Uso de WhatsApp

- El bot se conecta a WhatsApp con una librería **no oficial** (Baileys), igual que un "dispositivo vinculado". Los [Términos de Servicio de WhatsApp](https://www.whatsapp.com/legal/terms-of-service) no permiten clientes no autorizados ni envíos automáticos o masivos, así que **WhatsApp puede suspender la cuenta** que uses con el bot.
- Úsalo con una **cuenta secundaria** y bajo tu propia responsabilidad.
- **No lo uses para:** spam, mensajes masivos, escribir a personas que no lo pidieron, vender servicios o publicidad, ni para eludir suspensiones (por ejemplo, creando cuentas en serie).
- Para un uso comercial o a gran escala existe la API oficial (WhatsApp Business Platform).

## 4. Contenido de terceros (videos, audios, enlaces)

- `/dl`, `/tktk` y los comandos de stickers trabajan con contenido que **envían o enlazan las personas usuarias**. El bot no aloja, publica ni recomienda contenido.
- Quien lo usa es responsable de **tener derecho a usar ese contenido**: que sea suyo, que tenga permiso o que la ley de su país lo permita (por ejemplo, el uso personal). Descargar o reutilizar contenido también puede ir contra los términos de cada plataforma.
- **Respeta a quien creó el contenido:** no lo republiques como propio y conserva o da los créditos.
- Funciones como recortar franjas o la pantalla final de un video sirven para que el sticker se vea mejor, **no para ocultar la autoría**.
- Si eres titular de derechos y algo de este repositorio te afecta, abre un *issue* en GitHub y se revisará.

## 5. Privacidad

- El bot procesa los mensajes con comandos de los chats donde está activo. Los videos y audios se procesan **en el equipo donde corre** y se borran al terminar cada pedido.
- Los registros (`bot.log`, `baileys-debug.log`) guardan identificadores de chats y de personas (números o IDs de WhatsApp), la hora y el comando usado. `bot.log` conserva 24 horas; `baileys-debug.log`, como máximo unos 40 MB.
- **No compartas esos registros** ni la carpeta `auth_session/`. Si usas el bot en un grupo, **avisa a sus miembros** de que hay un bot.
- Si operas el bot, tú decides qué datos se tratan y debes cumplir la ley de protección de datos que te aplique (en Colombia, la Ley 1581 de 2012). Si alguien te lo pide, borra sus datos de los registros.

## 6. Voces generadas (experimental)

- Los stickers con voz usan voces sintéticas de [Piper](https://github.com/OHF-Voice/piper1-gpl) que se generan en tu equipo. Las licencias de cada voz están en [tts/LEEME.md](tts/LEEME.md).
- **No uses voces que copien a una persona real** ni a un producto comercial sin permiso de sus dueños. Tampoco uses la voz para engañar, suplantar a alguien o hacer pasar un audio falso por real.
- `/brat-robot` es un efecto de sonido sobre una voz libre; no es la voz de Loquendo ni de ningún otro producto.

## 7. Usos prohibidos

No uses el bot para acosar o amenazar, para crear o difundir contenido ilegal (incluido cualquier contenido sexual que involucre a menores), para hacer pasar mensajes falsos como si fueran de otra persona, ni para cualquier otra actividad ilegal o que vaya contra los términos de los servicios que usa.

## 8. Licencias de terceros

El repositorio solo contiene el código del bot (MIT). Las librerías se descargan aparte con `npm install`, y los programas externos los instala cada persona. Cada uno conserva su propia licencia:

| Componente | Licencia | Para qué se usa |
|---|---|---|
| `@rexxhayanasi/elaina-baileys` | MIT | Conexión con WhatsApp. **Incluye recursos de WhatsApp Web propiedad de Meta**, distribuidos por esa librería, no por este repositorio |
| `libsignal` (dependencia de la anterior) | **GPL-3.0** | Cifrado de los mensajes |
| `sharp` | Apache-2.0 | Imágenes y stickers de texto |
| `libvips` (incluida en `sharp`) | LGPL-3.0-or-later | Motor de imágenes de `sharp` |
| `node-webpmux` | LGPL-3.0-or-later | Metadatos de los stickers |
| `pino` | MIT | Registros |
| `qrcode-terminal` | Apache-2.0 | Código QR en la terminal |
| FFmpeg (programa externo) | LGPL-2.1+ o GPL según cómo se compiló | Conversión de video y audio |
| yt-dlp (programa externo) | Unlicense | Descargas de `/dl` y `/tktk` |
| Piper / `piper-tts` (externo, opcional) | GPL-3.0-or-later (incluye espeak-ng, GPL-3.0) | Voces de los stickers con voz |
| `kokoro-onnx` (externo, opcional) | MIT; usa `phonemizer-fork` (GPL-3.0) y espeak-ng | Voces más naturales (Dora, Alex, Santa) |
| Modelo Kokoro-82M (externo, opcional) | Apache-2.0 | Voces de Kokoro |
| Modelos de voz (externos, opcionales) | Varias; ver [tts/LEEME.md](tts/LEEME.md) | Voces |
| Noto Color Emoji (la descarga el bot) | SIL Open Font License 1.1 | Emojis de `/brat`; no está en el repositorio |
| Fuentes Arial Narrow y Segoe UI Emoji | Licencia del sistema operativo | `/brat` las usa desde Windows (Segoe solo si falta Noto); **no se distribuyen** |

## 9. Si redistribuyes el bot

- **Compartir este repositorio** (solo el código) es libre bajo MIT. Mantén el archivo `LICENSE` con el aviso de copyright.
- Si compartes una copia **con `node_modules/` o con `tts/venv/` dentro** (por ejemplo, en un zip), también estás distribuyendo `libsignal` y Piper, que son GPL-3.0. En ese caso tienes que cumplir la GPL-3.0: incluir sus licencias y dar acceso a su código fuente. También estarías distribuyendo los recursos de WhatsApp Web que trae la librería. Lo más simple es **compartir solo el código** y que cada persona instale el resto con `npm install` y los pasos de [tts/LEEME.md](tts/LEEME.md).
- **Nunca incluyas** `.env`, `auth_session/`, `cookies.txt`, los registros ni los respaldos.
