# Bot Froshiru · Stickers con audio para WhatsApp

Bot de WhatsApp que convierte videos en **stickers con audio**, recorta stickers, quita bordes blancos y descarga videos de redes sociales.

> ⚠️ Usa una cuenta de WhatsApp **secundaria** para el bot. Los bots no son oficiales y WhatsApp puede suspender la cuenta si detecta spam. El bot trae frenos anti-spam, pero el riesgo nunca es cero.

---

## 1. Qué necesitas instalar

| Herramienta | Para qué sirve | Versión |
|---|---|---|
| **Node.js** | Ejecuta el bot | 20.12 o superior (recomendado 22 o 24) |
| **FFmpeg** (incluye ffprobe) | Convierte videos y audios | Cualquiera reciente |
| **yt-dlp** | Descarga videos de TikTok, YouTube, X, etc. | La más reciente |
| **Git** | Descarga este proyecto | Cualquiera |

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

Los números van con **código de país y solo dígitos**: sin `+`, espacios ni guiones.

---

## 4. Encender el bot y vincular WhatsApp

```bash
npm start
```

La primera vez aparece en la terminal un **código de vinculación** de 8 caracteres:

1. En el teléfono del bot abre WhatsApp → **Dispositivos vinculados** → **Vincular un dispositivo**.
2. Toca **Vincular con el número de teléfono** e ingresa el código.

La sesión se guarda en la carpeta `auth_session/` y no tendrás que repetirlo. Para apagar el bot usa **Ctrl + C**: así se cierra la conexión sin dañar la sesión.

> Si algún día la sesión se daña o cierras sesión desde el teléfono, borra la carpeta `auth_session/` y vuelve a ejecutar `npm start` para vincular de nuevo.

---

## 5. Cómo se usa

Escribe los comandos en el chat. Funcionan con cualquiera de los prefijos `/`, `|`, `#` o `!` (por ejemplo `/s1` o `!s1`). Con `/help` el bot muestra la lista.

### Stickers con audio

Envía un **video con audio** escribiendo el comando en la descripción, o **responde** a un video con el comando. También puedes enviar una **imagen** con el comando respondiendo a un audio.

| Comando | Qué hace |
|---|---|
| `/s1` … `/s6` | Sticker animado rápido y fluido |
| `/largo`, `/medio`, `/nitido` | Para videos largos (siempre bajo 1 MB) |
| `/loop` | Bucle corto del video + el audio completo (ej: `/loop 10 0:45`) |
| `/fijo` | Imagen fija + audio largo. Una imagen sola con `/fijo` queda guardada como portada |

El número indica el encuadre: **1** centro · **2** completo sin recortar · **3** medio-arriba · **4** arriba · **5** medio-abajo · **6** abajo. Por ejemplo, `/s2` usa el video completo.

### TikTok y descargas

| Comando | Qué hace |
|---|---|
| `/tktk enlace` | Convierte un TikTok en sticker con audio |
| `/dl enlace` | Descarga el video en buena calidad (TikTok, X, YouTube, Instagram, Facebook, Reddit, Pinterest) |

También puedes responder a un mensaje que tenga el enlace escribiendo solo `/tktk` o `/dl`.

### Recorte y bordes

| Comando | Qué hace |
|---|---|
| `/r1` … `/r5` | Recorte cuadrado de una imagen, video, GIF o **sticker** (responde al sticker) |
| `/borde` | Quita los bordes blancos de un sticker o imagen y lo devuelve como sticker |

### Utilidad

| Comando | Qué hace |
|---|---|
| `/help` | Lista de comandos |
| `/id` | Muestra el ID del chat o grupo |

---

## 6. Usar el bot en grupos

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
| `.env` | **No** | Tus números |
| `auth_session/` | **No** | Sesión de WhatsApp (quien la tenga controla la cuenta) |
| `allowed_groups.json` | **No** | Grupos activados |
| `bot.log` | **No** | Registro de actividad (últimas 24 h) |

---

## 10. Problemas comunes

| Problema | Solución |
|---|---|
| `Falta BOT_NUMBER en el archivo .env` | Crea el `.env` (paso 3) y escribe el número. |
| `'ffmpeg' no se reconoce` o `spawn ffmpeg ENOENT` | FFmpeg no está instalado o no está en el PATH. Reinstálalo y reinicia la terminal. |
| `/dl` o `/tktk` fallan siempre | Actualiza yt-dlp: `yt-dlp -U` (o `python3 -m pip install -U yt-dlp`). |
| No aparece el código de vinculación | Revisa `BOT_NUMBER` y borra `auth_session/` si quedó una sesión vieja. |
| `[YA ABIERTO] Ya hay otra copia del bot corriendo` | El bot ya está abierto en otra ventana o en segundo plano. Ciérralo antes de abrir otro: dos copias con la misma sesión se desconectan entre sí (error 440 "conflict"). |
| `Código: 440 (Stream Errored (conflict))` | Hay dos copias del bot abiertas, o la misma sesión está en otro programa. Deja solo una. |
| `Código: 503` o `stream errored out` de vez en cuando | Caídas normales del lado de WhatsApp; el bot se reconecta solo. |
| El bot no responde en un grupo | Escribe `|permiso-on` en ese grupo desde la cuenta del bot. |
| Para ver qué pasó con un pedido | Abre `bot.log`: cada pedido tiene una etiqueta `[xxxxxx]` que une su entrada en `[COLA]` con su resultado `[OK]`, `[SIN RESULTADO]` o el error, además del tiempo que tardó. |

---

## Licencia

Proyecto bajo licencia [MIT](LICENSE): puedes usarlo, modificarlo y compartirlo libremente, manteniendo el aviso de copyright.
