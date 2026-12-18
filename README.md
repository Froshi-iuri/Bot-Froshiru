# Bot Froshiru · Stickers con audio para WhatsApp

Bot de WhatsApp que convierte videos en **stickers con audio**, recorta stickers, quita bordes blancos y franjas negras, y descarga videos de redes sociales.

> ⚠️ Usa una cuenta de WhatsApp **secundaria** para el bot (por ejemplo, una SIM prepago solo para él), no tu número personal. Los bots no son oficiales y WhatsApp puede suspender la cuenta si detecta spam. El bot trae frenos anti-spam, pero el riesgo nunca es cero: si hay un ban, así no pierdes tu cuenta principal.
>
> Es un proyecto personal para pruebas, sin relación con WhatsApp ni Meta. Antes de usarlo o compartirlo, lee el [aviso legal](AVISO-LEGAL.md).

---

## 1. Qué necesitas instalar

| Herramienta | Para qué sirve | Versión |
|---|---|---|
| **Node.js** | Ejecuta el bot | 20.12 o superior (recomendado 22 o 24) |
| **FFmpeg** (incluye ffprobe) | Convierte videos y audios | Cualquiera reciente |
| **yt-dlp** | Descarga videos de TikTok, YouTube, X, etc. | La más reciente |
| **Git** | Descarga este proyecto | Cualquiera |
| **Python** (opcional) | Solo para los stickers con voz, que son experimentales ([tts/LEEME.md](tts/LEEME.md)) | 3.10 o superior |

### Windows

Abre **PowerShell** y ejecuta:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install yt-dlp.yt-dlp
winget install Git.Git
```

Cierra y vuelve a abrir PowerShell para que reconozca los programas nuevos.

### Linux (Ubuntu / Debian)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs ffmpeg git python3-pip
python3 -m pip install -U yt-dlp
```

### macOS

```bash
brew install node ffmpeg yt-dlp git
```

### Comprueba que todo quedó instalado

```bash
node -v
ffmpeg -version
yt-dlp --version
```

Si alguno dice "no se reconoce" o "command not found", vuelve a instalarlo o reinicia la terminal.

---

## 2. Descargar e instalar el bot

```bash
git clone https://github.com/Froshi-iuri/Bot-Froshiru.git
cd Bot-Froshiru
npm install
```

---

## 3. Configurar tus datos (archivo `.env`)

Los datos privados (números) van en un archivo llamado `.env`, que **nunca** se sube a GitHub.

> **Atajo:** puedes saltarte este paso. Si el bot arranca sin número, te lo pregunta en la terminal y crea el `.env` por ti (ver el paso 4).

Para hacerlo a mano:

1. Copia la plantilla:
   - Windows (PowerShell): `Copy-Item .env.example .env`
   - Linux / macOS: `cp .env.example .env`
2. Abre `.env` con cualquier editor de texto y completa:

```env
BOT_NUMBER=573001234567
OWNER_NUMBER=573009876543
OWNER_LIDS=
SELF_LIDS=
```

| Variable | Qué poner |
|---|---|
| `BOT_NUMBER` | Número de la cuenta de WhatsApp que será el bot. **Obligatorio.** |
| `OWNER_NUMBER` | Tu número personal (dueño). Queda exento de los límites anti-spam. |
| `OWNER_LIDS` / `SELF_LIDS` | Opcionales. Déjalos vacíos si no sabes qué son. |
| `BOT_LOCK_PORT` | Opcional. Puerto local que impide abrir dos copias del bot (por defecto 47391). |
| `BAILEYS_LOG_LEVEL` | Opcional. Detalle de `baileys-debug.log`: `debug` (por defecto), `info`, `warn` o `error`. Con `warn` el archivo casi no crece. |

Los números van con **código de país y solo dígitos**: sin `+`, espacios ni guiones.

---

## 4. Encender el bot y vincular WhatsApp

```bash
npm start
```

La primera vez:

1. **Si falta el número del bot**, el bot lo pregunta en la terminal. Puedes escribirlo con `+`, espacios o guiones, y te pide confirmarlo. Después pregunta (opcional) tu número personal de dueño. Los dos se guardan en `.env`, así que no vuelve a preguntar.
2. Aparece un **recuadro con el código de vinculación** de 8 caracteres y los pasos:
   - En el teléfono del bot abre WhatsApp → **Dispositivos vinculados** → **Vincular un dispositivo**.
   - Toca **Vincular con el número de teléfono** e ingresa el código.
3. El código también queda en el archivo **`CODIGO-VINCULACION.txt`**, en la carpeta del bot (útil si el bot corre oculto o en segundo plano). Si el bot se reconecta antes de que lo uses, el código cambia: usa siempre el último. El archivo se borra solo al vincular.

Si el bot corre sin terminal (por ejemplo, con un arranque automático) y falta el número, no puede preguntarlo: deja las instrucciones en `CODIGO-VINCULACION.txt`.

La sesión se guarda en la carpeta `auth_session/` y no tendrás que repetirlo. Para apagar el bot usa **Ctrl + C**: así se cierra la conexión sin dañar la sesión.

> Si algún día la sesión se daña o cierras sesión desde el teléfono, borra la carpeta `auth_session/` y vuelve a ejecutar `npm start` para vincular de nuevo.

Cuidados con la sesión:

- **Nunca compartas `auth_session/`.** Quien tenga esa carpeta controla la cuenta de WhatsApp del bot.
- **No vuelvas a vincular seguido.** Vincular muchas veces es una de las cosas que más llaman la atención de WhatsApp. Borra `auth_session/` solo si de verdad cerraste sesión.
- **Nunca abras dos copias del bot** con la misma sesión (por ejemplo en dos PCs): se desconectan entre sí.
- **Para pasar el bot a otra PC**, apágalo y copia la carpeta `auth_session/` (y tu `.env`). Así no hace falta vincular de nuevo.

---

## 5. Comandos

Escribe los comandos en el chat. Funcionan con cualquiera de los prefijos `/`, `|`, `#` o `!` (por ejemplo `/s1` o `!s1`). Con `/menu` (o `.menu`, `/help`, `/ayuda`) el bot muestra el menú.

### Cómo pedir un sticker

- Envía una **imagen**, **video**, **GIF** o documento multimedia con el comando en la descripción, **o**
- **Responde** a una foto, sticker (quieto, animado o con sonido), GIF o video con el comando, **o**
- **Reacciona** a una foto, video o sticker con **🙏** (equivale a `/s1`, centro) o **☝️** (equivale a `/s2`, completo) para crearlo en silencio sin mensajes de aviso (configurable en `stickers.reactionTriggers` en `bot.config.js`), **o**
- Envía una **imagen** con el comando **respondiendo a un audio**, nota de voz o video (la imagen queda de fondo y suena ese audio).

El bot detecta el tipo automáticamente: si envías una foto o sticker sin movimiento, crea un sticker estático; si envías un GIF o video sin audio, crea un sticker animado sin audio; si trae audio (video o imagen+audio), lo crea con sonido. WhatsApp limita cada sticker a 1 MB, así que el bot ajusta solo la resolución, los fps y la calidad para que entre.

### Encuadre (el número al final del comando)

| Número | Encuadre |
|---|---|
| **1** (o sin número) | Cuadrado, recorta el centro |
| **2** | Completo, sin recortar (agrega espacio transparente) |
| **3** | Cuadrado, recorta medio-arriba |
| **4** | Cuadrado, recorta arriba |
| **5** | Cuadrado, recorta medio-abajo |
| **6** | Cuadrado, recorta abajo |
| **7** | Vertical 4:5 (recorta el centro a 4:5 y lo deja dentro del sticker) |

Ejemplos: `/s` o `/s1` recorta el centro; `/s2` usa el video o foto completo; `/largo4` recorta la parte de arriba; `/s7` deja el video vertical.

### Stickers automáticos (`/s`, `/largo`, `/medio`, `/nitido`, `/loop`, `/fijo`)

| Comando | Para qué | Ejemplo |
|---|---|---|
| `/s`, `/s1` … `/s7` | Automático: foto/sticker quieto, video/GIF sin audio, video/imagen con audio o **enlaces** (TikTok incl. carruseles, YouTube, IG, X, FB, Reddit, Pinterest) | `/s`, `/s2`, `/s1 https://...` |
| `/largo`, `/largo1` … `/largo7` | Videos largos, fluido (menos resolución, más fps) | `/largo2` |
| `/medio`, `/medio1` … `/medio7` | Videos largos, punto medio entre fluidez y nitidez | `/medio` |
| `/nitido`, `/nitido1` … `/nitido7` | Videos largos, prioriza la nitidez (también vale `/nítido`) | `/nitido7` |
| `/loop`, `/loop1` … `/loop7` | Repite un trozo corto del video mientras suena el audio completo | ver abajo |
| `/fijo`, `/fijo1` … `/fijo7` | Imagen fija + audio completo (ideal para canciones largas) | ver abajo |

**`/loop` (bucle):** `/loop [segundos] [inicio]`. Los segundos van de 2 a 20 (por defecto 8) y el inicio se escribe como `minutos:segundos`.
- `/loop` → bucle de 8 s desde el inicio.
- `/loop 10` → bucle de 10 s.
- `/loop 10 0:45` → bucle de 10 s que empieza en el segundo 45.
- `/loop3 5 1:20` → lo mismo con el encuadre 3.

**`/fijo` (imagen fija):**
- Responde a un **video con música** con `/fijo` → sticker quieto con todo el audio.
- Envía una **imagen** con `/fijo` respondiendo a un **audio** → esa imagen con ese audio.
- Envía una **imagen sola** con `/fijo` → queda guardada como **tu portada**. Después responde a cualquier audio con `/fijo` (o a un video con `/fijo portada`) para usarla.
- `/fijo borrar` → borra tu portada guardada.

### Opciones que se agregan al comando

Se escriben pegadas al comando con un guion y se pueden combinar en cualquier orden (`/s1-border-tk0`).

| Opción | Qué hace | Ejemplo |
|---|---|---|
| `-border` | Quita las franjas negras de arriba/abajo o de los lados | `/s1-border`, `/loop2-border 10` |
| `-border2` | Modo agresivo: quita las franjas aunque tengan algo de texto encima | `/largo-border2` |
| `-tk0` | Deja la pantalla final de TikTok (por defecto el bot la corta sola) | `/s1-tk0` |

`-border`, `-border2` y `-tk0` funcionan con `/s`, `/largo`, `/medio`, `/nitido`, `/fijo` y `/loop`.

### Sticker de texto (`/brat`)

| Comando | Qué hace | Ejemplo |
|---|---|---|
| `/brat texto` | Sticker con el texto en letras negras sobre fondo blanco | `/brat cho perra` |
| `/bratvid texto` (o `/bratv`) | El mismo sticker, pero animado: las palabras aparecen una por una y al final se queda quieto 2 s. Una sola palabra aparece letra por letra | `/bratvid no puede ser` |

- La letra se hace lo más grande posible y las líneas se justifican (se reparten de borde a borde), menos la última.
- `/bratvid` se arma en tu PC en alrededor de un segundo y pesa menos de 500 KB (el máximo que pide WhatsApp para stickers animados). Con más de 30 palabras aparecen de a varias, y con textos muy largos, en tandas más grandes para no pasarse de ese peso.
- Los saltos de línea que escribas se respetan. Los emojis salen a color.
- Responde a un mensaje con solo `/brat` para usar el texto de ese mensaje.
- Hasta 500 palabras (y 4000 caracteres). Con mucho texto la letra se achica bastante, hasta 10 px. Las palabras larguísimas se parten.
- Usa Arial Narrow si está instalada (Windows la trae).
- Los emojis se dibujan con **Noto Color Emoji** (de Google, licencia libre OFL), de estilo parecido al de WhatsApp y con banderas. El bot la descarga sola la primera vez que arranca (25 MB, a la carpeta `fonts/`, comprobando que el archivo sea el correcto). Mientras no esté, usa la fuente de emojis del sistema.

### Sticker de texto con voz 🧪 (experimental)

> **Función experimental:** puede fallar, tardar más o pronunciar mal algunas palabras. Necesita instalar las voces aparte: sigue [tts/LEEME.md](tts/LEEME.md). Si una voz no está instalada, su comando solo avisa que no está disponible.

El mismo sticker de `/brat`, pero **con sonido**: una voz lee el texto (los emojis no se leen). La voz se genera en tu PC, sin servicios de internet.

| Comando | Voz | Ejemplo |
|---|---|---|
| `/brat-voz texto` (o `/brat-hombre`) | Hombre, español de México | `/brat-voz hola a todos` |
| `/brat-mujer texto` | Mujer, español de México | `/brat-mujer buenos días` |
| `/brat-es texto` | Hombre, español de España | `/brat-es vale, nos vemos` |
| `/brat-robot texto` | Voz robótica (efecto sobre la voz de hombre) | `/brat-robot soy un robot` |
| `/brat-dora texto` | Mujer, acento latino, más natural | `/brat-dora qué onda` |
| `/brat-alex texto` | Hombre, acento latino, más natural | `/brat-alex nos vemos` |
| `/brat-santa texto` | Otra voz de hombre, acento latino, más natural | `/brat-santa feliz navidad` |

Las cuatro primeras usan Piper y salen en 1-3 s. Dora, Alex y Santa usan Kokoro: suenan más naturales pero tardan unos 5-8 s y leen como máximo 150 caracteres (las demás, 300).

Igual que `/brat`, puedes responder a un mensaje con solo el comando para usar su texto.

### TikTok y descargas

| Comando | Qué hace | Ejemplo |
|---|---|---|
| `/tktk enlace` | Convierte un TikTok en sticker con audio (hasta 720p de origen) | `/tktk https://vm.tiktok.com/...` |
| `/tktk1` … `/tktk7 enlace` | Igual, con el encuadre elegido | `/tktk2 https://...` |
| `/tktk enlace estilo` | Estilo: `largo` (por defecto), `medio`, `nitido`, `fijo` o `loop` | `/tktk https://... nitido` |
| `/tktk enlace loop 6 0:10` | Bucle de 6 s desde el segundo 10 | |
| `/dl enlace` (o `/descargar`) | Descarga el video (hasta 1080p y 95 MB) de TikTok, X/Twitter, YouTube, Instagram, Facebook, Reddit o Pinterest | `/dl https://x.com/...` |
| `/play canción` (o `/musica`) | Busca la canción oficial más precisa y la envía como audio MP3 | `/play bad bunny dtmf` |
| `/yt video` (o `/youtube`) | Busca el video más preciso en YouTube y lo envía con audio (hasta 1080p y 95 MB) | `/yt bad bunny dtmf video oficial` |
| `/audio` (o `/mp3`, `/tomp3`, `/extraeraudio`) | Extrae el audio en MP3 de un video, sticker con sonido o enlace compatible (incl. carruseles de TikTok) | `/audio https://vm.tiktok.com/...` |
| `/shazam` (o `/idcancion`, `/quees`) | Identifica la canción de un audio, video, sticker con sonido o enlace (con portada y sugerencia para `/play`) | `/shazam` |

En todos estos casos puedes **responder** a un mensaje que tenga el medio, sticker, enlace o texto escribiendo solo el comando (`/tktk`, `/dl`, `/play`, `/yt`, `/audio` o `/s1`–`/s7`).

### Recorte y bordes

| Comando | Qué hace |
|---|---|
| `/r1` … `/r5` | Recorte cuadrado de una imagen, video, GIF o **sticker** (responde al sticker): 1 centro · 2 medio-arriba · 3 arriba · 4 medio-abajo · 5 abajo |
| `/borde` (o `/sinborde`) | Quita los bordes blancos o transparentes de un sticker o imagen y lo devuelve como sticker |
| `/nobg` (o `/quitarfondo`, `/sinfondo`, `/rmbg`) | Quita el fondo con IA local a fotos, stickers estáticos o **videos de imagen fija** (conservando audio si trae; rechaza videos/stickers con movimiento) |
| `/robar Nombre` o `/robar Nombre \| Autor` | Cambia el nombre de paquete (y opcionalmente autor) de cualquier sticker citado, conservando animación y sonido (también `/wm`; `/robar \|` los quita) |
| `/toimg` (o `/tovid`) | Convierte un sticker estático en imagen PNG o un sticker animado en video MP4 (conserva el sonido si trae) |
| `/bass`, `/slowed`, `/nightcore`, `/grave`, `/ardilla`, `/robot`, `/eco`, `/8d`, `/rapido`, `/lento` | Aplica efectos al audio de una nota de voz (la devuelve como nota de voz), MP3, video, enlace o **sticker con sonido** |
| `/ver` (o `/viewonce`, `/vo`, `/abrir`) | Recupera fotos, videos o notas de voz enviadas para "ver una sola vez" (disponible para cualquiera) |

### Utilidad

| Comando | Qué hace |
|---|---|
| `/menu`, `.menu`, `/help` o `/ayuda` | Menú con todos los comandos. Saluda por el nombre y muestra cuánto lleva encendido el bot y cuántos pedidos hay en cola |
| `/menu sonido`, `/menu texto`, `/menu enlaces`, `/menu editar` o `/menu auto` | Solo esa parte del menú |
| `/id` | Muestra el ID del chat o grupo. Escrito por privado desde tu número, muestra tu propio ID (útil para `OWNER_LIDS`) |
| `/autodlon` / `/autodloff` | Activa/desactiva la descarga automática de enlaces **solo para ti** en ese chat (apagado por defecto) |
| `/autostickeron` / `/autostickeroff` | Activa/desactiva convertir fotos, videos, GIFs y enlaces (TikTok, YouTube, IG, X, FB, Reddit, Pinterest) en sticker (`/s1`) **solo para ti** en ese chat (también `/autoson` / `/autosoff`) |

### Comandos del dueño

Solo funcionan si los escribe la **cuenta del bot** (o el dueño, donde se indica):

| Comando | Quién | Qué hace |
|---|---|---|
| `\|permiso-on` | Cuenta del bot | Activa el bot en ese grupo para todos los miembros |
| `\|permiso-off` | Cuenta del bot | Lo desactiva en ese grupo |
| `/borderoff` | Dueño o cuenta del bot | Quita las franjas negras **siempre** en ese chat (como si todos usaran `-border`) |
| `/borderon` | Dueño o cuenta del bot | Vuelve a dejarlas en ese chat |
| `/autodl-all-on` / `/autodl-all-off` | Dueño o cuenta del bot | Activa/desactiva la auto-descarga de enlaces **para todos** en este chat |
| `/autosticker-all-on` / `/autosticker-all-off` | Dueño o cuenta del bot | Activa/desactiva el auto-sticker (medios y enlaces) **para todos** en este chat |

### Que el sticker no pierda el sonido

WhatsApp guarda el audio de los stickers aparte y puede borrarlo con el tiempo. Para conservarlo:

- **Reproduce** el sticker (tócalo) antes de guardarlo.
- Guárdalo en **favoritos (⭐)**. WhatsApp borra el audio de los stickers que no están en favoritos, en un paquete ni entre los recientes.

---

## 6. Quién puede usar el bot

### En chats privados

Por defecto **cualquier persona** que le escriba al número del bot por privado puede pedirle stickers (con los frenos anti-spam de la sección 7). Si quieres que solo lo usen el dueño y la propia cuenta del bot, cambia en `bot.config.js`:

```js
privateOnlyOwnerAndSelf: true,
```

### En grupos

- **La cuenta del bot** puede usarlo en **cualquier grupo**, siempre.
- **Los demás miembros** solo pueden usarlo en los grupos que actives:
  - `|permiso-on` → activa el bot en ese grupo para todos los miembros.
  - `|permiso-off` → lo desactiva (la cuenta del bot sigue pudiendo usarlo).

Estos dos comandos solo funcionan si los escribe **la propia cuenta del bot** y llevan el símbolo `|` al inicio. Si los escribe otra persona, el bot los ignora. Los grupos activados se guardan en `allowed_groups.json`.

En los grupos, el bot confirma cada pedido con una reacción ⏳ en lugar de un mensaje, para no llenar el chat.

---

## 7. Protección anti-spam (anti-ban)

Para que WhatsApp no bloquee la cuenta del bot, hay varios frenos. Todos se ajustan en `bot.config.js`:

| Freno | Valor por defecto | Qué pasa si se supera |
|---|---|---|
| Espera entre comandos de una misma persona en grupos | 10 segundos | El comando se ignora en silencio |
| Stickers por minuto por persona | 4 | El bot reacciona 🚫 (una vez por minuto) |
| Stickers por minuto en total | 15 | El bot reacciona 🚫 |
| Pedidos esperando en la cola | 6 | El bot reacciona 🚫 |

La cuenta del bot y el dueño (`OWNER_NUMBER`) no tienen estos límites.

---

## 8. Configuración (`bot.config.js`)

Todo lo que no es privado se ajusta en `bot.config.js`. Puedes editarlo **con el bot encendido**: los cambios se aplican solos en unos segundos (salvo los números del `.env`, que requieren reiniciar).

| Sección | Qué controla |
|---|---|
| `bot` | Nombre del paquete de stickers, prefijos de comandos |
| `access` | Quién puede usar el bot en privado y en grupos |
| `antiBan` | Límites anti-spam (tabla de arriba) |
| `timeouts` | Tiempo máximo de cada paso; si algo se cuelga, el bot sigue con los demás |
| `delays` | Pausas "humanas" antes de responder |
| `limits` | Tamaño máximo de stickers y audios (WhatsApp rechaza stickers de más de 1 MB) |
| `downloader` | Calidad y tamaño máximo de `/dl` |
| `tts` | Voz de los stickers con voz (experimental): activar o desactivar, qué modelo usa cada voz, límite de caracteres |
| `performance` | Cuántos videos procesa a la vez (2 recomendado para CPUs de 4 núcleos) |
| `profiles` | Calidad/FPS de los stickers según la duración del video |

> No subas los valores de `limits` por encima de los límites de WhatsApp: los stickers de más de 1 MB y los audios de más de 1.000.000 bytes no se envían.

### Cookies (opcional)

Si Instagram o YouTube piden iniciar sesión para algún video, exporta las cookies de tu navegador en formato Netscape a un archivo `cookies.txt` en la carpeta del bot. Ese archivo también es privado y no se sube a GitHub.

---

## 9. Archivos del proyecto

| Archivo | Se sube a GitHub | Descripción |
|---|---|---|
| `index.js` | Sí | Código del bot |
| `bot.config.js` | Sí | Configuración editable |
| `.env.example` | Sí | Plantilla de datos privados |
| `package.json` / `package-lock.json` | Sí | Librerías y sus versiones exactas |
| `.env` | **No** | Tus números |
| `auth_session/` | **No** | Sesión de WhatsApp (quien la tenga controla la cuenta) |
| `CODIGO-VINCULACION.txt` | **No** | Código de vinculación mientras el bot no está vinculado (se borra solo) |
| `cookies.txt` | **No** | Cookies opcionales para `/dl` |
| `allowed_groups.json` | **No** | Grupos activados con `\|permiso-on` |
| `black_bars_chats.json` | **No** | Chats con `/borderoff` |
| `static_covers/` | **No** | Portadas guardadas con `/fijo` |
| `tmp_jobs/` | **No** | Archivos temporales de cada pedido |
| `tts/voz_worker.py`, `tts/LEEME.md` | Sí | Proceso de voz e instrucciones (experimental) |
| `tts/venv/`, `tts/voces/`, `tts/kokoro/` | **No** | Piper, Kokoro y los modelos de voz; cada persona los instala |
| `fonts/` | **No** | Fuente de emojis de `/brat`; el bot la descarga sola |
| `bot.log` | **No** | Registro de actividad (últimas 24 h) |
| `baileys-debug.log` | **No** | Detalle interno de la conexión, para diagnosticar (máximo 2 archivos de 20 MB) |

Los archivos que no se suben los crea el bot solo al usarse. Si compartes la carpeta del bot con alguien (por ejemplo en un zip), **quita antes** `.env`, `auth_session/`, `cookies.txt` y los respaldos.

---

## 10. Problemas comunes

| Problema | Solución |
|---|---|
| `Falta BOT_NUMBER en el archivo .env` | Crea el `.env` (paso 3) y escribe el número. |
| `'ffmpeg' no se reconoce` o `spawn ffmpeg ENOENT` | FFmpeg no está instalado o no está en el PATH. Reinstálalo y reinicia la terminal. |
| `/dl` o `/tktk` fallan siempre | Actualiza yt-dlp: `yt-dlp -U` (o `python3 -m pip install -U yt-dlp`). |
| No aparece el código de vinculación | Mira `CODIGO-VINCULACION.txt` en la carpeta del bot. Si no está, revisa `BOT_NUMBER` en `.env` y borra `auth_session/` si quedó una sesión vieja. |
| Escribí mal el número del bot | Corrige `BOT_NUMBER` en `.env` (o borra esa línea para que lo vuelva a preguntar) y abre el bot de nuevo. |
| `[YA ABIERTO] Ya hay otra copia del bot corriendo` | El bot ya está abierto en otra ventana o en segundo plano. Ciérralo antes de abrir otro: dos copias con la misma sesión se desconectan entre sí (error 440 "conflict"). |
| `Código: 440 (Stream Errored (conflict))` | Hay dos copias del bot abiertas, o la misma sesión está en otro programa. Deja solo una. |
| `Código: 503` o `stream errored out` de vez en cuando | Caídas normales del lado de WhatsApp; el bot se reconecta solo. |
| `npm warn allow-scripts ... elaina-baileys ... protobufjs` al instalar | Es normal en npm 11: avisa que no corrió dos scripts que solo hacen comprobaciones. El bot funciona igual. |
| El bot no responde en un grupo | Escribe `\|permiso-on` en ese grupo desde la cuenta del bot. |
| El bot no responde en privado a otras personas | Revisa que `privateOnlyOwnerAndSelf` esté en `false` en `bot.config.js`. |
| El sticker guardado perdió el sonido | Guárdalo en favoritos (⭐) y reprodúcelo antes de guardarlo (ver sección 5). |
| Para ver qué pasó con un pedido | Abre `bot.log`: cada pedido tiene una etiqueta `[xxxxxx]` que une su entrada en `[COLA]` con su resultado `[OK]`, `[SIN RESULTADO]` o el error, además del tiempo que tardó. |

---

## Licencia y aviso legal

El código de este repositorio está bajo licencia [MIT](LICENSE): puedes usarlo, modificarlo y compartirlo libremente, manteniendo el aviso de copyright. Se ofrece sin garantía.

Las librerías y los programas que usa tienen sus propias licencias. Algunas son GPL-3.0 o LGPL-3.0, lo que importa si compartes el bot junto con `node_modules/` o `tts/venv/`. El detalle está en el [aviso legal](AVISO-LEGAL.md), junto con las responsabilidades de uso: términos de WhatsApp, contenido de terceros, privacidad y voces.
