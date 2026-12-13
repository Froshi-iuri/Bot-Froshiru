// Configuración editable del bot.
// Puedes editar este archivo y guardar sin reiniciar npm start (salvo cambios de número/sesión).
// Si este archivo no existe o falta algún valor, index.js usará sus valores por defecto.

export default {
  bot: {
    // Los números del bot y del dueño NO van aquí: van en el archivo .env (copia .env.example).
    // Nombre del paquete y autor que aparecen al ver la info de los stickers.
    // D\u00E9jalos vac\u00EDos ('') para que no salgan.
    packName: 'Bot de paga',
    authorName: '',
    // Prefijos aceptados al inicio de cada comando (puedes dejar uno o varios y editar sin reiniciar).
    // El primero de la lista se usa como ejemplo principal en /help.
    commandPrefixes: ['/', '|', '#', '!'],
    usePairingCode: true,
    quoteReply: true,
  },

  access: {
    // true = grupos activos por permiso:
    //   - La propia cuenta del bot puede usarlo en CUALQUIER grupo.
    //   - Los demás miembros solo en grupos habilitados con |permiso-on
    //     (escrito desde la cuenta del bot) o listados en allowedGroupJids.
    // Los grupos habilitados con |permiso-on se guardan en ./allowed_groups.json.
    // false = ignora todos los grupos por completo (ni siquiera lee |permiso-on).
    respondInGroupsOnlySelf: true,

    // true = en chats privados solo responde al dueño (ownerNumber / ownerLids)
    // y al chat propio del bot (botNumber / selfLids / sock.user).
    // false = responde en cualquier chat privado.
    privateOnlyOwnerAndSelf: false,

    // Opcional: grupos habilitados fijos (ej: ['120363...@g.us']), además de los activados con |permiso-on.
    allowedGroupJids: [],

    // Limpia al iniciar los sender-key-*.json de grupos en ./auth_session (sin tocar creds.json),
    // solo cuando respondInGroupsOnlySelf es false. Con grupos activos no se borran.
    cleanIgnoredGroupKeys: true,
  },

  antiBan: {
    // Tiempo mínimo (ms) entre comandos del mismo usuario en grupos (la cuenta propia y el dueño quedan exentos).
    groupUserCooldownMs: 10_000,
    // Máximo de trabajos pendientes en la cola de procesamiento (la cuenta propia queda exenta). 0 = sin tope.
    maxPendingQueue: 6,
    // Confirmación de recepción en grupos: 'react' (reacciona con ⏳, la mitad de mensajes) o 'text'.
    groupAckMode: 'react',
    // Máximo de stickers/descargas por minuto que puede pedir cada usuario (el dueño y el bot quedan exentos). 0 = sin tope.
    maxStickersPerMinutePerUser: 4,
    // Máximo de stickers/descargas por minuto entre todos los usuarios. Si se supera, el bot reacciona 🚫. 0 = sin tope.
    maxStickersPerMinuteGlobal: 15,
  },

  timeouts: {
    // Si un paso se cuelga (red lenta o archivo raro), falla y el bot sigue con los demás pedidos.
    // Descarga del video/imagen desde WhatsApp
    mediaDownloadTimeoutMs: 90_000,
    // Subida del sticker o video a WhatsApp
    mediaUploadTimeoutMs: 180_000,
    // Cada conversión con FFmpeg
    ffmpegTimeoutMs: 300_000,
    // Reacciones, textos y datos del grupo
    networkOpTimeoutMs: 15_000,
    // Cuánto espera el sticker ya listo a que salga el "recibido"/⏳ antes de enviarse igual
    maxAckWaitMs: 4_000,
  },

  stickers: {
    // true = en los stickers hechos desde un video (/s, /largo, /medio, /nitido, /fijo, /loop) se quita sola
    // la pantalla final de TikTok (logo + @usuario). El corte se calcula en cada video, no es fijo.
    // Para dejarla en un sticker concreto, agrega -tk0 al comando (ej: /s1-tk0). /tktk no se toca.
    trimTikTokOutro: true,

    // Reacciones con emoji para crear stickers automáticamente (sin mensajes de aviso ni errores).
    // Los tonos de piel se reconocen solos (ej. 🙏🏻 = 🙏, ☝🏽 = ☝️).
    reactionTriggers: {
      enabled: true,
      // Espera anti-ban (ms) mostrando "escribiendo..." antes de enviar el sticker por reacción
      minDelayMs: 1200,
      maxDelayMs: 2200,
      // Mapa emoji -> comando de sticker
      emojis: {
        '🙏': '/s1',
        '☝️': '/s2',
      },
    },
  },

  delays: {
    minReplyDelayMs: 2000,
    extraRandomDelayMs: 1500,
    queueCooldownMs: 1500,
    ackMinDelayMs: 1000,
    ackMaxDelayMs: 3000,
  },

  limits: {
    // Bloqueo final antes de enviar WebP. WhatsApp bloquea > 1,048,576 bytes (1 MiB).
    // Pon 0 solo si quieres desactivar el bloqueo para pruebas.
    webpHardLimitBytes: 1_048_576,

    // Presupuesto objetivo del compresor (~1,000 KiB). Deja ~24 KB seguros para el EXIF.
    // Pon 0 para desactivar el auto-ajuste (usa solo la primera fila que coincida y no baja/sube).
    maxWebpBytes: 1_000 * 1024,

    // Límite duro de audio en WhatsApp Android (1,000,000 bytes exactos).
    audioHardLimitBytes: 1_000_000,
    maxAudioBytes: 960_000,

    // Descargas de TikTok (/tktk)
    tiktokMaxFilesize: '120M',
    tiktokTimeoutMs: 90_000,
  },

  downloader: {
    // Altura máxima preferida para la descarga (ej: 1080 o 720)
    maxHeight: 1080,
    // Límite máximo de archivo que puede bajar yt-dlp
    maxDownloadFilesize: '150M',
    // Peso máximo objetivo del video final a enviar por WhatsApp (en MB; WhatsApp soporta hasta ~100 MB)
    maxSendSizeMb: 95,
    // Tiempo máximo de espera para descarga en ms
    timeoutMs: 120_000,
    // Ruta opcional a cookies en formato Netscape (ej: './cookies.txt') por si Instagram o YouTube piden sesión.
    // Si el archivo no existe, se ignora sin error.
    cookiesFile: './cookies.txt',
  },

  // EXPERIMENTAL: voz para /brat-voz, /brat-mujer, /brat-es, /brat-robot, /brat-dora, /brat-alex y /brat-santa.
  // Se genera en tu PC con Piper (rápido) o Kokoro (más natural, más lento). Instalación y licencias: tts/LEEME.md.
  // Si una voz no está instalada, su comando avisa y no hace nada más.
  tts: {
    // false = desactiva los comandos con voz
    enabled: true,
    // Python con Piper (y Kokoro) instalados. Vacío = ./tts/venv (Scripts\python.exe en Windows, bin/python en Linux y macOS)
    python: '',
    // Carpeta con los modelos de Piper (.onnx + .onnx.json)
    voicesDir: './tts/voces',
    // Voz de cada comando: el modelo de Piper (sin .onnx) o "kokoro:<voz>"
    voices: {
      hombre: 'es_MX-ald-medium', // /brat-voz, /brat-hombre y /brat-robot
      mujer: 'es_MX-claude-high', // /brat-mujer
      espana: 'es_ES-davefx-medium', // /brat-es
      dora: 'kokoro:ef_dora', // /brat-dora
      alex: 'kokoro:em_alex', // /brat-alex
      santa: 'kokoro:em_santa', // /brat-santa
    },
    kokoro: {
      model: './tts/kokoro/kokoro-v1.0.int8.onnx',
      voicesFile: './tts/kokoro/voices-v1.0.bin',
      // es-419 = pronunciación latinoamericana ("c" y "z" como "s"); es = España
      lang: 'es-419',
      // Kokoro tarda unas 2-3 veces la duración del audio: se le pasa menos texto
      maxChars: 150,
    },
    // Máximo de caracteres que se leen en voz alta con Piper
    maxChars: 300,
    // Minutos sin pedidos antes de cerrar el proceso de voz para liberar memoria
    idleMinutes: 10,
    // Tiempo máximo por audio en ms
    timeoutMs: 90_000,
  },

  loop: {
    defaultLoopSeconds: 8,
    minLoopSeconds: 2,
    maxLoopSeconds: 20,
  },

  webpTuning: {
    // Calidad de stickers estáticos (/fijo e imagen+audio), de 1 a 100
    staticQuality: 80,

    // Esfuerzo de compresión de libwebp (0 = rápido/pesado, 6 = máximo ahorro). Se usa en todas las pasadas.
    // Recomendado 4. ¡Ojo! En stickers animados el 6 tarda unas 40 veces más para apenas ~3 % menos de peso.
    compressionLevelNormal: 4,
    compressionLevelLong: 4,

    // Si quality <= este valor usa escalado bilinear (menos ruido); si no, lanczos.
    // Pon 0 si quieres forzar siempre lanczos.
    softScaleMaxQuality: 20,

    // Filtro de reducción de ruido cuando un perfil tiene denoise: true
    denoiseFilter: 'hqdn3d=3:3:5:5',

    // Si el primer pase pesa menos de este % del tope, intenta subir al escalón superior de resolución
    upgradeProfileThreshold: 0.62,

    // Si aún pesa menos de este % del tope, sube FPS y quality dentro de la misma resolución
    boostThreshold: 0.84,

    // Calidad máxima permitida en el auto-ajuste hacia arriba (al final se llena el tope hasta esta calidad)
    boostMaxQuality: 90,

    // Resolución máxima de stickers animados cuando sobra espacio (512 = lienzo de WhatsApp; 448 la desactiva).
    // Solo se sube si a la resolución normal entraría al menos esta calidad (/nitido acepta 10 puntos menos).
    maxScale: 512,
    upscaleMinQuality: 75,

    // Intentos extra si incluso la última fila se pasó del límite
    rescuePasses: 3,

    // true: todos los frames del sticker animado van completos, sin depender del anterior.
    // Evita que el sticker se vea "roto" en bloques en WhatsApp, pero pesa más, así que el bot baja
    // resolución o fps para no pasar del tope. false: frames parciales + un frame completo cada keyframeSeconds.
    fullFrames: true,

    // Solo con fullFrames: false. Cada cuántos segundos el sticker animado lleva un frame completo (0 = nunca).
    // Sin esto, casi todos los frames son "parches" del anterior y, si WhatsApp se salta uno,
    // el sticker se ve roto en bloques hasta el final. Cuesta poco: +0-20 % de peso a igual calidad.
    keyframeSeconds: 1,
    // Tope de tramos: en videos largos el frame completo se espacia más (máx. 40 por sticker)
    maxKeyframeSegments: 40,
  },

  performance: {
    // Cantidad máxima de trabajos pesados (descarga + FFmpeg) en paralelo.
    // Recomendado: 2 para CPUs de 4 núcleos.
    maxConcurrentJobs: 2,
  },

  profiles: {
    // Usado por /s1–/s6 y /loop
    normal: [
      { maxDuration: 8, fps: 30, scale: 448, quality: 55, denoise: false },
      { maxDuration: 12, fps: 24, scale: 384, quality: 48, denoise: false },
      { maxDuration: 20, fps: 20, scale: 320, quality: 40, denoise: false },
      { maxDuration: 35, fps: 16, scale: 256, quality: 32, denoise: false },
      { maxDuration: 60, fps: 14, scale: 224, quality: 25, denoise: false },
      { maxDuration: 95, fps: 12, scale: 192, quality: 20, denoise: true },
      { maxDuration: 130, fps: 8, scale: 160, quality: 16, denoise: true },
      { maxDuration: 185, fps: 6, scale: 128, quality: 12, denoise: true },
      { maxDuration: Infinity, fps: 4.5, scale: 128, quality: 9, denoise: true },
      { maxDuration: Infinity, fps: 3.5, scale: 112, quality: 7, denoise: true },
    ],

    // Usado por /largo, /largo1–/largo6 y /tktk
    fluid: [
      { maxDuration: 8, fps: 30, scale: 448, quality: 55, denoise: false },
      { maxDuration: 12, fps: 24, scale: 384, quality: 48, denoise: false },
      { maxDuration: 20, fps: 20, scale: 320, quality: 40, denoise: false },
      { maxDuration: 35, fps: 16, scale: 256, quality: 32, denoise: false },
      { maxDuration: 60, fps: 14, scale: 224, quality: 25, denoise: false },
      { maxDuration: 95, fps: 10, scale: 176, quality: 20, denoise: true },
      { maxDuration: 130, fps: 8, scale: 144, quality: 16, denoise: true },
      { maxDuration: 185, fps: 6, scale: 128, quality: 12, denoise: true },
      { maxDuration: Infinity, fps: 4.5, scale: 128, quality: 9, denoise: true },
      { maxDuration: Infinity, fps: 3.5, scale: 112, quality: 7, denoise: true },
    ],

    /* Usado por /medio, /medio1–/medio6 (punto medio entre /largo y /nitido)
    medium: [
      { maxDuration: 10, fps: 24, scale: 416, quality: 54, denoise: false },
      { maxDuration: 18, fps: 18, scale: 352, quality: 46, denoise: false },
      { maxDuration: 30, fps: 14, scale: 304, quality: 38, denoise: false },
      { maxDuration: 50, fps: 11, scale: 256, quality: 32, denoise: false },
      { maxDuration: 85, fps: 8, scale: 224, quality: 26, denoise: true },
      { maxDuration: 130, fps: 5.5, scale: 192, quality: 22, denoise: true },
      { maxDuration: 190, fps: 4, scale: 176, quality: 18, denoise: true },
      { maxDuration: Infinity, fps: 3, scale: 160, quality: 15, denoise: true },
      { maxDuration: Infinity, fps: 2, scale: 144, quality: 13, denoise: true },
    ],*/

    // Punto intermedio real entre /largo (/s) y /nitido
    medium: [
      { maxDuration: 8, fps: 26, scale: 448, quality: 58, denoise: false },
      { maxDuration: 14, fps: 21, scale: 384, quality: 50, denoise: false },
      { maxDuration: 24, fps: 17, scale: 320, quality: 42, denoise: false },
      { maxDuration: 40, fps: 13.5, scale: 272, quality: 35, denoise: false },
      { maxDuration: 65, fps: 11, scale: 240, quality: 28, denoise: false },
      { maxDuration: 100, fps: 8.5, scale: 208, quality: 23, denoise: true },
      { maxDuration: 140, fps: 6.5, scale: 176, quality: 19, denoise: true },
      { maxDuration: 190, fps: 5, scale: 144, quality: 16, denoise: true },
      { maxDuration: Infinity, fps: 4, scale: 144, quality: 12, denoise: true },
      { maxDuration: Infinity, fps: 3, scale: 128, quality: 10, denoise: true },
    ],


    // Usado por /nitido, /nitido1–/nitido6 (y /largo1 n).
    // Mismos fps que /s en cada duración, con más resolución y calidad; solo baja fps si no entra.
    sharp: [
      { maxDuration: 8, fps: 30, scale: 448, quality: 62, denoise: false },
      { maxDuration: 12, fps: 24, scale: 448, quality: 56, denoise: false },
      { maxDuration: 20, fps: 20, scale: 384, quality: 50, denoise: false },
      { maxDuration: 35, fps: 16, scale: 320, quality: 42, denoise: false },
      { maxDuration: 60, fps: 14, scale: 256, quality: 34, denoise: false },
      { maxDuration: 95, fps: 10, scale: 240, quality: 28, denoise: false },
      { maxDuration: 130, fps: 7, scale: 224, quality: 24, denoise: false },
      { maxDuration: 200, fps: 4.5, scale: 224, quality: 22, denoise: true },
      { maxDuration: Infinity, fps: 2.5, scale: 192, quality: 20, denoise: true },
      { maxDuration: Infinity, fps: 1.5, scale: 176, quality: 18, denoise: true },
    ],
  },
};

