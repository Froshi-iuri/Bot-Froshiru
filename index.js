import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs/promises';
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import * as baileys from '@rexxhayanasi/elaina-baileys';
import Webp from 'node-webpmux';
import pino from 'pino';
import qrcode from 'qrcode-terminal';

// Evita errores ENETUNREACH en redes móviles Android sin IPv6
dns.setDefaultResultOrder('ipv4first');

const execFileAsync = promisify(execFile);

const makeWASocket = baileys.makeWASocket ?? baileys.default?.default ?? baileys.default;
const {
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  Browsers,
  proto,
} = baileys;

const EXTERNAL_CONFIG_PATH = path.resolve('./bot.config.js');

// Datos sensibles (números y LIDs) se leen del archivo .env (ver .env.example).
// process.loadEnvFile viene incluido en Node 20.12+; si no hay .env se ignora.
try {
  process.loadEnvFile?.(path.resolve('./.env'));
} catch (err) {
  if (err?.code !== 'ENOENT') console.warn('[AVISO] No se pudo leer .env:', err?.message || err);
}

function envDigits(name) {
  return String(process.env[name] || '').replace(/\D/g, '');
}

function envList(name) {
  return String(process.env[name] || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

const ENV = {
  botNumber: envDigits('BOT_NUMBER'),
  ownerNumber: envDigits('OWNER_NUMBER'),
  ownerLids: envList('OWNER_LIDS'),
  selfLids: envList('SELF_LIDS'),
};

const DEFAULT_CONFIG = {
  ownerNumber: ENV.ownerNumber,
  ownerLids: [...ENV.ownerLids],
  botNumber: ENV.botNumber,
  selfLids: [...ENV.selfLids],
  respondInGroupsOnlySelf: true,
  privateOnlyOwnerAndSelf: false,
  allowedGroupJids: [],
  cleanIgnoredGroupKeys: true,
  packName: 'Audio Stickers',
  authorName: 'Bot Privado',
  commandPrefixes: ['/', '|', '#', '!'],
  usePairingCode: true,
  quoteReply: true,
  minReplyDelayMs: 2000,
  extraRandomDelayMs: 1500,
  queueCooldownMs: 1500,
  ackMinDelayMs: 1000,
  ackMaxDelayMs: 3000,
  // WhatsApp Android bloquea envío/descarga de WebP > 1 MiB (0x100000 = 1,048,576 bytes).
  webpHardLimitBytes: 1_048_576,
  maxWebpBytes: 1_000 * 1024,
  // WhatsApp Android valida el audio contra 1,000,000 bytes (0xf4240) independiente del WebP.
  audioHardLimitBytes: 1_000_000,
  maxAudioBytes: 960_000,
  defaultLoopSeconds: 8,
  minLoopSeconds: 2,
  maxLoopSeconds: 20,
  tiktokMaxFilesize: '120M',
  tiktokTimeoutMs: 90_000,
  downloadMaxHeight: 1080,
  downloadMaxFilesize: '150M',
  downloadMaxSendSizeMb: 95,
  downloadTimeoutMs: 120_000,
  downloadCookiesFile: './cookies.txt',
  // Voz para /brat-voz y compañía (EXPERIMENTAL, con Piper y Kokoro; ver tts/LEEME.md)
  ttsEnabled: true,
  ttsPython: '',
  ttsVoicesDir: './tts/voces',
  // "piper:<modelo>" o "kokoro:<voz>"
  ttsVoices: {
    hombre: 'piper:es_MX-ald-medium',
    mujer: 'piper:es_MX-claude-high',
    espana: 'piper:es_ES-davefx-medium',
    dora: 'kokoro:ef_dora',
    alex: 'kokoro:em_alex',
    santa: 'kokoro:em_santa',
  },
  ttsMaxChars: 300,
  kokoroModel: './tts/kokoro/kokoro-v1.0.int8.onnx',
  kokoroVoicesFile: './tts/kokoro/voices-v1.0.bin',
  kokoroLang: 'es-419',
  kokoroMaxChars: 150,
  ttsIdleMinutes: 10,
  ttsTimeoutMs: 90_000,
  // Quitar fondo (/nobg / /quitarfondo) usando ONNX Runtime en tts/venv (CPU)
  bgModelDir: './bg_models',
  bgModelFile: './bg_models/silueta.onnx',
  bgIdleMinutes: 10,
  bgTimeoutMs: 60_000,
  authDir: path.resolve('./auth_session'),
  tempRoot: path.resolve('./tmp_jobs'),
  staticCoversDir: path.resolve('./static_covers'),
  // Cantidad máxima de trabajos pesados (descarga + FFmpeg) en paralelo.
  maxConcurrentJobs: 2,
  // Anti-ban para grupos abiertos
  groupUserCooldownMs: 10_000,
  maxPendingQueue: 6,
  groupAckMode: 'react',
  maxStickersPerMinutePerUser: 4,
  maxStickersPerMinuteGlobal: 15,
  // Tiempos límite: un paso colgado (red o archivo raro) falla en vez de frenar al resto
  mediaDownloadTimeoutMs: 60_000,
  mediaUploadTimeoutMs: 180_000,
  ffmpegTimeoutMs: 300_000,
  networkOpTimeoutMs: 15_000,
  maxAckWaitMs: 4_000,
  // Quita la pantalla final de TikTok (logo + @usuario) en los stickers hechos desde videos
  trimTikTokOutro: true,
  reactionTriggersEnabled: true,
  reactionDelayMinMs: 1200,
  reactionDelayMaxMs: 2200,
  reactionTriggerEmojis: { '🙏': '/s1', '☝️': '/s2' },
};

// sharp se carga bajo demanda: si no está instalado, el resto del bot sigue funcionando.
let sharpModulePromise = null;
async function getSharp() {
  if (!sharpModulePromise) {
    sharpModulePromise = import('sharp')
      .then((mod) => mod.default ?? mod)
      .catch((err) => {
        sharpModulePromise = null;
        throw new Error(`sharp no está disponible (ejecuta: npm install sharp). ${err?.message || err}`);
      });
  }
  return sharpModulePromise;
}

const DEFAULT_WEBP_TUNING = {
  staticQuality: 80,
  compressionLevelNormal: 4,
  compressionLevelLong: 4,
  softScaleMaxQuality: 20,
  denoiseFilter: 'hqdn3d=3:3:5:5',
  upgradeProfileThreshold: 0.62,
  boostThreshold: 0.84,
  boostMaxQuality: 90,
  maxScale: 512,
  upscaleMinQuality: 75,
  rescuePasses: 3,
  fullFrames: true,
  keyframeSeconds: 1,
  maxKeyframeSegments: 40,
};

const DEFAULT_PROFILES = {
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
  ],
  // Mismos fps que /s en cada duración, con más resolución y calidad; si no entra, baja un escalón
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
};

function cloneProfiles(src) {
  return {
    normal: src.normal.map((p) => ({ ...p })),
    fluid: src.fluid.map((p) => ({ ...p })),
    medium: src.medium.map((p) => ({ ...p })),
    sharp: src.sharp.map((p) => ({ ...p })),
  };
}

let CONFIG = { ...DEFAULT_CONFIG };
CONFIG.reactionTriggerMap = buildReactionTriggerMap(DEFAULT_CONFIG.reactionTriggerEmojis);
let WEBP_TUNING = { ...DEFAULT_WEBP_TUNING };
let PROFILES = cloneProfiles(DEFAULT_PROFILES);

let lastConfigMtimeMs = null;
let configSourceState = 'init';

function normalizeReactionEmoji(raw) {
  return String(raw || '')
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '')
    .trim();
}

function buildReactionTriggerMap(rawEmojis) {
  const map = new Map();
  if (!rawEmojis || typeof rawEmojis !== 'object') return map;
  for (const [rawEmoji, rawCmd] of Object.entries(rawEmojis)) {
    const emoji = normalizeReactionEmoji(rawEmoji);
    if (!emoji || typeof rawCmd !== 'string') continue;
    let cmd = rawCmd.trim().toLowerCase();
    if (!cmd) continue;
    if (!cmd.startsWith('/')) cmd = `/${cmd}`;
    map.set(emoji, cmd);
  }
  return map;
}

function pickNumber(val, fallback, min = -Infinity, max = Infinity) {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function pickString(val, fallback) {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

// Nombre de paquete o autor del sticker: si se deja vacío (o solo con caracteres invisibles
// como ​), el sticker se manda sin ese dato. Si no está en la config, se usa el de siempre.
function pickStickerLabel(val, fallback) {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[​-‍⁠﻿]/g, '').trim();
}

function pickBoolean(val, fallback) {
  return typeof val === 'boolean' ? val : fallback;
}

function pickStringArray(val, fallback) {
  if (!Array.isArray(val)) return [...fallback];
  return val
    .filter((item) => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function pickCommandPrefixes(val, fallback) {
  if (!Array.isArray(val)) return [...fallback];
  const seen = new Set();
  const cleaned = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || /\s/.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned.length > 0 ? cleaned : [...fallback];
}

function sanitizeProfileList(list, fallback) {
  if (!Array.isArray(list) || list.length === 0) return fallback.map((p) => ({ ...p }));
  const cleaned = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawMax = item.maxDuration;
    const maxDuration = rawMax === Infinity || (typeof rawMax === 'number' && rawMax > 0)
      ? rawMax
      : Infinity;
    const fps = pickNumber(item.fps, NaN, 0.5, 60);
    const scale = Math.max(64, Math.min(512, Math.round(pickNumber(item.scale, NaN, 64, 512))));
    const quality = Math.round(pickNumber(item.quality, NaN, 1, 100));
    if (Number.isNaN(fps) || Number.isNaN(scale) || Number.isNaN(quality)) continue;
    cleaned.push({
      maxDuration,
      fps,
      scale,
      quality,
      denoise: Boolean(item.denoise),
    });
  }
  return cleaned.length > 0 ? cleaned : fallback.map((p) => ({ ...p }));
}

function applyExternalSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bot = src.bot && typeof src.bot === 'object' ? src.bot : {};
  const access = src.access && typeof src.access === 'object' ? src.access : {};
  const delays = src.delays && typeof src.delays === 'object' ? src.delays : {};
  const limits = src.limits && typeof src.limits === 'object' ? src.limits : {};
  const loop = src.loop && typeof src.loop === 'object' ? src.loop : {};
  const tuning = src.webpTuning && typeof src.webpTuning === 'object' ? src.webpTuning : {};
  const profiles = src.profiles && typeof src.profiles === 'object' ? src.profiles : {};
  const perf = src.performance && typeof src.performance === 'object' ? src.performance : {};
  const downloader = src.downloader && typeof src.downloader === 'object' ? src.downloader : {};
  const antiBan = src.antiBan && typeof src.antiBan === 'object' ? src.antiBan : {};
  const timeouts = src.timeouts && typeof src.timeouts === 'object' ? src.timeouts : {};
  const stickers = src.stickers && typeof src.stickers === 'object' ? src.stickers : {};
  const reactionTriggers = stickers.reactionTriggers && typeof stickers.reactionTriggers === 'object'
    ? stickers.reactionTriggers
    : {};
  const reactionEmojisSrc = reactionTriggers.emojis && typeof reactionTriggers.emojis === 'object'
    ? reactionTriggers.emojis
    : DEFAULT_CONFIG.reactionTriggerEmojis;
  const tts = src.tts && typeof src.tts === 'object' ? src.tts : {};
  const ttsVoices = tts.voices && typeof tts.voices === 'object' ? tts.voices : {};
  const kokoro = tts.kokoro && typeof tts.kokoro === 'object' ? tts.kokoro : {};
  // Prioridad: .env > bot.config.js > vacío
  const listOr = (envList_, cfgList) => (envList_.length > 0 ? [...envList_] : pickStringArray(cfgList, []));

  const minLoop = pickNumber(loop.minLoopSeconds, DEFAULT_CONFIG.minLoopSeconds, 1, 60);
  const maxLoop = Math.max(minLoop, pickNumber(loop.maxLoopSeconds, DEFAULT_CONFIG.maxLoopSeconds, 1, 120));
  const defaultLoop = Math.max(minLoop, Math.min(maxLoop, pickNumber(loop.defaultLoopSeconds, DEFAULT_CONFIG.defaultLoopSeconds, 1, 120)));

  CONFIG = {
    ...DEFAULT_CONFIG,
    ownerNumber: ENV.ownerNumber || pickString(bot.ownerNumber, '').replace(/\D/g, ''),
    ownerLids: listOr(ENV.ownerLids, bot.ownerLids),
    botNumber: ENV.botNumber || pickString(bot.botNumber, '').replace(/\D/g, ''),
    selfLids: listOr(ENV.selfLids, bot.selfLids),
    respondInGroupsOnlySelf: pickBoolean(access.respondInGroupsOnlySelf, DEFAULT_CONFIG.respondInGroupsOnlySelf),
    privateOnlyOwnerAndSelf: pickBoolean(access.privateOnlyOwnerAndSelf, DEFAULT_CONFIG.privateOnlyOwnerAndSelf),
    allowedGroupJids: pickStringArray(access.allowedGroupJids, DEFAULT_CONFIG.allowedGroupJids),
    cleanIgnoredGroupKeys: pickBoolean(access.cleanIgnoredGroupKeys, DEFAULT_CONFIG.cleanIgnoredGroupKeys),
    // '' = no poner nombre de paquete o autor en los stickers (a diferencia de pickString)
    packName: pickStickerLabel(bot.packName, DEFAULT_CONFIG.packName),
    authorName: pickStickerLabel(bot.authorName, DEFAULT_CONFIG.authorName),
    commandPrefixes: pickCommandPrefixes(bot.commandPrefixes, DEFAULT_CONFIG.commandPrefixes),
    usePairingCode: pickBoolean(bot.usePairingCode, DEFAULT_CONFIG.usePairingCode),
    quoteReply: pickBoolean(bot.quoteReply, DEFAULT_CONFIG.quoteReply),
    minReplyDelayMs: pickNumber(delays.minReplyDelayMs, DEFAULT_CONFIG.minReplyDelayMs, 0, 30_000),
    extraRandomDelayMs: pickNumber(delays.extraRandomDelayMs, DEFAULT_CONFIG.extraRandomDelayMs, 0, 30_000),
    queueCooldownMs: pickNumber(delays.queueCooldownMs, DEFAULT_CONFIG.queueCooldownMs, 0, 30_000),
    ackMinDelayMs: pickNumber(delays.ackMinDelayMs, DEFAULT_CONFIG.ackMinDelayMs, 0, 30_000),
    ackMaxDelayMs: pickNumber(delays.ackMaxDelayMs, DEFAULT_CONFIG.ackMaxDelayMs, 0, 30_000),
    webpHardLimitBytes: pickNumber(limits.webpHardLimitBytes, DEFAULT_CONFIG.webpHardLimitBytes, 0, 50 * 1024 * 1024),
    maxWebpBytes: pickNumber(limits.maxWebpBytes, DEFAULT_CONFIG.maxWebpBytes, 0, 50 * 1024 * 1024),
    audioHardLimitBytes: pickNumber(limits.audioHardLimitBytes, DEFAULT_CONFIG.audioHardLimitBytes, 0, 50 * 1024 * 1024),
    maxAudioBytes: pickNumber(limits.maxAudioBytes, DEFAULT_CONFIG.maxAudioBytes, 16_000, 50 * 1024 * 1024),
    tiktokMaxFilesize: pickString(limits.tiktokMaxFilesize, DEFAULT_CONFIG.tiktokMaxFilesize),
    tiktokTimeoutMs: pickNumber(limits.tiktokTimeoutMs, DEFAULT_CONFIG.tiktokTimeoutMs, 5_000, 600_000),
    downloadMaxHeight: pickNumber(downloader.maxHeight, DEFAULT_CONFIG.downloadMaxHeight, 1, 4320),
    downloadMaxFilesize: pickString(downloader.maxDownloadFilesize, DEFAULT_CONFIG.downloadMaxFilesize),
    downloadMaxSendSizeMb: pickNumber(downloader.maxSendSizeMb, DEFAULT_CONFIG.downloadMaxSendSizeMb, 1, 2000),
    downloadTimeoutMs: pickNumber(downloader.timeoutMs, DEFAULT_CONFIG.downloadTimeoutMs, 5_000, 600_000),
    downloadCookiesFile: pickString(downloader.cookiesFile, DEFAULT_CONFIG.downloadCookiesFile),
    defaultLoopSeconds: defaultLoop,
    minLoopSeconds: minLoop,
    maxLoopSeconds: maxLoop,
    maxConcurrentJobs: Math.round(pickNumber(perf.maxConcurrentJobs, DEFAULT_CONFIG.maxConcurrentJobs, 1, 8)),
    groupUserCooldownMs: pickNumber(antiBan.groupUserCooldownMs, DEFAULT_CONFIG.groupUserCooldownMs, 0, 10 * 60_000),
    maxPendingQueue: Math.round(pickNumber(antiBan.maxPendingQueue, DEFAULT_CONFIG.maxPendingQueue, 0, 500)),
    groupAckMode: antiBan.groupAckMode === 'text' || antiBan.groupAckMode === 'react'
      ? antiBan.groupAckMode
      : DEFAULT_CONFIG.groupAckMode,
    maxStickersPerMinutePerUser: Math.round(pickNumber(antiBan.maxStickersPerMinutePerUser, DEFAULT_CONFIG.maxStickersPerMinutePerUser, 0, 120)),
    maxStickersPerMinuteGlobal: Math.round(pickNumber(antiBan.maxStickersPerMinuteGlobal, DEFAULT_CONFIG.maxStickersPerMinuteGlobal, 0, 600)),
    mediaDownloadTimeoutMs: pickNumber(timeouts.mediaDownloadTimeoutMs, DEFAULT_CONFIG.mediaDownloadTimeoutMs, 5_000, 600_000),
    mediaUploadTimeoutMs: pickNumber(timeouts.mediaUploadTimeoutMs, DEFAULT_CONFIG.mediaUploadTimeoutMs, 5_000, 600_000),
    ffmpegTimeoutMs: pickNumber(timeouts.ffmpegTimeoutMs, DEFAULT_CONFIG.ffmpegTimeoutMs, 10_000, 1_800_000),
    networkOpTimeoutMs: pickNumber(timeouts.networkOpTimeoutMs, DEFAULT_CONFIG.networkOpTimeoutMs, 2_000, 120_000),
    maxAckWaitMs: pickNumber(timeouts.maxAckWaitMs, DEFAULT_CONFIG.maxAckWaitMs, 500, 60_000),
    trimTikTokOutro: pickBoolean(stickers.trimTikTokOutro, DEFAULT_CONFIG.trimTikTokOutro),
    reactionTriggersEnabled: pickBoolean(reactionTriggers.enabled, DEFAULT_CONFIG.reactionTriggersEnabled),
    reactionDelayMinMs: pickNumber(reactionTriggers.minDelayMs, DEFAULT_CONFIG.reactionDelayMinMs, 0, 30_000),
    reactionDelayMaxMs: pickNumber(reactionTriggers.maxDelayMs, DEFAULT_CONFIG.reactionDelayMaxMs, 0, 30_000),
    reactionTriggerEmojis: reactionEmojisSrc,
    reactionTriggerMap: buildReactionTriggerMap(reactionEmojisSrc),
    ttsEnabled: pickBoolean(tts.enabled, DEFAULT_CONFIG.ttsEnabled),
    ttsPython: pickString(tts.python, DEFAULT_CONFIG.ttsPython),
    ttsVoicesDir: pickString(tts.voicesDir, DEFAULT_CONFIG.ttsVoicesDir),
    ttsVoices: Object.fromEntries(
      Object.entries(DEFAULT_CONFIG.ttsVoices).map(([key, fallback]) => [key, pickString(ttsVoices[key], fallback)])
    ),
    ttsMaxChars: Math.round(pickNumber(tts.maxChars, DEFAULT_CONFIG.ttsMaxChars, 10, 1000)),
    kokoroModel: pickString(kokoro.model, DEFAULT_CONFIG.kokoroModel),
    kokoroVoicesFile: pickString(kokoro.voicesFile, DEFAULT_CONFIG.kokoroVoicesFile),
    kokoroLang: pickString(kokoro.lang, DEFAULT_CONFIG.kokoroLang),
    kokoroMaxChars: Math.round(pickNumber(kokoro.maxChars, DEFAULT_CONFIG.kokoroMaxChars, 10, 1000)),
    ttsIdleMinutes: pickNumber(tts.idleMinutes, DEFAULT_CONFIG.ttsIdleMinutes, 1, 1440),
    ttsTimeoutMs: pickNumber(tts.timeoutMs, DEFAULT_CONFIG.ttsTimeoutMs, 5_000, 300_000),
  };

  if (CONFIG.ackMaxDelayMs < CONFIG.ackMinDelayMs) {
    CONFIG.ackMaxDelayMs = CONFIG.ackMinDelayMs;
  }
  if (CONFIG.reactionDelayMaxMs < CONFIG.reactionDelayMinMs) {
    CONFIG.reactionDelayMaxMs = CONFIG.reactionDelayMinMs;
  }

  WEBP_TUNING = {
    ...DEFAULT_WEBP_TUNING,
    staticQuality: Math.round(pickNumber(tuning.staticQuality, DEFAULT_WEBP_TUNING.staticQuality, 1, 100)),
    compressionLevelNormal: Math.round(pickNumber(tuning.compressionLevelNormal, DEFAULT_WEBP_TUNING.compressionLevelNormal, 0, 6)),
    compressionLevelLong: Math.round(pickNumber(tuning.compressionLevelLong, DEFAULT_WEBP_TUNING.compressionLevelLong, 0, 6)),
    softScaleMaxQuality: Math.round(pickNumber(tuning.softScaleMaxQuality, DEFAULT_WEBP_TUNING.softScaleMaxQuality, 0, 100)),
    denoiseFilter: pickString(tuning.denoiseFilter, DEFAULT_WEBP_TUNING.denoiseFilter),
    upgradeProfileThreshold: pickNumber(tuning.upgradeProfileThreshold, DEFAULT_WEBP_TUNING.upgradeProfileThreshold, 0, 1),
    boostThreshold: pickNumber(tuning.boostThreshold, DEFAULT_WEBP_TUNING.boostThreshold, 0, 1),
    boostMaxQuality: Math.round(pickNumber(tuning.boostMaxQuality, DEFAULT_WEBP_TUNING.boostMaxQuality, 1, 100)),
    maxScale: Math.round(pickNumber(tuning.maxScale, DEFAULT_WEBP_TUNING.maxScale, 64, 512) / 16) * 16,
    upscaleMinQuality: Math.round(pickNumber(tuning.upscaleMinQuality, DEFAULT_WEBP_TUNING.upscaleMinQuality, 1, 100)),
    rescuePasses: Math.round(pickNumber(tuning.rescuePasses, DEFAULT_WEBP_TUNING.rescuePasses, 0, 10)),
    fullFrames: pickBoolean(tuning.fullFrames, DEFAULT_WEBP_TUNING.fullFrames),
    keyframeSeconds: pickNumber(tuning.keyframeSeconds, DEFAULT_WEBP_TUNING.keyframeSeconds, 0, 60),
    maxKeyframeSegments: Math.round(pickNumber(tuning.maxKeyframeSegments, DEFAULT_WEBP_TUNING.maxKeyframeSegments, 2, 200)),
  };

  PROFILES = {
    normal: sanitizeProfileList(profiles.normal, DEFAULT_PROFILES.normal),
    fluid: sanitizeProfileList(profiles.fluid, DEFAULT_PROFILES.fluid),
    medium: sanitizeProfileList(profiles.medium, DEFAULT_PROFILES.medium),
    sharp: sanitizeProfileList(profiles.sharp, DEFAULT_PROFILES.sharp),
  };

  if (typeof processingQueue !== 'undefined') {
    processingQueue.concurrency = CONFIG.maxConcurrentJobs;
  }
  if (typeof sendQueue !== 'undefined') {
    sendQueue.cooldownMs = CONFIG.queueCooldownMs;
  }
}

async function refreshExternalConfig(isStartup = false) {
  let stat;
  try {
    stat = await fs.stat(EXTERNAL_CONFIG_PATH);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      if (configSourceState !== 'default') {
        CONFIG = { ...DEFAULT_CONFIG };
        CONFIG.reactionTriggerMap = buildReactionTriggerMap(DEFAULT_CONFIG.reactionTriggerEmojis);
        WEBP_TUNING = { ...DEFAULT_WEBP_TUNING };
        PROFILES = cloneProfiles(DEFAULT_PROFILES);
        if (typeof processingQueue !== 'undefined') {
          processingQueue.concurrency = CONFIG.maxConcurrentJobs;
        }
        if (typeof sendQueue !== 'undefined') {
          sendQueue.cooldownMs = CONFIG.queueCooldownMs;
        }
        lastConfigMtimeMs = null;
        configSourceState = 'default';
        logLine('INFO', '[CONFIG] bot.config.js no existe; usando valores integrados de index.js.');
      }
      return;
    }
    logLine('WARN', `[CONFIG WARN] No se pudo leer bot.config.js: ${err?.message || err}`);
    return;
  }

  if (lastConfigMtimeMs === stat.mtimeMs) {
    return;
  }

  try {
    // Query con mtime evita caché de módulos ESM y permite editar bot.config.js sin reiniciar
    const fileUrl = `${pathToFileURL(EXTERNAL_CONFIG_PATH).href}?t=${stat.mtimeMs}`;
    const mod = await import(fileUrl);
    const loaded = mod.default ?? mod;
    applyExternalSettings(loaded);
    lastConfigMtimeMs = stat.mtimeMs;
    const action = isStartup || configSourceState !== 'external' ? 'cargado' : 'recargado en vivo';
    configSourceState = 'external';
    logLine(
      'INFO',
      `[CONFIG] bot.config.js ${action} (WebP objetivo ${(CONFIG.maxWebpBytes / 1024).toFixed(0)} KB | tope ${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB | Audio ${(CONFIG.maxAudioBytes / 1024).toFixed(0)} KB)`
    );
  } catch (err) {
    lastConfigMtimeMs = stat.mtimeMs;
    logLine(
      'WARN',
      `[CONFIG WARN] Error de sintaxis o carga en bot.config.js (${err?.message || err}). Manteniendo última configuración válida.`
    );
  }
}

const POSITIONS = {
  1: { mode: 'crop', yFactor: 0.5, posLabel: 'centro' },
  2: { mode: 'full', posLabel: 'completo' },
  3: { mode: 'crop', yFactor: 0.25, posLabel: 'medio-arriba' },
  4: { mode: 'crop', yFactor: 0, posLabel: 'arriba' },
  5: { mode: 'crop', yFactor: 0.75, posLabel: 'medio-abajo' },
  6: { mode: 'crop', yFactor: 1, posLabel: 'abajo' },
  // Recorte vertical 4:5 (un poco más alto que ancho) centrado sobre lienzo cuadrado transparente
  7: { mode: 'portrait', aspectW: 4, aspectH: 5, yFactor: 0.5, posLabel: 'vertical 4:5' },
};

function buildPositionedCommands(prefix, extraSpec, labelPrefix, includeBase = false) {
  const map = {};
  if (includeBase) {
    map[`/${prefix}`] = {
      ...POSITIONS[1],
      ...extraSpec,
      label: `${labelPrefix} ${POSITIONS[1].posLabel}`,
    };
  }
  for (const [num, pos] of Object.entries(POSITIONS)) {
    map[`/${prefix}${num}`] = {
      ...pos,
      ...extraSpec,
      label: `${labelPrefix} ${pos.posLabel}`,
    };
  }
  return map;
}

// /s y /s1–/s7: stickers automáticos (imagen/sticker estático, video/GIF sin audio o con audio)
const COMMANDS = buildPositionedCommands('s', {}, 'cuadrado', true);
COMMANDS['/s2'].label = 'completo';

// /largo1–/largo7, /medio1–/medio7 y /nitido1–/nitido7: compresión extrema (< 1 MiB) para videos largos
const LONG_STICKER_COMMANDS = {
  ...buildPositionedCommands('largo', { strategy: 'fluid' }, 'largo fluido', true),
  ...buildPositionedCommands('medio', { strategy: 'medium' }, 'medio', true),
  ...buildPositionedCommands('nitido', { strategy: 'sharp' }, 'largo nítido', true),
  ...buildPositionedCommands('nítido', { strategy: 'sharp' }, 'largo nítido', true),
};

// /fijo y /fijo1–/fijo7: sticker estático 512×512 con audio completo o música larga
const STATIC_STICKER_COMMANDS = buildPositionedCommands('fijo', { strategy: 'static' }, 'estático', true);

// /r1–/r5: recorte cuadrado en formato original (no sticker)
const CROP_COMMANDS = {
  '/r1': { yFactor: 0.5, label: 'recorte cuadrado centro' },
  '/r2': { yFactor: 0.25, label: 'recorte cuadrado medio-arriba' },
  '/r3': { yFactor: 0, label: 'recorte cuadrado arriba' },
  '/r4': { yFactor: 0.75, label: 'recorte cuadrado medio-abajo' },
  '/r5': { yFactor: 1, label: 'recorte cuadrado abajo' },
};

// /borde y /sinborde: quita bordes blancos/transparentes y devuelve sticker 512×512
const BORDER_COMMANDS = {
  '/borde': { label: 'sin bordes' },
  '/sinborde': { label: 'sin bordes' },
};

// /robar y /wm: cambia el nombre de paquete y autor de un sticker existente
const STEAL_COMMANDS = new Set(['/robar', '/wm']);

// /play / /musica: busca canción precisa y la envía como audio
const PLAY_COMMANDS = new Set(['/play', '/musica', '/música']);

// /yt / /youtube: busca video preciso en YouTube y lo envía con audio
const YT_COMMANDS = new Set(['/yt', '/youtube', '/ytvid']);

// /audio / /mp3: extrae audio MP3 de videos, stickers con sonido o enlaces
const AUDIO_EXTRACT_COMMANDS = new Set(['/audio', '/mp3', '/tomp3', '/extraeraudio']);

// Efectos de voz y audio por FFmpeg (sobre notas de voz, audios, videos, stickers con sonido o enlaces)
const AUDIO_EFFECT_COMMANDS = {
  '/bass': { key: 'bass', label: 'bajos reforzados', filter: 'aformat=channel_layouts=stereo,equalizer=f=60:width_type=h:width=60:g=14,equalizer=f=120:width_type=h:width=80:g=7,dynaudnorm', stereo: true },
  '/bajos': { key: 'bass', label: 'bajos reforzados', filter: 'aformat=channel_layouts=stereo,equalizer=f=60:width_type=h:width=60:g=14,equalizer=f=120:width_type=h:width=80:g=7,dynaudnorm', stereo: true },
  '/slowed': { key: 'slowed', label: 'slowed + reverb', filter: 'aformat=channel_layouts=stereo,aresample=44100,asetrate=44100*0.84,aresample=44100,aecho=0.8:0.88:60|90:0.35|0.25', stereo: true },
  '/slow': { key: 'slowed', label: 'slowed + reverb', filter: 'aformat=channel_layouts=stereo,aresample=44100,asetrate=44100*0.84,aresample=44100,aecho=0.8:0.88:60|90:0.35|0.25', stereo: true },
  '/nightcore': { key: 'nightcore', label: 'nightcore', filter: 'aformat=channel_layouts=stereo,aresample=44100,asetrate=44100*1.22,aresample=44100', stereo: true },
  '/grave': { key: 'grave', label: 'voz grave', filter: 'aresample=44100,asetrate=44100*0.76,aresample=44100,atempo=1.22', stereo: false },
  '/profundo': { key: 'grave', label: 'voz grave', filter: 'aresample=44100,asetrate=44100*0.76,aresample=44100,atempo=1.22', stereo: false },
  '/deep': { key: 'grave', label: 'voz grave', filter: 'aresample=44100,asetrate=44100*0.76,aresample=44100,atempo=1.22', stereo: false },
  '/ardilla': { key: 'ardilla', label: 'voz ardilla', filter: 'aresample=44100,asetrate=44100*1.42,aresample=44100,atempo=0.78', stereo: false },
  '/chipmunk': { key: 'ardilla', label: 'voz ardilla', filter: 'aresample=44100,asetrate=44100*1.42,aresample=44100,atempo=0.78', stereo: false },
  '/agudo': { key: 'ardilla', label: 'voz aguda', filter: 'aresample=44100,asetrate=44100*1.42,aresample=44100,atempo=0.78', stereo: false },
  '/robot': { key: 'robot', label: 'voz robot', filter: null, stereo: false },
  '/eco': { key: 'eco', label: 'eco / reverb', filter: 'aformat=channel_layouts=stereo,aecho=0.8:0.9:500|1000:0.3|0.2', stereo: true },
  '/reverb': { key: 'eco', label: 'eco / reverb', filter: 'aformat=channel_layouts=stereo,aecho=0.8:0.9:500|1000:0.3|0.2', stereo: true },
  '/8d': { key: '8d', label: 'audio 8D', filter: 'aformat=channel_layouts=stereo,apulsator=hz=0.125:amount=1', stereo: true },
  '/rapido': { key: 'rapido', label: 'audio rápido', filter: 'atempo=1.5', stereo: false },
  '/rápido': { key: 'rapido', label: 'audio rápido', filter: 'atempo=1.5', stereo: false },
  '/fast': { key: 'rapido', label: 'audio rápido', filter: 'atempo=1.5', stereo: false },
  '/x2': { key: 'rapido', label: 'audio rápido', filter: 'atempo=1.5', stereo: false },
  '/lento': { key: 'lento', label: 'audio lento', filter: 'atempo=0.72', stereo: false },
  '/despacio': { key: 'lento', label: 'audio lento', filter: 'atempo=0.72', stereo: false },
};

// /shazam / /idcancion: identifica canciones desde audio, video, sticker o enlace
const SHAZAM_COMMANDS = new Set(['/shazam', '/idcancion', '/idcanción', '/quees', '/findsong']);

// /ver / /viewonce: recupera foto, video o nota de voz enviada para ver una sola vez
const VIEW_ONCE_COMMANDS = new Set(['/ver', '/viewonce', '/vo', '/abrir']);

// /nobg / /quitarfondo: quita el fondo en fotos, stickers quietos o videos de imagen fija
const NOBG_COMMANDS = new Set(['/nobg', '/quitarfondo', '/sinfondo', '/rmbg']);

// /toimg / /tovid: convierte sticker estático a imagen PNG o animado a video MP4
const TOIMG_COMMANDS = new Set(['/toimg', '/tovid', '/aimg', '/avid']);

// Modos automáticos por usuario o globales por chat (solo dueño/bot para scope === 'chat')
const AUTO_MODE_TOGGLE_COMMANDS = {
  '/autodlon': { kind: 'dl', scope: 'user', enabled: true },
  '/autodl-on': { kind: 'dl', scope: 'user', enabled: true },
  '/autodloff': { kind: 'dl', scope: 'user', enabled: false },
  '/autodl-off': { kind: 'dl', scope: 'user', enabled: false },
  '/autostickeron': { kind: 'sticker', scope: 'user', enabled: true },
  '/autosticker-on': { kind: 'sticker', scope: 'user', enabled: true },
  '/autoson': { kind: 'sticker', scope: 'user', enabled: true },
  '/autos-on': { kind: 'sticker', scope: 'user', enabled: true },
  '/autostickeroff': { kind: 'sticker', scope: 'user', enabled: false },
  '/autosticker-off': { kind: 'sticker', scope: 'user', enabled: false },
  '/autosoff': { kind: 'sticker', scope: 'user', enabled: false },
  '/autos-off': { kind: 'sticker', scope: 'user', enabled: false },
  '/autodl-all-on': { kind: 'dl', scope: 'chat', enabled: true },
  '/autodlallon': { kind: 'dl', scope: 'chat', enabled: true },
  '/autodlglobalon': { kind: 'dl', scope: 'chat', enabled: true },
  '/autodl-global-on': { kind: 'dl', scope: 'chat', enabled: true },
  '/autodl-all-off': { kind: 'dl', scope: 'chat', enabled: false },
  '/autodlalloff': { kind: 'dl', scope: 'chat', enabled: false },
  '/autodlglobaloff': { kind: 'dl', scope: 'chat', enabled: false },
  '/autodl-global-off': { kind: 'dl', scope: 'chat', enabled: false },
  '/autosticker-all-on': { kind: 'sticker', scope: 'chat', enabled: true },
  '/autostickerallon': { kind: 'sticker', scope: 'chat', enabled: true },
  '/autosallon': { kind: 'sticker', scope: 'chat', enabled: true },
  '/autos-all-on': { kind: 'sticker', scope: 'chat', enabled: true },
  '/autostickerglobalon': { kind: 'sticker', scope: 'chat', enabled: true },
  '/autosticker-all-off': { kind: 'sticker', scope: 'chat', enabled: false },
  '/autostickeralloff': { kind: 'sticker', scope: 'chat', enabled: false },
  '/autosalloff': { kind: 'sticker', scope: 'chat', enabled: false },
  '/autos-all-off': { kind: 'sticker', scope: 'chat', enabled: false },
  '/autostickerglobaloff': { kind: 'sticker', scope: 'chat', enabled: false },
};

// Partes del menú; "/menu texto" (o cualquiera de sus otros nombres) muestra solo esa parte
const MENU_SECTIONS = [
  {
    key: 'sonido',
    aliases: ['sonido', 'stickers', 'sticker', 'video', 'videos'],
    lines: (p) => [
      '✨ *Stickers automáticos (foto, sticker, GIF, video o enlace)*',
      'Envía una imagen/video con el comando, *responde* a una foto, sticker, GIF o video, o *pega un enlace* (TikTok incl. carruseles, YouTube, IG, X, FB, Reddit, Pinterest).',
      `▸ *${p}s* (o *${p}s1* a *${p}s7*) — sticker automático de foto, video, sticker o enlace`,
      `▸ *${p}largo* (*${p}largo1*–*7*) — para videos largos`,
      `▸ *${p}nitido* (*${p}nitido1*–*7*) — video largo, pero más nítido`,
      `▸ *${p}medio* (*${p}medio1*–*7*) — punto medio entre los dos`,
      `▸ *${p}loop 10* (*${p}loop1*–*7*, ej: *${p}loop 8 0:15*) — repite segundos del video con audio completo`,
      `▸ *${p}fijo* (*${p}fijo1*–*7*) — imagen quieta (con la canción completa si trae)`,
      `▸ *${p}fijo guardar* / *${p}fijo borrar* — guarda una foto fija para usarla con un audio`,
      '⚡ *Atajo por reacción:* reacciona con 🙏 (centro) o ☝️ (completo) a una foto, video o sticker',
      '',
      '📐 *Encuadre:* agrega un número del 1 al 7 al comando',
      '1 centro · 2 completo · 3 y 4 arriba · 5 y 6 abajo · 7 vertical',
      `_Ejemplo: ${p}s2 usa el video o foto completo, sin recortar_`,
    ],
  },
  {
    key: 'texto',
    aliases: ['texto', 'textos', 'brat', 'voz', 'voces'],
    lines: (p) => [
      '✍️ *Sticker de texto*',
      `▸ *${p}brat tu texto* — letras negras sobre fondo blanco`,
      `▸ *${p}bratvid tu texto* (o *${p}bratv*) — igual, pero las palabras aparecen una por una`,
      '',
      '🗣️ *Sticker de texto con voz* 🧪 _experimental, puede fallar_',
      `▸ *${p}brat-voz tu texto* (o *${p}brat-hombre*) — lo lee una voz de hombre`,
      `▸ *${p}brat-mujer* · *${p}brat-es* (España) · *${p}brat-robot*`,
      `▸ *${p}brat-dora* · *${p}brat-alex* · *${p}brat-santa* — más naturales, tardan más`,
    ],
  },
  {
    key: 'enlaces',
    aliases: ['enlaces', 'enlace', 'links', 'link', 'descargas', 'descargar', 'dl', 'tiktok', 'play', 'musica', 'yt', 'youtube', 'ytvid', 'audio', 'mp3', 'tomp3', 'shazam', 'idcancion'],
    lines: (p) => [
      '📥 *Desde un enlace o búsqueda*',
      `▸ *${p}tktk enlace* (*${p}tktk1*–*7*, estilos *largo*/*medio*/*nitido*/*fijo*/*loop*) — TikTok en sticker con sonido`,
      `▸ *${p}dl enlace* (o *${p}descargar*) — descarga el video (TikTok, YouTube, IG, X, FB, Reddit, Pinterest)`,
      `▸ *${p}play canción* (o *${p}musica*) — busca y descarga música en audio MP3`,
      `▸ *${p}yt video* (o *${p}youtube*, *${p}ytvid*) — busca y descarga video de YouTube con audio`,
      `▸ *${p}audio* (o *${p}mp3*, *${p}tomp3*) — extrae el audio en MP3 de videos, stickers con sonido o enlaces`,
      `▸ *${p}shazam* (o *${p}idcancion*, *${p}quees*) — identifica la canción de un audio, video, sticker o enlace`,
    ],
  },
  {
    key: 'editar',
    aliases: ['editar', 'recortar', 'recorte', 'extras', 'borde', 'bordes', 'robar', 'wm', 'toimg', 'tovid', 'efectos', 'efecto', 'bass', 'slowed', 'ver', 'viewonce', 'nobg', 'quitarfondo', 'sinfondo'],
    lines: (p) => [
      '✂️ *Editar y efectos de audio*',
      `▸ *${p}r1* a *${p}r5* — recorta en cuadrado una imagen, video o sticker`,
      `▸ *${p}nobg* (o *${p}quitarfondo*, *${p}sinfondo*) — quita el fondo a fotos, stickers quietos o videos de imagen fija (con o sin audio)`,
      `▸ *${p}borde* (o *${p}sinborde*) — quita los bordes blancos de un sticker o imagen`,
      `▸ *${p}robar Nombre* / *${p}robar Nombre | Autor* / *${p}robar |* (o *${p}wm*) — cambia o quita paquete/autor`,
      `▸ *${p}toimg* (o *${p}tovid*, *${p}aimg*, *${p}avid*) — convierte un sticker en imagen o video`,
      `▸ *Efectos de audio* (en notas de voz, audios, videos, stickers con sonido o enlaces): *${p}bass*, *${p}slowed*, *${p}nightcore*, *${p}grave*, *${p}ardilla*, *${p}robot*, *${p}eco*, *${p}8d*, *${p}rapido*, *${p}lento*`,
      `▸ *${p}ver* (o *${p}viewonce*, *${p}vo*, *${p}abrir*) — recupera fotos, videos o audios de ver una sola vez`,
      '',
      '🧩 *Extras* (se pegan al final del comando)',
      `▸ *-border* — quita franjas negras _(ej: ${p}s1-border)_`,
      '▸ *-border2* — las quita aunque tengan texto encima',
      '▸ *-tk0* — deja la pantalla final de TikTok',
    ],
  },
  {
    key: 'auto',
    aliases: ['auto', 'automatico', 'automaticos', 'autoson', 'autodl', 'utilidad', 'otros'],
    lines: (p) => [
      '🤖 *Modos automáticos y utilidad*',
      `▸ *${p}autoson* / *${p}autosoff* (o *${p}autostickeron* / *${p}autostickeroff*) — convierte fotos, videos, GIFs y enlaces (TikTok, YouTube, IG, X, FB, Reddit, Pinterest) en sticker automáticamente solo para ti`,
      `▸ *${p}autodlon* / *${p}autodloff* — descarga videos de enlaces automáticamente solo para ti`,
      `▸ *${p}id* (o *${p}gid*) — muestra el ID del chat o tu ID en privado`,
      `▸ *${p}menu* (o *.menu*, *${p}help*, *${p}ayuda*, *${p}comandos*) — muestra este menú`,
    ],
  },
];

function findMenuSection(arg) {
  const wanted = String(arg || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!wanted) return null;
  return MENU_SECTIONS.find((section) => section.aliases.includes(wanted)) || null;
}

function formatUptime(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3_600);
  const minutes = Math.floor((s % 3_600) / 60);
  if (days) return `${days} ${days === 1 ? 'día' : 'días'} ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  if (minutes) return `${minutes} min`;
  return `${s} s`;
}

// "¡buenas tardes!" según la hora del PC donde corre el bot (va después de "Hola, ")
function timeOfDayGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return '¡buenos días!';
  if (hour >= 12 && hour < 19) return '¡buenas tardes!';
  return '¡buenas noches!';
}

// El nombre de WhatsApp de quien pide el menú, sin símbolos que cambien el formato del mensaje
function menuDisplayName(pushName) {
  const clean = String(pushName || '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, 25).join('');
}

function buildHelpText({ isSelf = false, isOwner = false, pushName = '', section = null } = {}) {
  const prefixes = CONFIG.commandPrefixes?.length ? CONFIG.commandPrefixes : DEFAULT_CONFIG.commandPrefixes;
  const p = prefixes[0] || '/';
  const otherPrefixes = prefixes.filter((x) => x !== p);
  const name = menuDisplayName(pushName);
  const greeting = `${name ? `Hola *${name}*, ` : 'Hola, '}${timeOfDayGreeting()} 👋`;

  if (section) {
    return [
      greeting,
      '',
      ...section.lines(p),
      '',
      `_Escribe *${p}menu* para ver todos los comandos._`,
    ].join('\n');
  }

  const pending = processingQueue.activeCount + processingQueue.pendingCount
    + downloadQueue.activeCount + downloadQueue.pendingCount;
  const lines = [
    '✨ *MENÚ DE STICKERS* ✨',
    '',
    greeting,
    'Aquí tienes mis comandos.',
    '',
    `⏱️ *Activo* › ${formatUptime(process.uptime())}`,
    `📋 *En cola* › ${pending ? `${pending} ${pending === 1 ? 'pedido' : 'pedidos'}` : 'vacía'}`,
    '',
  ];
  for (const sec of MENU_SECTIONS) lines.push(...sec.lines(p), '');
  lines.push(
    `📂 *Ver solo una parte:* ${MENU_SECTIONS.map((sec) => `*${p}menu ${sec.key}*`).join(' · ')}`,
    '',
    '💡 *Para que tus stickers no pierdan el sonido:* tócalo para que suene y guárdalo en favoritos ⭐'
  );
  if (otherPrefixes.length) {
    lines.push('', `_También sirven ${otherPrefixes.join(' ')} en vez de ${p} · ${p}id muestra el ID del chat_`);
  }
  if (isSelf || isOwner) {
    lines.push(
      '',
      '🔐 *Solo para el dueño / cuenta del bot*',
      '▸ *|permiso-on* / *|permiso-off* — activa o desactiva el bot en un grupo _(solo cuenta del bot)_',
      `▸ *${p}borderoff* / *${p}borderon* — quita siempre (o deja) las franjas negras en este chat`,
      `▸ *${p}autodl-all-on* / *${p}autodl-all-off* (o *${p}autodlallon* / *${p}autodlalloff*) — auto-descarga para todos en este chat`,
      `▸ *${p}autosticker-all-on* / *${p}autosticker-all-off* (o *${p}autosallon* / *${p}autosalloff*) — auto-sticker (medios y enlaces) para todos en este chat`
    );
  }
  return lines.join('\n');
}

const LOG_FILE = path.resolve('./bot.log');
const LOG_RETENTION_MS = 24 * 60 * 60 * 1000;
const LOG_MAX_BYTES = 200 * 1024;
const ERROR_THROTTLE_MS = 60 * 1000;

const lastLoggedAt = new Map();

async function pruneOldLogs() {
  try {
    const raw = await fs.readFile(LOG_FILE, 'utf8');
    const cutoff = Date.now() - LOG_RETENTION_MS;
    const kept = raw.split('\n').filter((line) => {
      if (!line) return false;
      const match = line.match(/^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]/);
      if (!match) return true;
      const ts = Date.parse(match[1]);
      return Number.isNaN(ts) || ts >= cutoff;
    });
    let output = kept.length ? `${kept.join('\n')}\n` : '';
    if (Buffer.byteLength(output, 'utf8') > LOG_MAX_BYTES) {
      output = output.slice(-LOG_MAX_BYTES);
      const firstNl = output.indexOf('\n');
      if (firstNl !== -1) output = output.slice(firstNl + 1);
    }
    await fs.writeFile(LOG_FILE, output, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.error('[LOG PRUNE ERROR]', err?.message || err);
    }
  }
}

function logLine(level, ...args) {
  const message = args.join(' ');
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  if (level === 'ERR') console.error(line);
  else console.log(line);
  fs.appendFile(LOG_FILE, `${line}\n`).catch(() => {});
}

function logThrottled(level, key, ...args) {
  const now = Date.now();
  const prev = lastLoggedAt.get(key) || 0;
  if (now - prev < ERROR_THROTTLE_MS) return;
  lastLoggedAt.set(key, now);
  logLine(level, ...args);
}

// Diagnóstico: todo lo que Baileys hace por dentro va a baileys-debug.log (aparte de bot.log),
// para ver dónde se traba si deja de procesar mensajes. Rota a baileys-debug.1.log al pasar 20 MB.
// Nivel en .env: BAILEYS_LOG_LEVEL=debug (por defecto) | info | warn | error (solo errores).
const BAILEYS_DEBUG_FILE = path.resolve('./baileys-debug.log');
const BAILEYS_DEBUG_OLD_FILE = path.resolve('./baileys-debug.1.log');
const BAILEYS_DEBUG_MAX_BYTES = 20 * 1024 * 1024;
const BAILEYS_DEBUG_MAX_LINE = 2000;
const BAILEYS_LOG_LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const BAILEYS_LOG_LEVEL = Object.hasOwn(BAILEYS_LOG_LEVELS, process.env.BAILEYS_LOG_LEVEL || '')
  ? process.env.BAILEYS_LOG_LEVEL
  : 'debug';
let baileysDebugBytes = null;

function writeBaileysDebug(obj) {
  try {
    if (baileysDebugBytes === null) {
      try {
        baileysDebugBytes = statSync(BAILEYS_DEBUG_FILE).size;
      } catch {
        baileysDebugBytes = 0;
      }
    }
    const { level, time, msg, pid, hostname, ...rest } = obj;
    const levelName = Object.keys(BAILEYS_LOG_LEVELS).find((k) => BAILEYS_LOG_LEVELS[k] === level) || level;
    const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
    let line = `[${new Date(time || Date.now()).toISOString()}] [${String(levelName).toUpperCase()}] ${msg || ''}${extra}`;
    if (line.length > BAILEYS_DEBUG_MAX_LINE) line = `${line.slice(0, BAILEYS_DEBUG_MAX_LINE)}…`;
    line += '\n';
    if (baileysDebugBytes + line.length > BAILEYS_DEBUG_MAX_BYTES) {
      try {
        renameSync(BAILEYS_DEBUG_FILE, BAILEYS_DEBUG_OLD_FILE);
      } catch {}
      baileysDebugBytes = 0;
    }
    // Síncrono para que las líneas queden en orden y no se pierdan si el proceso se cierra
    appendFileSync(BAILEYS_DEBUG_FILE, line);
    baileysDebugBytes += Buffer.byteLength(line);
  } catch {}
}

const baileysLogStream = {
  write(chunk) {
    try {
      const obj = JSON.parse(chunk);
      writeBaileysDebug(obj);
      // A bot.log solo van los errores, como siempre
      if (!(obj.level >= BAILEYS_LOG_LEVELS.error)) return;
      const msg = obj.msg || obj.err?.message || 'Baileys error';
      const detail = obj.err?.message || obj.error?.message || (typeof obj.error === 'string' ? obj.error : '');
      const sender = obj.sender || obj.key?.remoteJid || '';
      const extra = [detail, sender].filter(Boolean).join(' | ');
      const full = extra ? `${msg} (${extra})` : msg;
      const key = `baileys:${String(msg).slice(0, 40)}:${String(detail).slice(0, 40)}`;
      logThrottled('ERR', key, `[BAILEYS] ${full}`);
    } catch {
      const text = String(chunk).trim();
      if (text) logThrottled('ERR', `baileys:${text.slice(0, 60)}`, `[BAILEYS] ${text}`);
    }
  },
};

const logger = pino({ level: BAILEYS_LOG_LEVEL }, baileysLogStream);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomBetween = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// Rechaza si la promesa no termina a tiempo (la operación de fondo se abandona y la cola sigue)
function withTimeout(promise, ms, label = 'operación') {
  if (!ms || ms <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`TIMEOUT: ${label} superó ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Etiqueta corta por mensaje para emparejar [COLA] con [OK]/[ERR] en el log
function jobTag(msg) {
  return String(msg?.key?.id || '').slice(-6) || '------';
}

// Tiempo desde que el usuario envió el mensaje y desde que empezó el proceso
function formatJobTiming(msg, startedAt) {
  const processSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const sentTs = Number(msg?.messageTimestamp?.toNumber?.() ?? msg?.messageTimestamp);
  const totalSec = Number.isFinite(sentTs) && sentTs > 0 ? Math.max(0, Date.now() / 1000 - sentTs).toFixed(1) : '?';
  return `⏱ proceso ${processSec}s · total ${totalSec}s`;
}

// Detalle de las pasadas de compresión (solo si hubo más de una), para ver dónde se fue el tiempo
function logPassDetails(msg, commandName, webpResult) {
  const details = webpResult?.passDetails;
  if (!Array.isArray(details) || details.length < 2) return;
  logLine('INFO', `[PASADAS] [${jobTag(msg)}] ${commandName}: ${details.map((d, i) => `${i + 1}) ${d}`).join(' | ')}`);
}

// Cronómetro por pasos: muestra en el log dónde se fue el tiempo (descarga, conversión, espera, envío)
function createStepTimer() {
  const steps = [];
  let last = Date.now();
  return {
    mark(name) {
      const now = Date.now();
      steps.push(`${name} ${((now - last) / 1000).toFixed(1)}s`);
      last = now;
    },
    toString() {
      return steps.length > 0 ? `pasos: ${steps.join(' · ')}` : '';
    },
  };
}

const botSentIds = new Set();
function trackSentMessageId(id) {
  if (!id) return;
  botSentIds.add(id);
  if (botSentIds.size > 300) {
    const oldest = botSentIds.values().next().value;
    botSentIds.delete(oldest);
  }
}

class SequentialQueue {
  constructor(cooldownMs = CONFIG.queueCooldownMs, { label = 'cola', getTaskTimeoutMs = null } = {}) {
    this.items = [];
    this.running = false;
    this.cooldownMs = cooldownMs;
    this.label = label;
    this.getTaskTimeoutMs = getTaskTimeoutMs;
  }

  get size() {
    return this.items.length;
  }

  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.items.push(async () => {
        try {
          // Límite por tarea: una tarea colgada no bloquea la cola para todos
          const result = await withTimeout(task(), this.getTaskTimeoutMs?.() || 0, this.label);
          resolve(result);
        } catch (err) {
          reject(err);
        }
      });
      if (!this.running) {
        this.processNext();
      }
    });
  }

  async processNext() {
    if (this.items.length === 0) {
      this.running = false;
      return;
    }

    this.running = true;
    const task = this.items.shift();

    try {
      await task();
    } catch (err) {
      console.error('[QUEUE ERROR]', err?.message || err);
    }

    if (this.items.length > 0 && this.cooldownMs > 0) {
      await sleep(randomBetween(this.cooldownMs, this.cooldownMs + 1000));
    }

    this.processNext();
  }
}

class ConcurrentQueue {
  constructor(concurrency = CONFIG.maxConcurrentJobs) {
    this.items = [];
    this._concurrency = Math.max(1, Math.min(8, Math.round(concurrency)));
    this.activeCount = 0;
  }

  get concurrency() {
    return this._concurrency;
  }

  set concurrency(value) {
    const next = Math.max(1, Math.min(8, Math.round(value)));
    this._concurrency = next;
    // Si subimos el límite en vivo, dispara el procesamiento de tareas pendientes inmediatamente
    this._drain();
  }

  get pendingCount() {
    return this.items.length;
  }

  get size() {
    return this.items.length;
  }

  _drain() {
    while (this.activeCount < this._concurrency && this.items.length > 0) {
      const task = this.items.shift();
      this.activeCount += 1;
      (async () => {
        try {
          await task();
        } catch (err) {
          console.error('[CONCURRENT QUEUE ERROR]', err?.message || err);
        } finally {
          this.activeCount -= 1;
          this._drain();
        }
      })();
    }
  }

  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.items.push(async () => {
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        }
      });
      this._drain();
    });
  }
}

const processingQueue = new ConcurrentQueue(CONFIG.maxConcurrentJobs);
// /dl va en su propia cola (de a uno): una descarga larga ya no ocupa los turnos de los stickers
const downloadQueue = new ConcurrentQueue(1);
const sendQueue = new SequentialQueue(CONFIG.queueCooldownMs, {
  label: 'envío',
  getTaskTimeoutMs: () => CONFIG.mediaUploadTimeoutMs + 30_000,
});
const ackQueue = new SequentialQueue(0, {
  label: 'confirmación',
  // Cubre la espera "humana" + metadatos del grupo + el envío
  getTaskTimeoutMs: () => CONFIG.networkOpTimeoutMs * 2
    + Math.max(CONFIG.ackMaxDelayMs, CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs),
});

// Contador de trabajos de procesamiento activos por chat (jid),
// para enviar 'paused' solo cuando no quede ningún trabajo activo para ese chat.
const activeJobsByChat = new Map();

function verifyAudioStickerProtoSupport() {
  try {
    const testObj = {
      audioStickerMessage: {
        message: {
          stickerMessage: {
            mimetype: 'image/webp',
            audioMessage: {
              mimetype: 'audio/ogg; codecs=opus',
              seconds: 5,
            },
          },
        },
      },
    };
    const encoded = proto.Message.encode(proto.Message.fromObject(testObj)).finish();
    const decoded = proto.Message.decode(encoded);
    const ok = Boolean(decoded.audioStickerMessage?.message?.stickerMessage?.audioMessage);
    if (ok) {
      console.log('[OK] WAProto soporta audioStickerMessage (134) y stickerMessage.audioMessage (26).');
    } else {
      console.warn('[AVISO] WAProto no conservó los campos de audioStickerMessage.');
    }
  } catch (err) {
    console.warn('[AVISO] No se pudo verificar WAProto:', err.message);
  }
}

class BoundedTTLCache {
  constructor(maxEntries = 100, ttlMs = 60_000) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.store = new Map();
  }

  _pruneExpired(now = Date.now()) {
    for (const [k, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) {
        this.store.delete(k);
      }
    }
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  set(key, value) {
    const now = Date.now();
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this._pruneExpired(now);
      while (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: now + this.ttlMs });
    return this;
  }

  del(key) {
    return this.store.delete(key);
  }

  delete(key) {
    return this.store.delete(key);
  }

  flushAll() {
    this.store.clear();
  }
}

const msgRetryCounterCache = new BoundedTTLCache(100, 60_000);
const groupMetaCache = new BoundedTTLCache(15, 5 * 60_000);

function isGroupJid(jid) {
  return Boolean(jid && jid.endsWith('@g.us'));
}

function normalizeGroupJid(jid) {
  return String(jid || '').trim().toLowerCase();
}

function normalizeUserJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const trimmed = jid.trim().toLowerCase();
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) return trimmed;
  const userPart = trimmed.slice(0, atIdx).split(':')[0];
  const domainPart = trimmed.slice(atIdx);
  return `${userPart}${domainPart}`;
}

function extractPhoneFromJid(jid) {
  const normalized = normalizeUserJid(jid);
  if (!normalized.endsWith('@s.whatsapp.net')) return '';
  return normalized.slice(0, normalized.indexOf('@')).replace(/\D/g, '');
}

// ---------- Permisos por grupo (|permiso-on / |permiso-off) ----------
const ALLOWED_GROUPS_PATH = path.resolve('./allowed_groups.json');
const dynamicAllowedGroups = new Set();
let allowedGroupsWriteChain = Promise.resolve();

// Solo con prefijo "|" literal (independiente de commandPrefixes)
const PERMISSION_COMMANDS = {
  '|permiso-on': 'on',
  '|permiso-off': 'off',
  '|permissions-off': 'off',
};

async function loadAllowedGroups() {
  try {
    const raw = await fs.readFile(ALLOWED_GROUPS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    dynamicAllowedGroups.clear();
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && isGroupJid(item.trim().toLowerCase())) {
          dynamicAllowedGroups.add(normalizeGroupJid(item));
        }
      }
    }
    logLine('INFO', `[PERMISOS] ${dynamicAllowedGroups.size} grupo(s) habilitado(s) cargados de allowed_groups.json.`);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logLine('WARN', `[PERMISOS WARN] No se pudo leer allowed_groups.json (${err?.message || err}). Se empieza sin grupos dinámicos.`);
    }
  }
}

function saveAllowedGroups() {
  // Escritura atómica (archivo temporal + rename) y serializada para no corromper el JSON
  allowedGroupsWriteChain = allowedGroupsWriteChain
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${ALLOWED_GROUPS_PATH}.tmp`;
      const data = JSON.stringify([...dynamicAllowedGroups].sort(), null, 2);
      await fs.writeFile(tmpPath, `${data}\n`, 'utf8');
      await fs.rename(tmpPath, ALLOWED_GROUPS_PATH);
    });
  return allowedGroupsWriteChain;
}

function isGroupEnabled(jid) {
  const norm = normalizeGroupJid(jid);
  if (dynamicAllowedGroups.has(norm)) return true;
  return CONFIG.allowedGroupJids.some((g) => normalizeGroupJid(g) === norm);
}

// ---------- Bordes negros por chat (/borderoff = quitarlos automáticamente, /borderon = dejarlos) ----------
// Solo la cuenta del bot o el dueño pueden cambiarlo, y aplica únicamente en el chat donde se escribe.
const BLACK_BARS_CHATS_PATH = path.resolve('./black_bars_chats.json');
const blackBarsOffChats = new Set();
let blackBarsWriteChain = Promise.resolve();

const BLACK_BARS_TOGGLE_COMMANDS = {
  '/borderoff': 'off',
  '/borderon': 'on',
};

// Sufijo por comando (cualquiera puede usarlo): /s1-border, /largo-border, /fijo3-border, /loop2-border 10...
// -border2 = modo agresivo: corta la franja entera aunque tenga marca de agua o texto encima.
const BLACK_BARS_SUFFIX_RE = /-borders?(2)?$/;
// Sufijo -tk0: deja la pantalla final de TikTok en ese sticker (se combina con -border: /s1-border-tk0)
const KEEP_TIKTOK_OUTRO_SUFFIX_RE = /-tk0$/;

async function loadBlackBarsChats() {
  try {
    const parsed = JSON.parse(await fs.readFile(BLACK_BARS_CHATS_PATH, 'utf8'));
    blackBarsOffChats.clear();
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim()) blackBarsOffChats.add(item.trim().toLowerCase());
      }
    }
    logLine('INFO', `[BORDES] Quitado automático de bordes negros activo en ${blackBarsOffChats.size} chat(s).`);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logLine('WARN', `[BORDES WARN] No se pudo leer black_bars_chats.json (${err?.message || err}). Se empieza sin chats.`);
    }
  }
}

function saveBlackBarsChats() {
  // Misma escritura atómica y serializada que allowed_groups.json
  blackBarsWriteChain = blackBarsWriteChain
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${BLACK_BARS_CHATS_PATH}.tmp`;
      await fs.writeFile(tmpPath, `${JSON.stringify([...blackBarsOffChats].sort(), null, 2)}\n`, 'utf8');
      await fs.rename(tmpPath, BLACK_BARS_CHATS_PATH);
    });
  return blackBarsWriteChain;
}

function chatKeyForBlackBars(jid) {
  return isGroupJid(jid) ? normalizeGroupJid(jid) : String(jid || '').trim().toLowerCase();
}

function isBlackBarsAutoTrimChat(jid) {
  return blackBarsOffChats.has(chatKeyForBlackBars(jid));
}

// ---------- Modos automáticos por chat y por usuario (auto-descarga / auto-sticker) ----------
const AUTO_CHAT_MODES_PATH = path.resolve('./auto_chat_modes.json');
const autoDlGlobalChats = new Set();
const autoDlUserChats = new Set();
const autoStickerGlobalChats = new Set();
const autoStickerUserChats = new Set();
let autoChatModesWriteChain = Promise.resolve();

async function loadAutoChatModes() {
  try {
    const parsed = JSON.parse(await fs.readFile(AUTO_CHAT_MODES_PATH, 'utf8'));
    autoDlGlobalChats.clear();
    autoDlUserChats.clear();
    autoStickerGlobalChats.clear();
    autoStickerUserChats.clear();
    const fill = (set, arr) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (typeof item === 'string' && item.trim()) set.add(item.trim().toLowerCase());
      }
    };
    fill(autoDlGlobalChats, parsed?.dlChat);
    fill(autoDlUserChats, parsed?.dlUser);
    fill(autoStickerGlobalChats, parsed?.stickerChat);
    fill(autoStickerUserChats, parsed?.stickerUser);
    logLine(
      'INFO',
      `[AUTO-MODO] Cargado: dl(${autoDlGlobalChats.size} chat, ${autoDlUserChats.size} usuario) · sticker(${autoStickerGlobalChats.size} chat, ${autoStickerUserChats.size} usuario).`
    );
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logLine('WARN', `[AUTO-MODO WARN] No se pudo leer auto_chat_modes.json (${err?.message || err}).`);
    }
  }
}

function saveAutoChatModes() {
  autoChatModesWriteChain = autoChatModesWriteChain
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${AUTO_CHAT_MODES_PATH}.tmp`;
      const payload = {
        dlChat: [...autoDlGlobalChats].sort(),
        dlUser: [...autoDlUserChats].sort(),
        stickerChat: [...autoStickerGlobalChats].sort(),
        stickerUser: [...autoStickerUserChats].sort(),
      };
      await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      await fs.rename(tmpPath, AUTO_CHAT_MODES_PATH);
    });
  return autoChatModesWriteChain;
}

function senderKeyForAutoMode(msg, jid) {
  if (!isGroupJid(jid)) return chatKeyForBlackBars(jid);
  const rawSender = msg.key?.participant || (msg.key?.fromMe ? activeSock?.user?.id : '') || jid;
  return (normalizeUserJid(rawSender) || String(rawSender || '')).trim().toLowerCase();
}

function isAutoModeEnabledForMessage(kind, jid, msg) {
  const chatKey = chatKeyForBlackBars(jid);
  const userScopeKey = `${chatKey}::${senderKeyForAutoMode(msg, jid)}`;
  if (kind === 'dl') {
    return autoDlGlobalChats.has(chatKey) || autoDlUserChats.has(userScopeKey);
  }
  if (kind === 'sticker') {
    return autoStickerGlobalChats.has(chatKey) || autoStickerUserChats.has(userScopeKey);
  }
  return false;
}

// ---------- Caché persistente de audio-stickers (recupera el audio cuando WhatsApp lo omite al citar) ----------
const AUDIO_STICKERS_CACHE_PATH = path.resolve('./audio_stickers_cache.json');
const MAX_AUDIO_STICKER_CACHE = 2000;
const audioStickerEntries = [];
const audioStickerByMsgId = new Map();
const audioStickerBySoundSha = new Map();
const audioStickerByStickerSha = new Map();
let audioCacheWriteChain = Promise.resolve();

function toBase64Bytes(val) {
  if (!val) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed || null;
  }
  if (Buffer.isBuffer(val)) return val.length > 0 ? val.toString('base64') : null;
  if (ArrayBuffer.isView(val)) {
    const buf = Buffer.from(val.buffer, val.byteOffset, val.byteLength);
    return buf.length > 0 ? buf.toString('base64') : null;
  }
  if (val?.type === 'Buffer' && Array.isArray(val.data)) {
    const buf = Buffer.from(val.data);
    return buf.length > 0 ? buf.toString('base64') : null;
  }
  return null;
}

function parseExifJsonFromBuffer(exifBuf) {
  if (!exifBuf || !Buffer.isBuffer(exifBuf) || exifBuf.length === 0) return null;
  const start = exifBuf.indexOf(0x7b);
  const end = exifBuf.lastIndexOf(0x7d);
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(exifBuf.subarray(start, end + 1).toString('utf8'));
  } catch {
    return null;
  }
}

function extractExifSoundSha256FromImage(webpImg) {
  const json = parseExifJsonFromBuffer(webpImg?.exif);
  const sha = typeof json?.['sound-sha256'] === 'string' ? json['sound-sha256'].trim() : '';
  return sha || null;
}

function serializeAudioMessage(audioMsg) {
  if (!audioMsg || typeof audioMsg !== 'object') return null;
  const mediaKeyB64 = toBase64Bytes(audioMsg.mediaKey);
  const url = typeof audioMsg.url === 'string' && audioMsg.url.trim() ? audioMsg.url.trim() : null;
  const directPath = typeof audioMsg.directPath === 'string' && audioMsg.directPath.trim() ? audioMsg.directPath.trim() : null;
  if (!mediaKeyB64 || (!url && !directPath)) return null;
  const fileLength = Number(audioMsg.fileLength || 0);
  const seconds = Number(audioMsg.seconds || 0);
  const mediaKeyTimestamp = Number(audioMsg.mediaKeyTimestamp || 0);
  const fileSha256B64 = toBase64Bytes(audioMsg.fileSha256);
  const fileEncSha256B64 = toBase64Bytes(audioMsg.fileEncSha256);
  return {
    ...(url ? { url } : {}),
    ...(directPath ? { directPath } : {}),
    mimetype: typeof audioMsg.mimetype === 'string' && audioMsg.mimetype.trim()
      ? audioMsg.mimetype.trim()
      : 'audio/ogg; codecs=opus',
    ...(Number.isFinite(fileLength) && fileLength > 0 ? { fileLength } : {}),
    ...(Number.isFinite(seconds) && seconds > 0 ? { seconds } : {}),
    ...(Number.isFinite(mediaKeyTimestamp) && mediaKeyTimestamp > 0 ? { mediaKeyTimestamp } : {}),
    mediaKeyB64,
    ...(fileSha256B64 ? { fileSha256B64 } : {}),
    ...(fileEncSha256B64 ? { fileEncSha256B64 } : {}),
  };
}

function deserializeAudioMessage(stored) {
  if (!stored || typeof stored !== 'object' || !stored.mediaKeyB64) return null;
  if (!stored.url && !stored.directPath) return null;
  return {
    ...(stored.url ? { url: stored.url } : {}),
    ...(stored.directPath ? { directPath: stored.directPath } : {}),
    mimetype: stored.mimetype || 'audio/ogg; codecs=opus',
    ...(stored.fileLength ? { fileLength: stored.fileLength } : {}),
    ...(stored.seconds ? { seconds: stored.seconds } : {}),
    ...(stored.mediaKeyTimestamp ? { mediaKeyTimestamp: stored.mediaKeyTimestamp } : {}),
    mediaKey: Buffer.from(stored.mediaKeyB64, 'base64'),
    ...(stored.fileSha256B64 ? { fileSha256: Buffer.from(stored.fileSha256B64, 'base64') } : {}),
    ...(stored.fileEncSha256B64 ? { fileEncSha256: Buffer.from(stored.fileEncSha256B64, 'base64') } : {}),
  };
}

function rebuildAudioStickerIndexes() {
  audioStickerByMsgId.clear();
  audioStickerBySoundSha.clear();
  audioStickerByStickerSha.clear();
  for (const entry of audioStickerEntries) {
    if (entry.msgId) audioStickerByMsgId.set(entry.msgId, entry);
    if (entry.soundSha256) audioStickerBySoundSha.set(entry.soundSha256, entry);
    if (entry.stickerSha256) audioStickerByStickerSha.set(entry.stickerSha256, entry);
  }
}

async function loadAudioStickersCache() {
  try {
    const parsed = JSON.parse(await fs.readFile(AUDIO_STICKERS_CACHE_PATH, 'utf8'));
    audioStickerEntries.length = 0;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        if (!deserializeAudioMessage(item.audioMessage)) continue;
        audioStickerEntries.push({
          msgId: typeof item.msgId === 'string' && item.msgId ? item.msgId : null,
          msgKey: item.msgKey && typeof item.msgKey === 'object' ? item.msgKey : null,
          soundSha256: typeof item.soundSha256 === 'string' && item.soundSha256 ? item.soundSha256 : null,
          stickerSha256: typeof item.stickerSha256 === 'string' && item.stickerSha256 ? item.stickerSha256 : null,
          audioMessage: item.audioMessage,
        });
      }
      if (audioStickerEntries.length > MAX_AUDIO_STICKER_CACHE) {
        audioStickerEntries.splice(0, audioStickerEntries.length - MAX_AUDIO_STICKER_CACHE);
      }
    }
    rebuildAudioStickerIndexes();
    logLine('INFO', `[AUDIO CACHE] ${audioStickerEntries.length} sticker(s) con sonido cargados.`);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logLine('WARN', `[AUDIO CACHE WARN] No se pudo leer audio_stickers_cache.json (${err?.message || err}).`);
    }
  }
}

function saveAudioStickersCache() {
  audioCacheWriteChain = audioCacheWriteChain
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${AUDIO_STICKERS_CACHE_PATH}.tmp`;
      await fs.writeFile(tmpPath, `${JSON.stringify(audioStickerEntries)}\n`, 'utf8');
      await fs.rename(tmpPath, AUDIO_STICKERS_CACHE_PATH);
    });
  return audioCacheWriteChain;
}

function rememberAudioSticker({ msgId = null, msgKey = null, soundSha256 = null, stickerSha256 = null, audioMessage }) {
  const serialized = serializeAudioMessage(audioMessage);
  if (!serialized) return;

  const cleanMsgId = typeof msgId === 'string' && msgId ? msgId : null;
  const cleanSoundSha = toBase64Bytes(soundSha256) || serialized.fileSha256B64 || null;
  const cleanStickerSha = toBase64Bytes(stickerSha256) || null;
  if (!cleanMsgId && !cleanSoundSha && !cleanStickerSha) return;

  for (let i = audioStickerEntries.length - 1; i >= 0; i -= 1) {
    const e = audioStickerEntries[i];
    if ((cleanMsgId && e.msgId === cleanMsgId) || (!cleanMsgId && cleanSoundSha && e.soundSha256 === cleanSoundSha)) {
      audioStickerEntries.splice(i, 1);
    }
  }

  audioStickerEntries.push({
    msgId: cleanMsgId,
    msgKey: msgKey && typeof msgKey === 'object' ? msgKey : null,
    soundSha256: cleanSoundSha,
    stickerSha256: cleanStickerSha,
    audioMessage: serialized,
  });

  if (audioStickerEntries.length > MAX_AUDIO_STICKER_CACHE) {
    audioStickerEntries.splice(0, audioStickerEntries.length - MAX_AUDIO_STICKER_CACHE);
  }
  rebuildAudioStickerIndexes();
  saveAudioStickersCache().catch((err) => {
    logLine('WARN', `[AUDIO CACHE WARN] No se pudo guardar audio_stickers_cache.json: ${err?.message || err}`);
  });
}

function lookupCachedAudioSticker({ msgId = null, soundSha256 = null, stickerSha256 = null } = {}) {
  const entry =
    (msgId ? audioStickerByMsgId.get(msgId) : null)
    || (soundSha256 ? audioStickerBySoundSha.get(soundSha256) : null)
    || (stickerSha256 ? audioStickerByStickerSha.get(stickerSha256) : null)
    || null;
  if (!entry) return null;
  const audioMessage = deserializeAudioMessage(entry.audioMessage);
  if (!audioMessage) return null;
  return { audioMessage, msgKey: entry.msgKey || null };
}

function resolveStickerAudio({ qKey = null, quotedMsg = null, quotedSticker = null, rawSticker = null, webpImg = null } = {}) {
  const exifSoundSha = webpImg ? extractExifSoundSha256FromImage(webpImg) : null;
  const directAudio = getStickerAudioFromMessage(quotedMsg) || quotedSticker?.audioMessage || null;
  if (directAudio) {
    return { audioMessage: directAudio, audioKey: qKey, exifSoundSha };
  }

  const msgId = qKey?.id || null;
  if (msgId) {
    const memCached = mediaMessageCache.get(msgId);
    const memAudio = memCached ? getStickerAudioFromMessage(memCached.content) : null;
    if (memAudio) {
      return { audioMessage: memAudio, audioKey: memCached.msg?.key || qKey, exifSoundSha };
    }
  }

  const stickerSha = (rawSticker ? crypto.createHash('sha256').update(rawSticker).digest('base64') : null)
    || toBase64Bytes(quotedSticker?.fileSha256);
  const diskCached = lookupCachedAudioSticker({ msgId, soundSha256: exifSoundSha, stickerSha256: stickerSha });
  if (diskCached) {
    return {
      audioMessage: diskCached.audioMessage,
      audioKey: diskCached.msgKey || qKey,
      exifSoundSha,
    };
  }

  return { audioMessage: null, audioKey: qKey, exifSoundSha };
}

// Comandos que crean stickers (no /tktk, /dl, /r ni /borde)
function isStickerCreationCommand(cmd) {
  return Boolean(
    COMMANDS[cmd]
    || LONG_STICKER_COMMANDS[cmd]
    || STATIC_STICKER_COMMANDS[cmd]
    || NOBG_COMMANDS.has(cmd)
    || /^\/loop[1-7]?$/.test(cmd)
  );
}

// Dueño o la propia cuenta del bot, tanto en privado como en grupos
async function isOwnerOrSelfSender(sock, msg) {
  if (msg.key?.fromMe) return true;
  const candidates = isGroupJid(msg.key?.remoteJid)
    ? [msg.key?.participant, msg.key?.participantPn, msg.key?.participantAlt]
    : [msg.key?.remoteJid, msg.key?.remoteJidAlt];
  for (const sender of candidates.filter(Boolean)) {
    if (await isPrivateOwnerOrSelf(sock, sender)) return true;
  }
  return false;
}

function getPermissionCommand(msg) {
  const content = unwrapMessageContent(msg?.message);
  const text = extractCommandText(content);
  if (!text) return null;
  const first = text.split(/\s+/)[0].toLowerCase();
  return PERMISSION_COMMANDS[first] || null;
}

function shouldIgnoreJid(jid) {
  if (!jid) return true;
  if (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) {
    return true;
  }
  if (isGroupJid(jid)) {
    // respondInGroupsOnlySelf = false apaga los grupos por completo.
    // Si está en true, se reciben todos los grupos para poder leer |permiso-on;
    // el filtro real se hace en isAllowedIncomingMessage.
    if (!CONFIG.respondInGroupsOnlySelf) return true;
  }
  return false;
}

function isPrivateChat(jid) {
  if (!jid) return false;
  if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) {
    return false;
  }
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
}

async function isPrivateOwnerOrSelf(sock, remoteJid) {
  const normRemote = normalizeUserJid(remoteJid);
  if (!normRemote) return false;

  const allowedPhones = new Set(
    [CONFIG.ownerNumber, CONFIG.botNumber, extractPhoneFromJid(sock?.user?.id)]
      .map((n) => String(n || '').replace(/\D/g, ''))
      .filter(Boolean)
  );

  const allowedLids = new Set(
    [...CONFIG.ownerLids, ...CONFIG.selfLids, sock?.user?.lid]
      .map(normalizeUserJid)
      .filter(Boolean)
  );

  if (normRemote.endsWith('@s.whatsapp.net')) {
    return allowedPhones.has(extractPhoneFromJid(normRemote));
  }

  if (normRemote.endsWith('@lid')) {
    if (allowedLids.has(normRemote)) return true;
    try {
      const resolvedPn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(remoteJid);
      if (resolvedPn) {
        const digits = String(resolvedPn).split('@')[0].split(':')[0].replace(/\D/g, '');
        if (digits && allowedPhones.has(digits)) return true;
      }
    } catch {}
  }

  return false;
}

async function isAllowedIncomingMessage(sock, msg) {
  const jid = msg?.key?.remoteJid;
  if (!jid) return { allowed: false, isGroup: false, jid: '' };

  if (isGroupJid(jid)) {
    if (!CONFIG.respondInGroupsOnlySelf) return { allowed: false, isGroup: true, jid };

    const permissionCommand = getPermissionCommand(msg);
    if (permissionCommand) {
      // Solo la propia cuenta del bot puede cambiar permisos; los demás se ignoran en silencio
      return msg.key?.fromMe === true
        ? { allowed: true, isGroup: true, jid, permissionCommand }
        : { allowed: false, isGroup: true, jid };
    }

    // La propia cuenta del bot siempre puede usarlo en cualquier grupo.
    if (msg.key?.fromMe === true) return { allowed: true, isGroup: true, jid };

    // Los demás miembros solo en grupos habilitados (|permiso-on o allowedGroupJids).
    return { allowed: isGroupEnabled(jid), isGroup: true, jid };
  }

  if (isPrivateChat(jid)) {
    if (!CONFIG.privateOnlyOwnerAndSelf) {
      return { allowed: true, isGroup: false, jid };
    }
    const ok = await isPrivateOwnerOrSelf(sock, jid);
    return { allowed: ok, isGroup: false, jid };
  }

  return { allowed: false, isGroup: false, jid };
}

async function warmGroupMetadata(sock, jid) {
  if (!sock || !isGroupJid(jid)) return null;
  const key = normalizeGroupJid(jid);
  const cached = groupMetaCache.get(key);
  if (cached) return cached;
  try {
    const meta = await withTimeout(sock.groupMetadata(jid), CONFIG.networkOpTimeoutMs, 'metadatos del grupo');
    if (meta) {
      groupMetaCache.set(key, meta);
      return meta;
    }
  } catch {}
  return null;
}

async function markMessageReadIfPrivate(sock, msg) {
  if (!sock || !msg?.key) return;
  if (msg.key.fromMe || isGroupJid(msg.key.remoteJid)) return;
  await sock.readMessages([msg.key]).catch(() => {});
}

async function pruneIgnoredGroupSenderKeys() {
  if (!CONFIG.cleanIgnoredGroupKeys) return;
  // Con grupos activos cualquier grupo puede habilitarse luego con |permiso-on,
  // así que no se borran sus sender-key (evita errores de descifrado). Solo se limpia
  // cuando los grupos están apagados por completo (respondInGroupsOnlySelf: false).
  if (CONFIG.respondInGroupsOnlySelf) return;

  let entries;
  try {
    entries = await fs.readdir(CONFIG.authDir);
  } catch {
    return;
  }

  let removed = 0;
  for (const name of entries) {
    const match = name.match(/^sender-key-(.+@g\.us)--/);
    if (!match) continue;
    try {
      await fs.unlink(path.join(CONFIG.authDir, name));
      removed += 1;
    } catch {}
  }

  if (removed > 0) {
    logLine('INFO', `[AUTH] Limpiados ${removed} archivos sender-key de grupos ignorados.`);
  }
}

function unwrapMessageContent(message) {
  if (!message) return null;
  if (message.deviceSentMessage?.message) return unwrapMessageContent(message.deviceSentMessage.message);
  if (message.ephemeralMessage?.message) return unwrapMessageContent(message.ephemeralMessage.message);
  if (message.viewOnceMessage?.message) return unwrapMessageContent(message.viewOnceMessage.message);
  if (message.viewOnceMessageV2?.message) return unwrapMessageContent(message.viewOnceMessageV2.message);
  if (message.viewOnceMessageV2Extension?.message) {
    return unwrapMessageContent(message.viewOnceMessageV2Extension.message);
  }
  if (message.editedMessage?.message) return unwrapMessageContent(message.editedMessage.message);
  if (message.protocolMessage?.editedMessage) {
    return unwrapMessageContent(message.protocolMessage.editedMessage);
  }
  if (message.documentWithCaptionMessage?.message) {
    return unwrapMessageContent(message.documentWithCaptionMessage.message);
  }
  return message;
}

function extractCommandText(content) {
  if (!content) return '';
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ''
  ).trim();
}

function getQuotedContext(content) {
  const ctx =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo ||
    content?.documentMessage?.contextInfo ||
    null;

  if (!ctx?.quotedMessage) return null;
  return {
    stanzaId: ctx.stanzaId,
    participant: ctx.participant,
    quotedMessage: unwrapMessageContent(ctx.quotedMessage),
    rawQuotedMessage: ctx.quotedMessage,
  };
}

function buildQuotedKey(msg, quoted) {
  if (!quoted?.stanzaId) return null;
  return {
    ...msg.key,
    id: quoted.stanzaId,
    ...(quoted.participant ? { participant: quoted.participant } : {}),
  };
}

function parseTimestampToken(rawTok) {
  if (!rawTok) return null;
  const tok = rawTok.trim().toLowerCase();

  const mmss = tok.match(/^(\d{1,2}):(\d{2})(?:\.(\d+))?$/);
  if (mmss) {
    const mins = Number.parseInt(mmss[1], 10);
    const secs = Number.parseInt(mmss[2], 10);
    const frac = mmss[3] ? Number.parseFloat(`0.${mmss[3]}`) : 0;
    if (secs < 60) {
      return { kind: 'timestamp', seconds: mins * 60 + secs + frac };
    }
    return null;
  }

  const numMatch = tok.match(/^(\d+(?:\.\d+)?)(s)?$/);
  if (numMatch) {
    const seconds = Number.parseFloat(numMatch[1]);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return { kind: numMatch[2] ? 'seconds' : 'number', seconds };
    }
  }

  return null;
}

function formatClockTime(totalSeconds) {
  const rounded = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return mins > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : `${secs}s`;
}

function clampLoopDuration(seconds) {
  const rounded = Math.round(seconds * 10) / 10;
  return Math.max(CONFIG.minLoopSeconds, Math.min(CONFIG.maxLoopSeconds, rounded));
}

const HELP_COMMANDS = ['/help', '/ayuda', '/menu', '/menú', '/comandos'];
const DOT_MENU_ALIASES = new Set(HELP_COMMANDS.map((cmd) => `.${cmd.slice(1)}`));

function parseCommandPrefix(text, prefixes = CONFIG.commandPrefixes) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const firstTokenRaw = trimmed.split(/\s+/)[0];
  if (!firstTokenRaw) return null;

  // ".menu" (y .help/.ayuda/.comandos) abre el menú aunque "." no sea un prefijo de comandos
  const dotMenu = firstTokenRaw.toLowerCase();
  if (DOT_MENU_ALIASES.has(dotMenu)) {
    return { prefix: '.', rawCommand: dotMenu, normalizedCommand: '/menu' };
  }

  const list = Array.isArray(prefixes) && prefixes.length > 0
    ? prefixes
    : DEFAULT_CONFIG.commandPrefixes;

  const sortedPrefixes = [...list]
    .filter((p) => typeof p === 'string' && p.length > 0 && !/\s/.test(p))
    .sort((a, b) => b.length - a.length);

  for (const prefix of sortedPrefixes) {
    if (firstTokenRaw.startsWith(prefix) && firstTokenRaw.length > prefix.length) {
      const commandBody = firstTokenRaw.slice(prefix.length).toLowerCase();
      return {
        prefix,
        rawCommand: firstTokenRaw.toLowerCase(),
        normalizedCommand: `/${commandBody}`,
      };
    }
  }

  return null;
}

function parseLoopCommand(tokens) {
  const firstToken = tokens[0]?.toLowerCase() || '';
  const match = firstToken.match(/^\/loop([1-7])?$/);
  if (!match) return null;

  const posNum = match[1] ? Number.parseInt(match[1], 10) : 1;
  const pos = POSITIONS[posNum] || POSITIONS[1];

  let loopSeconds = null;
  let loopStart = null;

  for (const rawTok of tokens.slice(1)) {
    const parsed = parseTimestampToken(rawTok);
    if (!parsed) continue;
    if (parsed.kind === 'timestamp') {
      if (loopStart === null) loopStart = parsed.seconds;
    } else if (loopSeconds === null) {
      loopSeconds = clampLoopDuration(parsed.seconds);
    } else if (loopStart === null) {
      loopStart = parsed.seconds;
    }
  }

  const finalDuration = loopSeconds ?? CONFIG.defaultLoopSeconds;
  const finalStart = loopStart ?? 0;
  const timingLabel = finalStart > 0
    ? `${finalDuration}s desde ${formatClockTime(finalStart)}`
    : `${finalDuration}s`;

  return {
    commandName: firstToken,
    commandSpec: {
      ...pos,
      strategy: 'loop',
      loopSeconds: finalDuration,
      loopStart: finalStart,
      label: `loop ${timingLabel} ${pos.posLabel}`,
    },
  };
}

const SUPPORTED_VIDEO_DOMAINS = {
  tiktok: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'www.tiktok.com', 'm.tiktok.com'],
  x: ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com'],
  youtube: ['youtube.com', 'm.youtube.com', 'youtu.be'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'm.facebook.com', 'fb.watch'],
  reddit: ['reddit.com', 'old.reddit.com', 'v.redd.it'],
  pinterest: ['pinterest.com', 'pin.it'],
};

const PLATFORM_DISPLAY_NAMES = {
  tiktok: 'TikTok',
  x: 'X',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  reddit: 'Reddit',
  pinterest: 'Pinterest',
};

function hostMatches(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function platformForHostname(hostname) {
  for (const [platform, domains] of Object.entries(SUPPORTED_VIDEO_DOMAINS)) {
    if (domains.some((d) => hostMatches(hostname, d))) {
      return platform;
    }
  }
  return null;
}

function cleanTrailingPunctuation(candidate) {
  return candidate.replace(/[.,;:!?)\]}">]+$/, '');
}

function extractSupportedVideoUrl(text) {
  if (!text) return null;
  const candidates = text.match(/https?:\/\/[^\s<>"'()]+/gi);
  if (!candidates) return null;
  for (const raw of candidates) {
    const candidate = cleanTrailingPunctuation(raw);
    try {
      const parsed = new URL(candidate);
      if (!/^https?:$/.test(parsed.protocol)) continue;
      const platform = platformForHostname(parsed.hostname);
      if (!platform) continue;
      return {
        url: parsed.toString(),
        platform: PLATFORM_DISPLAY_NAMES[platform] || platform,
      };
    } catch {
      continue;
    }
  }
  return null;
}

function extractTikTokUrl(text) {
  if (!text) return null;
  const match = text.match(/https?:\/\/(?:[\w-]+\.)*tiktok\.com\/[^\s<>"]+/i);
  if (!match) return null;
  const candidate = match[0].replace(/[),.;!?]+$/, '');
  try {
    const parsed = new URL(candidate);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    if (!/(^|\.)tiktok\.com$/i.test(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseTikTokCommand(msg, content, text, tokens) {
  const firstToken = tokens[0]?.toLowerCase() || '';
  const match = firstToken.match(/^\/tktk([1-7])?$/);
  if (!match) return null;

  let posNum = match[1] ? Number.parseInt(match[1], 10) : 1;
  let posExplicit = Boolean(match[1]);
  let strategy = 'fluid';
  let loopSeconds = null;
  let loopStart = 0;

  for (const rawTok of tokens.slice(1)) {
    const tok = rawTok.toLowerCase();
    if (/^https?:\/\//.test(tok)) continue;

    if (tok === 'fijo' || tok === 'estatico' || tok === 'estático') {
      strategy = 'static';
      continue;
    }
    if (tok === 'nitido' || tok === 'nítido' || tok === 'n') {
      strategy = 'sharp';
      continue;
    }
    if (tok === 'medio') {
      strategy = 'medium';
      continue;
    }
    if (tok === 'largo' || tok === 'fluido') {
      strategy = 'fluid';
      continue;
    }
    if (tok === 'loop') {
      strategy = 'loop';
      continue;
    }

    const parsedTime = parseTimestampToken(tok);
    if (parsedTime) {
      if (parsedTime.kind === 'timestamp') {
        loopStart = parsedTime.seconds;
      } else if (parsedTime.kind === 'seconds') {
        loopSeconds = clampLoopDuration(parsedTime.seconds);
      } else if (/^[1-7]$/.test(tok) && (!posExplicit || strategy !== 'loop')) {
        posNum = Number.parseInt(tok, 10);
        posExplicit = true;
      } else if (strategy === 'loop' && loopSeconds === null) {
        loopSeconds = clampLoopDuration(parsedTime.seconds);
      } else if (strategy === 'loop') {
        loopStart = parsedTime.seconds;
      }
    }
  }

  let url = extractTikTokUrl(text);
  if (!url) {
    const quoted = getQuotedContext(content);
    const quotedText = extractCommandText(quoted?.quotedMessage);
    url = extractTikTokUrl(quotedText);
  }

  const pos = POSITIONS[posNum] || POSITIONS[1];
  const finalLoopSeconds = loopSeconds ?? CONFIG.defaultLoopSeconds;
  const strategyLabel = strategy === 'static'
    ? 'estático'
    : strategy === 'sharp'
      ? 'nítido'
      : strategy === 'medium'
        ? 'medio'
        : strategy === 'loop'
          ? (loopStart > 0 ? `loop ${finalLoopSeconds}s desde ${formatClockTime(loopStart)}` : `loop ${finalLoopSeconds}s`)
          : 'fluido';

  return {
    commandName: firstToken,
    url,
    commandSpec: {
      ...pos,
      strategy,
      ...(strategy === 'loop' ? { loopSeconds: finalLoopSeconds, loopStart } : {}),
      label: `TikTok ${strategyLabel} ${pos.posLabel}`,
    },
  };
}

// lowPriority: FFmpeg corre con prioridad "por debajo de lo normal" para que los stickers
// (prioridad normal) usen la CPU primero; se usa en la recodificación de /dl.
async function runFfmpeg(args, { lowPriority = false } = {}) {
  const run = execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], {
    maxBuffer: 20 * 1024 * 1024,
    // Mata FFmpeg si se queda colgado con un archivo raro
    timeout: CONFIG.ffmpegTimeoutMs,
    killSignal: 'SIGKILL',
  });
  if (lowPriority && run.child?.pid) {
    try {
      os.setPriority(run.child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Si el sistema no deja cambiar la prioridad, se sigue con la normal
    }
  }
  await run;
}

function ffprobeAsync(args) {
  return execFileAsync('ffprobe', args, { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024 });
}

async function hasAudioStream(filePath) {
  try {
    const { stdout } = await ffprobeAsync([
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_type',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    return stdout.trim().includes('audio');
  } catch {
    return false;
  }
}

async function hasVideoStream(filePath) {
  try {
    const { stdout } = await ffprobeAsync([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_type',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    return stdout.trim().includes('video');
  } catch {
    return false;
  }
}

async function getMediaDuration(filePath) {
  try {
    const { stdout } = await ffprobeAsync([
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  } catch {
    return 1;
  }
}

async function getMediaDimensions(filePath) {
  try {
    const { stdout } = await ffprobeAsync([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height',
      '-of', 'csv=p=0:s=x',
      filePath,
    ]);
    const [w, h] = stdout.trim().split('x').map((n) => Number.parseInt(n, 10));
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: w, height: h };
    }
  } catch {}
  return { width: undefined, height: undefined };
}

async function getVideoFps(filePath) {
  try {
    const { stdout } = await ffprobeAsync([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=avg_frame_rate,r_frame_rate',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    for (const line of stdout.trim().split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === '0/0') continue;
      const [numStr, denStr = '1'] = trimmed.split('/');
      const num = Number.parseFloat(numStr);
      const den = Number.parseFloat(denStr);
      if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
        const fps = num / den;
        if (fps > 0 && fps <= 240) return fps;
      }
    }
  } catch {}
  return 30;
}

async function probeVideoStreamInfo(filePath) {
  try {
    const [{ stdout }, stat] = await Promise.all([
      ffprobeAsync([
        '-v', 'error',
        '-show_streams',
        '-show_format',
        '-of', 'json',
        filePath,
      ]),
      fs.stat(filePath),
    ]);
    const data = JSON.parse(stdout || '{}');
    const vStream = data.streams?.find((s) => s.codec_type === 'video');
    const aStream = data.streams?.find((s) => s.codec_type === 'audio');

    const width = Number.parseInt(vStream?.width, 10) || 0;
    const height = Number.parseInt(vStream?.height, 10) || 0;
    const parsedDuration = Number.parseFloat(data.format?.duration);
    const duration = Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : 1;

    const audioCodec = aStream?.codec_name?.toLowerCase() || null;
    const rawAudioBr = Number.parseInt(aStream?.bit_rate, 10);
    const audioBitrate = Number.isFinite(rawAudioBr) && rawAudioBr > 0 ? rawAudioBr : (aStream ? 96000 : 0);

    const rawVideoBr = Number.parseInt(vStream?.bit_rate, 10);
    const rawFormatBr = Number.parseInt(data.format?.bit_rate, 10);
    const estTotalBr = Math.round((stat.size * 8) / duration);

    let videoBitrate;
    if (Number.isFinite(rawVideoBr) && rawVideoBr > 0) {
      videoBitrate = rawVideoBr;
    } else if (Number.isFinite(rawFormatBr) && rawFormatBr > audioBitrate) {
      videoBitrate = rawFormatBr - audioBitrate;
    } else if (estTotalBr > audioBitrate) {
      videoBitrate = estTotalBr - audioBitrate;
    }

    return { width, height, duration, audioCodec, videoBitrate };
  } catch {
    return { width: 0, height: 0, duration: 1, audioCodec: null, videoBitrate: undefined };
  }
}

async function fetchBufferWithTimeout(url, timeoutMs = CONFIG.tiktokTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuf = await res.arrayBuffer();
    return Buffer.from(arrayBuf);
  } finally {
    clearTimeout(timer);
  }
}

function resolveTikWmUrl(rawUrl) {
  if (!rawUrl) return null;
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return `https://www.tikwm.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

async function downloadTikTokWithYtDlp(url, jobDir) {
  const outTemplate = path.join(jobDir, 'tiktok_ytdlp.%(ext)s');
  await execFileAsync(
    'yt-dlp',
    [
      '--no-playlist',
      '--no-warnings',
      '--max-filesize', CONFIG.tiktokMaxFilesize,
      // Hasta 720p (lado largo ≤ 1280): el sticker mide como mucho 448 px, así que 1080p no aporta
      // nitidez visible, tarda más en convertirse y su grano hace pesar el WebP (baja fps/calidad).
      // Dentro de eso se prefiere H.264 (TikTok lo llama "h264"): se decodifica más rápido.
      '-f', 'b[vcodec^=h264][ext=mp4][width<=1280][height<=1280]/b[ext=mp4][width<=1280][height<=1280]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
      '--merge-output-format', 'mp4',
      '-o', outTemplate,
      url,
    ],
    { timeout: CONFIG.tiktokTimeoutMs, maxBuffer: 10 * 1024 * 1024 }
  );

  const entries = await fs.readdir(jobDir);
  const videoFile = entries.find(
    (name) => name.startsWith('tiktok_ytdlp.') && !name.endsWith('.part') && !name.endsWith('.ytdl')
  );
  if (!videoFile) {
    throw new Error('yt-dlp no generó archivo de salida');
  }
  return { type: 'video', videoPath: path.join(jobDir, videoFile), via: 'yt-dlp' };
}

function extractTikTokCarouselAudioTrim(data) {
  if (!data || typeof data !== 'object') return { startAt: null, endAt: null };
  const musicInfo = data.music_info && typeof data.music_info === 'object' ? data.music_info : {};

  let startAt = null;
  let endAt = null;

  const beginMs = Number(
    data.music_begin_time_in_ms ?? musicInfo.music_begin_time_in_ms ?? musicInfo.begin_time_ms
  );
  const endMs = Number(
    data.music_end_time_in_ms ?? musicInfo.music_end_time_in_ms ?? musicInfo.end_time_ms
  );
  if (Number.isFinite(beginMs) && beginMs >= 0 && Number.isFinite(endMs) && endMs > beginMs + 500) {
    startAt = beginMs / 1000;
    endAt = endMs / 1000;
  } else {
    const beginSec = Number(musicInfo.start_time ?? data.music_begin_time);
    const endSec = Number(musicInfo.end_time ?? data.music_end_time);
    if (Number.isFinite(beginSec) && beginSec >= 0 && Number.isFinite(endSec) && endSec > beginSec + 0.5) {
      startAt = beginSec;
      endAt = endSec;
    } else {
      if (Number.isFinite(beginMs) && beginMs > 0) startAt = beginMs / 1000;
      else if (Number.isFinite(beginSec) && beginSec > 0) startAt = beginSec;

      const postDur = Number(data.duration) || 0;
      if (postDur > 0) {
        endAt = (startAt || 0) + postDur;
      }
    }
  }

  return {
    startAt: startAt !== null && startAt > 0 ? startAt : null,
    endAt: endAt !== null && endAt > 0 ? endAt : null,
  };
}

function findTikTokItemStruct(root, depth = 0) {
  if (!root || typeof root !== 'object' || depth > 8) return null;
  if (root.itemStruct && typeof root.itemStruct === 'object') return root.itemStruct;
  if (root.imagePost && (root.music || root.music_info)) return root;
  if (Array.isArray(root)) {
    for (const item of root) {
      const found = findTikTokItemStruct(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const val of Object.values(root)) {
    if (val && typeof val === 'object') {
      const found = findTikTokItemStruct(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function fetchTikTokPageCarouselTrim(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) return { startAt: null, endAt: null };
    const html = await res.text();
    const rehydMatch = html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i)
      || html.match(/<script[^>]*id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i);
    if (rehydMatch?.[1]) {
      try {
        const parsed = JSON.parse(rehydMatch[1]);
        const item = findTikTokItemStruct(parsed);
        if (item) {
          const beginMs = Number(item.music_begin_time_in_ms ?? item.music?.music_begin_time_in_ms ?? item.music?.start_time * 1000);
          const endMs = Number(item.music_end_time_in_ms ?? item.music?.music_end_time_in_ms ?? item.music?.end_time * 1000);
          const dur = Number(item.video?.duration ?? item.duration) || 0;
          if (Number.isFinite(beginMs) && beginMs >= 0 && Number.isFinite(endMs) && endMs > beginMs + 500) {
            return { startAt: beginMs > 0 ? beginMs / 1000 : null, endAt: endMs / 1000 };
          }
          if (dur > 0) {
            const startAt = Number.isFinite(beginMs) && beginMs > 0 ? beginMs / 1000 : null;
            return { startAt, endAt: (startAt || 0) + dur };
          }
        }
      } catch {}
    }

    const msMatch = html.match(/"music_begin_time_in_ms"\s*:\s*(\d+)[\s\S]{0,400}?"music_end_time_in_ms"\s*:\s*(\d+)/)
      || html.match(/"music_end_time_in_ms"\s*:\s*(\d+)[\s\S]{0,400}?"music_begin_time_in_ms"\s*:\s*(\d+)/);
    if (msMatch) {
      const hasBeginFirst = /"music_begin_time_in_ms"/.test(msMatch[0].slice(0, 30));
      const b = Number(hasBeginFirst ? msMatch[1] : msMatch[2]);
      const e = Number(hasBeginFirst ? msMatch[2] : msMatch[1]);
      if (Number.isFinite(b) && b >= 0 && Number.isFinite(e) && e > b + 500) {
        return { startAt: b > 0 ? b / 1000 : null, endAt: e / 1000 };
      }
    }
  } catch {} finally {
    clearTimeout(timer);
  }
  return { startAt: null, endAt: null };
}

async function downloadTikTokWithTikWm(url, jobDir, { preferHd = false, rejectSlideshow = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  let json;
  try {
    const body = new URLSearchParams({ url, hd: preferHd ? '1' : '0' });
    const res = await fetch('https://www.tikwm.com/api/', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
        Accept: 'application/json',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`TikWM HTTP ${res.status}`);
    json = await res.json();
  } finally {
    clearTimeout(timer);
  }

  if (!json || json.code !== 0 || !json.data) {
    throw new Error(json?.msg || 'TikWM no devolvió datos del enlace');
  }

  const data = json.data;
  if (Array.isArray(data.images) && data.images.length > 0) {
    if (rejectSlideshow) {
      throw new Error('SLIDESHOW_NO_VIDEO');
    }
    const imgUrl = resolveTikWmUrl(data.images[0]);
    const imgBuf = await fetchBufferWithTimeout(imgUrl);
    if (!imgBuf.length) throw new Error('No se pudo descargar la primera imagen del carrusel');
    const imagePath = path.join(jobDir, 'tiktok_slide.img');
    await fs.writeFile(imagePath, imgBuf);

    // En Photo Mode, data.play suele traer la pista propia del post (a veces ya recortada) antes que music / music_info.play
    const rawCandidates = [
      { key: 'play', url: resolveTikWmUrl(data.play) },
      { key: 'music', url: resolveTikWmUrl(data.music) },
      { key: 'music_info.play', url: resolveTikWmUrl(data.music_info?.play) },
    ];
    const seenUrls = new Set();
    const audioCandidates = rawCandidates.filter((c) => {
      if (!c.url || seenUrls.has(c.url)) return false;
      seenUrls.add(c.url);
      return true;
    });

    let audioPath = null;
    let audioSource = null;
    for (let i = 0; i < audioCandidates.length; i += 1) {
      const cand = audioCandidates[i];
      try {
        const buf = await fetchBufferWithTimeout(cand.url);
        if (!buf.length) continue;
        const candidatePath = path.join(jobDir, `tiktok_slide_${i}.audio`);
        await fs.writeFile(candidatePath, buf);
        if (await hasAudioStream(candidatePath)) {
          audioPath = candidatePath;
          audioSource = cand.key;
          break;
        }
        await fs.rm(candidatePath, { force: true }).catch(() => {});
      } catch {}
    }

    let audioStartAt = null;
    let audioEndAt = null;
    if (audioPath) {
      let trim = extractTikTokCarouselAudioTrim(data);
      if (!trim.endAt) {
        trim = await fetchTikTokPageCarouselTrim(url);
      }
      const actualDur = await getMediaDuration(audioPath);
      const sAt = trim.startAt && trim.startAt > 0 && trim.startAt < actualDur - 0.5 ? trim.startAt : null;
      const eAt = trim.endAt && trim.endAt > (sAt || 0) + 0.5 && trim.endAt < actualDur - 0.35 ? trim.endAt : null;
      if (sAt !== null || eAt !== null) {
        audioStartAt = sAt;
        audioEndAt = eAt;
      }
    }

    return {
      type: 'slideshow',
      imagePath,
      audioPath,
      audioStartAt,
      audioEndAt,
      audioSource,
      via: 'tikwm',
    };
  }

  const videoUrl = resolveTikWmUrl(preferHd ? (data.hdplay || data.play || data.wmplay) : (data.play || data.hdplay || data.wmplay));
  if (!videoUrl) {
    throw new Error('No se encontró URL de video descargable en TikWM');
  }

  const videoBuf = await fetchBufferWithTimeout(videoUrl);
  if (!videoBuf.length) throw new Error('Video descargado vacío');
  const videoPath = path.join(jobDir, 'tiktok_api.mp4');
  await fs.writeFile(videoPath, videoBuf);
  return { type: 'video', videoPath, via: 'tikwm' };
}

async function downloadTikTokMedia(url, jobDir) {
  if (/\/photo\/\d+/i.test(url)) {
    return await downloadTikTokWithTikWm(url, jobDir);
  }
  try {
    const res = await downloadTikTokWithYtDlp(url, jobDir);
    if (res?.videoPath && !(await hasVideoStream(res.videoPath))) {
      await fs.rm(res.videoPath, { force: true }).catch(() => {});
      logLine('INFO', '[TIKTOK] yt-dlp descargó solo audio (posible carrusel de fotos); usando TikWM para primera imagen + audio.');
      return await downloadTikTokWithTikWm(url, jobDir);
    }
    return res;
  } catch (ytErr) {
    if (ytErr?.code !== 'ENOENT') {
      logLine('WARN', `[TIKTOK yt-dlp fallback] ${ytErr?.message || ytErr}`);
    }
    return await downloadTikTokWithTikWm(url, jobDir);
  }
}

async function downloadSocialMediaForSticker(url, platform, jobDir) {
  if (platform === 'TikTok') {
    return await downloadTikTokMedia(url, jobDir);
  }

  const outTemplate = path.join(jobDir, 'social_sticker.%(ext)s');
  const ytDlpArgs = [
    '--no-playlist',
    '--no-warnings',
    '--max-filesize', CONFIG.tiktokMaxFilesize,
    '-f', 'b[vcodec^=h264][ext=mp4][width<=1280][height<=1280]/bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/b[ext=mp4][width<=1280][height<=1280]/bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[ext=mp4]/b',
    '--merge-output-format', 'mp4',
    '-o', outTemplate,
    url,
  ];
  try {
    await fs.access(CONFIG.downloadCookiesFile);
    ytDlpArgs.splice(3, 0, '--cookies', CONFIG.downloadCookiesFile);
  } catch {
    // cookies opcional: si no existe, se ignora sin error
  }

  await execFileAsync('yt-dlp', ytDlpArgs, {
    timeout: CONFIG.downloadTimeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });

  const entries = await fs.readdir(jobDir);
  const mediaFile = entries.find(
    (name) => name.startsWith('social_sticker.') && !name.endsWith('.part') && !name.endsWith('.ytdl')
  );
  if (!mediaFile) {
    throw new Error('yt-dlp no generó archivo de salida');
  }
  const fullPath = path.join(jobDir, mediaFile);
  if (/\.(jpe?g|png|webp)$/i.test(mediaFile)) {
    return { type: 'image', imagePath: fullPath, via: 'yt-dlp' };
  }
  return { type: 'video', videoPath: fullPath, via: 'yt-dlp' };
}

async function downloadSocialVideo(url, platform, jobDir) {
  const MAX = CONFIG.downloadMaxHeight;
  // Lado largo máximo (1080 → 1920) para no descartar videos verticales como 720x1280
  const MAX_LONG = Math.round((MAX * 16) / 9);
  const ytDlpArgs = [
    '--no-playlist',
    '--no-warnings',
    '--max-filesize', CONFIG.downloadMaxFilesize,
    // 1) YouTube y similares: video H.264 ("avc1") + audio AAC por separado.
    // 2) TikTok llama "h264" a su H.264: se prefiere aunque sea 720p, porque su 1080p suele ser
    //    H.265 y WhatsApp necesita H.264 → habría que recodificarlo todo (lento y pesa el doble).
    // 3) Si no hay H.264, lo mejor disponible (luego se recodifica).
    '-f', [
      `bv*[vcodec^=avc1][height<=${MAX}]+ba[acodec^=mp4a]`,
      `b[vcodec^=h264][width<=${MAX_LONG}][height<=${MAX_LONG}]`,
      `bv*[ext=mp4][height<=${MAX}]+ba[ext=m4a]`,
      `b[ext=mp4][height<=${MAX}]`,
      'b',
    ].join('/'),
    '--merge-output-format', 'mp4',
    '-o', path.join(jobDir, 'dl_video.%(ext)s'),
    url,
  ];

  try {
    await fs.access(CONFIG.downloadCookiesFile);
    ytDlpArgs.splice(3, 0, '--cookies', CONFIG.downloadCookiesFile);
  } catch {
    // cookies opcional: si no existe, se ignora sin error
  }

  try {
    await execFileAsync('yt-dlp', ytDlpArgs, {
      timeout: CONFIG.downloadTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });

    const entries = await fs.readdir(jobDir);
    const videoFile = entries.find(
      (name) => name.startsWith('dl_video.') && !name.endsWith('.part') && !name.endsWith('.ytdl')
    );
    if (!videoFile) {
      throw new Error('yt-dlp no generó archivo de salida');
    }
    return { videoPath: path.join(jobDir, videoFile), via: 'yt-dlp' };
  } catch (ytErr) {
    if (platform === 'TikTok') {
      if (ytErr?.code !== 'ENOENT') {
        logLine('WARN', `[DL TikTok yt-dlp fallback] ${ytErr?.message || ytErr}`);
      }
      const res = await downloadTikTokWithTikWm(url, jobDir, { preferHd: true, rejectSlideshow: true });
      return { videoPath: res.videoPath, via: res.via };
    }
    throw ytErr;
  }
}

async function probeVideo(filePath) {
  const { stdout } = await ffprobeAsync([
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,pix_fmt,width,height',
    '-of', 'default=noprint_wrappers=1',
    filePath,
  ]);
  const fields = {};
  for (const line of stdout.trim().split('\n')) {
    const [k, v] = line.split('=');
    if (k && v !== undefined) fields[k.trim()] = v.trim();
  }
  const { stdout: durStdout } = await ffprobeAsync([
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const duration = Number.parseFloat(durStdout.trim()) || 1;
  const { stdout: audStdout } = await ffprobeAsync([
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const audioCodec = audStdout.trim() || null;
  return {
    videoCodec: fields.codec_name || null,
    pixFmt: fields.pix_fmt || null,
    width: Number.parseInt(fields.width, 10) || undefined,
    height: Number.parseInt(fields.height, 10) || undefined,
    duration,
    audioCodec,
  };
}

function isChannelLayoutError(err) {
  return /channel layout|auto_aresample/i.test(String(err?.message || err || ''));
}

function withIgnoreChannelLayout(args) {
  const idx = args.indexOf('-i');
  if (idx === -1) return args;
  return [...args.slice(0, idx), '-guess_layout_max', '0', ...args.slice(idx)];
}

function pickFallbackChannelLayout(err) {
  const match = String(err?.message || err || '').match(/(\d+)\s+channels/i);
  const channels = match ? Number.parseInt(match[1], 10) : 2;
  if (channels === 1) return 'mono';
  if (channels === 6) return '5.1';
  return 'stereo';
}

function withChannelMapFilter(args, layout = 'stereo') {
  const out = [...args];
  const afIdx = out.indexOf('-af');
  if (afIdx !== -1 && afIdx + 1 < out.length) {
    out[afIdx + 1] = `channelmap=channel_layout=${layout},${out[afIdx + 1]}`;
    return out;
  }
  if (out.length === 0) return out;
  return [...out.slice(0, -1), '-af', `channelmap=channel_layout=${layout}`, out[out.length - 1]];
}

async function runFfmpegChannelLayoutSafe(args, { extraFallbackArgs = [], ...options } = {}) {
  try {
    await runFfmpeg(args, options);
  } catch (err) {
    if (!isChannelLayoutError(err)) throw err;
    const base = withIgnoreChannelLayout(args);
    const fallbackArgs = extraFallbackArgs.length > 0 && base.length > 0
      ? [...base.slice(0, -1), ...extraFallbackArgs, base[base.length - 1]]
      : base;
    try {
      await runFfmpeg(fallbackArgs, options);
    } catch (err2) {
      if (!isChannelLayoutError(err2)) throw err2;
      await runFfmpeg(withChannelMapFilter(fallbackArgs, pickFallbackChannelLayout(err2)), options);
    }
  }
}

async function prepareVideoForWhatsApp(inputPath, jobDir) {
  const stat = await fs.stat(inputPath);
  const maxBytes = CONFIG.downloadMaxSendSizeMb * 1024 * 1024;
  const info = await probeVideo(inputPath);
  const { videoCodec, audioCodec, pixFmt, width, height, duration } = info;

  const readyPath = path.join(jobDir, 'ready.mp4');

  // Camino rápido: sin recodificar (0 pérdida)
  if (
    videoCodec === 'h264'
    && pixFmt === 'yuv420p'
    && (audioCodec === 'aac' || audioCodec === null)
    && stat.size <= maxBytes
  ) {
    await runFfmpeg([
      '-y', '-i', inputPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      readyPath,
    ]);
    const finalStat = await fs.stat(readyPath);
    const buffer = await fs.readFile(readyPath);
    const jpegThumbnail = await generateJpegThumbnail(readyPath, path.join(jobDir, 'thumb.jpg'));
    return {
      buffer,
      mimetype: 'video/mp4',
      width,
      height,
      duration,
      jpegThumbnail,
      size: finalStat.size,
      reencoded: false,
      sourceInfo: `${videoCodec || '?'} ${width || '?'}x${height || '?'}`,
    };
  }

  // Camino compatible / compresión
  const evenScale = 'scale=trunc(iw/2)*2:trunc(ih/2)*2:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2';
  const vertical720 = "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)',pad=ceil(iw/2)*2:ceil(ih/2)*2";

  const ffmpegArgs = [
    '-y', '-i', inputPath,
    '-c:v', 'libx264', '-preset', 'fast', '-profile:v', 'main', '-level', '4.1',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    '-max_muxing_queue_size', '1024',
  ];

  if (stat.size > maxBytes) {
    const audioBps = 128_000;
    const targetTotalBps = (maxBytes * 8 * 0.90) / duration;
    let targetVideoBps = targetTotalBps - audioBps;
    const floorBps = 150_000;
    if (targetVideoBps < floorBps) {
      throw new Error('VIDEO_TOO_LONG_HEAVY');
    }
    ffmpegArgs.push('-vf', vertical720);
    ffmpegArgs.push('-b:v', String(Math.floor(targetVideoBps)), '-maxrate', String(Math.floor(targetVideoBps)), '-bufsize', String(Math.floor(targetVideoBps * 2)));
  } else {
    ffmpegArgs.push('-vf', evenScale);
    ffmpegArgs.push('-crf', '23');
  }

  ffmpegArgs.push(readyPath);
  // Prioridad baja: una recodificación larga no frena a los stickers que se estén creando
  await runFfmpegChannelLayoutSafe(ffmpegArgs, { lowPriority: true, extraFallbackArgs: ['-ac', '2'] });

  const finalStat = await fs.stat(readyPath);
  if (finalStat.size > maxBytes) {
    throw new Error('VIDEO_TOO_LONG_HEAVY');
  }

  const finalDims = await getMediaDimensions(readyPath);
  const buffer = await fs.readFile(readyPath);
  const jpegThumbnail = await generateJpegThumbnail(readyPath, path.join(jobDir, 'thumb.jpg'));
  return {
    buffer,
    mimetype: 'video/mp4',
    width: finalDims.width ?? width,
    height: finalDims.height ?? height,
    duration,
    jpegThumbnail,
    size: finalStat.size,
    reencoded: true,
    sourceInfo: `${videoCodec || '?'} ${width || '?'}x${height || '?'}`,
  };
}

async function handleVideoDownloadJob(msg, parsed, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const cmdLabel = parsed.commandName || '/dl';
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${cmdLabel}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const { url, platform } = parsed;

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);

  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });

  const steps = createStepTimer();
  try {
    const { videoPath, via } = await downloadSocialVideo(url, platform, jobDir);
    const downloadedSize = (await fs.stat(videoPath).catch(() => null))?.size || 0;
    steps.mark(`descarga ${via} (${(downloadedSize / (1024 * 1024)).toFixed(1)} MB)`);
    const prepared = await prepareVideoForWhatsApp(videoPath, jobDir);
    steps.mark(prepared.reencoded ? `recodificación (${prepared.sourceInfo})` : `sin recodificar (${prepared.sourceInfo})`);

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    // El video se sube ANTES de entrar en la cola de envío: la cola atiende un mensaje a la vez,
    // y una subida larga dejaría esperando a los stickers. En la cola solo se manda el mensaje ya subido.
    const media = await prepareWAMessageMedia(
      {
        video: prepared.buffer,
        mimetype: 'video/mp4',
        seconds: Math.max(1, Math.round(prepared.duration)),
        ...(prepared.width ? { width: prepared.width } : {}),
        ...(prepared.height ? { height: prepared.height } : {}),
        ...(prepared.jpegThumbnail ? { jpegThumbnail: prepared.jpegThumbnail } : {}),
        caption: `✅ Video descargado (${platform} · vía ${via})`,
      },
      uploadOptions(sendSock)
    );
    steps.mark('subida');
    const waMsg = generateWAMessageFromContent(
      jid,
      { videoMessage: media.videoMessage },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );
    await sendQueue.enqueue(async () => {
      trackSentMessageId(waMsg.key.id);
      await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
    });
    steps.mark('envío');

    const durStr = Number.isFinite(prepared.duration) ? prepared.duration.toFixed(1) : '?';
    const sizeStr = (prepared.size || 0) >= 1024 * 1024
      ? `${((prepared.size || 0) / (1024 * 1024)).toFixed(1)} MB`
      : `${((prepared.size || 0) / 1024).toFixed(0)} KB`;
    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${cmdLabel} (${platform} · ${via}) -> ${jid} | ${prepared.width || '?'}x${prepared.height || '?'} | ${durStr}s | ${sizeStr} | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    const message = err.message || String(err);
    let userMsg;
    if (message === 'SLIDESHOW_NO_VIDEO') {
      userMsg = 'Este enlace de TikTok parece ser un carrusel de fotos sin video. No se puede descargar como video.';
    } else if (message === 'VIDEO_TOO_LONG_HEAVY') {
      userMsg = `El video es demasiado largo o pesado para enviarse por WhatsApp (supera el límite de ${CONFIG.downloadMaxSendSizeMb} MB).`;
    } else if (/private|restrict|login|cookies|sign in/i.test(message)) {
      userMsg = 'No se pudo acceder a ese video (puede ser privado o requerir sesión).';
    } else {
      userMsg = 'No se pudo descargar el video. Intenta con otro enlace.';
    }
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
    logLine('ERR', `[DL ERROR] [${jobTag(msg)}] ${platform}: ${message}${String(steps) ? ` | ${steps}` : ''}`);
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function generateJpegThumbnail(inputPath, thumbPath) {
  try {
    await runFfmpeg([
      '-y',
      '-i', inputPath,
      '-vf', 'scale=192:192:force_original_aspect_ratio=decrease',
      '-frames:v', '1',
      '-c:v', 'mjpeg',
      '-q:v', '8',
      thumbPath,
    ]);
    return await fs.readFile(thumbPath);
  } catch {
    return undefined;
  }
}

async function cropImageMedia(inputPath, jobDir, commandSpec, inputMimetype) {
  const isPng = (inputMimetype || '').toLowerCase().includes('png');
  const outputPath = path.join(jobDir, isPng ? 'cropped.png' : 'cropped.jpg');
  const mimetype = isPng ? 'image/png' : 'image/jpeg';
  const vf = `crop=min(iw\\,ih):min(iw\\,ih):(iw-ow)/2:(ih-oh)*${commandSpec.yFactor},setsar=1`;

  await runFfmpeg([
    '-y',
    '-i', inputPath,
    '-vf', vf,
    '-frames:v', '1',
    ...(isPng ? ['-c:v', 'png'] : ['-c:v', 'mjpeg', '-q:v', '2']),
    outputPath,
  ]);

  const [buffer, { width, height }, jpegThumbnail] = await Promise.all([
    fs.readFile(outputPath),
    getMediaDimensions(outputPath),
    generateJpegThumbnail(outputPath, path.join(jobDir, 'thumb.jpg')),
  ]);

  return { buffer, mimetype, width, height, jpegThumbnail };
}

async function cropVideoMedia(inputPath, jobDir, commandSpec) {
  const outputPath = path.join(jobDir, 'cropped.mp4');
  // floor(.../2)*2 garantiza dimensiones pares requeridas por H.264 yuv420p sin reescalar
  const vf = `crop=floor(min(iw\\,ih)/2)*2:floor(min(iw\\,ih)/2)*2:(iw-ow)/2:(ih-oh)*${commandSpec.yFactor},setsar=1`;

  const info = await probeVideoStreamInfo(inputPath);
  const rateArgs = [];
  if (info.videoBitrate) {
    const areaRatio = info.width > 0 && info.height > 0
      ? Math.min(info.width, info.height) / Math.max(info.width, info.height)
      : 1;
    const maxRate = Math.max(150_000, Math.round(info.videoBitrate * Math.min(1, areaRatio * 1.15)));
    const bufSize = Math.round(maxRate * 2);
    rateArgs.push('-maxrate', String(maxRate), '-bufsize', String(bufSize));
  }

  const copyAudio = info.audioCodec === 'aac' || info.audioCodec === 'mp3';
  const audioArgs = copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k'];

  const cropArgs = [
    '-y',
    '-i', inputPath,
    '-vf', vf,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    ...rateArgs,
    '-profile:v', 'main',
    '-level', '4.0',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-max_muxing_queue_size', '1024',
    ...audioArgs,
    outputPath,
  ];
  if (copyAudio) {
    await runFfmpeg(cropArgs);
  } else {
    await runFfmpegChannelLayoutSafe(cropArgs);
  }

  const [buffer, { width, height }, duration, jpegThumbnail] = await Promise.all([
    fs.readFile(outputPath),
    getMediaDimensions(outputPath),
    getMediaDuration(outputPath),
    generateJpegThumbnail(outputPath, path.join(jobDir, 'thumb.jpg')),
  ]);

  return { buffer, mimetype: 'video/mp4', width, height, duration, jpegThumbnail };
}

// Analiza unos fotogramas con cropdetect y devuelve la zona sin bordes negros fijos, o null.
// Toma varias muestras del video y solo recorta lo que es negro en TODAS (no se come escenas oscuras).
async function runCropdetect(inputPath, seekSec, frames) {
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-hide_banner', '-nostats',
      ...(seekSec > 0 ? ['-ss', seekSec.toFixed(2)] : []),
      '-i', inputPath,
      '-frames:v', String(frames),
      '-vf', 'cropdetect=limit=0.094:round=2:reset=0:skip=0,showinfo',
      '-an', '-f', 'null', '-',
    ], { maxBuffer: 10 * 1024 * 1024, timeout: 30_000, killSignal: 'SIGKILL' });
    // Tamaño real de los fotogramas decodificados (ya rotados), no el del contenedor
    const size = [...stderr.matchAll(/\bs:(\d+)x(\d+)/g)].pop();
    const crop = [...stderr.matchAll(/crop=(-?\d+):(-?\d+):(-?\d+):(-?\d+)/g)].pop();
    if (!size || !crop) return null;
    const [w, h, x, y] = crop.slice(1).map(Number);
    if (w <= 0 || h <= 0) return null; // fotograma totalmente negro
    return { iw: Number(size[1]), ih: Number(size[2]), x, y, w, h };
  } catch {
    return null;
  }
}

// Brillo máximo (luma 0-255) de una franja en unos fotogramas. Una barra negra real se queda cerca de 16-30;
// contenido oscuro con textura tiene píxeles mucho más brillantes. Devuelve Infinity si no se pudo medir.
async function regionMaxLuma(inputPath, seekSec, frames, region) {
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-hide_banner', '-nostats',
      ...(seekSec > 0 ? ['-ss', seekSec.toFixed(2)] : []),
      '-i', inputPath,
      '-frames:v', String(frames),
      '-vf', `crop=${region.w}:${region.h}:${region.x}:${region.y},signalstats,metadata=print:key=lavfi.signalstats.YMAX`,
      '-an', '-f', 'null', '-',
    ], { maxBuffer: 10 * 1024 * 1024, timeout: 30_000, killSignal: 'SIGKILL' });
    const values = [...stderr.matchAll(/YMAX=(\d+)/g)].map((m) => Number(m[1]));
    return values.length ? Math.max(...values) : Infinity;
  } catch {
    return Infinity;
  }
}

const BLACK_BAR_MAX_LUMA = 50;

// endAt: fin útil del video (sin la pantalla final de TikTok), para no muestrear esos segundos
async function usableDuration(inputPath, endAt = null) {
  const duration = await getMediaDuration(inputPath).catch(() => 0);
  return endAt > 0 ? Math.min(duration, endAt) : duration;
}

async function detectBlackBars(inputPath, { isImage = false, endAt = null } = {}) {
  let seeks = [0];
  if (!isImage) {
    const duration = await usableDuration(inputPath, endAt);
    if (duration > 3) seeks = [duration * 0.15, duration * 0.5, duration * 0.85];
  }
  const boxes = (await Promise.all(seeks.map((s) => runCropdetect(inputPath, s, isImage ? 1 : 8)))).filter(Boolean);
  if (!boxes.length) return null;

  const { iw, ih } = boxes[0];
  if (boxes.some((b) => b.iw !== iw || b.ih !== ih)) return null;
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));

  // Franjas muy finas (< 2 % o < 4 px) se ignoran: suelen ser ruido de compresión
  const keep = (bar, dim) => (bar >= Math.max(4, dim * 0.02) ? bar : 0);
  const bars = {
    top: keep(y1, ih),
    bottom: keep(ih - y2, ih),
    left: keep(x1, iw),
    right: keep(iw - x2, iw),
  };
  if (!bars.top && !bars.bottom && !bars.left && !bars.right) return null;

  // cropdetect solo mira el promedio de cada fila/columna: confirma con el píxel más brillante
  // que cada franja sea negra de verdad (se dejan 4 px de margen junto al contenido por el desenfoque del códec).
  const regionFor = (side, bar) => {
    const m = Math.min(4, Math.floor(bar / 4));
    const size = bar - m;
    if (size < 2) return null;
    if (side === 'top') return { w: iw, h: size, x: 0, y: 0 };
    if (side === 'bottom') return { w: iw, h: size, x: 0, y: ih - size };
    if (side === 'left') return { w: size, h: ih, x: 0, y: 0 };
    return { w: size, h: ih, x: iw - size, y: 0 };
  };
  await Promise.all(Object.entries(bars).map(async ([side, bar]) => {
    if (!bar) return;
    const region = regionFor(side, bar);
    if (!region) return;
    const lumas = await Promise.all(seeks.map((s) => regionMaxLuma(inputPath, s, isImage ? 1 : 8, region)));
    if (Math.max(...lumas) > BLACK_BAR_MAX_LUMA) bars[side] = 0;
  }));
  const { top, bottom, left, right } = bars;
  if (!top && !bottom && !left && !right) return null;

  const w = Math.floor((iw - left - right) / 2) * 2;
  const h = Math.floor((ih - top - bottom) / 2) * 2;
  // Un video horizontal dentro de uno vertical (TikTok) deja ~30 % del alto: se permite hasta 20 %
  if (w < iw * 0.2 || h < ih * 0.2) return null;
  return { x: left, y: top, w, h, top, bottom, left, right, iw, ih };
}

// ---------- Modo agresivo (-border2) ----------
// Corta la franja aunque tenga encima algo pequeño (marca de agua de TikTok, @usuario, textos):
// una fila cuenta como franja si, en todos los fotogramas muestreados, menos de la mitad de sus píxeles brilla.
const AGGRESSIVE_ANALYSIS_WIDTH = 360;
const AGGRESSIVE_PIXEL_THRESHOLD = 40; // luma 0-255: por encima ya no es negro
const AGGRESSIVE_LINE_FRACTION = 0.5;  // fracción máxima de píxeles brillantes en una fila/columna de franja
const AGGRESSIVE_CLEAN_LINE_FRACTION = 0.02; // por debajo de esto la línea es negro limpio
const AGGRESSIVE_MIN_CLEAN_SHARE = 0.6;  // parte mínima de la franja que debe ser negro limpio

// Devuelve fotogramas en gris reducidos a ~360 px de ancho, con el tamaño original (ya rotado)
async function sampleGrayFrames(inputPath, seekSec, frames) {
  try {
    const { stdout, stderr } = await execFileAsync('ffmpeg', [
      '-hide_banner', '-nostats',
      ...(seekSec > 0 ? ['-ss', seekSec.toFixed(2)] : []),
      '-i', inputPath,
      '-frames:v', String(frames),
      '-vf', `showinfo,scale=${AGGRESSIVE_ANALYSIS_WIDTH}:-2:flags=area,format=gray,showinfo`,
      '-an', '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
    ], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000, killSignal: 'SIGKILL' });
    const log = stderr.toString('utf8');
    const sizes = [...log.matchAll(/Parsed_showinfo_(\d+)[^\n]*?\bs:(\d+)x(\d+)/g)]
      .map((m) => ({ idx: Number(m[1]), w: Number(m[2]), h: Number(m[3]) }));
    if (!sizes.length) return null;
    const firstIdx = Math.min(...sizes.map((s) => s.idx));
    const lastIdx = Math.max(...sizes.map((s) => s.idx));
    const orig = sizes.find((s) => s.idx === firstIdx);
    const scaled = sizes.find((s) => s.idx === lastIdx);
    const frameBytes = scaled.w * scaled.h;
    const list = [];
    for (let off = 0; off + frameBytes <= stdout.length; off += frameBytes) {
      list.push(stdout.subarray(off, off + frameBytes));
    }
    if (!list.length) return null;
    return { iw: orig.w, ih: orig.h, sw: scaled.w, sh: scaled.h, frames: list };
  } catch {
    return null;
  }
}

// Busca franjas desde cada borde. Primero recorta la dirección más "limpia" (filas o columnas)
// y luego recalcula la otra solo dentro de lo que queda; así un video horizontal dentro de uno
// vertical no confunde sus columnas de contenido con franjas.
function findBarsInMasks(frames, sw, sh) {
  const box = { x0: 0, x1: sw, y0: 0, y1: sh };
  const bright = (f, x, y) => f[y * sw + x] > AGGRESSIVE_PIXEL_THRESHOLD;
  const rowFrac = (y) => {
    let worst = 0;
    for (const f of frames) {
      let n = 0;
      for (let x = box.x0; x < box.x1; x++) if (bright(f, x, y)) n++;
      worst = Math.max(worst, n / (box.x1 - box.x0));
    }
    return worst;
  };
  const colFrac = (x) => {
    let worst = 0;
    for (const f of frames) {
      let n = 0;
      for (let y = box.y0; y < box.y1; y++) if (bright(f, x, y)) n++;
      worst = Math.max(worst, n / (box.y1 - box.y0));
    }
    return worst;
  };
  // Una franja real es casi toda negro limpio: la marca de agua o un texto ocupan solo algunas líneas.
  // Si menos del 60 % de sus líneas están limpias, es contenido oscuro (pared, ropa, escena nocturna): no se corta.
  const scan = (from, to, step, fracFn) => {
    let count = 0;
    let sum = 0;
    let clean = 0;
    for (let i = from; i !== to; i += step) {
      const fr = fracFn(i);
      if (fr > AGGRESSIVE_LINE_FRACTION) break;
      count++;
      sum += fr;
      if (fr <= AGGRESSIVE_CLEAN_LINE_FRACTION) clean++;
    }
    if (!count || clean / count < AGGRESSIVE_MIN_CLEAN_SHARE) return { count: 0, sum: 0 };
    return { count, sum };
  };
  const scanRows = () => {
    const t = scan(box.y0, box.y1, 1, rowFrac);
    const b = t.count >= box.y1 - box.y0 ? { count: 0, sum: 0 } : scan(box.y1 - 1, box.y0 - 1, -1, rowFrac);
    const n = t.count + b.count;
    return { a: t.count, b: b.count, mean: n ? (t.sum + b.sum) / n : Infinity };
  };
  const scanCols = () => {
    const l = scan(box.x0, box.x1, 1, colFrac);
    const r = l.count >= box.x1 - box.x0 ? { count: 0, sum: 0 } : scan(box.x1 - 1, box.x0 - 1, -1, colFrac);
    const n = l.count + r.count;
    return { a: l.count, b: r.count, mean: n ? (l.sum + r.sum) / n : Infinity };
  };
  const applyRows = (r) => { box.y0 += r.a; box.y1 -= r.b; };
  const applyCols = (c) => { box.x0 += c.a; box.x1 -= c.b; };

  const rows = scanRows();
  const cols = scanCols();
  if (rows.mean <= cols.mean) {
    applyRows(rows);
    if (box.y1 - box.y0 < 2) return null;
    applyCols(scanCols());
  } else {
    applyCols(cols);
    if (box.x1 - box.x0 < 2) return null;
    applyRows(scanRows());
  }
  if (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2) return null;
  return box;
}

async function detectBlackBarsAggressive(inputPath, { isImage = false, endAt = null } = {}) {
  let seeks = [0];
  if (!isImage) {
    const duration = await usableDuration(inputPath, endAt);
    // Más muestras que el modo normal: la marca de agua de TikTok cambia de sitio a mitad del video
    if (duration > 3) seeks = [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => duration * f);
  }
  const samples = (await Promise.all(seeks.map((s) => sampleGrayFrames(inputPath, s, isImage ? 1 : 4)))).filter(Boolean);
  if (!samples.length) return null;
  const { iw, ih, sw, sh } = samples[0];
  if (samples.some((s) => s.iw !== iw || s.ih !== ih || s.sw !== sw || s.sh !== sh)) return null;

  // Fotogramas casi totalmente negros (fundidos, pantalla final) no aportan: se descartan
  const frames = samples.flatMap((s) => s.frames).filter((f) => {
    let n = 0;
    for (let i = 0; i < f.length; i += 7) if (f[i] > AGGRESSIVE_PIXEL_THRESHOLD) n++;
    return n / Math.ceil(f.length / 7) > 0.02;
  });
  if (!frames.length) return null;

  const box = findBarsInMasks(frames, sw, sh);
  if (!box) return null;

  const fx = iw / sw;
  const fy = ih / sh;
  const keep = (bar, dim) => (bar >= Math.max(4, dim * 0.02) ? bar : 0);
  const top = keep(Math.round(box.y0 * fy), ih);
  const bottom = keep(Math.round((sh - box.y1) * fy), ih);
  const left = keep(Math.round(box.x0 * fx), iw);
  const right = keep(Math.round((sw - box.x1) * fx), iw);
  if (!top && !bottom && !left && !right) return null;

  const w = Math.floor((iw - left - right) / 2) * 2;
  const h = Math.floor((ih - top - bottom) / 2) * 2;
  if (w < iw * 0.2 || h < ih * 0.2) return null;
  return { x: left, y: top, w, h, top, bottom, left, right, iw, ih };
}

// Si el comando pide quitar bordes negros, añade el recorte previo (preCrop) al spec.
// trimBlackBars: true = modo normal (-border, /borderoff) · 'aggressive' = -border2
async function applyBlackBarTrim(commandSpec, inputPath, msg, { isImage = false } = {}) {
  if (!commandSpec?.trimBlackBars) return commandSpec;
  const aggressive = commandSpec.trimBlackBars === 'aggressive';
  const endAt = commandSpec.endAt || null;
  const bars = aggressive
    ? await detectBlackBarsAggressive(inputPath, { isImage, endAt })
    : await detectBlackBars(inputPath, { isImage, endAt });
  if (!bars) {
    logLine('INFO', `[BORDES] [${jobTag(msg)}] Sin bordes negros que quitar${aggressive ? ' (agresivo)' : ''}`);
    return commandSpec;
  }
  logLine(
    'INFO',
    `[BORDES] [${jobTag(msg)}] Quitados bordes negros${aggressive ? ' (agresivo)' : ''} ${bars.iw}x${bars.ih} → ${bars.w}x${bars.h} (arriba ${bars.top}, abajo ${bars.bottom}, izq ${bars.left}, der ${bars.right})`
  );
  return { ...commandSpec, preCrop: { x: bars.x, y: bars.y, w: bars.w, h: bars.h } };
}

// ---------- Pantalla final de TikTok ----------
// Los videos guardados desde TikTok terminan con unos segundos de logo + @usuario sobre un fondo
// azul marino muy oscuro, siempre RGB ~(15,15,26) (no es negro puro). Se busca desde el final el
// tramo continuo de fotogramas con ese fondo y se corta justo donde empieza: la duración no es fija
// (a veces la pantalla viene recortada), así que el corte sale del video y no de un número de segundos.
const TIKTOK_OUTRO_WINDOW_SEC = 8;      // solo se analizan los últimos segundos
const TIKTOK_OUTRO_SIZE = 48;           // fotogramas reducidos a 48x48: solo importan proporciones
const TIKTOK_OUTRO_MIN_BG = 0.75;       // parte mínima del fotograma con el fondo azul marino
const TIKTOK_OUTRO_MIN_SEC = 0.2;       // un tramo más corto no cuenta (puede venir casi entera recortada)
const TIKTOK_OUTRO_MAX_SEC = 7;
const TIKTOK_OUTRO_END_SLACK_SEC = 0.3; // fotogramas distintos tolerados justo al final del video
const TIKTOK_OUTRO_MAX_GAP = 2;         // fotogramas sueltos distintos tolerados dentro del tramo
const TIKTOK_OUTRO_MIN_KEEP_SEC = 1;    // lo mínimo que debe quedar del video

function classifyTikTokOutroFrame(frame, size) {
  let bg = 0;
  let bright = 0;
  let brightX = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 3;
      const r = frame[p];
      const g = frame[p + 1];
      const b = frame[p + 2];
      if (Math.abs(r - 15) <= 9 && Math.abs(g - 15) <= 9 && Math.abs(b - 26) <= 10 && b - r >= 5) bg++;
      if (r + g + b > 300) {
        bright++;
        brightX += x;
      }
    }
  }
  const total = size * size;
  const bgShare = bg / total;
  const brightShare = bright / total;
  const centerX = bright ? brightX / bright / (size - 1) : 0.5;
  return {
    outro: bgShare >= TIKTOK_OUTRO_MIN_BG,
    // Logo o @usuario visibles y centrados (la marca de agua normal va en una esquina)
    logo: brightShare >= 0.005 && brightShare <= 0.2 && centerX >= 0.3 && centerX <= 0.7,
  };
}

// Devuelve { cutAt, removed, duration } o null si el video no termina con la pantalla de TikTok
async function detectTikTokOutro(inputPath) {
  const duration = await getMediaDuration(inputPath).catch(() => 0);
  if (!(duration > TIKTOK_OUTRO_MIN_KEEP_SEC + TIKTOK_OUTRO_MIN_SEC)) return null;
  const start = Math.max(0, duration - TIKTOK_OUTRO_WINDOW_SEC);
  const size = TIKTOK_OUTRO_SIZE;
  let stdout;
  let stderr;
  try {
    ({ stdout, stderr } = await execFileAsync('ffmpeg', [
      '-hide_banner', '-nostats',
      ...(start > 0 ? ['-ss', start.toFixed(3)] : []),
      '-i', inputPath,
      '-an', '-sn', '-dn',
      '-vf', `scale=${size}:${size}:flags=area,showinfo`,
      '-fps_mode', 'passthrough',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000, killSignal: 'SIGKILL' }));
  } catch {
    return null;
  }
  // Tiempo exacto de cada fotograma (relativo a "start") según showinfo
  const times = [...stderr.toString('utf8').matchAll(/\bpts_time:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const frameBytes = size * size * 3;
  const count = Math.min(times.length, Math.floor(stdout.length / frameBytes));
  if (count < 3) return null;

  const frames = [];
  for (let i = 0; i < count; i++) {
    frames.push({ t: start + times[i], ...classifyTikTokOutroFrame(stdout.subarray(i * frameBytes, (i + 1) * frameBytes), size) });
  }

  // Desde el final hacia atrás: el tramo con el fondo de TikTok tiene que llegar hasta el final
  const lastT = frames[count - 1].t;
  let last = count - 1;
  while (last >= 0 && !frames[last].outro && lastT - frames[last].t <= TIKTOK_OUTRO_END_SLACK_SEC) last--;
  if (last < 0 || !frames[last].outro) return null;
  let first = last;
  let gap = 0;
  for (let j = last - 1; j >= 0; j--) {
    if (frames[j].outro) {
      first = j;
      gap = 0;
    } else if (++gap > TIKTOK_OUTRO_MAX_GAP) {
      break;
    }
  }
  // Si el tramo empieza en el primer fotograma analizado, sigue más atrás (no es la pantalla final)
  // o es todo el video (no quedaría nada)
  if (first === 0) return null;

  // Corte a medio camino entre el último fotograma del video y el primero de la pantalla final:
  // con -t entra el fotograma anterior y queda fuera el azul aunque los tiempos vengan redondeados
  const cutAt = (frames[first - 1].t + frames[first].t) / 2;
  const removed = duration - cutAt;
  if (removed < TIKTOK_OUTRO_MIN_SEC || removed > TIKTOK_OUTRO_MAX_SEC) return null;
  if (cutAt < TIKTOK_OUTRO_MIN_KEEP_SEC) return null;
  // El logo o el @usuario tienen que verse en buena parte del tramo
  const run = frames.slice(first, last + 1);
  if (run.filter((f) => f.logo).length < run.length * 0.3) return null;
  return { cutAt, removed, duration };
}

// Corta el video en el punto donde empieza la pantalla final de TikTok (endAt en el spec).
// Audio y video se cortan en el mismo segundo y el inicio no se toca, así que no se desfasan.
async function applyTikTokOutroTrim(commandSpec, inputPath, msg) {
  if (!CONFIG.trimTikTokOutro || !commandSpec || commandSpec.keepTikTokOutro) return commandSpec;
  const outro = await detectTikTokOutro(inputPath);
  if (!outro) return commandSpec;
  logLine(
    'INFO',
    `[TIKTOK FINAL] [${jobTag(msg)}] Quitada pantalla final de TikTok: ${outro.removed.toFixed(2)} s (video ${outro.duration.toFixed(2)} s → ${outro.cutAt.toFixed(2)} s)`
  );
  return { ...commandSpec, endAt: outro.cutAt };
}

function buildVisualFilter(commandSpec, size, fps = null, options = {}) {
  const filters = [];
  const scaleFlags = options.softScale ? 'bilinear' : 'lanczos';

  // Recorte de bordes negros detectados (va antes de cualquier encuadre)
  if (commandSpec.preCrop) {
    const { w, h, x, y } = commandSpec.preCrop;
    filters.push(`crop=${w}:${h}:${x}:${y}`);
  }

  if (fps !== null) {
    filters.push(`fps=${fps}`);
  }

  if (commandSpec.mode === 'full') {
    filters.push(
      `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=${scaleFlags}`,
      ...(options.denoise ? [WEBP_TUNING.denoiseFilter] : []),
      'format=rgba',
      `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`
    );
  } else if (commandSpec.mode === 'portrait') {
    // Recorta la fuente a la proporción pedida (ej. 4:5), la escala al alto del lienzo
    // y la centra sobre un lienzo cuadrado transparente: WhatsApp siempre pinta los stickers en un cuadro.
    const aw = commandSpec.aspectW || 4;
    const ah = commandSpec.aspectH || 5;
    const targetW = Math.max(2, Math.round((size * aw) / ah / 2) * 2);
    filters.push(
      `crop=floor(min(iw\\,ih*${aw}/${ah})/2)*2:floor(min(ih\\,iw*${ah}/${aw})/2)*2:(iw-ow)/2:(ih-oh)*${commandSpec.yFactor ?? 0.5}`,
      `scale=${targetW}:${size}:flags=${scaleFlags}`,
      'setsar=1',
      ...(options.denoise ? [WEBP_TUNING.denoiseFilter] : []),
      'format=rgba',
      `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`
    );
  } else {
    // La coma escapada (\,) evita que FFmpeg divida min(iw,ih) como filtros separados
    filters.push(
      `crop=min(iw\\,ih):min(iw\\,ih):(iw-ow)/2:(ih-oh)*${commandSpec.yFactor}`,
      `scale=${size}:${size}:flags=${scaleFlags}`,
      'setsar=1',
      ...(options.denoise ? [WEBP_TUNING.denoiseFilter] : []),
      fps !== null ? 'format=yuv420p' : 'format=rgba'
    );
  }

  return filters.join(',');
}

// startAt / endAt: recorta el tramo del audio (ej. sin pantalla final de TikTok o tramo de carrusel)
async function convertAudioToAdaptiveOggOpus(inputPath, wavPath, outputPath, maxBytes = CONFIG.maxAudioBytes, { startAt = null, endAt = null } = {}) {
  // Decodificar primero a WAV PCM elimina el start_time negativo de los MP4;
  // si se omite este paso, WhatsApp en Android rechaza la reproducción del audio del sticker.
  const trimArgs = [];
  if (startAt > 0) {
    trimArgs.push('-ss', startAt.toFixed(3));
    if (endAt > startAt) {
      trimArgs.push('-t', (endAt - startAt).toFixed(3));
    }
  } else if (endAt > 0) {
    trimArgs.push('-t', endAt.toFixed(3));
  }

  const wavArgs = [
    '-y',
    '-i', inputPath,
    ...trimArgs,
    '-map', '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-ac', '1',
    '-ar', '48000',
    '-c:a', 'pcm_s16le',
    wavPath,
  ];
  await runFfmpegChannelLayoutSafe(wavArgs);

  const wavDuration = await getMediaDuration(wavPath);
  // Clips cortos (< ~1m 50s) quedan automáticamente en 64k; clips largos bajan el bitrate
  // de forma proporcional para mantenerse bajo el techo duro de 1,000,000 bytes de WhatsApp.
  const rawKbps = Math.floor(((maxBytes * 8) / (wavDuration * 1000)) * 0.94);
  let bitrateKbps = Math.max(8, Math.min(64, Number.isFinite(rawKbps) ? rawKbps : 64));

  const encodeOpus = async (kbps, application = 'audio') => {
    await runFfmpeg([
      '-y',
      '-i', wavPath,
      '-c:a', 'libopus',
      '-b:a', `${kbps}k`,
      '-vbr', 'constrained',
      '-application', application,
      '-ac', '1',
      '-ar', '48000',
      '-f', 'ogg',
      outputPath,
    ]);
    return await fs.readFile(outputPath);
  };

  let buffer = await encodeOpus(bitrateKbps);

  for (let attempt = 0; attempt < 3 && buffer.length > maxBytes && bitrateKbps > 8; attempt += 1) {
    const ratio = (maxBytes * 0.92) / buffer.length;
    const nextKbps = Math.max(8, Math.min(bitrateKbps - 1, Math.floor(bitrateKbps * ratio)));
    if (nextKbps >= bitrateKbps) break;
    bitrateKbps = nextKbps;
    buffer = await encodeOpus(bitrateKbps);
  }

  if (CONFIG.audioHardLimitBytes > 0 && buffer.length > CONFIG.audioHardLimitBytes) {
    bitrateKbps = 6;
    buffer = await encodeOpus(bitrateKbps, 'voip');
  }

  const duration = await getMediaDuration(outputPath);
  return { buffer, duration, bitrateKbps };
}

async function convertImageToWebp(inputPath, outputPath, commandSpec) {
  const vf = buildVisualFilter(commandSpec, 512);
  const qualities = [WEBP_TUNING.staticQuality, ...[65, 50, 35].filter((q) => q < WEBP_TUNING.staticQuality)];
  let buffer = null;
  for (let i = 0; i < qualities.length; i += 1) {
    await runFfmpeg([
      '-y',
      '-i', inputPath,
      '-vf', vf,
      '-c:v', 'libwebp',
      '-lossless', '0',
      '-q:v', String(qualities[i]),
      '-frames:v', '1',
      outputPath,
    ]);
    buffer = await fs.readFile(outputPath);
    if (!(CONFIG.maxWebpBytes > 0 && buffer.length > CONFIG.maxWebpBytes)) {
      break;
    }
  }
  return {
    buffer,
    width: 512,
    height: 512,
  };
}

async function extractVideoStaticFrameToWebp(inputPath, outputPath, commandSpec) {
  const duration = await usableDuration(inputPath, commandSpec.endAt);
  const seekSec = duration > 2 ? 1 : (duration > 0.6 ? 0.3 : 0);
  const vf = buildVisualFilter(commandSpec, 512);

  const runWithSeek = async (seek) => {
    await runFfmpeg([
      '-y',
      ...(seek > 0 ? ['-ss', String(seek)] : []),
      '-i', inputPath,
      '-vf', vf,
      '-c:v', 'libwebp',
      '-lossless', '0',
      '-q:v', String(WEBP_TUNING.staticQuality),
      '-frames:v', '1',
      outputPath,
    ]);
    const buf = await fs.readFile(outputPath);
    if (!buf.length) throw new Error('Empty static frame WebP');
    return buf;
  };

  let buffer;
  try {
    buffer = await runWithSeek(seekSec);
  } catch {
    buffer = await runWithSeek(0);
  }

  return { buffer, width: 512, height: 512 };
}

function getCoverOwnerKey(msg) {
  const jid = msg?.key?.remoteJid;
  if (!isGroupJid(jid)) return jid;
  return normalizeUserJid(msg?.key?.participant || activeSock?.user?.id || CONFIG.botNumber || jid);
}

function getStaticCoverPath(ownerKey) {
  const hash = crypto.createHash('sha1').update(String(ownerKey)).digest('hex');
  return path.join(CONFIG.staticCoversDir, `${hash}.webp`);
}

async function readSavedStaticCover(ownerKey) {
  try {
    const buf = await fs.readFile(getStaticCoverPath(ownerKey));
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

// libwebp_anim guarda casi todos los frames como parches de lo que cambió, que dependen del frame anterior.
// Si WhatsApp se salta un frame al reproducir, los parches quedan desfasados y el sticker se ve "roto"
// en bloques. Por eso se codifica por tramos: cada tramo empieza con un frame completo, así un error
// dura como mucho un tramo (keyframeSeconds). Medido: +0-20 % de peso a la misma calidad.
function planKeyframeSegments(durationSec, fps) {
  const every = WEBP_TUNING.keyframeSeconds;
  const fpsNum = Number(fps);
  if (!(every > 0) || !(fpsNum > 0) || !(durationSec > 0)) return { segments: 1, perSegment: Infinity };
  // Se calcula por lo bajo: si sobran frames, entran en el último tramo (que no tiene fin)
  const totalFrames = Math.max(1, Math.floor(durationSec * fpsNum));
  const perSegment = Math.max(2, Math.round(every * fpsNum), Math.ceil(totalFrames / WEBP_TUNING.maxKeyframeSegments));
  return { segments: Math.max(1, Math.ceil(totalFrames / perSegment)), perSegment };
}

// Una sola lectura del video: split reparte los frames y cada tramo se codifica en paralelo.
// Después se unen los frames de todos los tramos en un solo WebP animado.
async function encodeAnimatedWebpWithKeyframes({ inputArgs, vf, encodeArgs, outputPath, durationSec, fps }) {
  if (WEBP_TUNING.fullFrames) {
    // Todos los frames completos (encoder libwebp en vez de libwebp_anim): ningún frame depende de otro,
    // así que WhatsApp no puede dejar restos aunque se salte frames. Pesa más; el bot baja calidad para compensar.
    await runFfmpeg(['-y', ...inputArgs, '-vf', vf, ...encodeArgs.map((arg) => (arg === 'libwebp_anim' ? 'libwebp' : arg)), outputPath]);
    const img = new Webp.Image();
    await img.load(outputPath);
    if (img.hasAnim) {
      // Sin mezcla: cada frame reemplaza al anterior, también en las zonas transparentes del borde
      for (const frame of img.anim.frames) frame.blend = false;
      await fs.writeFile(outputPath, await img.save(null));
    }
    return;
  }

  const { segments, perSegment } = planKeyframeSegments(durationSec, fps);
  if (segments <= 1) {
    await runFfmpeg(['-y', ...inputArgs, '-vf', vf, ...encodeArgs, outputPath]);
    return;
  }

  const parts = Array.from({ length: segments }, (_, i) => `${outputPath}.k${i}.webp`);
  const graph = [`[0:v]${vf},split=${segments}${parts.map((_, i) => `[s${i}]`).join('')}`];
  parts.forEach((_, i) => {
    const from = i * perSegment;
    // La coma escapada (\\,) evita que FFmpeg la tome como separador de filtros
    const sel = i === segments - 1 ? `gte(n\\,${from})` : `between(n\\,${from}\\,${from + perSegment - 1})`;
    graph.push(`[s${i}]select=${sel}[o${i}]`);
  });

  try {
    await runFfmpeg([
      '-y',
      ...inputArgs,
      '-filter_complex', graph.join(';'),
      ...parts.flatMap((part, i) => ['-map', `[o${i}]`, ...encodeArgs, part]),
    ]);

    let base = null;
    const frames = [];
    for (const part of parts) {
      const img = new Webp.Image();
      try {
        await img.load(part);
      } catch {
        continue; // tramo vacío (el video era un poco más corto de lo calculado)
      }
      if (!img.hasAnim || !img.anim.frames.length) continue;
      base ??= img;
      frames.push(...img.anim.frames);
    }
    if (!base) throw new Error('ningún tramo produjo frames');
    await fs.writeFile(outputPath, await base.save(null, { frames }));
  } finally {
    await Promise.all(parts.map((part) => fs.rm(part, { force: true })));
  }
}

async function convertVideoToAnimatedWebp(inputPath, outputPath, commandSpec) {
  const [mediaDuration, sourceFps] = await Promise.all([
    getMediaDuration(inputPath),
    getVideoFps(inputPath),
  ]);
  // Sin la pantalla final de TikTok (endAt), el sticker termina antes
  const endAt = commandSpec.endAt > 0 && commandSpec.endAt < mediaDuration ? commandSpec.endAt : null;
  const fullDuration = endAt ?? mediaDuration;

  const isLoop = commandSpec.strategy === 'loop';
  const requestedLoop = commandSpec.loopSeconds || CONFIG.defaultLoopSeconds;
  const requestedStart = commandSpec.loopStart || 0;
  const clipStart = isLoop && fullDuration > 2
    ? Math.min(requestedStart, Math.max(0, fullDuration - 2))
    : 0;
  const clipDuration = isLoop
    ? Math.min(requestedLoop, Math.max(1, fullDuration - clipStart))
    : fullDuration;

  const isSharp = commandSpec.strategy === 'sharp';
  const isMedium = commandSpec.strategy === 'medium';
  const isLong = commandSpec.strategy === 'fluid' || isMedium || isSharp;
  const profiles = isSharp
    ? PROFILES.sharp
    : isMedium
      ? PROFILES.medium
      : commandSpec.strategy === 'fluid'
        ? PROFILES.fluid
        : PROFILES.normal;

  const maxBytes = CONFIG.maxWebpBytes;
  const defaultCompression = isLong
    ? WEBP_TUNING.compressionLevelLong
    : WEBP_TUNING.compressionLevelNormal;

  let startIndex = 0;
  if (maxBytes > 0) {
    const matched = profiles.findIndex((p) => clipDuration <= p.maxDuration);
    startIndex = matched === -1 ? profiles.length - 1 : matched;
  }

  let passes = 0;
  // Detalle de cada pasada para el log: "320px 24fps q44 c4 → 773KB 3.9s"
  const passDetails = [];
  // Peso de cada pasada (resolución, fps, calidad) para estimar la siguiente
  const history = [];
  const formatFps = (fps) => Number(Math.max(0.5, Math.min(fps, sourceFps)).toFixed(2));

  // Estimación del peso de una pasada a partir de otra ya hecha con la misma resolución.
  // El peso crece casi proporcional a los FPS y ~2.5 % por cada punto de calidad.
  const estimateBytes = (base, fps, quality) => (
    base.buffer.length * (fps / Math.max(0.5, base.fps)) * (1 + 0.025 * (quality - base.quality))
  );

  const encodePass = async ({ scale, fps, quality, denoise, compressionLevel }) => {
    const cleanFps = formatFps(fps);
    const vf = buildVisualFilter(commandSpec, scale, cleanFps, {
      denoise: Boolean(denoise),
      softScale: WEBP_TUNING.softScaleMaxQuality > 0 && quality <= WEBP_TUNING.softScaleMaxQuality,
    });
    passes += 1;
    const passStartedAt = Date.now();

    // -t va antes de -i (opción de entrada) para que valga para la salida de cada tramo
    await encodeAnimatedWebpWithKeyframes({
      inputArgs: [
        ...(isLoop && clipStart > 0 ? ['-ss', String(clipStart)] : []),
        ...(isLoop ? ['-t', String(clipDuration)] : endAt ? ['-t', endAt.toFixed(3)] : []),
        '-i', inputPath,
      ],
      vf,
      encodeArgs: [
        '-c:v', 'libwebp_anim',
        '-loop', '0',
        '-an',
        '-fps_mode', 'passthrough',
        '-compression_level', String(compressionLevel),
        '-q:v', String(quality),
      ],
      outputPath,
      durationSec: clipDuration,
      fps: cleanFps,
    });

    const buffer = await fs.readFile(outputPath);
    passDetails.push(
      `${scale}px ${cleanFps}fps q${quality} c${compressionLevel} → ${(buffer.length / 1024).toFixed(0)}KB ${((Date.now() - passStartedAt) / 1000).toFixed(1)}s${maxBytes > 0 && buffer.length > maxBytes ? ' (excede)' : ''}`
    );
    history.push({ width: scale, fps: cleanFps, quality, denoise: Boolean(denoise), bytes: buffer.length });
    return {
      buffer,
      width: scale,
      height: scale,
      fps: cleanFps,
      quality,
      denoise: Boolean(denoise),
      passes,
      passDetails,
      ...(isLoop ? { clipDuration, clipStart } : {}),
    };
  };

  // Llenar el tope: el sticker sale con la calidad más alta que entra a su resolución y fps.
  // Si a la resolución máxima de la tabla ya sobraría para calidad alta, prueba 512 px (lienzo de WhatsApp).
  const FILL_TARGET = 0.95; // a qué parte del tope se apunta al estimar
  const FILL_DONE = 0.88;   // por encima de esto ya no vale otra pasada
  const sameShape = (a, b) => a.width === b.width && a.fps === b.fps && a.denoise === b.denoise;

  // Cuánto crece el peso por punto de calidad (en logaritmo), medido con dos pasadas reales de igual
  // resolución y fps; si no hay, ~2.5 % por punto (prudente: se queda corto antes que pasarse)
  const qualitySlope = (base) => {
    const slopeOf = (a, b) => Math.log(b.bytes / a.bytes) / (b.quality - a.quality);
    const valid = (s) => Number.isFinite(s) && s > 0;
    const clamp = (s) => Math.min(0.08, Math.max(0.008, s));
    const same = history.filter((h) => sameShape(h, base) && h.quality !== base.quality);
    if (same.length > 0) {
      const nearest = same.reduce((a, b) => (Math.abs(b.quality - base.quality) < Math.abs(a.quality - base.quality) ? b : a));
      const s = slopeOf(base, nearest);
      if (valid(s)) return clamp(s);
    }
    for (let i = history.length - 1; i > 0; i -= 1) {
      for (let j = i - 1; j >= 0; j -= 1) {
        if (sameShape(history[i], history[j]) && history[i].quality !== history[j].quality) {
          const s = slopeOf(history[j], history[i]);
          if (valid(s)) return clamp(s);
        }
      }
    }
    return 0.025;
  };
  const qualityFor = (base, targetBytes) => base.quality + Math.log(targetBytes / base.bytes) / qualitySlope(base);
  const asPoint = (r) => ({ width: r.width, fps: r.fps, quality: r.quality, denoise: r.denoise, bytes: r.buffer.length });

  const spendLeftover = async (start) => {
    let best = start;
    if (best.buffer.length >= maxBytes * FILL_DONE) return best;
    const reencode = (shape, quality) => encodePass({
      scale: shape.width,
      fps: shape.fps,
      quality,
      denoise: shape.denoise,
      compressionLevel: defaultCompression,
    });

    // 1) Más resolución, solo con contenido liviano: si a esta resolución entraría calidad alta.
    //    /nitido la prefiere antes (acepta 10 puntos menos). A 512 se aceptan hasta 8 puntos menos
    //    de calidad que la puerta: con más caída, en video real 448 sale más nítido.
    const topScale = Math.max(...profiles.map((p) => p.scale));
    const maxScale = WEBP_TUNING.maxScale;
    const gateQuality = isSharp ? WEBP_TUNING.upscaleMinQuality - 10 : WEBP_TUNING.upscaleMinQuality;
    const minQuality = gateQuality - 8;
    if (maxScale > best.width && best.width >= topScale
      && qualityFor(asPoint(best), maxBytes * FILL_TARGET) >= gateQuality) {
      // Medido: de 448 a 512 (1.31× el área) el peso sube ~1.2× a igual calidad
      const growth = ((maxScale / best.width) ** 2) ** 0.7;
      let quality = Math.min(WEBP_TUNING.boostMaxQuality, Math.floor(qualityFor(asPoint(best), (maxBytes * FILL_TARGET) / growth)));
      for (let attempt = 0; attempt < 2 && quality >= minQuality; attempt += 1) {
        const big = await reencode({ ...best, width: maxScale }, quality);
        if (big.buffer.length <= maxBytes) {
          best = big;
          break;
        }
        quality = Math.min(quality - 2, Math.floor(qualityFor(asPoint(big), maxBytes * FILL_TARGET)));
      }
    }

    // 2) Más calidad con la resolución y fps finales (hasta 2 pasadas)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (best.buffer.length >= maxBytes * FILL_DONE) break;
      // Nunca repetir una calidad que ya se pasó del tope con esta misma forma
      const failed = history.filter((h) => sameShape(h, best) && h.bytes > maxBytes).map((h) => h.quality);
      const ceiling = Math.min(WEBP_TUNING.boostMaxQuality, failed.length > 0 ? Math.min(...failed) - 1 : Infinity);
      const quality = Math.min(ceiling, Math.floor(qualityFor(asPoint(best), maxBytes * FILL_TARGET)));
      if (quality < best.quality + 2) break;
      const fuller = await reencode(best, quality);
      if (fuller.buffer.length <= maxBytes) best = fuller;
    }
    return best;
  };

  const firstProfile = profiles[startIndex];
  let lastResult = await encodePass({
    scale: firstProfile.scale,
    fps: firstProfile.fps,
    quality: firstProfile.quality,
    denoise: firstProfile.denoise,
    compressionLevel: defaultCompression,
  });

  if (maxBytes === 0) {
    return lastResult;
  }

  // Si sobra margen real, aprovecha el espacio libre subiendo FPS/calidad sin perder el resultado válido
  if (lastResult.buffer.length <= maxBytes) {
    let bestValid = lastResult;

    if (bestValid.buffer.length < maxBytes * WEBP_TUNING.upgradeProfileThreshold && startIndex > 0) {
      const upper = profiles[startIndex - 1];
      const upResult = await encodePass({
        scale: upper.scale,
        fps: upper.fps,
        quality: upper.quality,
        denoise: upper.denoise,
        compressionLevel: defaultCompression,
      });
      if (upResult.buffer.length <= maxBytes) {
        bestValid = upResult;
      }
    }

    if (bestValid.buffer.length < maxBytes * WEBP_TUNING.boostThreshold) {
      const headroom = Math.min(1.85, Math.max(1.12, (maxBytes * 0.94) / bestValid.buffer.length));
      const boostedFps = isSharp
        ? formatFps(bestValid.fps * Math.min(1.45, Math.sqrt(headroom)))
        : isMedium
          ? formatFps(bestValid.fps * Math.pow(headroom, 0.62))
          : formatFps(bestValid.fps * Math.pow(headroom, 0.72));
      const boostedQuality = isSharp
        ? Math.min(WEBP_TUNING.boostMaxQuality, Math.round(bestValid.quality + Math.max(4, (headroom - 1) * 18)))
        : isMedium
          ? Math.min(WEBP_TUNING.boostMaxQuality, Math.round(bestValid.quality + Math.max(3, (headroom - 1) * 16)))
          : Math.min(WEBP_TUNING.boostMaxQuality, Math.round(bestValid.quality + Math.max(3, (headroom - 1) * 14)));

      if (boostedFps > bestValid.fps + 0.3 || boostedQuality >= bestValid.quality + 3) {
        const boostResult = await encodePass({
          scale: bestValid.width,
          fps: boostedFps,
          quality: boostedQuality,
          denoise: bestValid.denoise,
          compressionLevel: defaultCompression,
        });

        if (boostResult.buffer.length <= maxBytes) {
          bestValid = boostResult;
        } else if (bestValid.buffer.length < maxBytes * Math.max(0.5, WEBP_TUNING.boostThreshold - 0.09)) {
          // Un único intento intermedio si el salto hacia arriba se pasó del tope
          const midFps = formatFps((bestValid.fps + boostedFps) / 2);
          const midQuality = Math.round((bestValid.quality + boostedQuality) / 2);
          if (midFps > bestValid.fps + 0.2 || midQuality > bestValid.quality + 1) {
            const midResult = await encodePass({
              scale: bestValid.width,
              fps: midFps,
              quality: midQuality,
              denoise: bestValid.denoise,
              compressionLevel: defaultCompression,
            });
            if (midResult.buffer.length <= maxBytes) {
              bestValid = midResult;
            }
          }
        }
      }
    }

    bestValid = await spendLeftover(bestValid);
    bestValid.passes = passes;
    return bestValid;
  }

  // Si el pase inicial superó el tope, baja escalones hasta entrar en presupuesto
  let prevOversized = lastResult;
  for (let i = startIndex + 1; i < profiles.length; i += 1) {
    if (lastResult.buffer.length > maxBytes * 1.8 && i + 1 < profiles.length) {
      i += 1;
    }

    const profile = profiles[i];
    prevOversized = lastResult;
    lastResult = await encodePass({
      scale: profile.scale,
      fps: profile.fps,
      quality: profile.quality,
      denoise: profile.denoise,
      compressionLevel: defaultCompression,
    });

    if (lastResult.buffer.length <= maxBytes) {
      let bestValid = lastResult;

      // Si al bajar un escalón quedó demasiado liviano, intenta rellenar una vez sin bajar resolución
      if (bestValid.buffer.length < maxBytes * Math.max(0.5, WEBP_TUNING.boostThreshold - 0.08)) {
        const midFps = formatFps(Math.min(prevOversized.fps, bestValid.fps * 1.3));
        const midQuality = Math.min(
          WEBP_TUNING.boostMaxQuality,
          Math.round((bestValid.quality + Math.max(bestValid.quality + 4, prevOversized.quality)) / 2)
        );
        // Solo vale la pena si la estimación indica que entrará bajo el tope (si no, sería una pasada perdida)
        const fitsEstimate = estimateBytes(bestValid, midFps, midQuality) <= maxBytes * 0.95;
        if (fitsEstimate && (midFps > bestValid.fps + 0.3 || midQuality >= bestValid.quality + 3)) {
          const midResult = await encodePass({
            scale: bestValid.width,
            fps: midFps,
            quality: midQuality,
            denoise: bestValid.denoise,
            // Mismo nivel configurado: el nivel 6 tardaba ~40 veces más para ~3 % menos de peso
            compressionLevel: defaultCompression,
          });
          if (midResult.buffer.length <= maxBytes) {
            bestValid = midResult;
          }
        }
      }

      bestValid = await spendLeftover(bestValid);
      bestValid.passes = passes;
      return bestValid;
    }
  }

  // Pases de rescate dinámicos para garantizar que ningún comando envíe un WebP > 1 MiB
  if (lastResult.buffer.length > maxBytes && WEBP_TUNING.rescuePasses > 0) {
    let curScale = lastResult.width;
    let curFps = lastResult.fps;
    let curQuality = lastResult.quality;

    for (let extra = 0; extra < WEBP_TUNING.rescuePasses && lastResult.buffer.length > maxBytes; extra += 1) {
      const ratio = (maxBytes * 0.88) / lastResult.buffer.length;
      if (isSharp) {
        curFps = Math.max(0.5, Number((curFps * Math.max(0.45, ratio * 0.9)).toFixed(2)));
        if (curFps <= 0.6) {
          curScale = Math.max(144, Math.floor((curScale * 0.85) / 16) * 16);
        }
        curQuality = Math.max(10, curQuality - 4);
      } else if (isMedium) {
        curFps = Math.max(1, Number((curFps * Math.max(0.5, Math.pow(ratio, 0.65))).toFixed(2)));
        curScale = Math.max(128, Math.floor((curScale * Math.max(0.8, Math.pow(ratio, 0.2))) / 16) * 16);
        curQuality = Math.max(8, curQuality - 3);
      } else {
        curFps = Math.max(1, Number((curFps * Math.max(0.55, Math.sqrt(ratio))).toFixed(2)));
        curScale = Math.max(96, Math.floor((curScale * Math.max(0.75, Math.pow(ratio, 0.25))) / 16) * 16);
        curQuality = Math.max(3, curQuality - 2);
      }

      lastResult = await encodePass({
        scale: curScale,
        fps: curFps,
        quality: curQuality,
        denoise: true,
        compressionLevel: defaultCompression,
      });
    }
  }

  lastResult.passes = passes;
  return lastResult;
}

// Hash que WhatsApp usa para enlazar un sticker con su sonido: Base64 del SHA-256 del audio en claro
// (el mismo valor que fileSha256 del audioMessage).
function computeSoundSha256(audioBuffer) {
  return crypto.createHash('sha256').update(audioBuffer).digest('base64');
}

async function addStickerExif(webpBuffer, packName, authorName, soundSha256 = null) {
  const img = new Webp.Image();
  await img.load(webpBuffer);

  const payload = {
    'sticker-pack-id': crypto.randomBytes(16).toString('hex'),
    // Vacíos = el sticker sale sin nombre de paquete ni autor
    ...(packName ? { 'sticker-pack-name': packName } : {}),
    ...(authorName ? { 'sticker-pack-publisher': authorName } : {}),
    emojis: soundSha256 ? ['🔊'] : ['✨'],
  };
  // WhatsApp Android lee "sound-sha256" del EXIF para guardar el sticker con su sonido (favoritos).
  // Si falta, al guardarlo tiene que crear una copia del sticker y, si eso falla, lo guarda sin sonido.
  // Solo acepta hasta 64 caracteres; el JSON completo debe pesar como máximo 2048 bytes.
  if (soundSha256 && soundSha256.length <= 64) {
    payload['sound-sha256'] = soundSha256;
  }

  // Cabecera TIFF little-endian con tag 0x5741 ("WA") requerida por WhatsApp
  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuffer = Buffer.from(JSON.stringify(payload), 'utf8');
  const exif = Buffer.concat([exifHeader, jsonBuffer]);
  exif.writeUIntLE(jsonBuffer.length, 14, 4);

  img.exif = exif;
  return await img.save(null);
}

async function downloadBuffer(sock, key, messageObj) {
  const maxAttempts = 2;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await withTimeout(
        downloadMediaMessage(
          { key, message: messageObj },
          'buffer',
          {},
          {
            logger,
            reuploadRequest: sock.updateMediaMessage,
          }
        ),
        CONFIG.mediaDownloadTimeoutMs,
        'descarga del archivo de WhatsApp'
      );
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err || '');
      const nonRetryable = err?.output?.statusCode === 400 || /No valid media URL/i.test(msg);
      if (attempt >= maxAttempts || nonRetryable) throw err;
      logLine('WARN', `[DESCARGA] Intento ${attempt}/${maxAttempts} falló (${msg}). Reintentando en 1.5s...`);
      await sleep(1500);
    }
  }
  throw lastErr;
}

function uploadOptions(sock) {
  return { upload: sock.waUploadToServer, mediaUploadTimeoutMs: CONFIG.mediaUploadTimeoutMs };
}

async function sendHumanTextReply(sock, jid, quotedMsg, text) {
  if (isGroupJid(jid)) {
    await warmGroupMetadata(sock, jid);
  }
  await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  await sleep(randomBetween(CONFIG.minReplyDelayMs, CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs));
  const sent = await withTimeout(
    sock.sendMessage(jid, { text }, { quoted: quotedMsg }),
    CONFIG.networkOpTimeoutMs,
    'respuesta de texto'
  );
  trackSentMessageId(sent?.key?.id);
  await sock.sendPresenceUpdate('paused', jid).catch(() => {});
}

function buildAckText(commandName, commandSpec, kind, sources, queuePos) {
  if (kind === 'tiktok') {
    const plat = commandSpec?.platform || 'TikTok';
    if (queuePos > 1) {
      return `Recibido (${commandName} · ${commandSpec.label}). En cola (#${queuePos}), descargando de ${plat} y preparando tu sticker...`;
    }
    return `Recibido (${commandName} · ${commandSpec.label}). Descargando de ${plat} y preparando tu sticker...`;
  }

  if (kind === 'sticker') {
    if (queuePos > 1) {
      return `Recibido (${commandName} · ${commandSpec.label}). En cola (#${queuePos}), en un momento te envío tu sticker...`;
    }
    return `Recibido (${commandName} · ${commandSpec.label}). Procesando tu sticker, en un momento te lo envío...`;
  }

  if (kind === 'brat') {
    const what = commandSpec ? `sticker con ${commandSpec.label}` : 'sticker de texto';
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), en un momento te envío tu ${what}...`;
    }
    return `Recibido (${commandName}). Creando tu ${what}...`;
  }

  if (kind === 'border') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), quitando bordes, en un momento te envío el sticker...`;
    }
    return `Recibido (${commandName}). Quitando bordes, en un momento te envío el sticker...`;
  }

  if (kind === 'steal') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), cambiando nombre del sticker...`;
    }
    return `Recibido (${commandName}). Cambiando nombre del sticker...`;
  }

  if (kind === 'play') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), buscando y descargando audio...`;
    }
    return `Recibido (${commandName}). Buscando y descargando audio...`;
  }

  if (kind === 'yt') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), buscando y descargando video...`;
    }
    return `Recibido (${commandName}). Buscando y descargando video...`;
  }

  if (kind === 'audio') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), extrayendo audio...`;
    }
    return `Recibido (${commandName}). Extrayendo audio...`;
  }

  if (kind === 'effect') {
    if (queuePos > 1) {
      return `Recibido (${commandName} · ${commandSpec.label}). En cola (#${queuePos}), aplicando efecto de audio...`;
    }
    return `Recibido (${commandName} · ${commandSpec.label}). Aplicando efecto de audio...`;
  }

  if (kind === 'shazam') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), identificando canción...`;
    }
    return `Recibido (${commandName}). Identificando canción...`;
  }

  if (kind === 'viewonce') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), recuperando archivo...`;
    }
    return `Recibido (${commandName}). Recuperando archivo...`;
  }

  if (kind === 'nobg') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), quitando fondo...`;
    }
    return `Recibido (${commandName}). Quitando fondo...`;
  }

  if (kind === 'toimg') {
    if (queuePos > 1) {
      return `Recibido (${commandName}). En cola (#${queuePos}), convirtiendo sticker...`;
    }
    return `Recibido (${commandName}). Convirtiendo sticker...`;
  }

  const mediaLabel = sources.mediaType === 'video'
    ? (sources.gifPlayback ? 'GIF' : 'video')
    : sources.mediaType === 'sticker' ? 'sticker' : 'imagen';
  if (queuePos > 1) {
    return `Recibido (${commandName} · ${commandSpec.label}). En cola (#${queuePos}), recortando tu ${mediaLabel}, en un momento te lo envío...`;
  }
  return `Recibido (${commandName} · ${commandSpec.label}). Recortando tu ${mediaLabel}, en un momento te lo envío...`;
}

function scheduleAckReply(msg, text) {
  // Si el resultado ya está listo y la confirmación sigue atrasada, se cancela (skip)
  // para no mandar un "recibido" después del sticker.
  const state = { skipped: false };
  const promise = new Promise((resolve) => {
    ackQueue.enqueue(async () => {
      try {
        if (state.skipped) {
          resolve(0);
          return;
        }
        const sock = await waitForActiveSock();
        if (!sock) {
          resolve(0);
          return;
        }
        const jid = msg.key.remoteJid;
        await markMessageReadIfPrivate(sock, msg);

        // En grupos: reacción ⏳ en vez de texto (la mitad de mensajes enviados por la cuenta)
        if (isGroupJid(jid) && CONFIG.groupAckMode === 'react') {
          await sleep(randomBetween(CONFIG.ackMinDelayMs, CONFIG.ackMaxDelayMs));
          if (state.skipped) {
            resolve(0);
            return;
          }
          const reactSock = (await waitForActiveSock()) || sock;
          await warmGroupMetadata(reactSock, jid);
          const sent = await withTimeout(
            reactSock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }),
            CONFIG.networkOpTimeoutMs,
            'reacción ⏳'
          );
          trackSentMessageId(sent?.key?.id);
          resolve(Date.now());
          return;
        }

        await sock.sendPresenceUpdate('composing', jid).catch(() => {});
        await sleep(randomBetween(CONFIG.ackMinDelayMs, CONFIG.ackMaxDelayMs));
        if (state.skipped) {
          await sock.sendPresenceUpdate('paused', jid).catch(() => {});
          resolve(0);
          return;
        }
        const sendSock = (await waitForActiveSock()) || sock;
        if (isGroupJid(jid)) {
          await warmGroupMetadata(sendSock, jid);
        }
        const quoteOpts = CONFIG.quoteReply ? { quoted: msg } : {};
        const sent = await withTimeout(
          sendSock.sendMessage(jid, { text }, quoteOpts),
          CONFIG.networkOpTimeoutMs,
          'mensaje de recibido'
        );
        trackSentMessageId(sent?.key?.id);
        await sendSock.sendPresenceUpdate('paused', jid).catch(() => {});
        resolve(Date.now());
      } catch (err) {
        logLine('WARN', `[ACK WARN] [${jobTag(msg)}]`, err?.message || err);
        resolve(0);
      }
    }).catch((err) => {
      // La cola cortó la tarea por tiempo: el trabajo sigue sin esperar la confirmación
      logLine('WARN', `[ACK WARN] [${jobTag(msg)}]`, err?.message || err);
      resolve(0);
    });
  });
  promise.skip = () => {
    state.skipped = true;
  };
  return promise;
}

function scheduleReaction(msg, emoji) {
  ackQueue.enqueue(async () => {
    try {
      const sock = await waitForActiveSock();
      if (!sock) return;
      const jid = msg.key.remoteJid;
      if (isGroupJid(jid)) {
        await warmGroupMetadata(sock, jid);
      }
      const sent = await withTimeout(
        sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }),
        CONFIG.networkOpTimeoutMs,
        `reacción ${emoji}`
      );
      trackSentMessageId(sent?.key?.id);
    } catch (err) {
      logLine('WARN', '[REACT WARN]', err?.message || err);
    }
  });
}

function isKnownCommand(cmd) {
  if (!cmd) return false;
  if (['/id', '/gid', ...HELP_COMMANDS, '/brat', '/dl', '/descargar', '/borderon', '/borderoff'].includes(cmd)) return true;
  if (STEAL_COMMANDS.has(cmd) || PLAY_COMMANDS.has(cmd) || YT_COMMANDS.has(cmd) || AUDIO_EXTRACT_COMMANDS.has(cmd) || SHAZAM_COMMANDS.has(cmd) || VIEW_ONCE_COMMANDS.has(cmd) || NOBG_COMMANDS.has(cmd) || TOIMG_COMMANDS.has(cmd)) return true;
  if (AUDIO_EFFECT_COMMANDS[cmd] || AUTO_MODE_TOGGLE_COMMANDS[cmd]) return true;
  if (BRAT_VOICE_COMMANDS[cmd] || BRAT_ANIM_COMMANDS.has(cmd)) return true;
  if (/^\/tktk[1-7]?$/.test(cmd) || /^\/loop[1-7]?$/.test(cmd)) return true;
  return Boolean(
    COMMANDS[cmd]
    || LONG_STICKER_COMMANDS[cmd]
    || STATIC_STICKER_COMMANDS[cmd]
    || CROP_COMMANDS[cmd]
    || BORDER_COMMANDS[cmd]
  );
}

const lastUserCommandAt = new Map();

// Ventanas deslizantes de 60 s para el tope de trabajos por minuto
const RATE_WINDOW_MS = 60_000;
const userJobTimes = new Map();
const globalJobTimes = [];
const lastLimitNoticeAt = new Map();

function pruneWindow(times, now) {
  while (times.length > 0 && now - times[0] >= RATE_WINDOW_MS) times.shift();
}

async function checkPerMinuteLimits(sock, msg, jid, isGroup) {
  const userKey = normalizeUserJid(isGroup ? (msg.key?.participant || '') : jid) || jid;
  // La cuenta del bot y el dueño no tienen tope
  if (msg.key?.fromMe) return { ok: true, userKey };
  const exempt = await isPrivateOwnerOrSelf(sock, isGroup ? (msg.key?.participant || '') : jid);
  if (exempt) return { ok: true, userKey };

  const now = Date.now();
  pruneWindow(globalJobTimes, now);
  const times = userJobTimes.get(userKey) || [];
  pruneWindow(times, now);

  if (CONFIG.maxStickersPerMinuteGlobal > 0 && globalJobTimes.length >= CONFIG.maxStickersPerMinuteGlobal) {
    return { ok: false, reason: `total ${CONFIG.maxStickersPerMinuteGlobal}/min`, userKey };
  }
  if (CONFIG.maxStickersPerMinutePerUser > 0 && times.length >= CONFIG.maxStickersPerMinutePerUser) {
    return { ok: false, reason: `usuario ${CONFIG.maxStickersPerMinutePerUser}/min`, userKey };
  }

  times.push(now);
  globalJobTimes.push(now);
  userJobTimes.set(userKey, times);
  if (userJobTimes.size > 500) {
    for (const [k, list] of userJobTimes) {
      pruneWindow(list, now);
      if (list.length === 0) userJobTimes.delete(k);
    }
  }
  return { ok: true, userKey };
}

// Reacciona 🚫 como máximo una vez por usuario por minuto (no manda texto para no sumar mensajes)
function notifyLimitOnce(msg, jid) {
  const userKey = normalizeUserJid(isGroupJid(jid) ? (msg.key?.participant || '') : jid) || jid;
  const now = Date.now();
  if (now - (lastLimitNoticeAt.get(userKey) || 0) < RATE_WINDOW_MS) return;
  lastLimitNoticeAt.set(userKey, now);
  if (lastLimitNoticeAt.size > 500) {
    for (const [k, ts] of lastLimitNoticeAt) if (now - ts >= RATE_WINDOW_MS) lastLimitNoticeAt.delete(k);
  }
  scheduleReaction(msg, '🚫');
}

async function isExemptFromGroupCooldown(sock, msg) {
  if (msg.key?.fromMe) return true;
  const participant = msg.key?.participant || msg.key?.participantPn || msg.key?.participantAlt;
  if (!participant) return false;
  return await isPrivateOwnerOrSelf(sock, participant);
}

function passesGroupUserCooldown(jid, msg) {
  if (CONFIG.groupUserCooldownMs <= 0) return true;
  const key = `${normalizeGroupJid(jid)}|${normalizeUserJid(msg.key?.participant || '')}`;
  const now = Date.now();
  const prev = lastUserCommandAt.get(key) || 0;
  if (now - prev < CONFIG.groupUserCooldownMs) return false;
  lastUserCommandAt.set(key, now);
  if (lastUserCommandAt.size > 500) {
    for (const [k, ts] of lastUserCommandAt) {
      if (now - ts >= CONFIG.groupUserCooldownMs) lastUserCommandAt.delete(k);
    }
  }
  return true;
}

async function handlePermissionCommand(msg, jid, action) {
  const norm = normalizeGroupJid(jid);
  const wasEnabled = dynamicAllowedGroups.has(norm);
  if (action === 'on') {
    dynamicAllowedGroups.add(norm);
  } else {
    dynamicAllowedGroups.delete(norm);
  }

  try {
    if (wasEnabled !== dynamicAllowedGroups.has(norm)) {
      await saveAllowedGroups();
    }
  } catch (err) {
    logLine('ERR', `[PERMISOS ERROR] No se pudo guardar allowed_groups.json: ${err?.message || err}`);
  }

  const stillEnabledByConfig = action === 'off' && isGroupEnabled(jid);
  const replyText = action === 'on'
    ? '✅ Bot activado en este grupo para todos los miembros.'
    : stillEnabledByConfig
      ? '⛔ Desactivado aquí, pero este grupo sigue en allowedGroupJids de bot.config.js.'
      : '⛔ Bot desactivado para los demás miembros de este grupo.';

  logLine('INFO', `[PERMISOS] ${action === 'on' ? 'Activado' : 'Desactivado'} en ${jid} (grupos dinámicos: ${dynamicAllowedGroups.size})`);

  sendQueue.enqueue(async () => {
    const sock = await waitForActiveSock();
    if (!sock) return;
    await warmGroupMetadata(sock, jid);
    const sent = await sock.sendMessage(jid, { text: replyText }, { quoted: msg }).catch(() => null);
    trackSentMessageId(sent?.key?.id);
  }).catch(() => {});
}

async function waitAfterAck(ackPromise, delayPromise) {
  let ackDoneAt = 0;
  if (ackPromise) {
    try {
      // El resultado ya está listo: espera la confirmación como máximo maxAckWaitMs
      ackDoneAt = await withTimeout(ackPromise, CONFIG.maxAckWaitMs, 'confirmación');
    } catch {
      ackPromise.skip?.();
      ackDoneAt = 0;
      logLine('WARN', '[ACK] La confirmación se atrasó; se envía el resultado sin esperarla.');
    }
  }
  await delayPromise;
  if (ackDoneAt) {
    const elapsed = Date.now() - ackDoneAt;
    const minGapMs = randomBetween(1000, 1800);
    if (elapsed < minGapMs) {
      await sleep(minGapMs - elapsed);
    }
  }
}

async function sendAudioSticker(
  sock,
  jid,
  quotedMsg,
  { webpBuffer, audioBuffer, durationSeconds, isAnimated, width, height }
) {
  if (isGroupJid(jid)) {
    await warmGroupMetadata(sock, jid);
  }
  const stickerMedia = await prepareWAMessageMedia(
    { sticker: webpBuffer },
    uploadOptions(sock)
  );
  const audioMedia = await prepareWAMessageMedia(
    { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus' },
    uploadOptions(sock)
  );

  // Solo los 9 campos exactos del audioMessage nativo (omitir ptt evita inconsistencias en proto2)
  const cleanAudioMessage = {
    url: audioMedia.audioMessage.url,
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: audioMedia.audioMessage.fileSha256,
    fileLength: audioMedia.audioMessage.fileLength,
    seconds: Math.max(1, Math.round(durationSeconds)),
    mediaKey: audioMedia.audioMessage.mediaKey,
    fileEncSha256: audioMedia.audioMessage.fileEncSha256,
    directPath: audioMedia.audioMessage.directPath,
    mediaKeyTimestamp: audioMedia.audioMessage.mediaKeyTimestamp,
  };

  // El "sound-sha256" escrito en el EXIF debe coincidir con el fileSha256 que se sube;
  // si no coinciden, WhatsApp no reconocerá el enlace sticker↔sonido al guardarlo.
  const uploadedSoundSha = Buffer.from(audioMedia.audioMessage.fileSha256 || []).toString('base64');
  if (uploadedSoundSha !== computeSoundSha256(audioBuffer)) {
    logLine('WARN', `[SOUND-SHA256] El hash del audio subido no coincide con el del EXIF (${uploadedSoundSha.slice(0, 12)}…)`);
  }

  const enrichedStickerMessage = {
    ...stickerMedia.stickerMessage,
    mimetype: 'image/webp',
    isAnimated,
    width,
    height,
    stickerSentTs: Date.now(),
    isAvatar: false,
    isAiSticker: false,
    isLottie: false,
    premium: 0,
    audioMessage: cleanAudioMessage,
  };

  const genOptions = { userJid: sock.user.id };
  if (CONFIG.quoteReply && quotedMsg) {
    genOptions.quoted = quotedMsg;
  }

  const waMsg = generateWAMessageFromContent(
    jid,
    {
      audioStickerMessage: {
        message: {
          stickerMessage: enrichedStickerMessage,
        },
      },
    },
    genOptions
  );

  trackSentMessageId(waMsg.key.id);
  await sock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
  cacheMediaMessageIfApplicable(waMsg, waMsg.message);
  rememberAudioSticker({
    msgId: waMsg.key.id,
    msgKey: waMsg.key,
    soundSha256: computeSoundSha256(audioBuffer),
    stickerSha256: crypto.createHash('sha256').update(webpBuffer).digest('base64'),
    audioMessage: cleanAudioMessage,
  });
}

function formatVisualLogInfo(webpResult) {
  if (!webpResult.fps) {
    return `${webpResult.width}x${webpResult.height}`;
  }
  const loopTag = webpResult.clipDuration
    ? `, loop ${webpResult.clipDuration.toFixed(1)}s${webpResult.clipStart ? `@${formatClockTime(webpResult.clipStart)}` : ''}`
    : '';
  return `${webpResult.width}x${webpResult.height} @ ${webpResult.fps}fps, q${webpResult.quality}${loopTag}, ${webpResult.passes}p`;
}

function documentMime(doc) {
  return String(doc?.mimetype || '').split(';')[0].trim().toLowerCase();
}

function isAudioDocument(doc) {
  return documentMime(doc).startsWith('audio/');
}

function isVideoDocument(doc) {
  const mime = documentMime(doc);
  return mime.startsWith('video/') || mime === 'image/gif';
}

function isWebpDocument(doc) {
  return documentMime(doc) === 'image/webp';
}

function isRasterImageDocument(doc) {
  const mime = documentMime(doc);
  return mime.startsWith('image/') && !mime.includes('svg') && mime !== 'image/gif' && mime !== 'image/webp';
}

function resolveMediaSources(msg, content) {
  const quoted = getQuotedContext(content);
  const qKey = buildQuotedKey(msg, quoted);
  const quotedMsg = quoted?.quotedMessage || null;

  if (content.videoMessage) {
    return {
      mode: 'video',
      visualSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
      audioSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
    };
  }

  if (content.documentMessage && isVideoDocument(content.documentMessage)) {
    return {
      mode: 'video',
      visualSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
      audioSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
    };
  }

  if (content.documentMessage && isWebpDocument(content.documentMessage)) {
    return {
      mode: 'sticker',
      visualSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
      audioSource: null,
    };
  }

  const directImageSource = content.imageMessage
    ? { key: msg.key, message: { imageMessage: content.imageMessage } }
    : (content.documentMessage && isRasterImageDocument(content.documentMessage)
      ? { key: msg.key, message: { documentMessage: content.documentMessage } }
      : null);

  if (directImageSource) {
    if (quotedMsg?.audioMessage) {
      return {
        mode: 'image+audio',
        visualSource: directImageSource,
        audioSource: { key: qKey, message: { audioMessage: quotedMsg.audioMessage } },
      };
    }
    if (isAudioDocument(quotedMsg?.documentMessage)) {
      return {
        mode: 'image+audio',
        visualSource: directImageSource,
        audioSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
      };
    }
    if (quotedMsg?.videoMessage) {
      return {
        mode: 'image+audio',
        visualSource: directImageSource,
        audioSource: { key: qKey, message: { videoMessage: quotedMsg.videoMessage } },
      };
    }
    if (isVideoDocument(quotedMsg?.documentMessage)) {
      return {
        mode: 'image+audio',
        visualSource: directImageSource,
        audioSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
      };
    }
    return {
      mode: 'image',
      visualSource: directImageSource,
    };
  }

  if (quotedMsg?.videoMessage) {
    return {
      mode: 'video',
      visualSource: { key: qKey, message: { videoMessage: quotedMsg.videoMessage } },
      audioSource: { key: qKey, message: { videoMessage: quotedMsg.videoMessage } },
    };
  }

  if (isVideoDocument(quotedMsg?.documentMessage)) {
    return {
      mode: 'video',
      visualSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
      audioSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
    };
  }

  if (quotedMsg?.imageMessage) {
    return {
      mode: 'image',
      visualSource: { key: qKey, message: { imageMessage: quotedMsg.imageMessage } },
    };
  }

  if (isRasterImageDocument(quotedMsg?.documentMessage)) {
    return {
      mode: 'image',
      visualSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
    };
  }

  if (isWebpDocument(quotedMsg?.documentMessage)) {
    return {
      mode: 'sticker',
      visualSource: { key: qKey, message: { documentMessage: quotedMsg.documentMessage } },
      audioSource: null,
    };
  }

  const quotedSticker = getStickerFromMessage(quotedMsg);
  if (quotedSticker) {
    const quotedStickerAudio = getStickerAudioFromMessage(quotedMsg);
    return {
      mode: 'sticker',
      visualSource: { key: qKey, message: { stickerMessage: quotedSticker } },
      audioSource: quotedStickerAudio
        ? { key: qKey, message: { audioMessage: quotedStickerAudio } }
        : null,
    };
  }

  return null;
}

function cleanStealLabel(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...cleaned].slice(0, 120).join('');
}

function parseStealArgs(fullText) {
  const rest = String(fullText || '').trim().replace(/^\S+\s*/, '');
  if (!rest) return null;
  const sepIdx = rest.indexOf('|');
  if (sepIdx !== -1) {
    return {
      packName: cleanStealLabel(rest.slice(0, sepIdx)),
      authorName: cleanStealLabel(rest.slice(sepIdx + 1)),
    };
  }
  return {
    packName: cleanStealLabel(rest),
    authorName: '',
  };
}

// Solo medios directos en el mensaje (no sigue quotedMessage) para disparar stickers por reacción
function extractDirectMediaSources(msg, content) {
  if (!msg?.key || !content) return null;

  if (content.videoMessage) {
    return {
      mode: 'video',
      visualSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
      audioSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
    };
  }
  if (content.documentMessage && isVideoDocument(content.documentMessage)) {
    return {
      mode: 'video',
      visualSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
      audioSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
    };
  }
  if (content.documentMessage && isWebpDocument(content.documentMessage)) {
    return {
      mode: 'sticker',
      visualSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
      audioSource: null,
    };
  }
  if (content.imageMessage) {
    return {
      mode: 'image',
      visualSource: { key: msg.key, message: { imageMessage: content.imageMessage } },
    };
  }
  if (content.documentMessage && isRasterImageDocument(content.documentMessage)) {
    return {
      mode: 'image',
      visualSource: { key: msg.key, message: { documentMessage: content.documentMessage } },
    };
  }
  const directSticker = getStickerFromMessage(content);
  if (directSticker) {
    const directAudio = getStickerAudioFromMessage(content);
    return {
      mode: 'sticker',
      visualSource: { key: msg.key, message: { stickerMessage: directSticker } },
      audioSource: directAudio
        ? { key: msg.key, message: { audioMessage: directAudio } }
        : null,
    };
  }
  return null;
}

const MAX_MEDIA_CACHE_ENTRIES = 1500;
const mediaMessageCache = new Map();
const MAX_VIEW_ONCE_CACHE_ENTRIES = 500;
const viewOnceCache = new Map();
const REACTION_DEDUP_MS = 15_000;
const recentReactionJobs = new Map();

function extractViewOnceInnerMessage(rawMessage, { wrappedOnly = false } = {}) {
  if (!rawMessage || typeof rawMessage !== 'object') return null;
  if (rawMessage.deviceSentMessage?.message) {
    return extractViewOnceInnerMessage(rawMessage.deviceSentMessage.message, { wrappedOnly });
  }
  if (rawMessage.ephemeralMessage?.message) {
    return extractViewOnceInnerMessage(rawMessage.ephemeralMessage.message, { wrappedOnly });
  }
  const voContainer =
    rawMessage.viewOnceMessage?.message
    || rawMessage.viewOnceMessageV2?.message
    || rawMessage.viewOnceMessageV2Extension?.message
    || null;
  if (voContainer) {
    return extractViewOnceInnerMessage(voContainer, { wrappedOnly: false });
  }

  const pickValidMedia = (mediaObj, mediaType, keyField) => {
    if (!mediaObj || typeof mediaObj !== 'object') return null;
    if (wrappedOnly && !mediaObj.viewOnce) return null;
    if (!mediaObj.mediaKey && !mediaObj.url && !mediaObj.directPath) return null;
    return { mediaType, messageObj: mediaObj, keyField };
  };

  return (
    pickValidMedia(rawMessage.imageMessage, 'image', 'imageMessage')
    || pickValidMedia(rawMessage.videoMessage, 'video', 'videoMessage')
    || pickValidMedia(rawMessage.audioMessage, 'audio', 'audioMessage')
    || null
  );
}

function cacheViewOnceMessageIfApplicable(msg) {
  const id = msg?.key?.id;
  const remoteJid = msg?.key?.remoteJid;
  if (!id || !remoteJid || shouldIgnoreJid(remoteJid) || !msg?.message) return;

  const inner = extractViewOnceInnerMessage(msg.message, { wrappedOnly: true });
  if (!inner) return;

  if (viewOnceCache.has(id)) {
    viewOnceCache.delete(id);
  } else if (viewOnceCache.size >= MAX_VIEW_ONCE_CACHE_ENTRIES) {
    const oldestKey = viewOnceCache.keys().next().value;
    if (oldestKey !== undefined) viewOnceCache.delete(oldestKey);
  }
  viewOnceCache.set(id, {
    key: msg.key,
    inner,
    chatKey: chatKeyForBlackBars(remoteJid),
    isGroup: isGroupJid(remoteJid),
  });
}

function resolveViewOnceSource(msg, content) {
  const quoted = getQuotedContext(content);
  if (!quoted?.stanzaId) return null;

  const remoteJid = msg?.key?.remoteJid;
  const cached = viewOnceCache.get(quoted.stanzaId);
  if (cached) {
    const sameScope = cached.chatKey === chatKeyForBlackBars(remoteJid);
    if (sameScope) {
      return {
        key: cached.key,
        mediaType: cached.inner.mediaType,
        mediaObj: cached.inner.messageObj,
        keyField: cached.inner.keyField,
      };
    }
  }

  const qKey = buildQuotedKey(msg, quoted);
  const directVo =
    extractViewOnceInnerMessage(quoted.rawQuotedMessage, { wrappedOnly: true })
    || extractViewOnceInnerMessage(quoted.quotedMessage, { wrappedOnly: true });
  if (directVo && qKey) {
    return {
      key: qKey,
      mediaType: directVo.mediaType,
      mediaObj: directVo.messageObj,
      keyField: directVo.keyField,
    };
  }
  return null;
}

function cacheMediaMessageIfApplicable(msg, content) {
  const id = msg?.key?.id;
  const remoteJid = msg?.key?.remoteJid;
  if (!id || !remoteJid || shouldIgnoreJid(remoteJid)) return;
  if (!extractDirectMediaSources(msg, content)) return;

  const st = getStickerFromMessage(content);
  const stAudio = getStickerAudioFromMessage(content);
  if (st && stAudio) {
    rememberAudioSticker({
      msgId: id,
      msgKey: msg.key,
      soundSha256: toBase64Bytes(stAudio.fileSha256),
      stickerSha256: toBase64Bytes(st.fileSha256),
      audioMessage: stAudio,
    });
  }

  if (mediaMessageCache.has(id)) {
    mediaMessageCache.delete(id);
  } else if (mediaMessageCache.size >= MAX_MEDIA_CACHE_ENTRIES) {
    const oldestKey = mediaMessageCache.keys().next().value;
    if (oldestKey !== undefined) mediaMessageCache.delete(oldestKey);
  }
  mediaMessageCache.set(id, {
    msg: { key: msg.key, message: msg.message },
    content,
    chatKey: chatKeyForBlackBars(remoteJid),
    isGroup: isGroupJid(remoteJid),
  });
}

function findCachedMediaForReaction(targetId, reactionJid) {
  if (!targetId) return null;
  const cached = mediaMessageCache.get(targetId);
  if (!cached) return null;
  if (cached.isGroup || isGroupJid(reactionJid)) {
    if (cached.chatKey !== chatKeyForBlackBars(reactionJid)) return null;
  }
  return cached;
}

function isDuplicateReactionTrigger(targetId, cmd, senderKey) {
  const now = Date.now();
  for (const [k, ts] of recentReactionJobs.entries()) {
    if (now - ts >= REACTION_DEDUP_MS) recentReactionJobs.delete(k);
  }
  const key = `${targetId}:${cmd}:${senderKey}`;
  const prev = recentReactionJobs.get(key);
  if (prev && now - prev < REACTION_DEDUP_MS) return true;
  recentReactionJobs.set(key, now);
  return false;
}

function resolveStaticStickerAction(msg, content, secondToken) {
  if (secondToken === 'borrar' || secondToken === 'quitar' || secondToken === 'limpiar') {
    return { action: 'delete-cover' };
  }

  const forceSaved = secondToken === 'portada' || secondToken === 'fija';
  const quoted = getQuotedContext(content);
  const qKey = buildQuotedKey(msg, quoted);

  let quotedAudio = null;
  if (quoted?.quotedMessage?.audioMessage) {
    quotedAudio = { key: qKey, message: { audioMessage: quoted.quotedMessage.audioMessage } };
  } else if (quoted?.quotedMessage?.documentMessage?.mimetype?.toLowerCase().startsWith('audio/')) {
    quotedAudio = { key: qKey, message: { documentMessage: quoted.quotedMessage.documentMessage } };
  }

  const quotedVideo = quoted?.quotedMessage?.videoMessage
    ? { key: qKey, message: { videoMessage: quoted.quotedMessage.videoMessage } }
    : null;

  const quotedImage = quoted?.quotedMessage?.imageMessage
    ? { key: qKey, message: { imageMessage: quoted.quotedMessage.imageMessage } }
    : null;

  if (content.imageMessage && (quotedAudio || quotedVideo)) {
    return {
      action: 'sticker',
      sources: {
        mode: 'image+audio',
        visualSource: { key: msg.key, message: { imageMessage: content.imageMessage } },
        audioSource: quotedAudio || quotedVideo,
      },
    };
  }

  if (content.videoMessage) {
    return {
      action: 'sticker',
      sources: {
        mode: 'video',
        visualSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
        audioSource: { key: msg.key, message: { videoMessage: content.videoMessage } },
      },
    };
  }

  if (quotedVideo && forceSaved) {
    return {
      action: 'sticker',
      sources: {
        mode: 'saved-image+audio',
        audioSource: quotedVideo,
      },
    };
  }

  if (quotedVideo) {
    return {
      action: 'sticker',
      sources: {
        mode: 'video',
        visualSource: quotedVideo,
        audioSource: quotedVideo,
      },
    };
  }

  if (quotedAudio) {
    return {
      action: 'sticker',
      sources: {
        mode: 'saved-image+audio',
        audioSource: quotedAudio,
      },
    };
  }

  if (content.imageMessage || quotedImage) {
    return {
      action: 'save-cover',
      imageSource: content.imageMessage
        ? { key: msg.key, message: { imageMessage: content.imageMessage } }
        : quotedImage,
    };
  }

  const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);
  if (quotedSticker) {
    const quotedStickerAudio = getStickerAudioFromMessage(quoted?.quotedMessage);
    return {
      action: 'sticker',
      sources: {
        mode: 'sticker',
        visualSource: { key: qKey, message: { stickerMessage: quotedSticker } },
        audioSource: quotedStickerAudio
          ? { key: qKey, message: { audioMessage: quotedStickerAudio } }
          : null,
      },
    };
  }

  return { action: 'sticker', sources: null };
}

async function handleSaveStaticCoverJob(msg, imageSource, commandName, commandSpec) {
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const coverKey = getCoverOwnerKey(msg);
  await markMessageReadIfPrivate(sock, msg);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  await fs.mkdir(CONFIG.staticCoversDir, { recursive: true });

  try {
    const imgPath = path.join(jobDir, 'cover.img');
    const webpPath = path.join(jobDir, 'cover.webp');
    const rawImage = await downloadBuffer(sock, imageSource.key, imageSource.message);
    await fs.writeFile(imgPath, rawImage);

    const coverSpec = await applyBlackBarTrim(commandSpec, imgPath, msg, { isImage: true });
    const webpResult = await convertImageToWebp(imgPath, webpPath, coverSpec);
    await fs.writeFile(getStaticCoverPath(coverKey), webpResult.buffer);

    const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
    const sendSock = (await waitForActiveSock()) || sock;
    await sendQueue.enqueue(() => sendHumanTextReply(
      sendSock,
      jid,
      msg,
      `Imagen estática permanente guardada (${commandSpec.label}).\n\nAhora responde a cualquier *audio, nota de voz o música* con *${p}fijo* (o a un video con *${p}fijo portada*) para crear el sticker con esta imagen.\nEnvía otra imagen con *${p}fijo* para cambiarla o usa *${p}fijo borrar* para quitarla.`
    ));
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} portada permanente guardada -> ${jid} (${(webpResult.buffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    logLine('ERR', `[STATIC COVER SAVE ERROR] [${jobTag(msg)}]`, err?.stack || err?.message || err);
    const errSock = (await waitForActiveSock()) || sock;
    await sendQueue.enqueue(() => sendHumanTextReply(
      errSock,
      jid,
      msg,
      'No pude guardar la imagen permanente. Revisa que el archivo no esté corrupto.'
    )).catch(() => {});
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleDeleteStaticCoverJob(msg, commandName = `${CONFIG.commandPrefixes[0] || '/'}fijo`) {
  const sock = await waitForActiveSock();
  if (!sock) return;

  const jid = msg.key.remoteJid;
  const coverKey = getCoverOwnerKey(msg);
  await markMessageReadIfPrivate(sock, msg);

  try {
    await fs.unlink(getStaticCoverPath(coverKey));
    await sendQueue.enqueue(() => sendHumanTextReply(sock, jid, msg, 'Imagen estática permanente eliminada.'));
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} portada permanente eliminada -> ${jid}`);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      await sendQueue.enqueue(() => sendHumanTextReply(sock, jid, msg, 'No tenías ninguna imagen permanente guardada.'));
    } else {
      logLine('ERR', '[STATIC COVER DELETE ERROR]', err?.message || err);
    }
  }
}

function resolveCropMediaSource(msg, content) {
  const quoted = getQuotedContext(content);

  if (content.videoMessage) {
    return {
      mediaType: 'video',
      source: { key: msg.key, message: { videoMessage: content.videoMessage } },
      mimetype: content.videoMessage.mimetype || 'video/mp4',
      gifPlayback: Boolean(content.videoMessage.gifPlayback),
    };
  }

  if (content.imageMessage) {
    return {
      mediaType: 'image',
      source: { key: msg.key, message: { imageMessage: content.imageMessage } },
      mimetype: content.imageMessage.mimetype || 'image/jpeg',
    };
  }

  if (quoted?.quotedMessage?.videoMessage) {
    const qKey = buildQuotedKey(msg, quoted);
    return {
      mediaType: 'video',
      source: { key: qKey, message: { videoMessage: quoted.quotedMessage.videoMessage } },
      mimetype: quoted.quotedMessage.videoMessage.mimetype || 'video/mp4',
      gifPlayback: Boolean(quoted.quotedMessage.videoMessage.gifPlayback),
    };
  }

  if (quoted?.quotedMessage?.imageMessage) {
    const qKey = buildQuotedKey(msg, quoted);
    return {
      mediaType: 'image',
      source: { key: qKey, message: { imageMessage: quoted.quotedMessage.imageMessage } },
      mimetype: quoted.quotedMessage.imageMessage.mimetype || 'image/jpeg',
    };
  }

  const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);
  if (quotedSticker) {
    const qKey = buildQuotedKey(msg, quoted);
    return {
      mediaType: 'sticker',
      source: { key: qKey, message: { stickerMessage: quotedSticker } },
      mimetype: 'image/webp',
    };
  }

  return null;
}

// Sticker normal o el sticker dentro de un audio-sticker
function getStickerFromMessage(message) {
  if (!message) return null;
  const inner = message.audioStickerMessage?.message
    ? unwrapMessageContent(message.audioStickerMessage.message)
    : null;
  return message.stickerMessage || inner?.stickerMessage || null;
}

function getStickerAudioFromMessage(message) {
  if (!message) return null;
  const inner = message.audioStickerMessage?.message
    ? unwrapMessageContent(message.audioStickerMessage.message)
    : null;
  const sticker = message.stickerMessage || inner?.stickerMessage || null;
  return sticker?.audioMessage || inner?.audioMessage || null;
}

// /borde: imagen enviada con el comando, o respuesta a un sticker o imagen
function resolveBorderMediaSource(msg, content) {
  if (content.imageMessage) {
    return {
      mediaType: 'image',
      source: { key: msg.key, message: { imageMessage: content.imageMessage } },
      mimetype: content.imageMessage.mimetype || 'image/jpeg',
    };
  }

  const quoted = getQuotedContext(content);
  const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);
  if (quotedSticker) {
    return {
      mediaType: 'sticker',
      source: { key: buildQuotedKey(msg, quoted), message: { stickerMessage: quotedSticker } },
      mimetype: 'image/webp',
    };
  }

  if (quoted?.quotedMessage?.imageMessage) {
    return {
      mediaType: 'image',
      source: { key: buildQuotedKey(msg, quoted), message: { imageMessage: quoted.quotedMessage.imageMessage } },
      mimetype: quoted.quotedMessage.imageMessage.mimetype || 'image/jpeg',
    };
  }

  return null;
}

async function handleStickerJob(msg, content, commandName, commandSpec, ackPromise = null, preResolved = undefined, options = {}) {
  const startedAt = Date.now();
  const { silent = false, minDelayMs = null, maxDelayMs = null } = options;
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const sources = preResolved !== undefined ? preResolved : resolveMediaSources(msg, content);

  if (!ackPromise && !silent) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!sources) {
    if (silent) return;
    if (commandSpec.strategy === 'static') {
      await sendHumanTextReply(
        sock,
        jid,
        msg,
        `Usa *${commandName}* de cualquiera de estas formas:\n• Envía o responde a un *video o sticker* para hacerlo sticker estático (conserva el audio si trae).\n• Envía una *imagen con ${commandName}* respondiendo a un *audio, nota de voz o video*.\n• Envía una *imagen sola con ${commandName}* para guardarla como portada permanente y luego responde a cualquier *audio/música* con *${p}fijo* (o a un video con *${p}fijo portada*; usa *${p}fijo borrar* para quitarla).\n\nPosiciones: ${p}fijo o ${p}fijo1 centro | ${p}fijo2 completo | ${p}fijo3 medio-arriba | ${p}fijo4 arriba | ${p}fijo5 medio-abajo | ${p}fijo6 abajo | ${p}fijo7 vertical 4:5`
      );
      return;
    }
    if (commandSpec.strategy === 'loop') {
      await sendHumanTextReply(
        sock,
        jid,
        msg,
        `Usa *${commandName}* enviando o respondiendo a un *video o GIF* (con o sin audio).\nToma un bucle corto súper fluido (${CONFIG.defaultLoopSeconds}s por defecto) y mantiene el *audio completo* si el video trae sonido.\n\nEjemplos:\n• *${p}loop* (${CONFIG.defaultLoopSeconds}s desde el inicio, centro)\n• *${p}loop2 10* (10s completo sin recorte)\n• *${p}loop 0:45* (${CONFIG.defaultLoopSeconds}s empezando en 0:45)\n• *${p}loop1 10 1:15* (10s empezando en 1:15)`
      );
      return;
    }

    const modesHelp = commandSpec.strategy
      ? `Fluido (< 1 MB): ${p}largo o ${p}largo1 centro | ${p}largo2 completo | ${p}largo3 medio-arriba | ${p}largo4 arriba | ${p}largo5 medio-abajo | ${p}largo6 abajo | ${p}largo7 vertical 4:5\nMedio (< 1 MB): ${p}medio o ${p}medio1..7\nNítido (< 1 MB): ${p}nitido o ${p}nitido1..7 (o ${p}largo1 n)`
      : `Modos: ${p}s o ${p}s1 centro | ${p}s2 completo | ${p}s3 medio-arriba | ${p}s4 arriba | ${p}s5 medio-abajo | ${p}s6 abajo | ${p}s7 vertical 4:5`;

    await sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${commandName}* enviando o respondiendo a una *imagen, sticker, GIF o video* (con o sin audio), o envía una *imagen con ${commandName}* respondiendo a un *audio o nota de voz*.\n\n${modesHelp}`
    );
    return;
  }

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const targetDelay = minDelayMs != null && maxDelayMs != null
    ? randomBetween(minDelayMs, Math.max(minDelayMs, maxDelayMs))
    : randomBetween(CONFIG.minReplyDelayMs, CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs);
  const delayPromise = sleep(targetDelay);

  // Registra este job como activo para el chat (control de presencia 'paused')
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const steps = createStepTimer();
  try {
    let webpResult;
    let audioResult = null;
    let isAnimated = false;
    let alreadyTagged = false;

    const wavPath = path.join(jobDir, 'clean.wav');
    const audioPath = path.join(jobDir, 'audio.ogg');
    const webpPath = path.join(jobDir, 'sticker.webp');

    if (sources.mode === 'video') {
      const videoPath = path.join(jobDir, 'input.mp4');
      const rawVideo = await downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message);
      await fs.writeFile(videoPath, rawVideo);
      steps.mark(`descarga (${(rawVideo.length / (1024 * 1024)).toFixed(1)} MB)`);

      const hasAudio = await hasAudioStream(videoPath);

      // Primero la pantalla final de TikTok: así la detección de bordes no muestrea esos segundos
      commandSpec = await applyTikTokOutroTrim(commandSpec, videoPath, msg);
      if (commandSpec.endAt) steps.mark('final TikTok');
      commandSpec = await applyBlackBarTrim(commandSpec, videoPath, msg);
      const audioOptions = { endAt: commandSpec.endAt || null };

      if (commandSpec.strategy === 'static') {
        isAnimated = false;
        if (hasAudio) {
          const [webpResult_, audioResult_] = await Promise.all([
            extractVideoStaticFrameToWebp(videoPath, webpPath, commandSpec),
            convertAudioToAdaptiveOggOpus(videoPath, wavPath, audioPath, undefined, audioOptions),
          ]);
          webpResult = webpResult_;
          audioResult = audioResult_;
        } else {
          webpResult = await extractVideoStaticFrameToWebp(videoPath, webpPath, commandSpec);
        }
      } else {
        isAnimated = true;
        if (hasAudio) {
          const [webpResult_, audioResult_] = await Promise.all([
            convertVideoToAnimatedWebp(videoPath, webpPath, commandSpec),
            convertAudioToAdaptiveOggOpus(videoPath, wavPath, audioPath, undefined, audioOptions),
          ]);
          webpResult = webpResult_;
          audioResult = audioResult_;
        } else {
          webpResult = await convertVideoToAnimatedWebp(videoPath, webpPath, commandSpec);
        }
      }
    } else if (sources.mode === 'image') {
      const imgPath = path.join(jobDir, 'input.img');
      const rawImage = await downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message);
      await fs.writeFile(imgPath, rawImage);
      steps.mark(`descarga (${(rawImage.length / (1024 * 1024)).toFixed(1)} MB)`);

      commandSpec = await applyBlackBarTrim(commandSpec, imgPath, msg, { isImage: true });
      isAnimated = false;
      webpResult = await convertImageToWebp(imgPath, webpPath, commandSpec);
    } else if (sources.mode === 'sticker') {
      const [rawSticker, initialAudio] = await Promise.all([
        downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message),
        sources.audioSource
          ? downloadBuffer(sock, sources.audioSource.key, sources.audioSource.message).catch((err) => {
            logLine('WARN', `[STICKER AUDIO] [${jobTag(msg)}] No se pudo descargar el audio del sticker citado (${err?.message || err}); se creará sin audio.`);
            return null;
          })
          : Promise.resolve(null),
      ]);
      let rawAudio = initialAudio;
      if (!rawAudio) {
        let webpImg = null;
        try {
          webpImg = new Webp.Image();
          await webpImg.load(rawSticker);
        } catch {
          webpImg = null;
        }
        const resolvedAudio = resolveStickerAudio({
          qKey: sources.visualSource.key,
          quotedMsg: null,
          quotedSticker: sources.visualSource.message?.stickerMessage,
          rawSticker,
          webpImg,
        });
        if (resolvedAudio.audioMessage) {
          rawAudio = await downloadBuffer(
            sock,
            resolvedAudio.audioKey || sources.visualSource.key,
            { audioMessage: resolvedAudio.audioMessage }
          ).catch((err) => {
            logLine('WARN', `[STICKER AUDIO] [${jobTag(msg)}] No se pudo descargar el audio recuperado (${err?.message || err}); se creará sin audio.`);
            return null;
          });
        }
      }
      const dlBytes = rawSticker.length + (rawAudio ? rawAudio.length : 0);
      steps.mark(`descarga (${(dlBytes / (1024 * 1024)).toFixed(1)} MB)`);

      let hasValidAudio = false;
      const rawAudioPath = path.join(jobDir, 'input.media');
      if (rawAudio && rawAudio.length > 0) {
        await fs.writeFile(rawAudioPath, rawAudio);
        hasValidAudio = await hasAudioStream(rawAudioPath);
      }

      const frames = await decodeStickerFrames(rawSticker, { animated: true });
      if (frames.pages <= 1 || commandSpec.strategy === 'static') {
        const sharp = await getSharp();
        const pngPath = path.join(jobDir, 'sticker.png');
        await sharp(frames.data.subarray(0, frames.frameBytes), {
          raw: { width: frames.width, height: frames.pageHeight, channels: 4 },
        })
          .png()
          .toFile(pngPath);

        commandSpec = await applyBlackBarTrim(commandSpec, pngPath, msg, { isImage: true });
        isAnimated = false;
        if (hasValidAudio) {
          const [webpResult_, audioResult_] = await Promise.all([
            convertImageToWebp(pngPath, webpPath, commandSpec),
            convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, audioPath),
          ]);
          webpResult = webpResult_;
          audioResult = audioResult_;
        } else {
          webpResult = await convertImageToWebp(pngPath, webpPath, commandSpec);
        }
      } else {
        isAnimated = true;
        let soundSha256 = null;
        if (hasValidAudio) {
          audioResult = await convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, audioPath);
          if (CONFIG.audioHardLimitBytes > 0 && audioResult.buffer.length > CONFIG.audioHardLimitBytes) {
            logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${commandName} -> ${jid} | audio supera el límite | ${formatJobTiming(msg, startedAt)}`);
            if (!silent) {
              await waitAfterAck(ackPromise, delayPromise);
              const sent = await (activeSock || sock).sendMessage(
                jid,
                {
                  text: `El audio supera el límite máximo configurado (${(CONFIG.audioHardLimitBytes / 1024).toFixed(0)} KB) incluso al bitrate mínimo (${(audioResult.buffer.length / 1024).toFixed(0)} KB). Recórtalo un poco e inténtalo de nuevo.`,
                },
                { quoted: msg }
              );
              trackSentMessageId(sent?.key?.id);
            }
            return;
          }
          soundSha256 = computeSoundSha256(audioResult.buffer);
        }
        const { region, fit } = stickerRegionAndFit(frames, commandSpec);
        webpResult = await buildEditedSticker(frames, region, fit, { soundSha256 });
        alreadyTagged = true;
      }
    } else if (sources.mode === 'saved-image+audio') {
      const savedCover = await readSavedStaticCover(getCoverOwnerKey(msg));
      if (!savedCover) {
        logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${commandName} -> ${jid} | sin portada guardada | ${formatJobTiming(msg, startedAt)}`);
        await waitAfterAck(ackPromise, delayPromise);
        const sent = await (activeSock || sock).sendMessage(
          jid,
          { text: `No tienes una imagen permanente guardada todavía. Envía primero una *imagen con ${p}fijo* para guardarla, o envía una *imagen con ${p}fijo* respondiendo directamente al audio.` },
          { quoted: msg }
        );
        trackSentMessageId(sent?.key?.id);
        return;
      }

      const rawAudioPath = path.join(jobDir, 'input.media');
      const rawAudio = await downloadBuffer(sock, sources.audioSource.key, sources.audioSource.message);
      await fs.writeFile(rawAudioPath, rawAudio);
      steps.mark(`descarga (${(rawAudio.length / (1024 * 1024)).toFixed(1)} MB)`);

      if (!(await hasAudioStream(rawAudioPath))) {
        logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${commandName} -> ${jid} | audio citado inválido | ${formatJobTiming(msg, startedAt)}`);
        await waitAfterAck(ackPromise, delayPromise);
        const sent = await (activeSock || sock).sendMessage(
          jid,
          { text: 'El mensaje citado no contiene audio válido.' },
          { quoted: msg }
        );
        trackSentMessageId(sent?.key?.id);
        return;
      }

      // Audio sacado de un video de TikTok: sin el sonido de la pantalla final
      if (sources.audioSource.message?.videoMessage) {
        commandSpec = await applyTikTokOutroTrim(commandSpec, rawAudioPath, msg);
        if (commandSpec.endAt) steps.mark('final TikTok');
      }

      isAnimated = false;
      webpResult = { buffer: savedCover, width: 512, height: 512 };
      audioResult = await convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, audioPath, undefined, { endAt: commandSpec.endAt || null });
    } else {
      const imgPath = path.join(jobDir, 'input.img');
      const rawAudioPath = path.join(jobDir, 'input.media');

      const [rawImage, rawAudio] = await Promise.all([
        downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message),
        downloadBuffer(sock, sources.audioSource.key, sources.audioSource.message),
      ]);

      await Promise.all([
        fs.writeFile(imgPath, rawImage),
        fs.writeFile(rawAudioPath, rawAudio),
      ]);
      steps.mark(`descarga (${((rawImage.length + rawAudio.length) / (1024 * 1024)).toFixed(1)} MB)`);

      if (!(await hasAudioStream(rawAudioPath))) {
        logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${commandName} -> ${jid} | audio citado inválido | ${formatJobTiming(msg, startedAt)}`);
        await waitAfterAck(ackPromise, delayPromise);
        const sent = await (activeSock || sock).sendMessage(
          jid,
          { text: 'El mensaje citado no contiene audio válido.' },
          { quoted: msg }
        );
        trackSentMessageId(sent?.key?.id);
        return;
      }

      // Audio sacado de un video de TikTok: sin el sonido de la pantalla final
      if (sources.audioSource.message?.videoMessage) {
        commandSpec = await applyTikTokOutroTrim(commandSpec, rawAudioPath, msg);
        if (commandSpec.endAt) steps.mark('final TikTok');
      }
      commandSpec = await applyBlackBarTrim(commandSpec, imgPath, msg, { isImage: true });

      const [webpResult_, audioResult_] = await Promise.all([
        convertImageToWebp(imgPath, webpPath, commandSpec),
        convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, audioPath, undefined, { endAt: commandSpec.endAt || null }),
      ]);
      webpResult = webpResult_;
      audioResult = audioResult_;
    }

    if (audioResult && CONFIG.audioHardLimitBytes > 0 && audioResult.buffer.length > CONFIG.audioHardLimitBytes) {
      logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${commandName} -> ${jid} | audio supera el límite | ${formatJobTiming(msg, startedAt)}`);
      if (!silent) {
        await waitAfterAck(ackPromise, delayPromise);
        const sent = await (activeSock || sock).sendMessage(
          jid,
          {
            text: `El audio supera el límite máximo configurado (${(CONFIG.audioHardLimitBytes / 1024).toFixed(0)} KB) incluso al bitrate mínimo (${(audioResult.buffer.length / 1024).toFixed(0)} KB). Recórtalo un poco e inténtalo de nuevo.`,
          },
          { quoted: msg }
        );
        trackSentMessageId(sent?.key?.id);
      }
      return;
    }

    steps.mark('conversión');
    logPassDetails(msg, commandName, webpResult);
    const taggedWebp = alreadyTagged
      ? webpResult.buffer
      : await addStickerExif(
        webpResult.buffer,
        CONFIG.packName,
        CONFIG.authorName,
        audioResult ? computeSoundSha256(audioResult.buffer) : null
      );

    if (CONFIG.webpHardLimitBytes > 0 && taggedWebp.length > CONFIG.webpHardLimitBytes) {
      logLine('WARN', `[LIMITE WEBP] [${jobTag(msg)}] ${commandName} -> ${jid} | ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | ${steps}`);
      if (!silent) {
        await waitAfterAck(ackPromise, delayPromise);
        const limitHint = isAnimated
          ? ` Prueba con *${p}loop* (bucle corto fluido) o *${p}fijo* (imagen estática).`
          : '';
        const sent = await (activeSock || sock).sendMessage(
          jid,
          {
            text: `El sticker ${isAnimated ? 'animado ' : ''}superó el límite configurado (${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB; salió en ${(taggedWebp.length / 1024).toFixed(0)} KB) incluso con compresión máxima.${limitHint}`,
          },
          { quoted: msg }
        );
        trackSentMessageId(sent?.key?.id);
      }
      return;
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (audioResult) {
      await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        audioBuffer: audioResult.buffer,
        durationSeconds: audioResult.duration,
        isAnimated,
        width: webpResult.width,
        height: webpResult.height,
      }));
    } else {
      await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        isAnimated,
        width: webpResult.width,
        height: webpResult.height,
      }));
    }
    steps.mark('envío');

    if (audioResult) {
      logLine(
        'INFO',
        `[OK] [${jobTag(msg)}] ${commandName} (${commandSpec.label}) -> ${jid} | audio ${audioResult.duration.toFixed(1)}s | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | Audio ${(audioResult.buffer.length / 1024).toFixed(0)} KB (${audioResult.bitrateKbps}k) | ${formatJobTiming(msg, startedAt)} | ${steps}`
      );
    } else {
      logLine(
        'INFO',
        `[OK] [${jobTag(msg)}] ${commandName} (${commandSpec.label}) -> ${jid} | sin audio (${isAnimated ? 'animado' : 'estático'}) | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | ${formatJobTiming(msg, startedAt)} | ${steps}`
      );
    }
  } catch (err) {
    const message = err?.message || String(err);
    let userMsg = 'No pude generar el sticker. Revisa que el archivo no esté corrupto.';
    if (message === 'STICKER_TOO_HEAVY') {
      userMsg = `El sticker resultante no entra bajo el límite de ${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB incluso con compresión máxima.`;
    } else if (message === 'STICKER_TOO_MANY_FRAMES') {
      userMsg = 'Ese sticker animado es demasiado grande para procesarlo.';
    }
    logLine('ERR', `[STICKER ERROR] [${jobTag(msg)}]`, err?.stack || message, `| ${steps}`);
    if (!silent) {
      await waitAfterAck(ackPromise, delayPromise);
      const replySock = activeSock || sock;
      const sent = await replySock
        .sendMessage(
          jid,
          { text: userMsg },
          { quoted: msg }
        )
        .catch(() => null);
      trackSentMessageId(sent?.key?.id);
    }
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleSocialUrlStickerJob(msg, parsed, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${parsed.commandName}`);
    return;
  }

  const platform = parsed.platform || 'TikTok';
  const jid = msg.key.remoteJid;
  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!parsed.url) {
    const p = parseCommandPrefix(parsed.commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
    await sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${p}tktk enlace* pegando un enlace de TikTok (o responde a un mensaje que tenga el enlace con *${p}tktk*).\n\nEjemplos:\n• *${p}tktk https://vm.tiktok.com/...*\n• *${p}tktk https://vm.tiktok.com/... 2* (sin recorte)\n• *${p}tktk https://vm.tiktok.com/... medio* (punto medio entre fluido y nítido)\n• *${p}tktk https://vm.tiktok.com/... loop* (bucle corto fluido + audio completo)\n• *${p}tktk https://vm.tiktok.com/... fijo* (imagen estática + audio completo)\n• *${p}tktk https://vm.tiktok.com/... nitido* (más nitidez, mismos FPS si entra)`
    );
    return;
  }

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);

  // Registra este job como activo para el chat (control de presencia 'paused')
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const steps = createStepTimer();
  try {
    const media = await downloadSocialMediaForSticker(parsed.url, platform, jobDir);
    steps.mark(`descarga ${platform} (${media.via})`);
    const wavPath = path.join(jobDir, 'clean.wav');
    const audioPath = path.join(jobDir, 'audio.ogg');
    const webpPath = path.join(jobDir, 'sticker.webp');

    let webpResult;
    let audioResult = null;
    let isAnimated = false;
    let spec = parsed.commandSpec;

    if (media.type === 'image') {
      isAnimated = false;
      spec = await applyBlackBarTrim(spec, media.imagePath, msg, { isImage: true });
      webpResult = await convertImageToWebp(media.imagePath, webpPath, spec);
    } else if (media.type === 'slideshow') {
      const hasAudio = Boolean(media.audioPath) && await hasAudioStream(media.audioPath);
      isAnimated = false;
      spec = await applyBlackBarTrim(spec, media.imagePath, msg, { isImage: true });
      if (hasAudio) {
        const trimOpts = {
          ...(media.audioStartAt > 0 ? { startAt: media.audioStartAt } : {}),
          ...(media.audioEndAt > 0 ? { endAt: media.audioEndAt } : {}),
        };
        const [webpResult_, audioResult_] = await Promise.all([
          convertImageToWebp(media.imagePath, webpPath, spec),
          convertAudioToAdaptiveOggOpus(media.audioPath, wavPath, audioPath, CONFIG.maxAudioBytes, trimOpts),
        ]);
        webpResult = webpResult_;
        audioResult = audioResult_;
      } else {
        webpResult = await convertImageToWebp(media.imagePath, webpPath, spec);
      }
    } else {
      const hasAudio = await hasAudioStream(media.videoPath);
      spec = await applyBlackBarTrim(spec, media.videoPath, msg, { isImage: false });

      if (spec.strategy === 'static') {
        isAnimated = false;
        if (hasAudio) {
          const [webpResult_, audioResult_] = await Promise.all([
            extractVideoStaticFrameToWebp(media.videoPath, webpPath, spec),
            convertAudioToAdaptiveOggOpus(media.videoPath, wavPath, audioPath),
          ]);
          webpResult = webpResult_;
          audioResult = audioResult_;
        } else {
          webpResult = await extractVideoStaticFrameToWebp(media.videoPath, webpPath, spec);
        }
      } else {
        isAnimated = true;
        if (hasAudio) {
          const [webpResult_, audioResult_] = await Promise.all([
            convertVideoToAnimatedWebp(media.videoPath, webpPath, spec),
            convertAudioToAdaptiveOggOpus(media.videoPath, wavPath, audioPath),
          ]);
          webpResult = webpResult_;
          audioResult = audioResult_;
        } else {
          webpResult = await convertVideoToAnimatedWebp(media.videoPath, webpPath, spec);
        }
      }
    }

    if (audioResult && CONFIG.audioHardLimitBytes > 0 && audioResult.buffer.length > CONFIG.audioHardLimitBytes) {
      logLine('WARN', `[SIN RESULTADO] [${jobTag(msg)}] ${parsed.commandName} -> ${jid} | audio de ${platform} supera el límite | ${formatJobTiming(msg, startedAt)}`);
      await waitAfterAck(ackPromise, delayPromise);
      const sent = await (activeSock || sock).sendMessage(
        jid,
        {
          text: `El audio de ese video de ${platform} supera el límite configurado (${(CONFIG.audioHardLimitBytes / 1024).toFixed(0)} KB; salió en ${(audioResult.buffer.length / 1024).toFixed(0)} KB).`,
        },
        { quoted: msg }
      );
      trackSentMessageId(sent?.key?.id);
      return;
    }

    steps.mark('conversión');
    logPassDetails(msg, parsed.commandName, webpResult);
    const taggedWebp = await addStickerExif(
      webpResult.buffer,
      CONFIG.packName,
      CONFIG.authorName,
      audioResult ? computeSoundSha256(audioResult.buffer) : null
    );

    if (CONFIG.webpHardLimitBytes > 0 && taggedWebp.length > CONFIG.webpHardLimitBytes) {
      await waitAfterAck(ackPromise, delayPromise);
      const sent = await (activeSock || sock).sendMessage(
        jid,
        {
          text: `El sticker animado de ese enlace de ${platform} superó el límite configurado (${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB; salió en ${(taggedWebp.length / 1024).toFixed(0)} KB). Prueba con un clip más corto.`,
        },
        { quoted: msg }
      );
      trackSentMessageId(sent?.key?.id);
      logLine('WARN', `[LIMITE WEBP SOCIAL] [${jobTag(msg)}] ${parsed.commandName} (${platform}) -> ${jid} | ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | ${steps}`);
      return;
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (audioResult) {
      await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        audioBuffer: audioResult.buffer,
        durationSeconds: audioResult.duration,
        isAnimated,
        width: webpResult.width,
        height: webpResult.height,
      }));
    } else {
      await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        isAnimated,
        width: webpResult.width,
        height: webpResult.height,
      }));
    }
    steps.mark('envío');
    const trimLog = media.type === 'slideshow' && (media.audioStartAt > 0 || media.audioEndAt > 0)
      ? ` · recorte ${(media.audioStartAt || 0).toFixed(1)}s–${media.audioEndAt ? `${media.audioEndAt.toFixed(1)}s` : 'fin'}`
      : '';

    if (audioResult) {
      logLine(
        'INFO',
        `[OK] [${jobTag(msg)}] ${parsed.commandName} (${platform} · ${spec.label} · ${media.via}${trimLog}) -> ${jid} | audio ${audioResult.duration.toFixed(1)}s | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | Audio ${(audioResult.buffer.length / 1024).toFixed(0)} KB (${audioResult.bitrateKbps}k) | ${formatJobTiming(msg, startedAt)} | ${steps}`
      );
    } else {
      logLine(
        'INFO',
        `[OK] [${jobTag(msg)}] ${parsed.commandName} (${platform} · ${spec.label} · ${media.via}) -> ${jid} | sin audio (${isAnimated ? 'animado' : 'estático'}) | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB (${formatVisualLogInfo(webpResult)}) | ${formatJobTiming(msg, startedAt)} | ${steps}`
      );
    }
  } catch (err) {
    const errTag = platform === 'TikTok' ? 'TIKTOK ERROR' : 'SOCIAL STICKER ERROR';
    logLine('ERR', `[${errTag}] [${jobTag(msg)}] (${platform})`, err?.stack || err?.message || err, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    const sent = await replySock
      .sendMessage(
        jid,
        { text: `No pude descargar o convertir ese enlace de ${platform}. Verifica que sea público y válido.` },
        { quoted: msg }
      )
      .catch(() => null);
    trackSentMessageId(sent?.key?.id);
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleTikTokStickerJob(msg, parsed, ackPromise = null) {
  return await handleSocialUrlStickerJob(msg, { ...parsed, platform: parsed.platform || 'TikTok' }, ackPromise);
}

async function handleCropMediaJob(msg, content, commandName, commandSpec, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const media = preResolved !== undefined ? preResolved : resolveCropMediaSource(msg, content);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!media) {
    const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${commandName}* enviando o respondiendo a una *imagen*, *video*, *GIF* o *sticker*.\n\nRecortes: ${p}r1 centro | ${p}r2 medio-arriba | ${p}r3 arriba | ${p}r4 medio-abajo | ${p}r5 abajo`
    ));
    return;
  }

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);

  // Registra este job como activo para el chat (control de presencia 'paused')
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  try {
    const rawBuffer = await downloadBuffer(sock, media.source.key, media.source.message);
    let result;

    if (media.mediaType === 'video') {
      const videoPath = path.join(jobDir, 'input.mp4');
      await fs.writeFile(videoPath, rawBuffer);
      result = await cropVideoMedia(videoPath, jobDir, commandSpec);
    } else {
      const imgPath = path.join(jobDir, 'input.img');
      await fs.writeFile(imgPath, rawBuffer);
      result = await cropImageMedia(imgPath, jobDir, commandSpec, media.mimetype);
    }

    await waitAfterAck(ackPromise, delayPromise);

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid);
    }
    const sendOptions = { ...(CONFIG.quoteReply ? { quoted: msg } : {}), mediaUploadTimeoutMs: CONFIG.mediaUploadTimeoutMs };

    if (media.mediaType === 'video') {
      const payload = {
        video: result.buffer,
        mimetype: result.mimetype,
        seconds: Math.max(1, Math.round(result.duration)),
        ...(result.width ? { width: result.width } : {}),
        ...(result.height ? { height: result.height } : {}),
        ...(media.gifPlayback ? { gifPlayback: true } : {}),
        ...(result.jpegThumbnail ? { jpegThumbnail: result.jpegThumbnail } : {}),
      };
      await sendQueue.enqueue(async () => {
        const sent = await sendSock.sendMessage(jid, payload, sendOptions);
        trackSentMessageId(sent?.key?.id);
      });
    } else {
      const payload = {
        image: result.buffer,
        mimetype: result.mimetype,
        ...(result.width ? { width: result.width } : {}),
        ...(result.height ? { height: result.height } : {}),
        ...(result.jpegThumbnail ? { jpegThumbnail: result.jpegThumbnail } : {}),
      };
      await sendQueue.enqueue(async () => {
        const sent = await sendSock.sendMessage(jid, payload, sendOptions);
        trackSentMessageId(sent?.key?.id);
      });
    }

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (${commandSpec.label}) -> ${jid} | ${media.mediaType} (${result.width || '?'}x${result.height || '?'}) | ${(result.buffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)}`
    );
  } catch (err) {
    logLine('ERR', `[CROP ERROR] [${jobTag(msg)}]`, err?.stack || err?.message || err);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock
        .sendMessage(
          jid,
          { text: 'No pude recortar el archivo. Revisa que no esté corrupto.' },
          { quoted: msg }
        )
        .catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- /brat: sticker de texto negro sobre fondo blanco (con sharp/Pango) ----------
const BRAT_SIZE = 512;
const BRAT_PADDING = 16;
const BRAT_MAX_FONT_PX = 170;
const BRAT_MIN_FONT_PX = 10; // con textos muy largos la letra se achica mucho, pero entra
const BRAT_MAX_WORDS = 500;
const BRAT_MAX_CHARS = 4_000; // tope de seguridad para textos sin espacios (no tienen "palabras")
const BRAT_TEXT_FONT = 'Arial Narrow,Liberation Sans Narrow,Roboto Condensed,Arial,sans-serif';
const BRAT_REF_PX = 100;
const BRAT_MAX_EMOJI_ONLY_PX = 320; // un texto de solo emojis se dibuja más grande
// Noto Color Emoji (Google, licencia OFL): parecida a los emojis de WhatsApp y con banderas.
// Pesa 25 MB, así que no va en el repositorio: el bot la descarga la primera vez (versión fija,
// comprobada con SHA-256). Mientras no esté, se usa la fuente de emojis del sistema.
const NOTO_EMOJI_FONT = {
  file: path.resolve('./fonts/NotoColorEmoji-Regular.ttf'),
  url: 'https://raw.githubusercontent.com/google/fonts/142c8963e7606b510c93a644c82a4c4cdeae6ef9/ofl/notocoloremoji/NotoColorEmoji-Regular.ttf',
  sha256: '4d82a18d8d95f60ba883ce242bbadbf84a576e987745dd7ba38d71c67cff2d73',
};
const BRAT_EMOJI_FONTS = [
  { file: NOTO_EMOJI_FONT.file, family: 'Noto Color Emoji' },
  { file: '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf', family: 'Noto Color Emoji' },
  { file: '/usr/share/fonts/noto/NotoColorEmoji.ttf', family: 'Noto Color Emoji' },
  { file: '/usr/share/fonts/google-noto-emoji/NotoColorEmoji.ttf', family: 'Noto Color Emoji' },
  { file: path.join(process.env.WINDIR || 'C:/Windows', 'Fonts', 'seguiemj.ttf'), family: 'Segoe UI Emoji' },
  { file: '/System/Library/Fonts/Apple Color Emoji.ttc', family: 'Apple Color Emoji' },
];
const BRAT_EMOJI_RE = /([\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]+)/gu;
let bratEmojiFont;
// Pango se queda con la primera fuente de emojis que se carga en el proceso: si /brat ya usó otra,
// Noto recién descargada se aplica al reiniciar el bot.
let bratEmojiFontUsed = false;

function getBratEmojiFont() {
  if (bratEmojiFont === undefined) bratEmojiFont = BRAT_EMOJI_FONTS.find((f) => existsSync(f.file)) || null;
  return bratEmojiFont;
}

async function ensureNotoEmojiFont() {
  if (existsSync(NOTO_EMOJI_FONT.file)) return;
  const tmpPath = `${NOTO_EMOJI_FONT.file}.descargando`;
  try {
    logLine('INFO', '[BRAT] Descargando la fuente de emojis Noto Color Emoji (25 MB, solo la primera vez)...');
    const res = await fetch(NOTO_EMOJI_FONT.url, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    if (hash !== NOTO_EMOJI_FONT.sha256) throw new Error('el archivo descargado no coincide con el esperado');
    await fs.mkdir(path.dirname(NOTO_EMOJI_FONT.file), { recursive: true });
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, NOTO_EMOJI_FONT.file);
    if (!bratEmojiFontUsed) bratEmojiFont = undefined; // se elige de nuevo en el próximo /brat
    logLine('INFO', `[BRAT] Fuente de emojis lista${bratEmojiFontUsed ? ' (se usará al reiniciar el bot)' : ''}.`);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    logLine('WARN', `[BRAT] No se pudo descargar la fuente de emojis (${err?.message || err}). Se usa la del sistema; se reintentará al reiniciar.`);
  }
}

function bratMarkup(text) {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const emoji = getBratEmojiFont();
  return emoji ? escaped.replace(BRAT_EMOJI_RE, `<span font_family="${emoji.family}">$1</span>`) : escaped;
}

// Pango trabaja en puntos: con "Fuente 10" el tamaño en píxeles es 10 * dpi / 72
// raw: true devuelve los píxeles RGBA sin comprimir (más rápido si se van a seguir editando)
async function renderBratText(markup, px, { raw = false } = {}) {
  const emoji = getBratEmojiFont();
  bratEmojiFontUsed = true;
  const sharp = await getSharp();
  const image = sharp({
    text: {
      text: markup,
      font: `${BRAT_TEXT_FONT} 10`,
      ...(emoji ? { fontfile: emoji.file } : {}),
      dpi: Math.max(1, Math.round((px * 72) / 10)),
      rgba: true,
    },
  });
  return (raw ? image.raw() : image.png()).toBuffer({ resolveWithObject: true });
}

// Para /bratvid: el texto que todavía no aparece se dibuja casi transparente (fgalpha="1"),
// así ocupa su lugar y lo que ya se ve no se mueve. Los emojis a color no respetan fgalpha:
// se cambian por un espacio de la misma fuente, para que la línea conserve su altura.
function bratHiddenMarkup(text) {
  if (!text) return '';
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const emoji = getBratEmojiFont();
  const inner = emoji ? escaped.replace(BRAT_EMOJI_RE, `<span font_family="${emoji.family}"> </span>`) : escaped;
  return `<span fgalpha="1">${inner}</span>`;
}

const graphemeSegmenter = new Intl.Segmenter('es', { granularity: 'grapheme' });
const splitGraphemes = (text) => Array.from(graphemeSegmenter.segment(text), (part) => part.segment);

function bratRevealMarkup(text, visibleChars) {
  if (visibleChars === Infinity) return bratMarkup(text);
  if (visibleChars <= 0) return bratHiddenMarkup(text);
  const chars = splitGraphemes(text);
  return bratMarkup(chars.slice(0, visibleChars).join('')) + bratHiddenMarkup(chars.slice(visibleChars).join(''));
}

async function measureBratWidth(markup, px) {
  return (await renderBratText(markup, px)).info.width;
}

const BRAT_LINE_HEIGHT = 0.8;
const BRAT_SPLIT_BELOW_PX = 72; // por debajo de esto, mejor partir una palabra larguísima que achicar todo

// tokens: [{ text, w }] o '\n'. Devuelve líneas de tokens, o null si algo no entra.
function wrapBratTokens(tokens, spaceW, maxW, splitLong) {
  const lines = [];
  let current = [];
  let currentW = 0;
  const push = (tok) => {
    const nextW = current.length ? currentW + spaceW + tok.w : tok.w;
    if (current.length && nextW > maxW) {
      lines.push({ tokens: current, paragraphEnd: false });
      current = [tok];
      currentW = tok.w;
    } else {
      current.push(tok);
      currentW = nextW;
    }
  };
  for (const tok of tokens) {
    if (tok === '\n') {
      lines.push({ tokens: current, paragraphEnd: true });
      current = [];
      currentW = 0;
      continue;
    }
    if (tok.w <= maxW) {
      push(tok);
      continue;
    }
    if (!splitLong) return null;
    // Partir en trozos parecidos que entren en una línea cada uno
    const chars = [...tok.text];
    const parts = Math.ceil(tok.w / (maxW * 0.95));
    const per = Math.ceil(chars.length / parts);
    for (let i = 0; i < chars.length; i += per) {
      const piece = chars.slice(i, i + per);
      push({ text: piece.join(''), w: (tok.w * piece.length) / chars.length });
    }
  }
  lines.push({ tokens: current, paragraphEnd: true });
  return lines;
}

// visibleOf(tok): cuántos caracteres del token se ven (Infinity = todos). Lo usa /bratvid.
function bratLineMarkup(lineTokens, spaceW, box, justify, visibleOf = null) {
  const parts = lineTokens.map((tok) => (visibleOf ? bratRevealMarkup(tok.text, visibleOf(tok)) : bratMarkup(tok.text)));
  if (!justify || lineTokens.length < 2) return parts.join(' ');
  const natural = lineTokens.reduce((sum, tok) => sum + tok.w, 0) + spaceW * (lineTokens.length - 1);
  const extraPx = Math.max(0, (box - natural) / (lineTokens.length - 1));
  // letter_spacing se mide en píxeles × 1024 (no depende del dpi)
  return parts.join(`<span letter_spacing="${Math.floor(extraPx * 1024)}"> </span>`);
}

const bratWrapLineHeight = (markup) => `<span line_height="${BRAT_LINE_HEIGHT}">${markup}</span>`;

// Elige el tamaño de letra más grande con el que el texto entra en el sticker, y reparte las líneas
async function layoutBrat(rawText) {
  const text = rawText.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim().slice(0, BRAT_MAX_CHARS);
  // Los saltos de línea que escribe la persona se respetan. Pasado el tope de palabras, se corta.
  let wordCount = 0;
  const words = text.split(/( |\n)/)
    .filter((t) => t && t !== ' ')
    .filter((t) => t === '\n' || ++wordCount <= BRAT_MAX_WORDS);
  while (words.at(-1) === '\n') words.pop();
  if (!words.some((w) => w !== '\n')) throw new Error('BRAT_EMPTY');

  const box = BRAT_SIZE - BRAT_PADDING * 2;
  const onlyEmoji = !text.replace(BRAT_EMOJI_RE, '').replace(/\s/g, '');
  const maxPx = onlyEmoji ? BRAT_MAX_EMOJI_ONLY_PX : BRAT_MAX_FONT_PX;
  const unique = [...new Set(words.filter((w) => w !== '\n'))];
  // Se miden de a 16 palabras para no llenar la cola de sharp con cientos de textos a la vez
  const refWidths = new Map();
  for (let i = 0; i < unique.length; i += 16) {
    const batch = unique.slice(i, i + 16);
    // Una palabra larguísima a 100 px no cabe en una imagen (unos 32 000 px): se mide 10 veces más chica
    const widths = await Promise.all(batch.map(async (w) => {
      const scale = w.length > 150 ? 10 : 1;
      return (await measureBratWidth(bratMarkup(w), BRAT_REF_PX / scale)) * scale;
    }));
    batch.forEach((w, j) => refWidths.set(w, widths[j]));
  }
  const refSpace = (await measureBratWidth('a a', BRAT_REF_PX)) - (await measureBratWidth('aa', BRAT_REF_PX));
  const one = await renderBratText(bratWrapLineHeight('Ág'), BRAT_REF_PX);
  const two = await renderBratText(bratWrapLineHeight('Ág\nÁg'), BRAT_REF_PX);
  const refLine = two.info.height - one.info.height; // avance de línea
  const refFirst = one.info.height;

  let chosen = null;
  for (const splitLong of [false, true]) {
    for (let px = maxPx; px >= (splitLong ? BRAT_MIN_FONT_PX : BRAT_SPLIT_BELOW_PX); px -= 2) {
      const k = px / BRAT_REF_PX;
      const tokens = words.map((w) => (w === '\n' ? '\n' : { text: w, w: refWidths.get(w) * k }));
      const lines = wrapBratTokens(tokens, refSpace * k, box, splitLong);
      if (!lines) continue;
      const height = (refFirst + refLine * (lines.length - 1)) * k;
      if (height <= box) {
        chosen = { px, lines, space: refSpace * k };
        break;
      }
    }
    if (chosen) break;
  }
  if (!chosen) throw new Error('BRAT_TOO_LONG');
  return { ...chosen, box };
}

// Sin justificar: la última línea de cada párrafo y las de una sola palabra
function bratLayoutMarkup({ lines, space, box }, visibleOf = null) {
  return bratWrapLineHeight(lines
    .map((line) => bratLineMarkup(line.tokens, space, box, !line.paragraphEnd, visibleOf))
    .join('\n'));
}

// Sticker estilo "brat": fondo blanco, texto negro, letra condensada lo más grande posible,
// líneas justificadas (menos la última de cada párrafo y las de una sola palabra), arriba a la izquierda.
async function buildBratSticker(rawText) {
  const layout = await layoutBrat(rawText);
  const { px, lines, box } = layout;
  const rendered = await renderBratText(bratLayoutMarkup(layout), px);
  const sharp = await getSharp();
  let input = rendered.data;
  if (rendered.info.width > box || rendered.info.height > box) {
    input = await sharp(input).resize(box, box, { fit: 'inside' }).png().toBuffer();
  }
  const webp = await sharp({
    create: { width: BRAT_SIZE, height: BRAT_SIZE, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  })
    .composite([{ input, left: BRAT_PADDING, top: BRAT_PADDING }])
    .webp({ quality: 90, effort: 4 })
    .toBuffer();
  return { buffer: webp, width: BRAT_SIZE, height: BRAT_SIZE, fontPx: px, lines: lines.length };
}

// ---------- /bratvid: el sticker de /brat animado, las palabras aparecen una por una ----------
const BRAT_ANIM_COMMANDS = new Set(['/bratvid', '/bratv']);
const BRAT_ANIM_MAX_STEPS = 30; // con más palabras, aparecen de a dos o tres
const BRAT_ANIM_WORD_MS = 450;
const BRAT_ANIM_LETTER_MS = 220; // una sola palabra: aparece letra por letra
const BRAT_ANIM_MAX_REVEAL_MS = 8_000; // con muchas palabras, cada paso dura menos
const BRAT_ANIM_MIN_STEP_MS = 200;
const BRAT_ANIM_HOLD_MS = 2_000; // el texto completo se queda quieto antes de repetir
const BRAT_ANIM_MAX_BYTES = 480 * 1024; // WhatsApp pide stickers animados de 500 KB como máximo
const BRAT_ANIM_QUALITIES = [85, 70, 55]; // más abajo la letra chica se ve borrosa: mejor menos pasos
const BRAT_ANIM_MIN_STEPS = 8; // pasos que se intentan mantener bajando la calidad

// Un frame de /bratvid puede quedar corrido unos píxeles respecto del texto completo: sharp recorta
// la imagen a la tinta y a los emojis que faltan no se les puede dar la misma tinta. Se busca el
// desplazamiento con el que lo que ya se ve coincide con el texto completo.
// Devuelve { dx, dy }: el píxel (x, y) del frame va en (x + dx, y + dy) del texto completo.
function findBratFrameOffset(frame, full, maxShift) {
  const fw = frame.info.width;
  const fh = frame.info.height;
  const W = full.info.width;
  const H = full.info.height;
  const points = [];
  for (let y = 0; y < fh; y += 1) {
    for (let x = 0; x < fw; x += 1) {
      const a = frame.data[(y * fw + x) * 4 + 3];
      if (a > 0) points.push(x, y, a);
    }
  }
  if (!points.length) return { dx: 0, dy: 0 };
  const score = (dx, dy, stride) => {
    let total = 0;
    for (let i = 0; i < points.length; i += 3 * stride) {
      const x = points[i] + dx;
      const y = points[i + 1] + dy;
      const a = x >= 0 && y >= 0 && x < W && y < H ? full.data[(y * W + x) * 4 + 3] : 0;
      total += Math.abs(points[i + 2] - a);
    }
    return total;
  };
  // Primero con una muestra de puntos para descartar rápido, después se revisan los mejores con todos
  const sampleStride = Math.max(1, Math.floor(points.length / 3 / 600));
  const candidates = [];
  for (let dy = -maxShift; dy <= maxShift; dy += 1) {
    for (let dx = -maxShift; dx <= maxShift; dx += 1) {
      candidates.push({ dx, dy, s: score(dx, dy, sampleStride) });
    }
  }
  candidates.sort((a, b) => a.s - b.s);
  let best = null;
  for (const c of candidates.slice(0, 8)) {
    const s = score(c.dx, c.dy, 1);
    if (!best || s < best.s) best = { dx: c.dx, dy: c.dy, s };
  }
  return best;
}

// Pasa el frame a un lienzo del mismo tamaño que el texto completo, en su lugar
function placeBratFrame(frame, full, dx, dy) {
  const W = full.info.width;
  const H = full.info.height;
  const fw = frame.info.width;
  const fh = frame.info.height;
  if (dx === 0 && dy === 0 && fw === W && fh === H) return frame.data;
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < fh; y += 1) {
    const ty = y + dy;
    if (ty < 0 || ty >= H) continue;
    const x0 = Math.max(0, -dx);
    const x1 = Math.min(fw, W - dx);
    if (x1 <= x0) continue;
    frame.data.copy(out, (ty * W + x0 + dx) * 4, (y * fw + x0) * 4, (y * fw + x1) * 4);
  }
  return out;
}

async function buildBratAnimatedSticker(rawText) {
  const layout = await layoutBrat(rawText);
  const { px, lines, box } = layout;
  const tokens = lines.flatMap((line) => line.tokens);
  tokens.forEach((tok, i) => {
    tok.index = i;
  });

  // Una sola palabra: letra por letra. Si no, palabra por palabra.
  const singleChars = tokens.length === 1 ? splitGraphemes(tokens[0].text).length : 0;
  const letterMode = singleChars >= 2 && singleChars <= BRAT_ANIM_MAX_STEPS;
  const units = letterMode ? singleChars : tokens.length;
  const visibleFor = (shown) => (tok) => (letterMode ? shown : tok.index < shown ? Infinity : 0);
  const hasEmoji = tokens.some((tok) => new RegExp(BRAT_EMOJI_RE.source, 'u').test(tok.text));

  const full = await renderBratText(bratLayoutMarkup(layout), px, { raw: true });
  const sharp = await getSharp();
  const W = full.info.width;
  const H = full.info.height;
  const fits = W <= box && H <= box;
  // Lo que más corre un frame es la parte de un emoji que sobresale de las letras (menos de 0.35 de la letra)
  const maxShift = Math.min(60, Math.ceil(px * 0.35));

  const composeFrame = async (layer) => {
    let input = sharp(layer, { raw: { width: W, height: H, channels: 4 } });
    input = fits ? input.png() : input.resize(box, box, { fit: 'inside' }).png();
    return sharp({
      create: { width: BRAT_SIZE, height: BRAT_SIZE, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .composite([{ input: await input.toBuffer(), left: BRAT_PADDING, top: BRAT_PADDING }])
      .png()
      .toBuffer();
  };
  const encodeFrame = (png, quality) => sharp(png).webp({ quality, effort: 4 }).toBuffer();
  const finalPng = await composeFrame(full.data);

  // Con mucho texto cada frame pesa más: se elige la mejor calidad con la que entran al menos
  // BRAT_ANIM_MIN_STEPS pasos en el peso máximo, y si no, menos pasos (aparecen más palabras a la vez).
  // Un frame pesa, en promedio, algo más de la mitad del último (el que tiene todo el texto).
  const wantedSteps = Math.ceil(units / Math.ceil(units / BRAT_ANIM_MAX_STEPS));
  let quality = BRAT_ANIM_QUALITIES.at(-1);
  let maxSteps = 2;
  for (const q of BRAT_ANIM_QUALITIES) {
    const finalBytes = (await encodeFrame(finalPng, q)).length;
    const fitSteps = Math.floor((BRAT_ANIM_MAX_BYTES * 0.9) / (finalBytes * 0.6));
    quality = q;
    maxSteps = Math.max(2, fitSteps);
    if (fitSteps >= Math.min(wantedSteps, BRAT_ANIM_MIN_STEPS)) break;
  }

  let stepsTarget = Math.min(wantedSteps, maxSteps);
  for (;;) {
    const perStep = Math.ceil(units / stepsTarget);
    const steps = Math.ceil(units / perStep);
    const stepMs = Math.max(
      BRAT_ANIM_MIN_STEP_MS,
      Math.min(letterMode ? BRAT_ANIM_LETTER_MS : BRAT_ANIM_WORD_MS, Math.floor(BRAT_ANIM_MAX_REVEAL_MS / steps))
    );

    const pngFrames = [];
    // Si todo aparece de una vez (un solo emoji, por ejemplo), empieza en blanco para que se note
    if (steps === 1) pngFrames.push(await composeFrame(Buffer.alloc(W * H * 4)));
    for (let step = 1; step <= steps; step += 1) {
      const shown = Math.min(units, step * perStep);
      if (shown >= units) {
        pngFrames.push(finalPng);
        continue;
      }
      const frame = await renderBratText(bratLayoutMarkup(layout, visibleFor(shown)), px, { raw: true });
      // Sin emojis ocultos, el frame tiene la misma tinta que el texto completo y no hace falta buscar
      const same = frame.info.width === W && frame.info.height === H;
      const { dx, dy } = same && !hasEmoji ? { dx: 0, dy: 0 } : findBratFrameOffset(frame, full, maxShift);
      pngFrames.push(await composeFrame(placeBratFrame(frame, full, dx, dy)));
    }

    // Todos los frames completos y sin mezcla, como en los stickers de video (ver fullFrames)
    const frames = [];
    for (let i = 0; i < pngFrames.length; i += 1) {
      frames.push(await Webp.Image.generateFrame({
        buffer: await encodeFrame(pngFrames[i], quality),
        delay: i === pngFrames.length - 1 ? BRAT_ANIM_HOLD_MS : stepMs,
        blend: false,
        dispose: false,
      }));
    }
    const buffer = await Webp.Image.save(null, { frames, width: BRAT_SIZE, height: BRAT_SIZE, loops: 0, bgColor: [255, 255, 255, 255] });

    // Si la estimación se quedó corta, se repite con menos pasos
    if (buffer.length > BRAT_ANIM_MAX_BYTES && steps > 2) {
      stepsTarget = Math.max(2, Math.floor(steps * 0.7));
      continue;
    }
    return {
      buffer,
      width: BRAT_SIZE,
      height: BRAT_SIZE,
      fontPx: px,
      lines: lines.length,
      frames: pngFrames.length,
      stepMs,
      quality,
      mode: letterMode ? 'letras' : perStep > 1 ? `de a ${perStep} palabras` : 'palabras',
    };
  }
}

// ---------- Voz para /brat-voz y compañía (EXPERIMENTAL; Piper y Kokoro) ----------
// Un proceso de Python (tts/voz_worker.py) se abre al primer pedido, deja las voces cargadas
// y se cierra tras CONFIG.ttsIdleMinutes sin pedidos. Instalación: tts/LEEME.md.
const TTS_DIR = path.resolve('./tts');
const VOICE_WORKER_SCRIPT = path.join(TTS_DIR, 'voz_worker.py');

const BRAT_VOICE_COMMANDS = {
  '/brat-voz': { voice: 'hombre', label: 'voz de hombre' },
  '/brat-hombre': { voice: 'hombre', label: 'voz de hombre' },
  '/brat-mujer': { voice: 'mujer', label: 'voz de mujer' },
  '/brat-es': { voice: 'espana', label: 'voz de España' },
  '/brat-robot': { voice: 'hombre', effect: 'robot', label: 'voz robot' },
  // Kokoro: más naturales y con acento latino (es-419), pero tardan varios segundos más
  '/brat-dora': { voice: 'dora', label: 'voz de Dora' },
  '/brat-alex': { voice: 'alex', label: 'voz de Alex' },
  '/brat-santa': { voice: 'santa', label: 'voz de Santa' },
};

// Efecto "robot" clásico: conserva la intensidad de cada frecuencia y borra la fase
const ROBOT_VOICE_FILTER = "afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75,volume=1.5";

let voiceProc = null;
let voiceStdoutBuf = '';
let voiceStderrTail = '';
let voiceNextId = 1;
let voiceIdleTimer = null;
const voicePending = new Map();

function resolveTtsPython() {
  if (CONFIG.ttsPython) return path.resolve(CONFIG.ttsPython);
  return process.platform === 'win32'
    ? path.join(TTS_DIR, 'venv', 'Scripts', 'python.exe')
    : path.join(TTS_DIR, 'venv', 'bin', 'python');
}

function failVoicePending(err) {
  for (const [id, pending] of voicePending) {
    clearTimeout(pending.timer);
    pending.reject(err);
    voicePending.delete(id);
  }
}

function startVoiceWorker() {
  const python = resolveTtsPython();
  if (!existsSync(python) || !existsSync(VOICE_WORKER_SCRIPT)) throw new Error('TTS_NOT_INSTALLED');

  const proc = spawn(python, [VOICE_WORKER_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    windowsHide: true,
  });
  try {
    os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {}
  voiceStdoutBuf = '';
  voiceStderrTail = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    voiceStdoutBuf += chunk;
    let nl;
    while ((nl = voiceStdoutBuf.indexOf('\n')) >= 0) {
      const line = voiceStdoutBuf.slice(0, nl).trim();
      voiceStdoutBuf = voiceStdoutBuf.slice(nl + 1);
      if (!line) continue;
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = voicePending.get(reply.id);
      if (!pending) continue;
      voicePending.delete(reply.id);
      clearTimeout(pending.timer);
      if (reply.ok) pending.resolve();
      else pending.reject(new Error(`TTS_FAILED: ${reply.error || 'sin detalle'}`));
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => {
    voiceStderrTail = (voiceStderrTail + chunk).slice(-2000);
  });
  const onEnd = (reason) => {
    if (voiceProc === proc) voiceProc = null;
    if (voicePending.size) {
      const detail = voiceStderrTail.trim().split('\n').slice(-3).join(' | ');
      logLine('ERR', `[VOZ] El proceso de voz terminó (${reason})${detail ? `: ${detail}` : ''}`);
      failVoicePending(new Error('TTS_WORKER_EXIT'));
    }
  };
  proc.on('exit', (code) => onEnd(`código ${code}`));
  proc.on('error', (err) => onEnd(err?.message || String(err)));
  voiceProc = proc;
  logLine('INFO', '[VOZ] Proceso de voz iniciado');
}

function stopVoiceWorker() {
  if (voiceIdleTimer) {
    clearTimeout(voiceIdleTimer);
    voiceIdleTimer = null;
  }
  const proc = voiceProc;
  voiceProc = null;
  if (!proc) return;
  try {
    proc.stdin.end(); // el proceso termina solo al ver el fin de la entrada
  } catch {}
  setTimeout(() => {
    try {
      proc.kill();
    } catch {}
  }, 5_000).unref();
}

function scheduleVoiceIdleStop() {
  if (voiceIdleTimer) clearTimeout(voiceIdleTimer);
  voiceIdleTimer = setTimeout(() => {
    voiceIdleTimer = null;
    if (voicePending.size === 0 && voiceProc) {
      logLine('INFO', '[VOZ] Proceso de voz cerrado por inactividad');
      stopVoiceWorker();
    }
  }, CONFIG.ttsIdleMinutes * 60_000);
  voiceIdleTimer.unref();
}

// "piper:es_MX-ald-medium" o "kokoro:ef_dora" -> pedido para tts/voz_worker.py
function buildVoiceRequest(voiceKey, text, outWavPath) {
  const spec = String(CONFIG.ttsVoices[voiceKey] || '');
  const sep = spec.indexOf(':');
  const engine = sep > 0 ? spec.slice(0, sep) : 'piper';
  const name = sep > 0 ? spec.slice(sep + 1) : spec;
  if (!name) throw new Error('TTS_VOICE_MISSING');
  if (engine === 'kokoro') {
    const model = path.resolve(CONFIG.kokoroModel);
    const voices = path.resolve(CONFIG.kokoroVoicesFile);
    if (!existsSync(model) || !existsSync(voices)) throw new Error('TTS_VOICE_MISSING');
    return {
      engine,
      text: text.slice(0, CONFIG.kokoroMaxChars),
      model,
      voices,
      voice: name,
      lang: CONFIG.kokoroLang,
      out: outWavPath,
    };
  }
  const model = path.resolve(CONFIG.ttsVoicesDir, `${name}.onnx`);
  if (!existsSync(model) || !existsSync(`${model}.json`)) throw new Error('TTS_VOICE_MISSING');
  return { engine: 'piper', text, model, out: outWavPath };
}

async function synthesizeSpeech(text, voiceKey, outWavPath) {
  const request = buildVoiceRequest(voiceKey, text, outWavPath);
  if (!voiceProc) startVoiceWorker();
  if (voiceIdleTimer) clearTimeout(voiceIdleTimer);

  const id = voiceNextId++;
  const proc = voiceProc;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        voicePending.delete(id);
        reject(new Error('TTS_TIMEOUT'));
        // Un proceso trabado no se reutiliza: el próximo pedido abre uno nuevo
        if (voiceProc === proc) stopVoiceWorker();
      }, CONFIG.ttsTimeoutMs);
      voicePending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  } finally {
    scheduleVoiceIdleStop();
  }
}

// Lo que se lee en voz alta: sin emojis y con los saltos de línea como pausas
function bratSpokenText(text) {
  return text
    .replace(BRAT_EMOJI_RE, ' ')
    .replace(/\s*\n\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CONFIG.ttsMaxChars);
}

process.on('exit', () => {
  try {
    voiceProc?.kill();
  } catch {}
});

// ---------- Recorte de stickers (/r1–/r5) y quitar bordes (/borde) con sharp ----------
const STICKER_BOX_SAMPLE_FRAMES = 30;
const STICKER_ALPHA_EMPTY = 15;
const STICKER_WHITE_MIN = 235;
const STICKER_BORDER_RATIO = 0.97;
const STICKER_MIN_BOX = 16;
const STICKER_MAX_RAW_BYTES = 600 * 1024 * 1024;

async function decodeStickerFrames(inputBuffer, { animated }) {
  const sharp = await getSharp();
  const pipeline = animated ? sharp(inputBuffer, { animated: true }) : sharp(inputBuffer).rotate();
  const meta = animated ? await sharp(inputBuffer, { animated: true }).metadata() : null;

  const estPages = Math.max(1, meta?.pages || 1);
  const estBytes = (meta?.width || 0) * (meta?.pageHeight || meta?.height || 0) * estPages * 4;
  if (estBytes > STICKER_MAX_RAW_BYTES) {
    throw new Error('STICKER_TOO_MANY_FRAMES');
  }

  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pages = Math.max(1, info.pages || 1);
  const width = info.width;
  const pageHeight = pages > 1 ? (info.pageHeight || Math.floor(info.height / pages)) : info.height;
  const frameBytes = width * pageHeight * 4;
  if (info.channels !== 4 || frameBytes * pages !== data.length) {
    throw new Error(`Decodificación inesperada (${width}x${pageHeight}x${pages}, ${info.channels} canales)`);
  }

  const rawDelay = Array.isArray(meta?.delay) ? meta.delay : [];
  const delay = Array.from({ length: pages }, (_, i) => {
    const d = Number(rawDelay[i]);
    return Number.isFinite(d) && d > 0 ? d : 100;
  });

  return { data, width, pageHeight, pages, frameBytes, delay };
}

function sampleFrameIndices(pages) {
  if (pages <= STICKER_BOX_SAMPLE_FRAMES) return Array.from({ length: pages }, (_, i) => i);
  const out = new Set();
  for (let i = 0; i < STICKER_BOX_SAMPLE_FRAMES; i += 1) {
    out.add(Math.round((i * (pages - 1)) / (STICKER_BOX_SAMPLE_FRAMES - 1)));
  }
  return [...out];
}

// Caja del contenido no transparente de un frame
function frameBoxTransparent(data, offset, w, h) {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    const rowStart = offset + y * w * 4;
    for (let x = 0; x < w; x += 1) {
      if (data[rowStart + x * 4 + 3] > STICKER_ALPHA_EMPTY) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { left: minX, top: minY, right: maxX, bottom: maxY };
}

// Escanea desde los 4 bordes hacia adentro quitando filas/columnas casi blancas o transparentes;
// se detiene en el contenido real, así no toca blancos internos (ojos, dientes, ropa).
function frameBoxWhiteBorder(data, offset, w, h) {
  const isBg = (i) => (
    data[i + 3] <= STICKER_ALPHA_EMPTY
    || (data[i] >= STICKER_WHITE_MIN && data[i + 1] >= STICKER_WHITE_MIN && data[i + 2] >= STICKER_WHITE_MIN)
  );
  const rowIsBorder = (y, x0, x1) => {
    let bg = 0;
    const base = offset + y * w * 4;
    for (let x = x0; x <= x1; x += 1) if (isBg(base + x * 4)) bg += 1;
    return bg >= (x1 - x0 + 1) * STICKER_BORDER_RATIO;
  };
  const colIsBorder = (x, y0, y1) => {
    let bg = 0;
    for (let y = y0; y <= y1; y += 1) if (isBg(offset + (y * w + x) * 4)) bg += 1;
    return bg >= (y1 - y0 + 1) * STICKER_BORDER_RATIO;
  };

  let top = 0;
  while (top < h && rowIsBorder(top, 0, w - 1)) top += 1;
  if (top >= h) return null;
  let bottom = h - 1;
  while (bottom > top && rowIsBorder(bottom, 0, w - 1)) bottom -= 1;
  let left = 0;
  while (left < w && colIsBorder(left, top, bottom)) left += 1;
  if (left >= w) return null;
  let right = w - 1;
  while (right > left && colIsBorder(right, top, bottom)) right -= 1;
  return { left, top, right, bottom };
}

// Unión de cajas entre frames muestreados (evita que el recorte "vibre" en animados)
function findStableContentBox(frames, mode) {
  const { data, width, pageHeight, frameBytes, pages } = frames;
  const finder = mode === 'white-border' ? frameBoxWhiteBorder : frameBoxTransparent;
  let union = null;
  for (const idx of sampleFrameIndices(pages)) {
    const box = finder(data, idx * frameBytes, width, pageHeight);
    if (!box) continue;
    if (!union) {
      union = { ...box };
    } else {
      union.left = Math.min(union.left, box.left);
      union.top = Math.min(union.top, box.top);
      union.right = Math.max(union.right, box.right);
      union.bottom = Math.max(union.bottom, box.bottom);
    }
  }

  const full = { left: 0, top: 0, width, height: pageHeight };
  if (!union) return full;
  const boxW = union.right - union.left + 1;
  const boxH = union.bottom - union.top + 1;
  if (boxW < STICKER_MIN_BOX || boxH < STICKER_MIN_BOX) return full;
  return { left: union.left, top: union.top, width: boxW, height: boxH };
}

function squareRegionFromBox(box, yFactor) {
  const side = Math.min(box.width, box.height);
  return {
    left: box.left + Math.round((box.width - side) / 2),
    top: box.top + Math.round((box.height - side) * yFactor),
    width: side,
    height: side,
  };
}

function portraitRegionFromBox(box, aspectW = 4, aspectH = 5, yFactor = 0.5) {
  const targetW = Math.max(1, Math.min(box.width, Math.floor((box.height * aspectW) / aspectH)));
  const targetH = Math.max(1, Math.min(box.height, Math.floor((box.width * aspectH) / aspectW)));
  return {
    left: box.left + Math.round((box.width - targetW) / 2),
    top: box.top + Math.round((box.height - targetH) * yFactor),
    width: targetW,
    height: targetH,
  };
}

function stickerRegionAndFit(frames, commandSpec) {
  const box = findStableContentBox(frames, 'transparent');
  if (commandSpec.mode === 'full') {
    return { region: box, fit: 'contain' };
  }
  if (commandSpec.mode === 'portrait') {
    return {
      region: portraitRegionFromBox(box, commandSpec.aspectW || 4, commandSpec.aspectH || 5, commandSpec.yFactor ?? 0.5),
      fit: 'contain',
    };
  }
  return {
    region: squareRegionFromBox(box, commandSpec.yFactor ?? 0.5),
    fit: 'fill',
  };
}

async function renderStickerFrames(frames, region, size, fit) {
  const sharp = await getSharp();
  const { data, width, pageHeight, pages, frameBytes } = frames;
  const outFrameBytes = size * size * 4;
  const out = Buffer.alloc(outFrameBytes * pages);
  for (let p = 0; p < pages; p += 1) {
    const frameBuf = data.subarray(p * frameBytes, (p + 1) * frameBytes);
    const rendered = await sharp(frameBuf, { raw: { width, height: pageHeight, channels: 4 } })
      .extract(region)
      .resize(size, size, { fit, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .ensureAlpha()
      .raw()
      .toBuffer();
    rendered.copy(out, p * outFrameBytes);
  }
  return out;
}

async function encodeStickerRaw(raw, size, frames, quality) {
  const sharp = await getSharp();
  const animated = frames.pages > 1;
  return await sharp(raw, {
    raw: {
      width: size,
      height: size * frames.pages,
      channels: 4,
      ...(animated ? { pageHeight: size } : {}),
    },
  })
    .webp({ quality, effort: 4, ...(animated ? { loop: 0, delay: frames.delay } : {}) })
    .toBuffer();
}

// Recodifica bajando calidad (y escala si es animado) hasta entrar bajo los límites de WhatsApp
async function buildEditedSticker(frames, region, fit, { soundSha256 = null } = {}) {
  const animated = frames.pages > 1;
  const hardLimit = CONFIG.webpHardLimitBytes;
  const target = CONFIG.maxWebpBytes > 0 ? CONFIG.maxWebpBytes : hardLimit;
  const sizes = animated ? [512, 448, 384, 320, 256] : [512];
  const qualities = animated
    ? [80, 65, 50, 38, 28]
    : [Math.max(WEBP_TUNING.staticQuality, 50), 65, 50, 35];

  let smallest = null;
  for (let si = 0; si < sizes.length; si += 1) {
    const size = sizes[si];
    const raw = await renderStickerFrames(frames, region, size, fit);
    let lastLen = 0;
    for (let qi = 0; qi < qualities.length; qi += 1) {
      const quality = qualities[qi];
      const encoded = await encodeStickerRaw(raw, size, frames, quality);
      if (target > 0 && encoded.length > target) {
        if (!smallest || encoded.length < smallest) smallest = encoded.length;
        lastLen = encoded.length;
        // Muy por encima del tope: salta un escalón de calidad para no perder tiempo
        if (encoded.length > target * 2 && qi + 2 < qualities.length) qi += 1;
        continue;
      }
      const tagged = await addStickerExif(encoded, CONFIG.packName, CONFIG.authorName, soundSha256);
      if (hardLimit > 0 && tagged.length > hardLimit) {
        if (!smallest || tagged.length < smallest) smallest = tagged.length;
        continue;
      }
      return { buffer: tagged, width: size, height: size, quality, pages: frames.pages, isAnimated: animated };
    }
    // Si ni la calidad mínima se acercó al tope, salta una escala
    if (lastLen > target * 1.6 && si + 2 < sizes.length) si += 1;
  }
  const err = new Error('STICKER_TOO_HEAVY');
  err.smallestBytes = smallest;
  throw err;
}

async function sendPlainSticker(sock, jid, quotedMsg, { webpBuffer, isAnimated, width, height }) {
  if (isGroupJid(jid)) {
    await warmGroupMetadata(sock, jid);
  }
  const stickerMedia = await prepareWAMessageMedia(
    { sticker: webpBuffer },
    uploadOptions(sock)
  );
  const genOptions = { userJid: sock.user.id };
  if (CONFIG.quoteReply && quotedMsg) {
    genOptions.quoted = quotedMsg;
  }
  const waMsg = generateWAMessageFromContent(
    jid,
    {
      stickerMessage: {
        ...stickerMedia.stickerMessage,
        mimetype: 'image/webp',
        isAnimated,
        width,
        height,
        stickerSentTs: Date.now(),
        isAvatar: false,
        isAiSticker: false,
        isLottie: false,
      },
    },
    genOptions
  );
  trackSentMessageId(waMsg.key.id);
  await sock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
  cacheMediaMessageIfApplicable(waMsg, waMsg.message);
}

// mode: 'square' (/r1–/r5 sobre sticker) o 'border' (/borde)
async function handleStickerEditJob(msg, commandName, commandSpec, media, mode, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!media) {
    const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${commandName}* respondiendo a un *sticker* (estático o animado) o enviando/respondiendo a una *imagen*.\nQuita los bordes blancos y lo devuelve como sticker 512×512.\n\nPara recorte cuadrado de stickers usa *${p}r1*–*${p}r5*.`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));

  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  try {
    const rawBuffer = await downloadBuffer(sock, media.source.key, media.source.message);
    const frames = await decodeStickerFrames(rawBuffer, { animated: media.mediaType === 'sticker' });

    let region;
    let fit;
    if (mode === 'square') {
      const box = findStableContentBox(frames, 'transparent');
      region = squareRegionFromBox(box, commandSpec.yFactor ?? 0.5);
      fit = 'fill';
    } else {
      region = findStableContentBox(frames, 'white-border');
      fit = 'contain';
    }

    const result = await buildEditedSticker(frames, region, fit);

    await waitAfterAck(ackPromise, delayPromise);
    const sendSock = (await waitForActiveSock()) || sock;
    await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
      webpBuffer: result.buffer,
      isAnimated: result.isAnimated,
      width: result.width,
      height: result.height,
    }));

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (${commandSpec.label}) -> ${jid} | ${media.mediaType} ${frames.width}x${frames.pageHeight}${frames.pages > 1 ? ` · ${frames.pages} frames` : ''} | región ${region.width}x${region.height}@${region.left},${region.top} -> ${result.width}x${result.height} q${result.quality} | ${(result.buffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)}`
    );
  } catch (err) {
    const message = err?.message || String(err);
    let userMsg = mode === 'square'
      ? 'No pude recortar ese sticker. Revisa que no esté corrupto.'
      : 'No pude quitar los bordes. Revisa que el archivo no esté corrupto.';
    if (message === 'STICKER_TOO_HEAVY') {
      userMsg = `El sticker resultante no entra bajo el límite de ${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB incluso con compresión máxima.`;
    } else if (message === 'STICKER_TOO_MANY_FRAMES') {
      userMsg = 'Ese sticker animado es demasiado grande para procesarlo.';
    }
    logLine('ERR', `[STICKER EDIT ERROR] [${jobTag(msg)}] ${commandName}:`, err?.stack || message);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
  }
}

async function handleStealStickerJob(msg, content, commandName, stealArgs, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const quoted = getQuotedContext(content);
  const qKey = buildQuotedKey(msg, quoted);
  const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!quotedSticker || !stealArgs) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Responde a un *sticker* (quieto, animado o con sonido) con:\n• *${p}robar Nombre* (solo nombre de paquete, sin autor)\n• *${p}robar Nombre | Autor* (nombre de paquete y autor)\n• *${p}robar |* (quita nombre y autor)`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  let jobDir = null;
  const steps = createStepTimer();
  try {
    const rawSticker = await downloadBuffer(sock, qKey, { stickerMessage: quotedSticker });

    const img = new Webp.Image();
    await img.load(rawSticker);
    const isAnimated = Boolean(img.hasAnim);
    const width = img.width || quotedSticker.width || 512;
    const height = img.height || quotedSticker.height || 512;

    const resolvedAudio = resolveStickerAudio({
      qKey,
      quotedMsg: quoted?.quotedMessage,
      quotedSticker,
      rawSticker,
      webpImg: img,
    });

    if (!resolvedAudio.audioMessage && resolvedAudio.exifSoundSha) {
      steps.mark(`descarga (${(rawSticker.length / 1024).toFixed(0)} KB)`);
      logLine('WARN', `[ROBAR AUDIO] [${jobTag(msg)}] Sticker con sound-sha256 (${resolvedAudio.exifSoundSha.slice(0, 12)}…) sin audio en cita ni en caché.`);
      await waitAfterAck(ackPromise, delayPromise);
      const replySock = activeSock || sock;
      await sendQueue.enqueue(async () => {
        const sent = await replySock.sendMessage(
          jid,
          {
            text: `Ese sticker tiene sonido, pero WhatsApp quita el audio al citarlo cuando el bot no lo ha visto antes. Reenvía el sticker con sonido al chat y vuelve a responderle con *${commandName}* para cambiarle el nombre conservando el audio.`,
          },
          { quoted: msg }
        ).catch(() => null);
        trackSentMessageId(sent?.key?.id);
      });
      return;
    }

    let rawAudio = null;
    if (resolvedAudio.audioMessage) {
      rawAudio = await downloadBuffer(
        sock,
        resolvedAudio.audioKey || qKey,
        { audioMessage: resolvedAudio.audioMessage }
      ).catch((err) => {
        logLine('WARN', `[ROBAR AUDIO] [${jobTag(msg)}] No se pudo descargar el audio del sticker citado (${err?.message || err}); se renombrará sin audio.`);
        return null;
      });
    }
    steps.mark(`descarga (${((rawSticker.length + (rawAudio ? rawAudio.length : 0)) / 1024).toFixed(0)} KB)`);

    let audioResult = null;
    if (rawAudio && rawAudio.length > 0) {
      const audioMime = String(resolvedAudio.audioMessage?.mimetype || '').toLowerCase();
      const isOgg = rawAudio.subarray(0, 4).toString('ascii') === 'OggS' || audioMime.includes('ogg') || audioMime.includes('opus');
      if (isOgg && (CONFIG.audioHardLimitBytes <= 0 || rawAudio.length <= CONFIG.audioHardLimitBytes)) {
        audioResult = {
          buffer: rawAudio,
          duration: Math.max(1, Number(resolvedAudio.audioMessage?.seconds) || 1),
          bitrateKbps: 'orig',
        };
      } else {
        jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
        await fs.mkdir(jobDir, { recursive: true });
        const rawAudioPath = path.join(jobDir, 'input.media');
        const wavPath = path.join(jobDir, 'clean.wav');
        const oggPath = path.join(jobDir, 'audio.ogg');
        await fs.writeFile(rawAudioPath, rawAudio);
        if (await hasAudioStream(rawAudioPath)) {
          audioResult = await convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, oggPath);
        }
      }
    }

    const soundSha256 = audioResult ? computeSoundSha256(audioResult.buffer) : null;
    const taggedWebp = await addStickerExif(rawSticker, stealArgs.packName, stealArgs.authorName, soundSha256);

    if (CONFIG.webpHardLimitBytes > 0 && taggedWebp.length > CONFIG.webpHardLimitBytes) {
      await waitAfterAck(ackPromise, delayPromise);
      const sent = await (activeSock || sock).sendMessage(
        jid,
        { text: `El sticker resultante supera el límite de ${(CONFIG.webpHardLimitBytes / 1024).toFixed(0)} KB (${(taggedWebp.length / 1024).toFixed(0)} KB).` },
        { quoted: msg }
      );
      trackSentMessageId(sent?.key?.id);
      return;
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (audioResult) {
      await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        audioBuffer: audioResult.buffer,
        durationSeconds: audioResult.duration,
        isAnimated,
        width,
        height,
      }));
    } else {
      await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        isAnimated,
        width,
        height,
      }));
    }
    steps.mark('envío');

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (pack="${stealArgs.packName}"${stealArgs.authorName ? `, autor="${stealArgs.authorName}"` : ''}) -> ${jid} | ${audioResult ? `audio ${audioResult.duration.toFixed(1)}s` : 'sin audio'} (${isAnimated ? 'animado' : 'estático'}) | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    logLine('ERR', `[ROBAR ERROR] [${jobTag(msg)}]`, err?.stack || err?.message || err, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(
        jid,
        { text: 'No pude cambiar el nombre de ese sticker. Revisa que no esté corrupto.' },
        { quoted: msg }
      ).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    if (jobDir) {
      await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

const PLAY_BAD_KEYWORDS = [
  'reaction', 'reaccion', 'cover', 'karaoke', 'instrumental', 'slowed',
  'reverb', 'nightcore', '8d', '1 hour', '10 hours', 'shorts', 'remix',
  'en vivo', 'live', 'tutorial', 'piano', 'guitar', 'parodia',
];

function normalizeSearchText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scorePlayCandidate(entry, query) {
  if (!entry || typeof entry !== 'object') return -Infinity;
  if (entry.is_live === true || entry.live_status === 'is_live') return -Infinity;

  const title = String(entry.title || '');
  const channel = String(entry.channel || entry.uploader || '');
  const normQuery = normalizeSearchText(query);
  const normTitle = normalizeSearchText(title);
  const normChannel = normalizeSearchText(channel);
  const combined = `${normTitle} ${normChannel}`.trim();
  const dur = Number(entry.duration) || 0;

  let score = 0;

  const queryWantsLong = /\b(mix|hora|horas|hour|hours|album|live|vivo|concierto|full|podcast|set)\b/.test(normQuery);
  if (dur > 0 && dur < 25) score -= 60;
  if (dur > 720 && !queryWantsLong) score -= 80;
  if (dur >= 90 && dur <= 420) score += 15;

  const queryWords = normQuery.split(' ').filter((w) => w.length >= 2);
  for (const w of queryWords) {
    if (combined.includes(w)) score += 20;
  }

  if (/-\s*topic$/i.test(channel) || /vevo/i.test(channel)) score += 25;
  if (/official\s+audio/i.test(title)) score += 20;
  else if (/official\s+(music\s+)?video/i.test(title)) score += 12;
  if (/\b(letra|lyrics)\b/i.test(title)) score += 8;

  for (const bad of PLAY_BAD_KEYWORDS) {
    if (!normQuery.includes(bad) && combined.includes(bad)) {
      score -= 30;
    }
  }

  return score;
}

function resolveEntryUrl(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.webpage_url === 'string' && /^https?:\/\//i.test(entry.webpage_url)) {
    return entry.webpage_url;
  }
  if (typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url)) {
    return entry.url;
  }
  if (typeof entry.id === 'string' && /^[A-Za-z0-9_-]{6,}$/.test(entry.id)) {
    return `https://www.youtube.com/watch?v=${entry.id}`;
  }
  return null;
}

function pickBestPlayCandidate(entries, query) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let best = null;
  let bestScore = -Infinity;
  let firstValid = null;

  for (const entry of entries) {
    const url = resolveEntryUrl(entry);
    if (!url) continue;
    if (!firstValid) {
      firstValid = {
        url,
        title: String(entry.title || '').trim(),
        channel: String(entry.channel || entry.uploader || '').trim(),
        duration: Number(entry.duration) || 0,
      };
    }
    const sc = scorePlayCandidate(entry, query);
    if (sc > bestScore) {
      bestScore = sc;
      best = {
        url,
        title: String(entry.title || '').trim(),
        channel: String(entry.channel || entry.uploader || '').trim(),
        duration: Number(entry.duration) || 0,
      };
    }
  }
  return best || firstValid;
}

async function searchBestAudioTrack(query) {
  const args = [
    '--dump-json',
    '--flat-playlist',
    '--no-warnings',
    `ytsearch5:${query}`,
  ];
  try {
    await fs.access(CONFIG.downloadCookiesFile);
    args.splice(3, 0, '--cookies', CONFIG.downloadCookiesFile);
  } catch {}

  const { stdout } = await execFileAsync('yt-dlp', args, {
    timeout: 30_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  const entries = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {}
  }
  return pickBestPlayCandidate(entries, query);
}

async function handlePlayJob(msg, content, commandName, rawQuery, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  let query = String(rawQuery || '').trim();
  if (!query) {
    const quoted = getQuotedContext(content);
    query = (extractCommandText(quoted?.quotedMessage) || '').trim();
  }

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!query) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${p}play nombre de la canción* (o pega un enlace).\nEjemplo: *${p}play bad bunny dtmf*`
    ));
    return;
  }

  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  try {
    const directUrlMatch = query.match(/https?:\/\/[^\s<>"'()]+/i);
    let track = null;
    let targetUrl = null;
    if (directUrlMatch) {
      targetUrl = cleanTrailingPunctuation(directUrlMatch[0]);
    } else {
      track = await searchBestAudioTrack(query);
      if (!track?.url) {
        await waitAfterAck(ackPromise, delayPromise);
        await sendQueue.enqueue(() => sendHumanTextReply(
          activeSock || sock,
          jid,
          msg,
          `No encontré resultados para *${query}*.`
        ));
        return;
      }
      targetUrl = track.url;
      steps.mark('búsqueda');
    }

    if (track?.duration > 900) {
      await waitAfterAck(ackPromise, delayPromise);
      await sendQueue.enqueue(() => sendHumanTextReply(
        activeSock || sock,
        jid,
        msg,
        `La canción encontrada dura ${formatClockTime(track.duration)} (máximo 15 min).`
      ));
      return;
    }

    const ytArgs = [
      '--no-playlist',
      '--no-warnings',
      '-f', 'bestaudio[ext=m4a]/bestaudio',
      '--extract-audio',
      '--audio-format', 'mp3',
      '--audio-quality', '192K',
      '--max-filesize', '25M',
      '-o', path.join(jobDir, 'track.%(ext)s'),
      targetUrl,
    ];
    try {
      await fs.access(CONFIG.downloadCookiesFile);
      ytArgs.splice(2, 0, '--cookies', CONFIG.downloadCookiesFile);
    } catch {}

    await execFileAsync('yt-dlp', ytArgs, {
      timeout: CONFIG.downloadTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });

    const files = await fs.readdir(jobDir);
    const audioFile = files.find((f) => /^track\.(mp3|m4a|opus|ogg)$/i.test(f));
    if (!audioFile) {
      throw new Error('NO_PLAY_AUDIO_FILE');
    }
    const audioFilePath = path.join(jobDir, audioFile);
    const mp3Buffer = await fs.readFile(audioFilePath);
    if (mp3Buffer.length > 25 * 1024 * 1024) {
      throw new Error('PLAY_TOO_HEAVY');
    }
    const durationSec = track?.duration > 0 ? track.duration : await getMediaDuration(audioFilePath);
    const mime = audioFile.toLowerCase().endsWith('.mp3')
      ? 'audio/mpeg'
      : (audioFile.toLowerCase().endsWith('.m4a') ? 'audio/mp4' : 'audio/ogg; codecs=opus');
    steps.mark(`descarga (${(mp3Buffer.length / (1024 * 1024)).toFixed(1)} MB)`);

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    const uploaded = await prepareWAMessageMedia(
      { audio: mp3Buffer, mimetype: mime, ptt: false },
      uploadOptions(sendSock)
    );
    steps.mark('subida');

    const titleText = track?.title
      ? `🎵 *${track.title}*${track.channel ? ` — ${track.channel}` : ''}${durationSec ? ` (${formatClockTime(durationSec)})` : ''}`
      : null;
    const audioWaMsg = generateWAMessageFromContent(
      jid,
      {
        audioMessage: {
          ...uploaded.audioMessage,
          mimetype: mime,
          ptt: false,
          seconds: Math.max(1, Math.round(durationSec || 1)),
        },
      },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );

    await sendQueue.enqueue(async () => {
      if (titleText) {
        const sentInfo = await sendSock.sendMessage(jid, { text: titleText }, { quoted: msg }).catch(() => null);
        trackSentMessageId(sentInfo?.key?.id);
      }
      trackSentMessageId(audioWaMsg.key.id);
      await sendSock.relayMessage(jid, audioWaMsg.message, { messageId: audioWaMsg.key.id });
    });
    steps.mark('envío');

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} ("${track?.title || query}") -> ${jid} | ${(mp3Buffer.length / (1024 * 1024)).toFixed(1)} MB | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    const m = String(err?.message || err || '');
    let userMsg = 'No pude descargar esa canción. Prueba con otro nombre o enlace.';
    if (m === 'PLAY_TOO_HEAVY' || /max-filesize|File is larger/i.test(m)) {
      userMsg = 'El audio supera el límite de 25 MB.';
    } else if (/Sign in to confirm|age|private|unavailable/i.test(m)) {
      userMsg = 'Ese video o audio está restringido o no disponible.';
    }
    logLine('ERR', `[PLAY ERROR] [${jobTag(msg)}]`, err?.stack || m, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

const YT_VIDEO_NOISE_KEYWORDS = [
  'reaction', 'reaccion', '1 hour', '10 hours', '10 horas', '1 hora',
  'loop', 'slowed', 'reverb', 'nightcore', '8d', 'sped up', 'karaoke',
  'parodia', 'parody', 'shorts',
];

function scoreYtVideoCandidate(entry, query, rankIndex = 0) {
  if (!entry || typeof entry !== 'object') return -Infinity;
  if (entry.is_live === true || entry.live_status === 'is_live') return -Infinity;

  const title = String(entry.title || '');
  const channel = String(entry.channel || entry.uploader || '');
  const normQuery = normalizeSearchText(query);
  const normTitle = normalizeSearchText(title);
  const normChannel = normalizeSearchText(channel);
  const combined = `${normTitle} ${normChannel}`.trim();
  const dur = Number(entry.duration) || 0;

  let score = 0;

  if (normQuery.length >= 4 && normTitle.includes(normQuery)) {
    score += 35;
  }

  const queryWords = normQuery.split(' ').filter((w) => w.length >= 2);
  let matchedWords = 0;
  for (const w of queryWords) {
    if (normTitle.includes(w)) {
      score += 22;
      matchedWords += 1;
    } else if (normChannel.includes(w)) {
      score += 14;
      matchedWords += 1;
    }
  }
  if (queryWords.length >= 2 && matchedWords === queryWords.length) {
    score += 20;
  }

  const queryWantsLong = /\b(mix|hora|horas|hour|hours|album|live|vivo|concierto|full|completo|completa|pelicula|movie|podcast|directo|stream|gameplay)\b/.test(normQuery);
  const queryWantsShort = /\b(short|shorts|clip|meme|edit)\b/.test(normQuery);
  if (dur > 0 && dur < 20 && !queryWantsShort) score -= 35;
  if (dur > 1200 && !queryWantsLong) score -= 90;
  if (dur >= 30 && dur <= 900) score += 10;

  // Evita portadas fijas de YouTube Music (- Topic) y prioriza videos oficiales reales
  if (/-\s*topic$/i.test(channel)) score -= 35;
  if (/\b(official\s+(music\s+)?video|video\s+oficial|official\s+trailer|trailer\s+oficial)\b/i.test(title)) {
    score += 25;
  } else if (/\b(official\s+lyric|official\s+visualizer)\b/i.test(title)) {
    score += 8;
  } else if (/\bofficial\s+audio\b/i.test(title) && !/\baudio\b/.test(normQuery)) {
    score -= 10;
  }
  if (/vevo/i.test(channel)) score += 15;

  for (const noise of YT_VIDEO_NOISE_KEYWORDS) {
    if (!normQuery.includes(noise) && combined.includes(noise)) {
      score -= 28;
    }
  }

  const entryUrl = String(entry.url || entry.webpage_url || '');
  if (!queryWantsShort && /\/shorts\//i.test(entryUrl)) {
    score -= 30;
  }

  const viewCount = Number(entry.view_count) || 0;
  if (viewCount > 0) {
    score += Math.min(18, Math.log10(viewCount + 1) * 2.4);
  }
  score += Math.max(0, 8 - rankIndex) * 0.5;

  return score;
}

function pickBestYtVideoCandidate(entries, query) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let best = null;
  let bestScore = -Infinity;
  let firstValid = null;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const url = resolveEntryUrl(entry);
    if (!url) continue;
    const candidate = {
      url,
      title: String(entry.title || '').trim(),
      channel: String(entry.channel || entry.uploader || '').trim(),
      duration: Number(entry.duration) || 0,
      viewCount: Number(entry.view_count) || 0,
    };
    if (!firstValid) firstValid = candidate;
    const sc = scoreYtVideoCandidate(entry, query, i);
    if (sc > bestScore) {
      bestScore = sc;
      best = candidate;
    }
  }
  return best || firstValid;
}

async function searchBestYouTubeVideo(query) {
  const args = [
    '--dump-json',
    '--flat-playlist',
    '--no-warnings',
    `ytsearch8:${query}`,
  ];
  try {
    await fs.access(CONFIG.downloadCookiesFile);
    args.splice(3, 0, '--cookies', CONFIG.downloadCookiesFile);
  } catch {}

  const { stdout } = await execFileAsync('yt-dlp', args, {
    timeout: 30_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  const entries = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed));
    } catch {}
  }
  return pickBestYtVideoCandidate(entries, query);
}

async function handleYtVideoJob(msg, content, commandName, rawQuery, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  let query = String(rawQuery || '').trim();
  if (!query) {
    const quoted = getQuotedContext(content);
    query = (extractCommandText(quoted?.quotedMessage) || '').trim();
  }

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!query) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${p}yt nombre del video* (o pega un enlace de YouTube).\nEjemplo: *${p}yt bad bunny dtmf video oficial*`
    ));
    return;
  }

  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  try {
    const directUrlMatch = query.match(/https?:\/\/[^\s<>"'()]+/i);
    let track = null;
    let targetUrl = null;
    if (directUrlMatch) {
      targetUrl = cleanTrailingPunctuation(directUrlMatch[0]);
    } else {
      track = await searchBestYouTubeVideo(query);
      if (!track?.url) {
        await waitAfterAck(ackPromise, delayPromise);
        await sendQueue.enqueue(() => sendHumanTextReply(
          activeSock || sock,
          jid,
          msg,
          `No encontré videos para *${query}*.`
        ));
        return;
      }
      targetUrl = track.url;
      steps.mark('búsqueda');
    }

    if (track?.duration > 1200) {
      await waitAfterAck(ackPromise, delayPromise);
      await sendQueue.enqueue(() => sendHumanTextReply(
        activeSock || sock,
        jid,
        msg,
        `El video encontrado dura ${formatClockTime(track.duration)} (máximo 20 min para enviarlo por WhatsApp).`
      ));
      return;
    }

    const { videoPath, via } = await downloadSocialVideo(targetUrl, 'YouTube', jobDir);
    const downloadedSize = (await fs.stat(videoPath).catch(() => null))?.size || 0;
    steps.mark(`descarga ${via} (${(downloadedSize / (1024 * 1024)).toFixed(1)} MB)`);
    const prepared = await prepareVideoForWhatsApp(videoPath, jobDir);
    steps.mark(prepared.reencoded ? `recodificación (${prepared.sourceInfo})` : `sin recodificar (${prepared.sourceInfo})`);

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    const caption = track?.title
      ? `🎬 *${track.title}*${track.channel ? `\n_${track.channel}_` : ''}`
      : `✅ Video descargado (YouTube · vía ${via})`;

    const media = await prepareWAMessageMedia(
      {
        video: prepared.buffer,
        mimetype: 'video/mp4',
        seconds: Math.max(1, Math.round(prepared.duration)),
        ...(prepared.width ? { width: prepared.width } : {}),
        ...(prepared.height ? { height: prepared.height } : {}),
        ...(prepared.jpegThumbnail ? { jpegThumbnail: prepared.jpegThumbnail } : {}),
        caption,
      },
      uploadOptions(sendSock)
    );
    steps.mark('subida');

    const waMsg = generateWAMessageFromContent(
      jid,
      { videoMessage: media.videoMessage },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );
    await sendQueue.enqueue(async () => {
      trackSentMessageId(waMsg.key.id);
      await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
    });
    steps.mark('envío');

    const durStr = Number.isFinite(prepared.duration) ? prepared.duration.toFixed(1) : '?';
    const sizeStr = (prepared.size || 0) >= 1024 * 1024
      ? `${((prepared.size || 0) / (1024 * 1024)).toFixed(1)} MB`
      : `${((prepared.size || 0) / 1024).toFixed(0)} KB`;
    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} ("${track?.title || query}") -> ${jid} | ${prepared.width || '?'}x${prepared.height || '?'} | ${durStr}s | ${sizeStr} | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    const message = String(err?.message || err || '');
    let userMsg = 'No pude descargar ese video de YouTube. Prueba con otro nombre o enlace.';
    if (message === 'VIDEO_TOO_LONG_HEAVY' || /max-filesize|File is larger/i.test(message)) {
      userMsg = `El video es demasiado largo o pesado para enviarse por WhatsApp (supera el límite de ${CONFIG.downloadMaxSendSizeMb} MB).`;
    } else if (/Sign in to confirm|age|private|restrict|login|cookies|unavailable/i.test(message)) {
      userMsg = 'No se pudo acceder a ese video (puede tener restricción, ser privado o requerir sesión).';
    }
    logLine('ERR', `[YT ERROR] [${jobTag(msg)}]`, err?.stack || message, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

function resolveAudioExtractSource(msg, content, text) {
  const quoted = getQuotedContext(content);
  const qKey = buildQuotedKey(msg, quoted);
  const quotedMsg = quoted?.quotedMessage || null;

  // 1) Medio directo en el mismo mensaje
  if (content?.videoMessage) {
    return { kind: 'media', mediaType: 'video', key: msg.key, message: { videoMessage: content.videoMessage } };
  }
  if (isVideoDocument(content?.documentMessage)) {
    return { kind: 'media', mediaType: 'video', key: msg.key, message: { documentMessage: content.documentMessage } };
  }
  if (content?.audioMessage) {
    return { kind: 'media', mediaType: 'audio', key: msg.key, message: { audioMessage: content.audioMessage } };
  }
  if (isAudioDocument(content?.documentMessage)) {
    return { kind: 'media', mediaType: 'audio', key: msg.key, message: { documentMessage: content.documentMessage } };
  }

  // 2) Sticker citado
  const quotedSticker = getStickerFromMessage(quotedMsg);
  if (quotedSticker) {
    return { kind: 'sticker', mediaType: 'sticker', qKey, quotedMsg, sticker: quotedSticker };
  }

  // 3) Video / audio citado
  if (quotedMsg?.videoMessage) {
    return { kind: 'media', mediaType: 'video', key: qKey, message: { videoMessage: quotedMsg.videoMessage } };
  }
  if (isVideoDocument(quotedMsg?.documentMessage)) {
    return { kind: 'media', mediaType: 'video', key: qKey, message: { documentMessage: quotedMsg.documentMessage } };
  }
  if (quotedMsg?.audioMessage) {
    return { kind: 'media', mediaType: 'audio', key: qKey, message: { audioMessage: quotedMsg.audioMessage } };
  }
  if (isAudioDocument(quotedMsg?.documentMessage)) {
    return { kind: 'media', mediaType: 'audio', key: qKey, message: { documentMessage: quotedMsg.documentMessage } };
  }

  // 4) Enlace soportado en el mensaje o en el mensaje citado
  const directUrl = extractSupportedVideoUrl(text);
  if (directUrl) {
    return { kind: 'url', mediaType: 'url', url: directUrl.url, platform: directUrl.platform };
  }
  const quotedText = extractCommandText(quotedMsg);
  const quotedCaption = quotedMsg?.documentMessage?.caption;
  const quotedUrl = extractSupportedVideoUrl(quotedText) || extractSupportedVideoUrl(quotedCaption);
  if (quotedUrl) {
    return { kind: 'url', mediaType: 'url', url: quotedUrl.url, platform: quotedUrl.platform };
  }

  return null;
}

const MAX_EXTRACTED_AUDIO_BYTES = 25 * 1024 * 1024;

async function extractAudioToMp3(inputPath, outputPath, { startAt = null, endAt = null, bitrateKbps = 192 } = {}) {
  const trimArgs = [];
  if (startAt > 0) {
    trimArgs.push('-ss', startAt.toFixed(3));
    if (endAt > startAt) {
      trimArgs.push('-t', (endAt - startAt).toFixed(3));
    }
  } else if (endAt > 0) {
    trimArgs.push('-t', endAt.toFixed(3));
  }

  const bitrates = [bitrateKbps, 128, 96].filter((v, idx, arr) => v <= bitrateKbps && arr.indexOf(v) === idx);
  for (const kbps of bitrates) {
    await runFfmpegChannelLayoutSafe([
      '-y',
      '-i', inputPath,
      ...trimArgs,
      '-map', '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-c:a', 'libmp3lame',
      '-b:a', `${kbps}k`,
      '-ar', '44100',
      outputPath,
    ], { lowPriority: true });
    const stat = await fs.stat(outputPath);
    if (stat.size <= MAX_EXTRACTED_AUDIO_BYTES) {
      return outputPath;
    }
  }
  throw new Error('AUDIO_TOO_HEAVY');
}

async function downloadSocialAudioWithYtDlp(url, jobDir) {
  const outTemplate = path.join(jobDir, 'extracted_url.%(ext)s');
  const ytArgs = [
    '--no-playlist',
    '--no-warnings',
    '--max-filesize', '50M',
    '-f', 'bestaudio/best',
    '-x',
    '--audio-format', 'mp3',
    '--audio-quality', '192K',
    '-o', outTemplate,
    url,
  ];
  try {
    await fs.access(CONFIG.downloadCookiesFile);
    ytArgs.splice(3, 0, '--cookies', CONFIG.downloadCookiesFile);
  } catch {}

  await execFileAsync('yt-dlp', ytArgs, {
    timeout: CONFIG.downloadTimeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });

  const files = await fs.readdir(jobDir);
  const mp3Name = files.find((f) => f.startsWith('extracted_url.') && f.endsWith('.mp3'));
  if (!mp3Name) {
    throw new Error('yt-dlp no generó el archivo MP3');
  }
  const rawMp3Path = path.join(jobDir, mp3Name);
  const stat = await fs.stat(rawMp3Path);
  if (stat.size > MAX_EXTRACTED_AUDIO_BYTES) {
    const shrunkPath = path.join(jobDir, 'extracted_shrunk.mp3');
    return await extractAudioToMp3(rawMp3Path, shrunkPath, { bitrateKbps: 128 });
  }
  return rawMp3Path;
}

async function acquireLocalAudioFromSource({ sock, msg, source, jobDir, steps, commandPrefix, commandLabel }) {
  if (source.kind === 'media') {
    const rawBuf = await downloadBuffer(sock, source.key, source.message);
    const inputPath = path.join(jobDir, 'input.media');
    await fs.writeFile(inputPath, rawBuf);
    steps.mark(`descarga (${(rawBuf.length / 1024).toFixed(0)} KB)`);
    if (!(await hasAudioStream(inputPath))) {
      return { errorReply: 'Ese video o archivo no tiene pista de audio.' };
    }
    return {
      inputPath,
      ptt: Boolean(source.message?.audioMessage?.ptt),
      isAlreadyMp3: false,
      trimOpts: {},
      stickerMeta: null,
    };
  }

  if (source.kind === 'sticker') {
    const rawSticker = await downloadBuffer(sock, source.qKey, { stickerMessage: source.sticker });
    const img = new Webp.Image();
    await img.load(rawSticker);
    const resolvedAudio = resolveStickerAudio({
      qKey: source.qKey,
      quotedMsg: source.quotedMsg,
      quotedSticker: source.sticker,
      rawSticker,
      webpImg: img,
    });
    if (!resolvedAudio.audioMessage && resolvedAudio.exifSoundSha) {
      logLine('WARN', `[AUDIO STICKER] [${jobTag(msg)}] Sticker con sound-sha256 sin audio en cita ni en caché.`);
      return {
        errorReply: `Ese sticker tiene sonido, pero WhatsApp quita el audio al citarlo cuando el bot no lo ha visto antes. Reenvía el sticker con sonido al chat y vuelve a responderle con *${commandPrefix}${commandLabel}*.`,
      };
    }
    if (!resolvedAudio.audioMessage) {
      return { errorReply: 'Ese sticker no tiene sonido.' };
    }
    const rawAudio = await downloadBuffer(
      sock,
      resolvedAudio.audioKey || source.qKey,
      { audioMessage: resolvedAudio.audioMessage }
    );
    const stickerAudioPath = path.join(jobDir, 'sticker_audio.media');
    await fs.writeFile(stickerAudioPath, rawAudio);
    steps.mark(`descarga sticker (${(rawAudio.length / 1024).toFixed(0)} KB)`);
    if (!(await hasAudioStream(stickerAudioPath))) {
      return { errorReply: 'Ese sticker no tiene sonido.' };
    }
    return {
      inputPath: stickerAudioPath,
      ptt: false,
      isAlreadyMp3: false,
      trimOpts: {},
      stickerMeta: {
        rawSticker,
        isAnimated: Boolean(img.hasAnim),
        width: img.width || source.sticker.width || 512,
        height: img.height || source.sticker.height || 512,
      },
    };
  }

  if (source.kind === 'url') {
    if (source.platform === 'TikTok') {
      let usedTikWm = false;
      if (!/\/photo\/\d+/i.test(source.url)) {
        try {
          const dlPath = await downloadSocialAudioWithYtDlp(source.url, jobDir);
          steps.mark('descarga TikTok (yt-dlp)');
          return { inputPath: dlPath, ptt: false, isAlreadyMp3: true, trimOpts: {}, stickerMeta: null };
        } catch (ytErr) {
          if (ytErr?.message === 'AUDIO_TOO_HEAVY') throw ytErr;
          logLine('WARN', `[AUDIO TikTok yt-dlp fallback] ${ytErr?.message || ytErr}`);
          usedTikWm = true;
        }
      } else {
        usedTikWm = true;
      }
      if (usedTikWm) {
        const ttMedia = await downloadTikTokWithTikWm(source.url, jobDir);
        steps.mark(`descarga TikTok (${ttMedia.via})`);
        if (ttMedia.type === 'slideshow') {
          if (!ttMedia.audioPath || !(await hasAudioStream(ttMedia.audioPath))) {
            return { errorReply: 'Ese enlace de TikTok no tiene pista de audio.' };
          }
          return {
            inputPath: ttMedia.audioPath,
            ptt: false,
            isAlreadyMp3: false,
            trimOpts: { startAt: ttMedia.audioStartAt, endAt: ttMedia.audioEndAt },
            stickerMeta: null,
          };
        }
        if (!(await hasAudioStream(ttMedia.videoPath))) {
          return { errorReply: 'Ese enlace de TikTok no tiene pista de audio.' };
        }
        return {
          inputPath: ttMedia.videoPath,
          ptt: false,
          isAlreadyMp3: false,
          trimOpts: {},
          stickerMeta: null,
        };
      }
    }
    const dlPath = await downloadSocialAudioWithYtDlp(source.url, jobDir);
    steps.mark(`descarga ${source.platform} (yt-dlp)`);
    return { inputPath: dlPath, ptt: false, isAlreadyMp3: true, trimOpts: {}, stickerMeta: null };
  }

  return { errorReply: 'No se encontró una fuente de audio válida.' };
}

async function handleAudioExtractJob(msg, content, commandName, text, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const source = preResolved !== undefined ? preResolved : resolveAudioExtractSource(msg, content, text);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!source) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${p}audio* respondiendo a un *video*, *audio*, *sticker con sonido* o *enlace* (TikTok, YouTube, IG, X, FB, Reddit, Pinterest), o pega el enlace junto al comando.\nEjemplo: *${p}audio https://vm.tiktok.com/...*`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const targetDelay = randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  );
  const delayPromise = sleep(targetDelay);
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  const replyText = async (msgText) => {
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: msgText }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  };

  try {
    const acquired = await acquireLocalAudioFromSource({
      sock,
      msg,
      source,
      jobDir,
      steps,
      commandPrefix: p,
      commandLabel: 'audio',
    });
    if (acquired.errorReply) {
      await replyText(acquired.errorReply);
      return;
    }

    let mp3Path = acquired.inputPath;
    if (!acquired.isAlreadyMp3) {
      mp3Path = await extractAudioToMp3(acquired.inputPath, path.join(jobDir, 'audio_out.mp3'), acquired.trimOpts || {});
      steps.mark('MP3');
    }

    const durationSec = await getMediaDuration(mp3Path).catch(() => 1);
    const mp3Buffer = await fs.readFile(mp3Path);
    if (mp3Buffer.length > MAX_EXTRACTED_AUDIO_BYTES) {
      throw new Error('AUDIO_TOO_HEAVY');
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    const uploaded = await prepareWAMessageMedia(
      { audio: mp3Buffer, mimetype: 'audio/mpeg', ptt: false },
      uploadOptions(sendSock)
    );
    steps.mark('subida');

    const audioWaMsg = generateWAMessageFromContent(
      jid,
      {
        audioMessage: {
          ...uploaded.audioMessage,
          mimetype: 'audio/mpeg',
          ptt: false,
          seconds: Math.max(1, Math.round(durationSec || 1)),
        },
      },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );

    await sendQueue.enqueue(async () => {
      trackSentMessageId(audioWaMsg.key.id);
      await sendSock.relayMessage(jid, audioWaMsg.message, { messageId: audioWaMsg.key.id });
    });
    steps.mark('envío');

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (${source.platform || source.mediaType}) -> ${jid} | ${durationSec.toFixed(1)}s · ${(mp3Buffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    const m = String(err?.message || err || '');
    let userMsg = 'No pude extraer el audio. Verifica que el archivo o enlace sea público y tenga sonido.';
    if (m === 'AUDIO_TOO_HEAVY' || /max-filesize|File is larger/i.test(m)) {
      userMsg = 'El audio extraído supera el límite de 25 MB.';
    } else if (/Sign in to confirm|age|private|restrict|login|cookies|unavailable/i.test(m)) {
      userMsg = 'No se pudo acceder a ese medio (puede ser privado, tener restricción o requerir sesión).';
    }
    logLine('ERR', `[AUDIO ERROR] [${jobTag(msg)}]`, err?.stack || m, `| ${steps}`);
    await replyText(userMsg);
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function applyAudioEffectToFile(inputPath, outputPath, effectSpec, { asPtt = false, startAt = null, endAt = null } = {}) {
  const filter = effectSpec.key === 'robot' ? ROBOT_VOICE_FILTER : effectSpec.filter;
  const channels = effectSpec.stereo ? '2' : '1';
  const trimArgs = [];
  if (startAt > 0) {
    trimArgs.push('-ss', startAt.toFixed(3));
    if (endAt > startAt) trimArgs.push('-t', (endAt - startAt).toFixed(3));
  } else if (endAt > 0) {
    trimArgs.push('-t', endAt.toFixed(3));
  }

  if (asPtt) {
    await runFfmpegChannelLayoutSafe([
      '-y',
      '-i', inputPath,
      ...trimArgs,
      '-map', '0:a:0',
      '-vn', '-sn', '-dn',
      '-af', filter,
      '-ac', channels,
      '-ar', '48000',
      '-c:a', 'libopus',
      '-b:a', '64k',
      '-f', 'ogg',
      outputPath,
    ], { lowPriority: true });
    return outputPath;
  }

  for (const kbps of [192, 128, 96]) {
    await runFfmpegChannelLayoutSafe([
      '-y',
      '-i', inputPath,
      ...trimArgs,
      '-map', '0:a:0',
      '-vn', '-sn', '-dn',
      '-af', filter,
      '-ac', channels,
      '-ar', '44100',
      '-c:a', 'libmp3lame',
      '-b:a', `${kbps}k`,
      outputPath,
    ], { lowPriority: true });
    const stat = await fs.stat(outputPath);
    if (stat.size <= MAX_EXTRACTED_AUDIO_BYTES) {
      return outputPath;
    }
  }
  throw new Error('AUDIO_TOO_HEAVY');
}

async function handleAudioEffectJob(msg, content, commandName, effectSpec, text, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const source = preResolved !== undefined ? preResolved : resolveAudioExtractSource(msg, content, text);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!source) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${commandName}* respondiendo a una *nota de voz*, *audio*, *video*, *sticker con sonido* o *enlace*.\nEfectos disponibles: *${p}bass*, *${p}slowed*, *${p}nightcore*, *${p}grave*, *${p}ardilla*, *${p}robot*, *${p}eco*, *${p}8d*, *${p}rapido*, *${p}lento*.`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  const replyText = async (msgText) => {
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: msgText }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  };

  try {
    const acquired = await acquireLocalAudioFromSource({
      sock,
      msg,
      source,
      jobDir,
      steps,
      commandPrefix: p,
      commandLabel: commandName.replace(/^[\/|#!]/, ''),
    });
    if (acquired.errorReply) {
      await replyText(acquired.errorReply);
      return;
    }

    if (acquired.stickerMeta) {
      const filter = effectSpec.key === 'robot' ? ROBOT_VOICE_FILTER : effectSpec.filter;
      const fxWav = path.join(jobDir, 'fx_sticker.wav');
      await runFfmpegChannelLayoutSafe([
        '-y', '-i', acquired.inputPath,
        '-map', '0:a:0', '-vn', '-sn', '-dn',
        '-af', filter,
        '-ac', '1', '-ar', '48000',
        '-c:a', 'pcm_s16le',
        fxWav,
      ], { lowPriority: true });
      const opus = await convertAudioToAdaptiveOggOpus(fxWav, path.join(jobDir, 'clean.wav'), path.join(jobDir, 'fx_sticker.ogg'));
      steps.mark(`efecto ${effectSpec.key}`);

      const taggedWebp = await addStickerExif(
        acquired.stickerMeta.rawSticker,
        CONFIG.packName,
        CONFIG.authorName,
        computeSoundSha256(opus.buffer)
      );

      await waitAfterAck(ackPromise, delayPromise);
      steps.mark('espera anti-ban');
      const sendSock = (await waitForActiveSock()) || sock;
      await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        audioBuffer: opus.buffer,
        durationSeconds: opus.duration,
        isAnimated: acquired.stickerMeta.isAnimated,
        width: acquired.stickerMeta.width,
        height: acquired.stickerMeta.height,
      }));
      steps.mark('envío');
      logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} (sticker ${effectSpec.label}) -> ${jid} | ${opus.duration.toFixed(1)}s | ${formatJobTiming(msg, startedAt)} | ${steps}`);
      return;
    }

    const asPtt = Boolean(acquired.ptt);
    const outExt = asPtt ? 'ogg' : 'mp3';
    const outPath = await applyAudioEffectToFile(
      acquired.inputPath,
      path.join(jobDir, `effect_out.${outExt}`),
      effectSpec,
      { asPtt, ...(acquired.trimOpts || {}) }
    );
    steps.mark(`efecto ${effectSpec.key}`);

    const durationSec = await getMediaDuration(outPath).catch(() => 1);
    const outBuffer = await fs.readFile(outPath);
    if (!asPtt && outBuffer.length > MAX_EXTRACTED_AUDIO_BYTES) {
      throw new Error('AUDIO_TOO_HEAVY');
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');
    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    const mimetype = asPtt ? 'audio/ogg; codecs=opus' : 'audio/mpeg';
    const uploaded = await prepareWAMessageMedia(
      { audio: outBuffer, mimetype, ptt: asPtt },
      uploadOptions(sendSock)
    );
    steps.mark('subida');

    const audioWaMsg = generateWAMessageFromContent(
      jid,
      {
        audioMessage: {
          ...uploaded.audioMessage,
          mimetype,
          ptt: asPtt,
          seconds: Math.max(1, Math.round(durationSec || 1)),
        },
      },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );

    await sendQueue.enqueue(async () => {
      trackSentMessageId(audioWaMsg.key.id);
      await sendSock.relayMessage(jid, audioWaMsg.message, { messageId: audioWaMsg.key.id });
    });
    steps.mark('envío');
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} (${effectSpec.label}${asPtt ? ' · ptt' : ''}) -> ${jid} | ${durationSec.toFixed(1)}s · ${(outBuffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`);
  } catch (err) {
    const m = String(err?.message || err || '');
    let userMsg = 'No pude aplicar el efecto a ese audio. Verifica que el archivo o enlace sea válido y tenga sonido.';
    if (m === 'AUDIO_TOO_HEAVY' || /max-filesize|File is larger/i.test(m)) {
      userMsg = 'El audio resultante supera el límite de 25 MB.';
    }
    logLine('ERR', `[EFFECT ERROR] [${jobTag(msg)}] ${commandName}:`, err?.stack || m, `| ${steps}`);
    await replyText(userMsg);
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

let shazamModulePromise = null;
async function getShazamModule() {
  if (!shazamModulePromise) {
    shazamModulePromise = import('shazam-api')
      .then((mod) => ({
        Shazam: mod.Shazam || mod.default?.Shazam,
        s16LEToSamplesArray: mod.s16LEToSamplesArray || mod.default?.s16LEToSamplesArray,
      }))
      .catch((err) => {
        shazamModulePromise = null;
        throw new Error(`shazam-api no disponible: ${err?.message || err}`);
      });
  }
  return shazamModulePromise;
}

function formatShazamResult(rawResponse) {
  const track = rawResponse?.track;
  if (!track?.title) return null;
  const sections = Array.isArray(track.sections) ? track.sections : [];
  const songSec = sections.find((s) => s?.type === 'SONG') || {};
  const metadata = Array.isArray(songSec.metadata) ? songSec.metadata : [];
  const album = metadata.find((m) => m?.title === 'Album')?.text || null;
  const year = metadata.find((m) => m?.title === 'Released')?.text || null;
  const genre = track.genres?.primary || null;
  const coverUrl = track.images?.coverarthq || track.images?.coverart || track.share?.image || null;
  const shazamUrl = track.url || track.share?.href || null;
  return {
    title: String(track.title).trim(),
    artist: String(track.subtitle || '').trim(),
    album: album ? String(album).trim() : null,
    year: year ? String(year).trim() : null,
    genre: genre ? String(genre).trim() : null,
    coverUrl,
    shazamUrl,
  };
}

async function recognizeAudioWithShazam(inputPath, jobDir) {
  const { Shazam, s16LEToSamplesArray } = await getShazamModule();
  if (!Shazam || !s16LEToSamplesArray) {
    throw new Error('shazam-api incompleto');
  }
  const shazam = new Shazam();
  const dur = await getMediaDuration(inputPath).catch(() => 0);

  const offsets = [];
  if (dur > 45) offsets.push(Math.floor(dur * 0.4), 5, 0);
  else if (dur > 18) offsets.push(5, 0);
  else offsets.push(0);

  const uniqueOffsets = [...new Set(offsets)];
  for (let i = 0; i < uniqueOffsets.length; i += 1) {
    const offset = uniqueOffsets[i];
    const pcmPath = path.join(jobDir, `shazam_${i}.pcm`);
    try {
      await runFfmpegChannelLayoutSafe([
        '-y',
        ...(offset > 0 ? ['-ss', String(offset)] : []),
        '-i', inputPath,
        '-t', '12',
        '-map', '0:a:0',
        '-vn', '-sn', '-dn',
        '-ac', '1',
        '-ar', '16000',
        '-f', 's16le',
        pcmPath,
      ]);
      const rawBuf = await fs.readFile(pcmPath);
      if (rawBuf.length < 3200) continue;
      // Copia alineada para que byteOffset sea 0 antes de DataView en shazam-api
      const aligned = Buffer.from(rawBuf);
      const samples = s16LEToSamplesArray(aligned);
      const res = await withTimeout(shazam.fullRecognizeSong(samples), 20_000, 'shazam').catch(() => null);
      const formatted = formatShazamResult(res);
      if (formatted) return formatted;
    } catch {}
  }
  return null;
}

async function handleShazamJob(msg, content, commandName, text, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const source = preResolved !== undefined ? preResolved : resolveAudioExtractSource(msg, content, text);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!source) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Responde a un *audio*, *video*, *sticker con sonido* o *enlace* (TikTok, YouTube, IG…) con *${p}shazam* para identificar la canción.`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  const replyText = async (msgText) => {
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: msgText }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  };

  try {
    const acquired = await acquireLocalAudioFromSource({
      sock,
      msg,
      source,
      jobDir,
      steps,
      commandPrefix: p,
      commandLabel: 'shazam',
    });
    if (acquired.errorReply) {
      await replyText(acquired.errorReply);
      return;
    }

    const found = await recognizeAudioWithShazam(acquired.inputPath, jobDir);
    steps.mark(found ? 'shazam OK' : 'sin coincidencia');

    if (!found) {
      await replyText('No pude identificar la canción en ese audio (puede ser muy corto, tener ruido o voz encima).');
      return;
    }

    const searchHint = [found.artist, found.title].filter(Boolean).join(' ');
    const lines = [
      '🎵 *Canción identificada*',
      '',
      `▸ *Título:* ${found.title}`,
      ...(found.artist ? [`▸ *Artista:* ${found.artist}`] : []),
      ...(found.album ? [`▸ *Álbum:* ${found.album}`] : []),
      ...(found.year ? [`▸ *Año:* ${found.year}`] : []),
      ...(found.genre ? [`▸ *Género:* ${found.genre}`] : []),
      ...(found.shazamUrl ? [`▸ *Shazam:* ${found.shazamUrl}`] : []),
      '',
      `💡 Descárgala con *${p}play ${searchHint}* o en video con *${p}yt ${searchHint}*`,
    ];
    const caption = lines.join('\n');

    let coverBuffer = null;
    if (found.coverUrl) {
      coverBuffer = await fetchBufferWithTimeout(found.coverUrl, 10_000).catch(() => null);
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');
    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    if (coverBuffer && coverBuffer.length > 0) {
      const media = await prepareWAMessageMedia({ image: coverBuffer, caption }, uploadOptions(sendSock));
      const waMsg = generateWAMessageFromContent(
        jid,
        { imageMessage: media.imageMessage },
        { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
      );
      await sendQueue.enqueue(async () => {
        trackSentMessageId(waMsg.key.id);
        await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
      });
    } else {
      await sendQueue.enqueue(async () => {
        const sent = await sendSock.sendMessage(jid, { text: caption }, { quoted: msg }).catch(() => null);
        trackSentMessageId(sent?.key?.id);
      });
    }
    steps.mark('envío');
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} ("${found.title}" - "${found.artist}") -> ${jid} | ${formatJobTiming(msg, startedAt)} | ${steps}`);
  } catch (err) {
    logLine('ERR', `[SHAZAM ERROR] [${jobTag(msg)}]`, err?.stack || err?.message || err, `| ${steps}`);
    await replyText('Ocurrió un error al intentar identificar la canción. Intenta de nuevo en unos segundos.');
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleViewOnceJob(msg, content, commandName, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const source = preResolved !== undefined ? preResolved : resolveViewOnceSource(msg, content);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!source) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Responde a una foto, video o nota de voz de *ver una sola vez* con *${p}ver*.`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);
  const steps = createStepTimer();

  try {
    const rawBuf = await downloadBuffer(sock, source.key, { [source.keyField]: source.mediaObj });
    steps.mark(`descarga (${(rawBuf.length / 1024).toFixed(0)} KB)`);

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }

    const origCaption = String(source.mediaObj.caption || '').trim();
    const origMime = source.mediaObj.mimetype || undefined;

    if (source.mediaType === 'image') {
      const caption = origCaption ? `👁️ ${origCaption}` : '👁️ Imagen recuperada';
      const media = await prepareWAMessageMedia({ image: rawBuf, caption }, uploadOptions(sendSock));
      const waMsg = generateWAMessageFromContent(
        jid,
        { imageMessage: media.imageMessage },
        { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
      );
      await sendQueue.enqueue(async () => {
        trackSentMessageId(waMsg.key.id);
        await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
      });
    } else if (source.mediaType === 'video') {
      const caption = origCaption ? `👁️ ${origCaption}` : '👁️ Video recuperado';
      const seconds = Number(source.mediaObj.seconds) || undefined;
      const media = await prepareWAMessageMedia(
        { video: rawBuf, mimetype: origMime || 'video/mp4', ...(seconds ? { seconds } : {}), caption },
        uploadOptions(sendSock)
      );
      const waMsg = generateWAMessageFromContent(
        jid,
        { videoMessage: media.videoMessage },
        { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
      );
      await sendQueue.enqueue(async () => {
        trackSentMessageId(waMsg.key.id);
        await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
      });
    } else {
      const isPtt = Boolean(source.mediaObj.ptt);
      const mimetype = origMime || 'audio/ogg; codecs=opus';
      const seconds = Math.max(1, Number(source.mediaObj.seconds) || 1);
      const media = await prepareWAMessageMedia({ audio: rawBuf, mimetype, ptt: isPtt }, uploadOptions(sendSock));
      const waMsg = generateWAMessageFromContent(
        jid,
        {
          audioMessage: {
            ...media.audioMessage,
            mimetype,
            ptt: isPtt,
            seconds,
          },
        },
        { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
      );
      await sendQueue.enqueue(async () => {
        trackSentMessageId(waMsg.key.id);
        await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
      });
    }

    steps.mark('envío');
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} (view-once ${source.mediaType}) -> ${jid} | ${(rawBuf.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`);
  } catch (err) {
    logLine('ERR', `[VIEWONCE ERROR] [${jobTag(msg)}]`, err?.stack || err?.message || err, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(
        jid,
        { text: 'No pude recuperar ese archivo de una sola vista (puede haber caducado).' },
        { quoted: msg }
      ).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
  }
}

// ---------- Quitar fondo (/nobg / /quitarfondo) con ONNX Runtime en CPU (tts/venv) ----------
const BG_WORKER_SCRIPT = path.resolve('./bg/bg_worker.py');
const BG_MODEL_SOURCES = [
  {
    file: 'silueta.onnx',
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx',
  },
  {
    file: 'u2netp.onnx',
    url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx',
  },
];

let bgProc = null;
let bgStdoutBuf = '';
let bgStderrTail = '';
let bgNextId = 1;
let bgIdleTimer = null;
const bgPending = new Map();
let bgModelDownloadPromise = null;

function failBgPending(err) {
  for (const [id, pending] of bgPending) {
    clearTimeout(pending.timer);
    pending.reject(err);
    bgPending.delete(id);
  }
}

function startBgWorker() {
  const python = resolveTtsPython();
  if (!existsSync(python) || !existsSync(BG_WORKER_SCRIPT)) throw new Error('BG_NOT_INSTALLED');

  const proc = spawn(python, [BG_WORKER_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    windowsHide: true,
  });
  try {
    os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {}
  bgStdoutBuf = '';
  bgStderrTail = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    bgStdoutBuf += chunk;
    let nl;
    while ((nl = bgStdoutBuf.indexOf('\n')) >= 0) {
      const line = bgStdoutBuf.slice(0, nl).trim();
      bgStdoutBuf = bgStdoutBuf.slice(nl + 1);
      if (!line) continue;
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = bgPending.get(reply.id);
      if (!pending) continue;
      bgPending.delete(reply.id);
      clearTimeout(pending.timer);
      if (reply.ok) pending.resolve();
      else pending.reject(new Error(`BG_FAILED: ${reply.error || 'sin detalle'}`));
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => {
    bgStderrTail = (bgStderrTail + chunk).slice(-2000);
  });
  const onEnd = (reason) => {
    if (bgProc === proc) bgProc = null;
    if (bgPending.size) {
      const detail = bgStderrTail.trim().split('\n').slice(-3).join(' | ');
      logLine('ERR', `[NOBG] El proceso de fondo terminó (${reason})${detail ? `: ${detail}` : ''}`);
      failBgPending(new Error('BG_WORKER_EXIT'));
    }
  };
  proc.on('exit', (code) => onEnd(`código ${code}`));
  proc.on('error', (err) => onEnd(err?.message || String(err)));
  bgProc = proc;
  logLine('INFO', '[NOBG] Proceso de recorte de fondo iniciado');
}

function stopBgWorker() {
  if (bgIdleTimer) {
    clearTimeout(bgIdleTimer);
    bgIdleTimer = null;
  }
  const proc = bgProc;
  bgProc = null;
  if (!proc) return;
  try {
    proc.stdin.end();
  } catch {}
  setTimeout(() => {
    try {
      proc.kill();
    } catch {}
  }, 5_000).unref();
}

function scheduleBgIdleStop() {
  if (bgIdleTimer) clearTimeout(bgIdleTimer);
  bgIdleTimer = setTimeout(() => {
    bgIdleTimer = null;
    if (bgPending.size === 0 && bgProc) {
      logLine('INFO', '[NOBG] Proceso de fondo cerrado por inactividad');
      stopBgWorker();
    }
  }, (CONFIG.bgIdleMinutes || 10) * 60_000);
  bgIdleTimer.unref();
}

async function ensureBgModel() {
  const configured = path.resolve(CONFIG.bgModelFile || './bg_models/silueta.onnx');
  if (existsSync(configured)) return configured;

  const dir = path.resolve(CONFIG.bgModelDir || './bg_models');
  for (const src of BG_MODEL_SOURCES) {
    const candidate = path.join(dir, src.file);
    if (existsSync(candidate)) return candidate;
  }

  if (!bgModelDownloadPromise) {
    bgModelDownloadPromise = (async () => {
      await fs.mkdir(dir, { recursive: true });
      let lastErr = null;
      for (const src of BG_MODEL_SOURCES) {
        const destPath = path.join(dir, src.file);
        const tmpPath = `${destPath}.descargando`;
        try {
          logLine('INFO', `[NOBG] Descargando modelo ${src.file} (solo la primera vez)...`);
          const res = await fetch(src.url, { signal: AbortSignal.timeout(3 * 60_000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = Buffer.from(await res.arrayBuffer());
          if (data.length < 1_000_000) throw new Error('Archivo descargado demasiado pequeño');
          await fs.writeFile(tmpPath, data);
          await fs.rename(tmpPath, destPath);
          logLine('INFO', `[NOBG] Modelo ${src.file} listo (${(data.length / (1024 * 1024)).toFixed(1)} MB).`);
          return destPath;
        } catch (err) {
          lastErr = err;
          await fs.rm(tmpPath, { force: true }).catch(() => {});
          logLine('WARN', `[NOBG] No se pudo descargar ${src.file}: ${err?.message || err}`);
        }
      }
      throw new Error(`BG_MODEL_DOWNLOAD_FAILED: ${lastErr?.message || 'sin detalle'}`);
    })().finally(() => {
      bgModelDownloadPromise = null;
    });
  }
  return await bgModelDownloadPromise;
}

async function runBgMaskWorker(modelPath, inRgbPath, outMaskPath, size = 320) {
  if (!bgProc) startBgWorker();
  if (bgIdleTimer) clearTimeout(bgIdleTimer);

  const id = bgNextId++;
  const proc = bgProc;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        bgPending.delete(id);
        reject(new Error('BG_TIMEOUT'));
        if (bgProc === proc) stopBgWorker();
      }, CONFIG.bgTimeoutMs || 60_000);
      bgPending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ id, model: modelPath, in_rgb: inRgbPath, out_mask: outMaskPath, size })}\n`);
    });
  } finally {
    scheduleBgIdleStop();
  }
}

async function removeImageBackgroundToPng(inputPath, outPngPath, jobDir, { modelPath = null } = {}) {
  const sharp = await getSharp();
  const resolvedModel = modelPath || await ensureBgModel();
  const MODEL_SIZE = 320;

  const { data: origRgb, info: origInfo } = await sharp(inputPath)
    .rotate()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = origInfo.width || 512;
  const height = origInfo.height || 512;

  const inRgbPath = path.join(jobDir, 'nobg_in.rgb');
  const outMaskPath = path.join(jobDir, 'nobg_out.mask');

  const inRgbBuf = await sharp(origRgb, { raw: { width, height, channels: 3 } })
    .resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' })
    .raw()
    .toBuffer();
  await fs.writeFile(inRgbPath, inRgbBuf);

  await runBgMaskWorker(resolvedModel, inRgbPath, outMaskPath, MODEL_SIZE);
  const maskBuf = await fs.readFile(outMaskPath);
  if (maskBuf.length !== MODEL_SIZE * MODEL_SIZE) {
    throw new Error('NOBG_INVALID_MASK');
  }

  let solidCount = 0;
  let maxAlpha = 0;
  for (let i = 0; i < maskBuf.length; i += 1) {
    const v = maskBuf[i];
    if (v >= 128) solidCount += 1;
    if (v > maxAlpha) maxAlpha = v;
  }
  if (maxAlpha < 40 || (solidCount / maskBuf.length) < 0.004) {
    throw new Error('NOBG_EMPTY_MASK');
  }

  const resizedMask = await sharp(maskBuf, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } })
    .resize(width, height)
    .raw()
    .toBuffer();

  const rgbaPng = await sharp(origRgb, { raw: { width, height, channels: 3 } })
    .joinChannel(resizedMask, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();

  let croppedPng = rgbaPng;
  try {
    const trimmed = await sharp(rgbaPng).trim({ threshold: 10 }).png().toBuffer();
    if (trimmed.length > 0) croppedPng = trimmed;
  } catch {
    croppedPng = rgbaPng;
  }

  const finalPng = await sharp(croppedPng)
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  await fs.writeFile(outPngPath, finalPng);
  return { width: 512, height: 512, bytes: finalPng.length };
}

async function encodeTransparentPngToWebp(pngPath) {
  const sharp = await getSharp();
  const basePng = await fs.readFile(pngPath);
  const qualities = [WEBP_TUNING.staticQuality, ...[65, 50, 35].filter((q) => q < WEBP_TUNING.staticQuality)];
  let buffer = null;
  for (const q of qualities) {
    buffer = await sharp(basePng)
      .webp({ quality: q, alphaQuality: 100, effort: 4 })
      .toBuffer();
    if (!(CONFIG.maxWebpBytes > 0 && buffer.length > CONFIG.maxWebpBytes)) {
      break;
    }
  }
  return { buffer, width: 512, height: 512 };
}

async function isVideoVisuallyStatic(videoPath, { endAt = null } = {}) {
  const dur = await usableDuration(videoPath, endAt);
  if (!Number.isFinite(dur) || dur < 0.4) {
    return { isStatic: true, frameAt: 0, maxMae: 0, maxChangedPct: 0 };
  }

  const seeks = [0.08, 0.27, 0.46, 0.65, 0.84].map((f) => Math.max(0, Math.min(dur - 0.05, dur * f)));
  const sampled = await Promise.all(
    seeks.map(async (seekSec) => {
      try {
        const { stdout } = await execFileAsync('ffmpeg', [
          '-hide_banner',
          '-loglevel', 'error',
          ...(seekSec > 0 ? ['-ss', seekSec.toFixed(3)] : []),
          '-i', videoPath,
          '-vf', 'scale=64:64:flags=fast_bilinear,format=gray',
          '-frames:v', '1',
          '-f', 'rawvideo',
          'pipe:1',
        ], { encoding: 'buffer', maxBuffer: 64 * 1024, timeout: 15_000, killSignal: 'SIGKILL' });
        return stdout && stdout.length === 64 * 64 ? stdout : null;
      } catch {
        return null;
      }
    })
  );

  const frames = sampled.filter(Boolean);
  if (frames.length < 2) {
    return { isStatic: true, frameAt: 0, maxMae: 0, maxChangedPct: 0 };
  }

  const comparePair = (a, b) => {
    let diffSum = 0;
    let changed = 0;
    const len = a.length;
    for (let i = 0; i < len; i += 1) {
      const d = Math.abs(a[i] - b[i]);
      diffSum += d;
      if (d > 22) changed += 1;
    }
    return { mae: diffSum / len, changedPct: changed / len };
  };

  const ref = frames[Math.floor(frames.length / 2)];
  let maxMae = 0;
  let maxChangedPct = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const vsRef = comparePair(frames[i], ref);
    if (vsRef.mae > maxMae) maxMae = vsRef.mae;
    if (vsRef.changedPct > maxChangedPct) maxChangedPct = vsRef.changedPct;
    if (i > 0) {
      const vsPrev = comparePair(frames[i], frames[i - 1]);
      if (vsPrev.mae > maxMae) maxMae = vsPrev.mae;
      if (vsPrev.changedPct > maxChangedPct) maxChangedPct = vsPrev.changedPct;
    }
  }

  return {
    isStatic: maxMae <= 5.0 && maxChangedPct <= 0.05,
    frameAt: seeks[1] ?? dur * 0.25,
    maxMae,
    maxChangedPct,
  };
}

function buildNoBgMotionAlert(prefix = '/', isAnimatedSticker = false) {
  const what = isAnimatedSticker
    ? 'Ese sticker es *animado* (tiene movimiento)'
    : 'Ese video tiene *movimiento*';
  return [
    `⚠️ ${what} y *${prefix}nobg* (*${prefix}quitarfondo*) no se puede usar en medios en movimiento.`,
    '',
    '✅ *Cómo usarlo:*',
    `▸ Envía o responde a una *foto* con *${prefix}nobg* (también puedes combinarla citando un audio).`,
    `▸ Responde a un *sticker estático* (quieto, con o sin sonido) con *${prefix}nobg*.`,
    `▸ Envía o responde a un *video de imagen fija* (sin movimiento, con o sin música) con *${prefix}nobg*.`,
  ].join('\n');
}

async function handleNoBgJob(msg, content, commandName, commandSpec, ackPromise = null, preResolved = undefined) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const sources = preResolved !== undefined ? preResolved : resolveMediaSources(msg, content);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!sources) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Usa *${p}nobg* (o *${p}quitarfondo*) con:\n▸ Una *foto* (sola o respondiendo a un audio)\n▸ Un *sticker estático* (quieto, con o sin sonido)\n▸ Un *video de imagen fija* (sin movimiento, con o sin música)`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  const replyText = async (msgText) => {
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: msgText }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  };

  try {
    let spec = { ...commandSpec };
    const noBgPngPath = path.join(jobDir, 'nobg.png');
    const wavPath = path.join(jobDir, 'clean.wav');
    const audioPath = path.join(jobDir, 'audio.ogg');
    let audioResult = null;

    if (sources.mode === 'sticker') {
      const rawSticker = await downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message);
      steps.mark(`descarga (${(rawSticker.length / 1024).toFixed(0)} KB)`);

      const img = new Webp.Image();
      await img.load(rawSticker);
      if (img.hasAnim) {
        logLine('INFO', `[NOBG RECHAZADO] [${jobTag(msg)}] sticker animado en ${jid}`);
        await replyText(buildNoBgMotionAlert(p, true));
        return;
      }

      const quoted = getQuotedContext(content);
      const qKey = buildQuotedKey(msg, quoted);
      const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);
      const resolvedAudio = quotedSticker
        ? resolveStickerAudio({ qKey, quotedMsg: quoted?.quotedMessage, quotedSticker, rawSticker, webpImg: img })
        : { audioMessage: sources.audioSource?.message?.audioMessage || null, audioKey: sources.audioSource?.key || null, exifSoundSha: extractExifSoundSha256FromImage(img) };

      if (!resolvedAudio.audioMessage && resolvedAudio.exifSoundSha) {
        await replyText(
          `Ese sticker tiene sonido, pero WhatsApp quita el audio al citarlo cuando el bot no lo ha visto antes. Reenvía el sticker con sonido al chat y vuelve a responderle con *${commandName}*.`
        );
        return;
      }

      const sharp = await getSharp();
      let srcPngPath = path.join(jobDir, 'sticker_src.png');
      await sharp(rawSticker).png().toFile(srcPngPath);
      spec = await applyBlackBarTrim(spec, srcPngPath, msg, { isImage: true });
      if (spec.preCrop) {
        const croppedPath = path.join(jobDir, 'sticker_cropped.png');
        await runFfmpeg(['-y', '-i', srcPngPath, '-vf', `crop=${spec.preCrop.w}:${spec.preCrop.h}:${spec.preCrop.x}:${spec.preCrop.y}`, croppedPath]);
        srcPngPath = croppedPath;
      }

      const tasks = [removeImageBackgroundToPng(srcPngPath, noBgPngPath, jobDir)];
      let audioPromise = Promise.resolve(null);
      if (resolvedAudio.audioMessage) {
        audioPromise = (async () => {
          const rawAudio = await downloadBuffer(sock, resolvedAudio.audioKey || qKey, { audioMessage: resolvedAudio.audioMessage });
          const mime = String(resolvedAudio.audioMessage?.mimetype || '').toLowerCase();
          const isOgg = rawAudio.subarray(0, 4).toString('ascii') === 'OggS' || mime.includes('ogg') || mime.includes('opus');
          if (isOgg && (CONFIG.audioHardLimitBytes <= 0 || rawAudio.length <= CONFIG.audioHardLimitBytes)) {
            return {
              buffer: rawAudio,
              duration: Math.max(1, Number(resolvedAudio.audioMessage?.seconds) || 1),
              bitrateKbps: 'orig',
            };
          }
          const rawAudioPath = path.join(jobDir, 'sticker_aud.media');
          await fs.writeFile(rawAudioPath, rawAudio);
          if (await hasAudioStream(rawAudioPath)) {
            return await convertAudioToAdaptiveOggOpus(rawAudioPath, wavPath, audioPath);
          }
          return null;
        })();
      }
      [, audioResult] = await Promise.all([...tasks, audioPromise]);
      steps.mark('quitar fondo');
    } else if (sources.mode === 'image' || sources.mode === 'image+audio') {
      const hasAudioPair = Boolean(sources.audioSource);
      const rawImg = await downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message);
      let imgPath = path.join(jobDir, 'image.media');
      await fs.writeFile(imgPath, rawImg);

      let audioInputPath = null;
      if (hasAudioPair) {
        const rawAud = await downloadBuffer(sock, sources.audioSource.key, sources.audioSource.message);
        audioInputPath = path.join(jobDir, 'audio_in.media');
        await fs.writeFile(audioInputPath, rawAud);
        steps.mark(`descarga (${((rawImg.length + rawAud.length) / 1024).toFixed(0)} KB)`);
      } else {
        steps.mark(`descarga (${(rawImg.length / 1024).toFixed(0)} KB)`);
      }

      spec = await applyBlackBarTrim(spec, imgPath, msg, { isImage: true });
      if (spec.preCrop) {
        const croppedPath = path.join(jobDir, 'image_cropped.png');
        await runFfmpeg(['-y', '-i', imgPath, '-vf', `crop=${spec.preCrop.w}:${spec.preCrop.h}:${spec.preCrop.x}:${spec.preCrop.y}`, croppedPath]);
        imgPath = croppedPath;
      }

      let audioOutroSpec = spec;
      if (audioInputPath && (sources.audioSource.message?.videoMessage || isVideoDocument(sources.audioSource.message?.documentMessage))) {
        audioOutroSpec = await applyTikTokOutroTrim(spec, audioInputPath, msg);
      }

      const [_, audRes] = await Promise.all([
        removeImageBackgroundToPng(imgPath, noBgPngPath, jobDir),
        audioInputPath && (await hasAudioStream(audioInputPath))
          ? convertAudioToAdaptiveOggOpus(audioInputPath, wavPath, audioPath, CONFIG.maxAudioBytes, { endAt: audioOutroSpec.endAt })
          : Promise.resolve(null),
      ]);
      audioResult = audRes;
      steps.mark('quitar fondo');
    } else if (sources.mode === 'video') {
      const rawVid = await downloadBuffer(sock, sources.visualSource.key, sources.visualSource.message);
      const vidPath = path.join(jobDir, 'video.media');
      await fs.writeFile(vidPath, rawVid);
      steps.mark(`descarga (${(rawVid.length / 1024).toFixed(0)} KB)`);

      spec = await applyTikTokOutroTrim(spec, vidPath, msg);
      const staticCheck = await isVideoVisuallyStatic(vidPath, { endAt: spec.endAt });
      steps.mark(staticCheck.isStatic ? 'imagen fija' : 'con movimiento');

      if (!staticCheck.isStatic) {
        logLine('INFO', `[NOBG RECHAZADO] [${jobTag(msg)}] video con movimiento (mae=${staticCheck.maxMae.toFixed(1)}, changed=${(staticCheck.maxChangedPct * 100).toFixed(1)}%)`);
        await replyText(buildNoBgMotionAlert(p, false));
        return;
      }

      let framePath = path.join(jobDir, 'static_frame.png');
      await runFfmpeg([
        '-y',
        ...(staticCheck.frameAt > 0 ? ['-ss', staticCheck.frameAt.toFixed(3)] : []),
        '-i', vidPath,
        '-frames:v', '1',
        framePath,
      ]);
      spec = await applyBlackBarTrim(spec, framePath, msg, { isImage: true });
      if (spec.preCrop) {
        const croppedPath = path.join(jobDir, 'frame_cropped.png');
        await runFfmpeg(['-y', '-i', framePath, '-vf', `crop=${spec.preCrop.w}:${spec.preCrop.h}:${spec.preCrop.x}:${spec.preCrop.y}`, croppedPath]);
        framePath = croppedPath;
      }

      const hasAudio = await hasAudioStream(vidPath);
      const [_, audRes] = await Promise.all([
        removeImageBackgroundToPng(framePath, noBgPngPath, jobDir),
        hasAudio
          ? convertAudioToAdaptiveOggOpus(vidPath, wavPath, audioPath, CONFIG.maxAudioBytes, { endAt: spec.endAt })
          : Promise.resolve(null),
      ]);
      audioResult = audRes;
      steps.mark('quitar fondo');
    } else {
      await replyText(buildNoBgMotionAlert(p, false));
      return;
    }

    if (audioResult && CONFIG.audioHardLimitBytes > 0 && audioResult.buffer.length > CONFIG.audioHardLimitBytes) {
      await replyText(
        `El audio es demasiado pesado (${(audioResult.buffer.length / 1024).toFixed(0)} KB; máximo ${(CONFIG.audioHardLimitBytes / 1024).toFixed(0)} KB).`
      );
      return;
    }

    const webpResult = await encodeTransparentPngToWebp(noBgPngPath);
    const taggedWebp = await addStickerExif(
      webpResult.buffer,
      CONFIG.packName,
      CONFIG.authorName,
      audioResult ? computeSoundSha256(audioResult.buffer) : null
    );
    if (CONFIG.webpHardLimitBytes > 0 && taggedWebp.length > CONFIG.webpHardLimitBytes) {
      await replyText(`El sticker superó el límite de WhatsApp (${(taggedWebp.length / 1024).toFixed(0)} KB).`);
      return;
    }

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (audioResult) {
      await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        audioBuffer: audioResult.buffer,
        durationSeconds: audioResult.duration,
        isAnimated: false,
        width: 512,
        height: 512,
      }));
    } else {
      await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
        webpBuffer: taggedWebp,
        isAnimated: false,
        width: 512,
        height: 512,
      }));
    }
    steps.mark('envío');

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (${sources.mode}${audioResult ? ' + audio' : ''}) -> ${jid} | WebP ${(taggedWebp.length / 1024).toFixed(0)} KB${audioResult ? ` | Audio ${(audioResult.buffer.length / 1024).toFixed(0)} KB (${audioResult.duration.toFixed(1)}s)` : ''} | ${formatJobTiming(msg, startedAt)} | ${steps}`
    );
  } catch (err) {
    const m = String(err?.message || err || '');
    let userMsg = 'No pude quitar el fondo de esa imagen. Intenta de nuevo en unos segundos.';
    if (m === 'BG_NOT_INSTALLED') {
      userMsg = 'Falta el entorno de Python para quitar el fondo (`tts/venv` con `onnxruntime`).';
    } else if (m.startsWith('BG_MODEL_DOWNLOAD_FAILED')) {
      userMsg = 'No pude descargar el modelo para quitar el fondo en este momento. Revisa tu conexión e intenta de nuevo.';
    } else if (m === 'NOBG_EMPTY_MASK') {
      userMsg = 'No detecté un sujeto claro para separar del fondo en esa imagen.';
    } else if (m === 'BG_TIMEOUT') {
      userMsg = 'Se agotó el tiempo quitando el fondo. Prueba con otra imagen.';
    }
    logLine('ERR', `[NOBG ERROR] [${jobTag(msg)}]`, err?.stack || m, `| ${steps}`);
    await replyText(userMsg);
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseStickerUrlFallback(msg, content, text, normalizedTokens, baseSpec, displayCommandName) {
  let found = extractSupportedVideoUrl(text);
  if (!found) {
    const quoted = getQuotedContext(content);
    const quotedText = extractCommandText(quoted?.quotedMessage);
    const quotedCaption = quoted?.quotedMessage?.documentMessage?.caption;
    found = extractSupportedVideoUrl(quotedText) || extractSupportedVideoUrl(quotedCaption);
  }
  if (!found) return null;

  const firstRaw = normalizedTokens?.[0]?.toLowerCase() || '';
  let posExplicit = /[1-7]$/.test(firstRaw);
  let posOverride = null;
  let strategy = baseSpec.strategy || 'fluid';
  let loopSeconds = baseSpec.loopSeconds ?? null;
  let loopStart = baseSpec.loopStart ?? 0;

  for (const rawTok of (normalizedTokens || []).slice(1)) {
    const tok = rawTok.toLowerCase();
    if (/^https?:\/\//.test(tok)) continue;

    if (tok === 'fijo' || tok === 'estatico' || tok === 'estático') {
      strategy = 'static';
      continue;
    }
    if (tok === 'nitido' || tok === 'nítido' || tok === 'n') {
      strategy = 'sharp';
      continue;
    }
    if (tok === 'medio') {
      strategy = 'medium';
      continue;
    }
    if (tok === 'largo' || tok === 'fluido') {
      strategy = 'fluid';
      continue;
    }
    if (tok === 'loop') {
      strategy = 'loop';
      continue;
    }

    const parsedTime = parseTimestampToken(tok);
    if (parsedTime) {
      if (parsedTime.kind === 'timestamp') {
        loopStart = parsedTime.seconds;
      } else if (parsedTime.kind === 'seconds') {
        loopSeconds = clampLoopDuration(parsedTime.seconds);
      } else if (/^[1-7]$/.test(tok) && (!posExplicit || strategy !== 'loop')) {
        posOverride = POSITIONS[Number.parseInt(tok, 10)] || null;
        posExplicit = true;
      } else if (strategy === 'loop' && loopSeconds === null) {
        loopSeconds = clampLoopDuration(parsedTime.seconds);
      } else if (strategy === 'loop') {
        loopStart = parsedTime.seconds;
      }
    }
  }

  const finalLoopSeconds = loopSeconds ?? CONFIG.defaultLoopSeconds;
  const strategyLabel = strategy === 'static'
    ? 'estático'
    : strategy === 'sharp'
      ? 'nítido'
      : strategy === 'medium'
        ? 'medio'
        : strategy === 'loop'
          ? (loopStart > 0 ? `loop ${finalLoopSeconds}s desde ${formatClockTime(loopStart)}` : `loop ${finalLoopSeconds}s`)
          : 'fluido';

  const posFields = posOverride || {};
  const finalPosLabel = posOverride?.posLabel || baseSpec.posLabel || 'centro';
  const suffixParts = [];
  if (baseSpec.trimBlackBars) {
    suffixParts.push(`sin bordes negros${baseSpec.trimBlackBars === 'aggressive' ? ' (agresivo)' : ''}`);
  }
  const suffixStr = suffixParts.length ? ` (${suffixParts.join(', ')})` : '';

  return {
    commandName: displayCommandName,
    url: found.url,
    platform: found.platform,
    commandSpec: {
      ...baseSpec,
      ...posFields,
      strategy,
      ...(strategy === 'loop' ? { loopSeconds: finalLoopSeconds, loopStart } : {}),
      platform: found.platform,
      label: `${found.platform} ${strategyLabel} ${finalPosLabel}${suffixStr}`,
    },
  };
}

async function handleToImgJob(msg, content, commandName, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  const p = parseCommandPrefix(commandName)?.prefix || CONFIG.commandPrefixes[0] || '/';
  const quoted = getQuotedContext(content);
  const qKey = buildQuotedKey(msg, quoted);
  const quotedSticker = getStickerFromMessage(quoted?.quotedMessage);

  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!quotedSticker) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Responde a un *sticker* (quieto, animado o con sonido) con *${p}toimg* para convertirlo en imagen o video.`
    ));
    return;
  }

  if (!ackPromise) {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  }
  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  await fs.mkdir(jobDir, { recursive: true });
  const steps = createStepTimer();

  try {
    const rawSticker = await downloadBuffer(sock, qKey, { stickerMessage: quotedSticker });
    steps.mark(`descarga (${(rawSticker.length / 1024).toFixed(0)} KB)`);

    const frames = await decodeStickerFrames(rawSticker, { animated: true });
    const sharp = await getSharp();

    if (frames.pages <= 1) {
      const pngBuffer = await sharp(rawSticker).png().toBuffer();
      steps.mark('PNG');

      await waitAfterAck(ackPromise, delayPromise);
      steps.mark('espera anti-ban');

      const sendSock = (await waitForActiveSock()) || sock;
      if (isGroupJid(jid)) {
        await warmGroupMetadata(sendSock, jid).catch(() => {});
      }
      await sendQueue.enqueue(async () => {
        const sent = await sendSock.sendMessage(
          jid,
          { image: pngBuffer, mimetype: 'image/png' },
          CONFIG.quoteReply ? { quoted: msg } : {}
        );
        trackSentMessageId(sent?.key?.id);
      });
      steps.mark('envío');
      logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} (imagen PNG) -> ${jid} | ${(pngBuffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`);
      return;
    }

    const concatLines = [];
    let lastPngPath = null;
    for (let i = 0; i < frames.pages; i += 1) {
      const frameBuf = frames.data.subarray(i * frames.frameBytes, (i + 1) * frames.frameBytes);
      const outPng = path.join(jobDir, `f_${String(i).padStart(4, '0')}.png`);
      await sharp(frameBuf, { raw: { width: frames.width, height: frames.pageHeight, channels: 4 } })
        .flatten({ background: { r: 0, g: 0, b: 0 } })
        .png()
        .toFile(outPng);
      const sec = (Math.max(20, frames.delay[i] || 100) / 1000).toFixed(4);
      const safePath = outPng.replace(/\\/g, '/').replace(/'/g, "'\\''");
      concatLines.push(`file '${safePath}'`, `duration ${sec}`);
      lastPngPath = safePath;
    }
    if (lastPngPath) concatLines.push(`file '${lastPngPath}'`);
    const listPath = path.join(jobDir, 'frames.txt');
    await fs.writeFile(listPath, `${concatLines.join('\n')}\n`, 'utf8');

    let webpImg = null;
    try {
      webpImg = new Webp.Image();
      await webpImg.load(rawSticker);
    } catch {
      webpImg = null;
    }
    const resolvedAudio = resolveStickerAudio({
      qKey,
      quotedMsg: quoted?.quotedMessage,
      quotedSticker,
      rawSticker,
      webpImg,
    });
    let audioFilePath = null;
    if (resolvedAudio.audioMessage) {
      const rawAudio = await downloadBuffer(
        sock,
        resolvedAudio.audioKey || qKey,
        { audioMessage: resolvedAudio.audioMessage }
      ).catch(() => null);
      if (rawAudio && rawAudio.length > 0) {
        const candidateAudio = path.join(jobDir, 'sticker_audio.media');
        await fs.writeFile(candidateAudio, rawAudio);
        if (await hasAudioStream(candidateAudio)) {
          audioFilePath = candidateAudio;
        }
      }
    }

    const mp4Path = path.join(jobDir, 'out.mp4');
    const ffmpegArgs = [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      ...(audioFilePath ? ['-i', audioFilePath] : []),
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      ...(audioFilePath ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']),
      mp4Path,
    ];
    if (audioFilePath) {
      await runFfmpegChannelLayoutSafe(ffmpegArgs, { extraFallbackArgs: ['-ac', '2'] });
    } else {
      await runFfmpeg(ffmpegArgs);
    }

    const [mp4Buffer, dims, duration, jpegThumbnail] = await Promise.all([
      fs.readFile(mp4Path),
      getMediaDimensions(mp4Path),
      getMediaDuration(mp4Path),
      generateJpegThumbnail(mp4Path, path.join(jobDir, 'thumb.jpg')),
    ]);
    steps.mark('MP4');

    await waitAfterAck(ackPromise, delayPromise);
    steps.mark('espera anti-ban');

    const sendSock = (await waitForActiveSock()) || sock;
    if (isGroupJid(jid)) {
      await warmGroupMetadata(sendSock, jid).catch(() => {});
    }
    const uploaded = await prepareWAMessageMedia(
      {
        video: mp4Buffer,
        mimetype: 'video/mp4',
        seconds: Math.max(1, Math.round(duration || 1)),
        ...(dims.width ? { width: dims.width } : {}),
        ...(dims.height ? { height: dims.height } : {}),
        ...(jpegThumbnail ? { jpegThumbnail } : {}),
      },
      uploadOptions(sendSock)
    );
    const waMsg = generateWAMessageFromContent(
      jid,
      { videoMessage: uploaded.videoMessage },
      { userJid: sendSock.user.id, ...(CONFIG.quoteReply ? { quoted: msg } : {}) }
    );
    await sendQueue.enqueue(async () => {
      trackSentMessageId(waMsg.key.id);
      await sendSock.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
    });
    steps.mark('envío');
    logLine('INFO', `[OK] [${jobTag(msg)}] ${commandName} (video MP4${audioFilePath ? ' + audio' : ''}) -> ${jid} | ${(mp4Buffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)} | ${steps}`);
  } catch (err) {
    const message = err?.message || String(err);
    const userMsg = message === 'STICKER_TOO_MANY_FRAMES'
      ? 'Ese sticker animado es demasiado grande para convertirlo.'
      : 'No pude convertir ese sticker. Revisa que no esté corrupto.';
    logLine('ERR', `[TOIMG ERROR] [${jobTag(msg)}]`, err?.stack || message, `| ${steps}`);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  } finally {
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

// /brat texto: sticker estático con el texto en negro sobre fondo blanco
// /bratvid texto (animated): el mismo sticker, con las palabras apareciendo una por una
async function handleBratJob(msg, commandName, bratText, ackPromise = null, { animated = false } = {}) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  if (!bratText) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      `Escribe el texto después del comando, por ejemplo:\n*${commandName} hola a todos*\n\nTambién puedes responder a un mensaje con *${commandName}* para usar su texto.`
    ));
    return;
  }

  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));

  try {
    const result = animated ? await buildBratAnimatedSticker(bratText) : await buildBratSticker(bratText);
    const tagged = await addStickerExif(result.buffer, CONFIG.packName, CONFIG.authorName);

    await waitAfterAck(ackPromise, delayPromise);
    const sendSock = (await waitForActiveSock()) || sock;
    await sendQueue.enqueue(() => sendPlainSticker(sendSock, jid, msg, {
      webpBuffer: tagged,
      isAnimated: animated,
      width: result.width,
      height: result.height,
    }));

    const animInfo = animated ? ` · ${result.frames} frames (${result.mode}, ${result.stepMs} ms, q${result.quality})` : '';
    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} -> ${jid} | ${[...bratText].length} caracteres · ${result.lines} línea(s) · letra ${result.fontPx}px${animInfo} | ${(tagged.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)}`
    );
  } catch (err) {
    const message = err?.message || String(err);
    const userMsg = message === 'BRAT_TOO_LONG'
      ? 'Ese texto es demasiado largo para que se lea en un sticker. Prueba con menos palabras.'
      : 'No pude crear el sticker de texto. Intenta de nuevo.';
    logLine('ERR', `[BRAT ERROR] [${jobTag(msg)}] ${commandName}:`, err?.stack || message);
    await waitAfterAck(ackPromise, delayPromise);
    const replySock = activeSock || sock;
    await sendQueue.enqueue(async () => {
      const sent = await replySock.sendMessage(jid, { text: userMsg }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  }
}

// /brat-voz texto (y /brat-mujer, /brat-es, /brat-robot): el sticker de /brat con el texto leído en voz alta
async function handleBratVoiceJob(msg, commandName, bratText, voiceSpec, ackPromise = null) {
  const startedAt = Date.now();
  await refreshExternalConfig();
  const sock = await waitForActiveSock();
  if (!sock) {
    logLine('WARN', `[DESCARTADO] Sin conexión activa para ${commandName}`);
    return;
  }

  const jid = msg.key.remoteJid;
  if (!ackPromise) {
    await markMessageReadIfPrivate(sock, msg);
  }

  const replyText = async (text) => {
    await sendQueue.enqueue(async () => {
      const sent = await (activeSock || sock).sendMessage(jid, { text }, { quoted: msg }).catch(() => null);
      trackSentMessageId(sent?.key?.id);
    });
  };

  if (!CONFIG.ttsEnabled) {
    await replyText('Los stickers con voz están desactivados en este bot.');
    return;
  }
  const spoken = bratText ? bratSpokenText(bratText) : '';
  if (!bratText || !spoken) {
    await sendQueue.enqueue(() => sendHumanTextReply(
      sock,
      jid,
      msg,
      bratText
        ? 'Ese texto no tiene palabras para leer en voz alta (solo emojis). Agrega algo de texto.'
        : `Escribe el texto después del comando, por ejemplo:\n*${commandName} hola a todos*\n\nTambién puedes responder a un mensaje con *${commandName}* para usar su texto.`
    ));
    return;
  }

  const delayPromise = sleep(randomBetween(
    CONFIG.minReplyDelayMs,
    CONFIG.minReplyDelayMs + CONFIG.extraRandomDelayMs
  ));
  const jobDir = path.join(CONFIG.tempRoot, crypto.randomUUID());
  activeJobsByChat.set(jid, (activeJobsByChat.get(jid) || 0) + 1);

  try {
    await fs.mkdir(jobDir, { recursive: true });
    const speechPath = path.join(jobDir, 'voz.wav');
    const robotPath = path.join(jobDir, 'voz_robot.wav');
    const wavPath = path.join(jobDir, 'clean.wav');
    const audioPath = path.join(jobDir, 'audio.ogg');

    const [image] = await Promise.all([
      buildBratSticker(bratText),
      synthesizeSpeech(spoken, voiceSpec.voice, speechPath),
    ]);
    let audioInput = speechPath;
    if (voiceSpec.effect === 'robot') {
      await runFfmpeg(['-y', '-i', speechPath, '-af', ROBOT_VOICE_FILTER, robotPath]);
      audioInput = robotPath;
    }
    const audio = await convertAudioToAdaptiveOggOpus(audioInput, wavPath, audioPath);
    const tagged = await addStickerExif(image.buffer, CONFIG.packName, CONFIG.authorName, computeSoundSha256(audio.buffer));

    await waitAfterAck(ackPromise, delayPromise);
    const sendSock = (await waitForActiveSock()) || sock;
    await sendQueue.enqueue(() => sendAudioSticker(sendSock, jid, msg, {
      webpBuffer: tagged,
      audioBuffer: audio.buffer,
      durationSeconds: audio.duration,
      isAnimated: false,
      width: image.width,
      height: image.height,
    }));

    logLine(
      'INFO',
      `[OK] [${jobTag(msg)}] ${commandName} (${voiceSpec.label}) -> ${jid} | ${[...spoken].length} caracteres leídos · ${audio.duration.toFixed(1)} s · letra ${image.fontPx}px | ${(tagged.length / 1024).toFixed(0)} KB + audio ${(audio.buffer.length / 1024).toFixed(0)} KB | ${formatJobTiming(msg, startedAt)}`
    );
  } catch (err) {
    const message = err?.message || String(err);
    let userMsg = 'No pude crear el sticker con voz. Intenta de nuevo en un rato.';
    if (message === 'BRAT_TOO_LONG') {
      userMsg = 'Ese texto es demasiado largo para que se lea en un sticker. Prueba con menos palabras.';
    } else if (message === 'TTS_NOT_INSTALLED' || message === 'TTS_VOICE_MISSING') {
      userMsg = `La voz no está instalada en este bot. Mientras tanto puedes usar *${commandName.split('-')[0]}* sin voz.`;
    }
    logLine('ERR', `[BRAT VOZ ERROR] [${jobTag(msg)}] ${commandName}:`, message);
    await waitAfterAck(ackPromise, delayPromise);
    await replyText(userMsg);
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    const current = activeJobsByChat.get(jid) || 1;
    const next = current - 1;
    if (next <= 0) {
      activeJobsByChat.delete(jid);
      await (activeSock || sock).sendPresenceUpdate('paused', jid).catch(() => {});
    } else {
      activeJobsByChat.set(jid, next);
    }
  }
}

let activeSock = null;
let isSocketOpen = false;
let isStarting = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let cachedWaVersion = null;
let authStateCache = null;

async function waitForActiveSock(timeoutMs = 15000) {
  if (activeSock && isSocketOpen) return activeSock;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (activeSock && isSocketOpen) return activeSock;
    await sleep(500);
  }
  return activeSock;
}

async function resolveWaVersion() {
  if (cachedWaVersion) return cachedWaVersion;
  try {
    if (typeof fetchLatestWaWebVersion === 'function') {
      const res = await fetchLatestWaWebVersion();
      if (res?.version) {
        cachedWaVersion = res.version;
        return cachedWaVersion;
      }
    }
  } catch {}
  try {
    const res = await fetchLatestBaileysVersion();
    if (res?.version) {
      cachedWaVersion = res.version;
      return cachedWaVersion;
    }
  } catch {}
  return undefined;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delayMs = Math.min(30000, 4000 * Math.pow(2, Math.min(reconnectAttempts, 3)));
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot().catch((err) => {
      logThrottled('ERR', 'reconnect-fail', `[RECONEXIÓN ERROR] ${err?.message || err}`);
      scheduleReconnect();
    });
  }, delayMs);
}

// Vigilante de atascos. Baileys procesa los mensajes entrantes de a uno, en fila: si uno se queda
// esperando algo que nunca llega, todos los siguientes quedan trabados sin ningún error, aunque la
// conexión siga abierta (el bot "conectado" pero sordo). Si WhatsApp entregó mensajes y ninguno
// salió procesado en STALL_AFTER_MS, se rehace la conexión (la sesión no se toca).
const STALL_MIN_PENDING = 2;
const STALL_AFTER_MS = 2 * 60_000;
const STALL_CHECK_MS = 30_000;
// Si se vuelve a trabar seguido (ej. el mismo mensaje entregado otra vez), espera más antes de reintentar
const STALL_EXTRA_WAIT_MS = [0, 3 * 60_000, 10 * 60_000, 30 * 60_000];
const stallWatch = { pending: 0, firstAt: 0, first: null, restarts: 0 };

function resetStallPending() {
  stallWatch.pending = 0;
  stallWatch.firstAt = 0;
  stallWatch.first = null;
}

// Un mensaje que WhatsApp entregó a esta conexión (antes de que Baileys lo procese)
function noteIncomingMessageNode(sock, node) {
  if (sock !== activeSock) return;
  const attrs = node?.attrs || {};
  // Los chats que se ignoran a propósito nunca llegan a messages.upsert
  if (attrs.from && shouldIgnoreJid(attrs.from)) return;
  if (stallWatch.pending === 0) {
    stallWatch.firstAt = Date.now();
    stallWatch.first = {
      id: attrs.id,
      from: attrs.from,
      participant: attrs.participant,
      type: attrs.type,
      offline: attrs.offline !== undefined,
    };
  }
  stallWatch.pending += 1;
}

// Baileys terminó de procesar al menos un mensaje: la fila avanza
function noteMessagesProcessed(sock) {
  if (sock !== activeSock) return;
  resetStallPending();
  stallWatch.restarts = 0;
}

function checkMessageStall() {
  if (!activeSock || !isSocketOpen || isStarting) return;
  if (stallWatch.pending < STALL_MIN_PENDING) return;
  const waitMs = STALL_AFTER_MS + STALL_EXTRA_WAIT_MS[Math.min(stallWatch.restarts, STALL_EXTRA_WAIT_MS.length - 1)];
  const ageMs = Date.now() - stallWatch.firstAt;
  if (ageMs < waitMs) return;

  const first = stallWatch.first || {};
  stallWatch.restarts += 1;
  logLine(
    'WARN',
    `[ATASCO] ${stallWatch.pending} mensaje(s) recibidos sin procesar hace ${Math.round(ageMs / 1000)}s. ` +
      `Primero: id ${first.id || '?'} de ${first.from || '?'}${first.participant ? ` (${first.participant})` : ''}` +
      `${first.type ? `, tipo ${first.type}` : ''}${first.offline ? ', pendiente de cuando estaba apagado' : ''}. ` +
      `Rehaciendo la conexión (vez ${stallWatch.restarts} seguida; detalle en baileys-debug.log)`
  );
  resetStallPending();
  startBot().catch((err) => {
    logThrottled('ERR', 'stall-reconnect-fail', `[ATASCO] No se pudo rehacer la conexión: ${err?.message || err}`);
    scheduleReconnect();
  });
}

setInterval(checkMessageStall, STALL_CHECK_MS);

// Tipos de sincronización inicial que se aceptan del teléfono. Traen la tabla número ↔ LID (y los nombres),
// que Baileys necesita para no desfasar la sesión. Se dejan fuera el historial de chats (RECENT, FULL,
// ON_DEMAND) y los estados: pesan mucho y el bot no los usa. Los mensajes que vienen aquí salen como
// 'messaging-history.set' (el bot no lo escucha), nunca como mensajes nuevos: no se responden comandos viejos.
const MINIMAL_HISTORY_SYNC_TYPES = new Set([
  proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP,
  proto.HistorySync.HistorySyncType.PUSH_NAME,
  proto.HistorySync.HistorySyncType.NON_BLOCKING_DATA,
]);

async function startBot() {
  if (isStarting) return;
  isStarting = true;

  try {
    if (activeSock) {
      try {
        activeSock.ev.removeAllListeners();
        activeSock.ws?.close();
      } catch {}
      activeSock = null;
      isSocketOpen = false;
    }

    if (!authStateCache) {
      authStateCache = await useMultiFileAuthState(CONFIG.authDir);
    }
    const { state, saveCreds } = authStateCache;
    const version = await resolveWaVersion();

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      logger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger),
      },
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      // Sincronización mínima con el teléfono: solo lo que trae la tabla número ↔ LID y los nombres.
      // Con todo apagado Baileys avisa "DANGER ... INSTABILITY AND SESSION ERRORS".
      shouldSyncHistoryMessage: ({ syncType }) => MINIMAL_HISTORY_SYNC_TYPES.has(syncType),
      maxMsgRetryCount: 2,
      shouldIgnoreJid,
      msgRetryCounterCache,
      cachedGroupMetadata: async (jid) => groupMetaCache.get(normalizeGroupJid(jid)),
      printQRInTerminal: false,
    });

    activeSock = sock;
    resetStallPending();
    // Vigilante de atascos: cuenta lo que entrega WhatsApp (los listeners de Baileys siguen igual)
    sock.ws.on('CB:message', (node) => noteIncomingMessageNode(sock, node));
    // @rexxhayanasi/elaina-baileys@1.4.7 no registra listener para nodos raíz <status>,
    // por lo que nunca envía <ack class="status"> y WhatsApp corta la sesión cada 50 min (código 500).
    sock.ws.on('CB:status', (node) => {
      if (sock !== activeSock) return;
      const attrs = node?.attrs;
      if (!attrs?.id || !attrs?.from) return;
      const ackAttrs = {
        id: attrs.id,
        to: attrs.from,
        class: 'status',
      };
      if (attrs.participant) ackAttrs.participant = attrs.participant;
      if (attrs.recipient) ackAttrs.recipient = attrs.recipient;
      if (attrs.type) ackAttrs.type = attrs.type;
      sock.sendNode({ tag: 'ack', attrs: ackAttrs }).catch(() => {});
    });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('group-participants.update', (update) => {
      if (update?.id) groupMetaCache.del(normalizeGroupJid(update.id));
    });
    sock.ev.on('groups.update', (updates) => {
      if (!Array.isArray(updates)) return;
      for (const g of updates) {
        if (g?.id) groupMetaCache.del(normalizeGroupJid(g.id));
      }
    });

    let pairingRequested = false;

    sock.ev.on('connection.update', async (update) => {
      if (sock !== activeSock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr && !CONFIG.usePairingCode) {
        qrcode.generate(qr, { small: true });
      }

      if (
        CONFIG.usePairingCode &&
        !sock.authState.creds.registered &&
        !pairingRequested &&
        (connection === 'connecting' || Boolean(qr))
      ) {
        pairingRequested = true;
        if (!CONFIG.botNumber) {
          logLine('ERR', '[CONFIG] Falta BOT_NUMBER en el archivo .env (número del bot con código de país, solo dígitos). Copia .env.example a .env y complétalo.');
          return;
        }
        try {
          await sleep(2500);
          const code = await sock.requestPairingCode(CONFIG.botNumber);
          await showPairingCode(code, CONFIG.botNumber);
        } catch (err) {
          pairingRequested = false;
          console.error('[ERROR PAIRING CODE]', err?.message || err);
        }
      }

      if (connection === 'open') {
        isSocketOpen = true;
        reconnectAttempts = 0;
        if (pairingRequested) {
          logLine('INFO', '[VINCULADO] WhatsApp quedó vinculado. La sesión se guardó en ./auth_session.');
        }
        clearPairingCodeFile();
        logLine(
          'INFO',
          `[CONECTADO] Bot activo (${CONFIG.botNumber}) | Privado: ${CONFIG.privateOnlyOwnerAndSelf ? 'solo dueño+propio' : 'todos'} | Grupos: ${CONFIG.respondInGroupsOnlySelf ? `por permiso (|permiso-on) · ${dynamicAllowedGroups.size + CONFIG.allowedGroupJids.length} habilitado(s) · ACK ${CONFIG.groupAckMode} · cooldown ${Math.round(CONFIG.groupUserCooldownMs / 1000)}s` : 'desactivado'} | Tope/min: ${CONFIG.maxStickersPerMinutePerUser || '∞'} por usuario · ${CONFIG.maxStickersPerMinuteGlobal || '∞'} total | Prefijos: ${CONFIG.commandPrefixes.join(' ')} | Comandos: /s1..7, /largo[1..7], /medio[1..7], /nitido[1..7], /loop[1..7], /fijo[1..7], /tktk, /dl, /descargar, /play, /yt, /audio, /shazam, /bass../lento, /ver, /nobg, /robar, /toimg, /r1..5, /brat, /bratvid, /brat-voz/-mujer/-es/-robot/-dora/-alex/-santa (experimental), /borde, /borderon, /borderoff, /autoson, /autodlon, -border, -border2, -tk0, /id, /menu (/help, .menu)`
        );
      }

      if (connection === 'close') {
        isSocketOpen = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const errMsg = lastDisconnect?.error?.message || '';
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        logThrottled(
          'WARN',
          `close:${statusCode}:${errMsg.slice(0, 40)}`,
          `[DESCONECTADO] Código: ${statusCode} (${errMsg}). Reconectando: ${shouldReconnect}`
        );
        if (shouldReconnect) {
          scheduleReconnect();
        } else {
          logLine('ERR', '[SESIÓN CERRADA] Borra ./auth_session para volver a vincular.');
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      noteMessagesProcessed(sock); // cualquier tipo (también 'append') cuenta como avance
      if (sock !== activeSock) return;

      for (const m of messages) {
        if (!m?.message) continue;
        cacheViewOnceMessageIfApplicable(m);
        cacheMediaMessageIfApplicable(m, unwrapMessageContent(m.message));
      }

      if (type !== 'notify') return;

      for (const msg of messages) {
        if (botSentIds.has(msg.key?.id)) continue;

        const accessCheck = await isAllowedIncomingMessage(sock, msg);
        if (!accessCheck.allowed) continue;

        const jid = accessCheck.jid;

        if (!msg.message) {
          if (msg.messageStubType) {
            logThrottled(
              'WARN',
              `stub:${jid}:${msg.messageStubType}`,
              `[MENSAJE NO DESCIFRADO] ${jid} (stubType: ${msg.messageStubType})`
            );
          }
          continue;
        }

        const content = unwrapMessageContent(msg.message);
        if (!content) continue;

        if (content.reactionMessage) {
          await refreshExternalConfig();
          if (!CONFIG.reactionTriggersEnabled) continue;

          const normalizedEmoji = normalizeReactionEmoji(content.reactionMessage.text);
          if (!normalizedEmoji) continue;

          const mappedCmd = CONFIG.reactionTriggerMap?.get(normalizedEmoji);
          if (!mappedCmd) continue;

          const targetId = content.reactionMessage.key?.id;
          const cached = targetId ? findCachedMediaForReaction(targetId, jid) : null;
          if (!cached) continue;

          const sources = extractDirectMediaSources(cached.msg, cached.content);
          if (!sources) continue;

          const baseSpec = COMMANDS[mappedCmd] || LONG_STICKER_COMMANDS[mappedCmd] || STATIC_STICKER_COMMANDS[mappedCmd];
          if (!baseSpec) continue;

          const senderKey = normalizeUserJid(accessCheck.isGroup ? (msg.key?.participant || '') : jid) || jid;
          if (isDuplicateReactionTrigger(targetId, mappedCmd, senderKey)) continue;

          if (accessCheck.isGroup && !(await isExemptFromGroupCooldown(sock, msg))) {
            if (!passesGroupUserCooldown(jid, msg)) continue;
          }
          const pendingHeavy = processingQueue.pendingCount + downloadQueue.pendingCount;
          if (!msg.key.fromMe && CONFIG.maxPendingQueue > 0 && pendingHeavy >= CONFIG.maxPendingQueue) {
            continue;
          }
          const limit = await checkPerMinuteLimits(sock, msg, jid, accessCheck.isGroup);
          if (!limit.ok) continue;

          const finalSpec = isBlackBarsAutoTrimChat(jid)
            ? { ...baseSpec, trimBlackBars: true, label: `${baseSpec.label} sin bordes negros` }
            : baseSpec;

          const replyTargetMsg = {
            ...cached.msg,
            key: { ...cached.msg.key, remoteJid: jid },
          };
          const queuePos = processingQueue.activeCount + processingQueue.pendingCount + 1;
          logLine(
            'INFO',
            `[COLA] [REACCIÓN ${normalizedEmoji}->${mappedCmd}] [${jobTag(replyTargetMsg)}] (${sources.mode}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
          );
          processingQueue.enqueue(() => handleStickerJob(
            replyTargetMsg,
            cached.content,
            mappedCmd,
            finalSpec,
            null,
            sources,
            {
              silent: true,
              minDelayMs: CONFIG.reactionDelayMinMs,
              maxDelayMs: CONFIG.reactionDelayMaxMs,
            }
          ));
          continue;
        }

        if (accessCheck.permissionCommand) {
          await handlePermissionCommand(msg, jid, accessCheck.permissionCommand);
          continue;
        }

        const text = extractCommandText(content);

        await refreshExternalConfig();

        const parsedPrefix = text ? parseCommandPrefix(text) : null;
        const tokens = text ? text.split(/\s+/) : [];
        let commandToken = parsedPrefix ? parsedPrefix.normalizedCommand : '';
        let trimBarsRequested = false; // false | true (-border) | 'aggressive' (-border2)
        let keepTikTokOutro = false; // sufijo -tk0
        if (parsedPrefix) {
          // Los sufijos -border/-border2 y -tk0 pueden ir en cualquier orden
          let baseCommand = commandToken;
          let bars = false;
          let keepOutro = false;
          for (let i = 0; i < 2; i++) {
            if (!keepOutro && KEEP_TIKTOK_OUTRO_SUFFIX_RE.test(baseCommand)) {
              baseCommand = baseCommand.replace(KEEP_TIKTOK_OUTRO_SUFFIX_RE, '');
              keepOutro = true;
              continue;
            }
            const suffixMatch = bars ? null : baseCommand.match(BLACK_BARS_SUFFIX_RE);
            if (suffixMatch) {
              baseCommand = baseCommand.replace(BLACK_BARS_SUFFIX_RE, '');
              bars = suffixMatch[1] ? 'aggressive' : true;
              continue;
            }
            break;
          }
          if ((bars || keepOutro) && isStickerCreationCommand(baseCommand)) {
            commandToken = baseCommand;
            trimBarsRequested = bars;
            keepTikTokOutro = keepOutro;
          }
        }
        const normalizedTokens = [commandToken, ...tokens.slice(1)];
        const firstToken = commandToken;
        const displayFirstToken = parsedPrefix ? parsedPrefix.rawCommand : '';
        const secondToken = normalizedTokens[1]?.toLowerCase();

        const hasKnownCommand = Boolean(parsedPrefix && isKnownCommand(firstToken));

        if (!hasKnownCommand) {
          const autoDlEnabled = Boolean(text && isAutoModeEnabledForMessage('dl', jid, msg));
          const autoStickerEnabled = isAutoModeEnabledForMessage('sticker', jid, msg);
          const autoUrl = (text && (autoDlEnabled || autoStickerEnabled))
            ? extractSupportedVideoUrl(text)
            : null;
          const directMedia = autoStickerEnabled ? extractDirectMediaSources(msg, content) : null;
          const wantAutoDl = Boolean(autoDlEnabled && autoUrl);
          const wantAutoStickerMedia = Boolean(autoStickerEnabled && directMedia && directMedia.mode !== 'sticker');
          const wantAutoStickerUrl = Boolean(autoStickerEnabled && !wantAutoStickerMedia && autoUrl);

          if (wantAutoDl || wantAutoStickerMedia || wantAutoStickerUrl) {
            if (accessCheck.isGroup && !(await isExemptFromGroupCooldown(sock, msg))) {
              if (!passesGroupUserCooldown(jid, msg)) continue;
            }
            const pendingHeavyAuto = processingQueue.pendingCount + downloadQueue.pendingCount;
            if (!msg.key.fromMe && CONFIG.maxPendingQueue > 0 && pendingHeavyAuto >= CONFIG.maxPendingQueue) {
              continue;
            }
            const limitAuto = await checkPerMinuteLimits(sock, msg, jid, accessCheck.isGroup);
            if (!limitAuto.ok) continue;

            const pAuto = CONFIG.commandPrefixes[0] || '/';
            let sharedAck = null;

            // 1) Auto-descarga de enlaces (si el chat o usuario activó autodl)
            if (wantAutoDl) {
              const autoCmd = `${pAuto}dl`;
              const queuePosAuto = downloadQueue.activeCount + downloadQueue.pendingCount + 1;
              sharedAck = scheduleAckReply(
                msg,
                wantAutoStickerUrl
                  ? `Recibido (${autoCmd} + ${pAuto}s1 · ${autoUrl.platform}). Descargando video y preparando tu sticker...${queuePosAuto > 1 ? ` En cola (#${queuePosAuto})` : ''}`
                  : `Recibido (${autoCmd} · ${autoUrl.platform}). Descargando video en buena calidad...${queuePosAuto > 1 ? ` En cola (#${queuePosAuto})` : ''}`
              );
              logLine(
                'INFO',
                `[COLA] [AUTO-DL] [${jobTag(msg)}] ${autoUrl.platform} de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosAuto})`
              );
              downloadQueue.enqueue(() => handleVideoDownloadJob(msg, { url: autoUrl.url, platform: autoUrl.platform, commandName: autoCmd }, sharedAck));
            }

            // 2) Auto-sticker de foto / video / GIF directo (ignora stickers ya hechos para no crear bucles)
            if (wantAutoStickerMedia) {
              const autoCmd = `${pAuto}s1`;
              const baseSpecAuto = COMMANDS['/s1'];
              const finalSpecAuto = isBlackBarsAutoTrimChat(jid)
                ? { ...baseSpecAuto, trimBlackBars: true, label: `${baseSpecAuto.label} sin bordes negros` }
                : baseSpecAuto;
              const queuePosAuto = processingQueue.activeCount + processingQueue.pendingCount + 1;
              const ackAuto = sharedAck || scheduleAckReply(
                msg,
                buildAckText(autoCmd, finalSpecAuto, 'sticker', directMedia, queuePosAuto)
              );
              logLine(
                'INFO',
                `[COLA] [AUTO-STICKER] [${jobTag(msg)}] (${directMedia.mode}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosAuto})`
              );
              processingQueue.enqueue(() => handleStickerJob(msg, content, autoCmd, finalSpecAuto, ackAuto, directMedia));
            } else if (wantAutoStickerUrl) {
              // 3) Auto-sticker desde enlace compatible (TikTok, YouTube, Instagram, X, Facebook, Reddit, Pinterest)
              const autoCmd = `${pAuto}s1`;
              const baseSpecAuto = COMMANDS['/s1'];
              const specAuto = {
                ...baseSpecAuto,
                strategy: 'fluid',
                platform: autoUrl.platform,
                trimBlackBars: isBlackBarsAutoTrimChat(jid) ? true : false,
                label: `${autoUrl.platform} ${baseSpecAuto.posLabel}`,
              };
              const queuePosAuto = processingQueue.activeCount + processingQueue.pendingCount + 1;
              const ackStickerUrl = sharedAck || scheduleAckReply(
                msg,
                buildAckText(autoCmd, specAuto, 'tiktok', null, queuePosAuto)
              );
              logLine(
                'INFO',
                `[COLA] [AUTO-STICKER URL] [${jobTag(msg)}] ${autoUrl.platform} de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosAuto})`
              );
              processingQueue.enqueue(() => handleSocialUrlStickerJob(
                msg,
                { commandName: autoCmd, url: autoUrl.url, platform: autoUrl.platform, commandSpec: specAuto },
                ackStickerUrl
              ));
            }
          }

          continue;
        }

        // /borderoff y /borderon: solo dueño o cuenta del bot, y solo para este chat
        const blackBarsToggle = BLACK_BARS_TOGGLE_COMMANDS[firstToken];
        if (blackBarsToggle) {
          if (!(await isOwnerOrSelfSender(sock, msg))) {
            logLine('INFO', `[BORDES] Ignorado ${displayFirstToken} de ${msg.key.participant || jid}: solo el dueño o el bot pueden usarlo`);
            continue;
          }
          const chatKey = chatKeyForBlackBars(jid);
          const wasOn = blackBarsOffChats.has(chatKey);
          if (blackBarsToggle === 'off') blackBarsOffChats.add(chatKey);
          else blackBarsOffChats.delete(chatKey);
          if (wasOn !== blackBarsOffChats.has(chatKey)) {
            await saveBlackBarsChats().catch((err) => {
              logLine('ERR', `[BORDES ERROR] No se pudo guardar black_bars_chats.json: ${err?.message || err}`);
            });
          }
          logLine('INFO', `[BORDES] ${blackBarsToggle === 'off' ? 'Quitado automático activado' : 'Quitado automático desactivado'} en ${jid} (chats activos: ${blackBarsOffChats.size})`);
          const replyText = blackBarsToggle === 'off'
            ? '✂️ Bordes negros OFF en este chat: los stickers se crearán quitando automáticamente las franjas negras (arriba, abajo o a los lados).'
            : '🖼️ Bordes negros ON en este chat: los stickers se crean como antes. Usa por ejemplo *-border* al final del comando (ej. *s1-border*) para quitarlos solo una vez.';
          ackQueue.enqueue(async () => {
            const active = await waitForActiveSock();
            if (!active) return;
            await markMessageReadIfPrivate(active, msg);
            await sendHumanTextReply(active, jid, msg, replyText);
          });
          continue;
        }

        const autoModeToggle = AUTO_MODE_TOGGLE_COMMANDS[firstToken];
        if (autoModeToggle) {
          if (autoModeToggle.scope === 'chat' && !(await isOwnerOrSelfSender(sock, msg))) {
            logLine('INFO', `[AUTO-MODO] Ignorado ${displayFirstToken} de ${msg.key.participant || jid}: solo el dueño o el bot pueden cambiarlo globalmente`);
            continue;
          }

          const chatKey = chatKeyForBlackBars(jid);
          const userScopeKey = `${chatKey}::${senderKeyForAutoMode(msg, jid)}`;
          const targetSet = autoModeToggle.kind === 'dl'
            ? (autoModeToggle.scope === 'chat' ? autoDlGlobalChats : autoDlUserChats)
            : (autoModeToggle.scope === 'chat' ? autoStickerGlobalChats : autoStickerUserChats);
          const entryKey = autoModeToggle.scope === 'chat' ? chatKey : userScopeKey;

          const hadIt = targetSet.has(entryKey);
          if (autoModeToggle.enabled) targetSet.add(entryKey);
          else targetSet.delete(entryKey);
          if (hadIt !== targetSet.has(entryKey)) {
            await saveAutoChatModes().catch((err) => {
              logLine('ERR', `[AUTO-MODO ERROR] No se pudo guardar auto_chat_modes.json: ${err?.message || err}`);
            });
          }

          const globalSet = autoModeToggle.kind === 'dl' ? autoDlGlobalChats : autoStickerGlobalChats;
          const whatLabel = autoModeToggle.kind === 'dl' ? 'Auto-descarga de enlaces' : 'Auto-sticker';
          const whatInputs = autoModeToggle.kind === 'dl'
            ? 'enlaces compatibles'
            : 'fotos, videos, GIFs o enlaces (TikTok, YouTube, IG, X, FB, Reddit, Pinterest)';
          const emoji = autoModeToggle.kind === 'dl' ? '📥' : '✨';
          let replyText;
          if (autoModeToggle.scope === 'chat') {
            replyText = autoModeToggle.enabled
              ? `${emoji} *${whatLabel} ACTIVADO para todo este chat.*\nTodos los miembros que envíen ${whatInputs} recibirán la respuesta automática.`
              : `${emoji} *${whatLabel} DESACTIVADO para todo este chat.*`;
          } else if (autoModeToggle.enabled) {
            replyText = `${emoji} *${whatLabel} ACTIVADO solo para ti en este chat.*\nCada vez que envíes ${autoModeToggle.kind === 'dl' ? 'un enlace compatible' : 'una foto, video, GIF o enlace compatible'}, se procesará automáticamente.`;
          } else if (accessCheck.isGroup && globalSet.has(chatKey)) {
            replyText = `${emoji} Tu modo personal quedó desactivado, pero *${whatLabel}* sigue activo *para todo el grupo* (solo el dueño puede apagarlo globalmente).`;
          } else {
            replyText = `${emoji} *${whatLabel} DESACTIVADO para ti en este chat.*`;
          }

          logLine('INFO', `[AUTO-MODO] ${firstToken} (${autoModeToggle.kind}/${autoModeToggle.scope}=${autoModeToggle.enabled}) -> ${jid}`);
          ackQueue.enqueue(async () => {
            const active = await waitForActiveSock();
            if (!active) return;
            await markMessageReadIfPrivate(active, msg);
            await sendHumanTextReply(active, jid, msg, replyText);
          });
          continue;
        }

        // Quitar bordes negros: por sufijo "-border" o porque el chat tiene /borderoff (solo comandos de stickers)
        // -border2 manda sobre el modo normal del chat
        const trimBlackBars = trimBarsRequested || (isBlackBarsAutoTrimChat(jid) ? true : false);
        const withBlackBarTrim = (spec) => {
          if (!spec) return spec;
          let out = spec;
          if (trimBlackBars) {
            out = {
              ...out,
              trimBlackBars,
              label: `${out.label} sin bordes negros${trimBlackBars === 'aggressive' ? ' (agresivo)' : ''}`,
            };
          }
          if (keepTikTokOutro) {
            out = { ...out, keepTikTokOutro: true, label: `${out.label} con final de TikTok` };
          }
          return out;
        };

        // Anti-ban: cooldown por usuario en grupos (cuenta propia y dueño exentos)
        if (accessCheck.isGroup && !(await isExemptFromGroupCooldown(sock, msg))) {
          if (!passesGroupUserCooldown(jid, msg)) {
            logThrottled('INFO', `cooldown:${jid}:${msg.key.participant}`, `[COOLDOWN] Ignorado ${displayFirstToken} de ${msg.key.participant || '?'} en ${jid}`);
            continue;
          }
        }

        // Anti-ban: tope de cola (la cuenta propia queda exenta)
        const isLightCommand = ['/id', '/gid', ...HELP_COMMANDS].includes(firstToken);
        // El tope cuenta lo pendiente de las dos colas (stickers y /dl)
        const pendingHeavy = processingQueue.pendingCount + downloadQueue.pendingCount;
        if (
          !isLightCommand
          && !msg.key.fromMe
          && CONFIG.maxPendingQueue > 0
          && pendingHeavy >= CONFIG.maxPendingQueue
        ) {
          logLine('WARN', `[COLA LLENA] [${jobTag(msg)}] Ignorado ${displayFirstToken} de ${jid} (pendientes: ${pendingHeavy})`);
          notifyLimitOnce(msg, jid);
          continue;
        }

        // Anti-ban: tope de stickers/trabajos por minuto (por usuario y total del bot)
        if (!isLightCommand) {
          const limit = await checkPerMinuteLimits(sock, msg, jid, accessCheck.isGroup);
          if (!limit.ok) {
            logThrottled(
              'WARN',
              `rate:${limit.reason}:${limit.userKey}`,
              `[LIMITE/MIN] [${jobTag(msg)}] Ignorado ${displayFirstToken} de ${limit.userKey} en ${jid} (${limit.reason})`
            );
            notifyLimitOnce(msg, jid);
            continue;
          }
        }

        if (firstToken === '/id' || firstToken === '/gid') {
          ackQueue.enqueue(async () => {
            const active = await waitForActiveSock();
            if (!active) return;
            await markMessageReadIfPrivate(active, msg);
            await sendHumanTextReply(active, jid, msg, jid);
          });
          continue;
        }

        if (HELP_COMMANDS.includes(firstToken)) {
          // "/menu texto" muestra solo esa parte; si la palabra no es una parte, el menú completo
          const section = findMenuSection(text.trim().split(/\s+/)[1]);
          ackQueue.enqueue(async () => {
            const active = await waitForActiveSock();
            if (!active) return;
            await markMessageReadIfPrivate(active, msg);
            const isOwner = await isOwnerOrSelfSender(active, msg);
            await sendHumanTextReply(active, jid, msg, buildHelpText({
              isSelf: msg.key.fromMe === true,
              isOwner,
              pushName: msg.pushName,
              section,
            }));
          });
          continue;
        }

        const bratVoiceSpec = BRAT_VOICE_COMMANDS[firstToken];
        const bratAnimated = BRAT_ANIM_COMMANDS.has(firstToken);
        if (firstToken === '/brat' || bratVoiceSpec || bratAnimated) {
          // El texto va después del comando (se respetan los saltos de línea);
          // si no hay, se usa el texto del mensaje al que responde
          let bratText = text.trim().replace(/^\S+\s*/, '');
          if (!bratText) {
            const quoted = getQuotedContext(content);
            bratText = (extractCommandText(quoted?.quotedMessage) || '').trim();
          }
          const queuePosBrat = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackSpec = bratVoiceSpec || (bratAnimated ? { label: 'texto animado' } : null);
          const ackPromise = bratText
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, ackSpec, 'brat', null, queuePosBrat))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${[...bratText].length} caracteres${bratVoiceSpec ? ` · ${bratVoiceSpec.label}` : ''}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosBrat})`
          );
          processingQueue.enqueue(() => (bratVoiceSpec
            ? handleBratVoiceJob(msg, displayFirstToken, bratText, bratVoiceSpec, ackPromise)
            : handleBratJob(msg, displayFirstToken, bratText, ackPromise, { animated: bratAnimated })));
          continue;
        }

        const tiktokCmd = parseTikTokCommand(msg, content, text, normalizedTokens);
        if (tiktokCmd) {
          tiktokCmd.commandName = `${parsedPrefix.prefix}${tiktokCmd.commandName.slice(1)}`;
          const queuePos = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = tiktokCmd.url
            ? scheduleAckReply(msg, buildAckText(tiktokCmd.commandName, tiktokCmd.commandSpec, 'tiktok', null, queuePos))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${tiktokCmd.commandName} (${tiktokCmd.commandSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
          );
          processingQueue.enqueue(() => handleTikTokStickerJob(msg, tiktokCmd, ackPromise));
          continue;
        }

        if (firstToken === '/dl' || firstToken === '/descargar') {
          const textUrl = extractSupportedVideoUrl(text);
          let parsed = textUrl ? { url: textUrl.url, platform: textUrl.platform, commandName: displayFirstToken } : null;
          if (!parsed) {
            const quoted = getQuotedContext(content);
            const quotedText = extractCommandText(quoted?.quotedMessage);
            const quotedCaption = quoted?.quotedMessage?.documentMessage?.caption;
            const quotedUrl = extractSupportedVideoUrl(quotedText) || extractSupportedVideoUrl(quotedCaption);
            if (quotedUrl) parsed = { url: quotedUrl.url, platform: quotedUrl.platform, commandName: displayFirstToken };
          }
          const queuePos = downloadQueue.activeCount + downloadQueue.pendingCount + 1;
          let ackPromise = null;
          if (!parsed) {
            ackQueue.enqueue(async () => {
              const activeSock2 = await waitForActiveSock();
              if (!activeSock2) return;
              await markMessageReadIfPrivate(activeSock2, msg);
              await sendHumanTextReply(
                activeSock2,
                jid,
                msg,
                `Uso: ${displayFirstToken} <enlace> (o responde a un mensaje con enlace usando ${displayFirstToken}). Plataformas: TikTok, X/Twitter, YouTube, Instagram, Facebook, Reddit, Pinterest.`
              );
            });
            continue;
          }
          ackPromise = scheduleAckReply(
            msg,
            `Recibido (${displayFirstToken} · ${parsed.platform}). Descargando video en buena calidad...${queuePos > 1 ? ` En cola (#${queuePos})` : ''}`
          );
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${parsed.platform}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
          );
          downloadQueue.enqueue(() => handleVideoDownloadJob(msg, parsed, ackPromise));
          continue;
        }

        const borderSpec = BORDER_COMMANDS[firstToken];
        if (borderSpec) {
          const media = resolveBorderMediaSource(msg, content);
          const queuePosB = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = media
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, borderSpec, 'border', media, queuePosB))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${media?.mediaType || 'sin medio'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosB})`
          );
          processingQueue.enqueue(() => handleStickerEditJob(msg, displayFirstToken, borderSpec, media, 'border', ackPromise));
          continue;
        }

        if (STEAL_COMMANDS.has(firstToken)) {
          const stealArgs = parseStealArgs(text);
          const quoted = getQuotedContext(content);
          const hasSticker = Boolean(getStickerFromMessage(quoted?.quotedMessage));
          const queuePosS = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = stealArgs && hasSticker
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'steal', null, queuePosS))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${stealArgs ? `"${stealArgs.packName}"${stealArgs.authorName ? ` | "${stealArgs.authorName}"` : ''}` : 'sin texto'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosS})`
          );
          processingQueue.enqueue(() => handleStealStickerJob(msg, content, displayFirstToken, stealArgs, ackPromise));
          continue;
        }

        if (PLAY_COMMANDS.has(firstToken)) {
          const rawQuery = text.trim().replace(/^\S+\s*/, '').trim();
          const quoted = getQuotedContext(content);
          const hasQuery = Boolean(rawQuery || (extractCommandText(quoted?.quotedMessage) || '').trim());
          const queuePosP = downloadQueue.activeCount + downloadQueue.pendingCount + 1;
          const ackPromise = hasQuery
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'play', null, queuePosP))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} ("${rawQuery || 'citado'}") de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosP})`
          );
          downloadQueue.enqueue(() => handlePlayJob(msg, content, displayFirstToken, rawQuery, ackPromise));
          continue;
        }

        if (YT_COMMANDS.has(firstToken)) {
          const rawQuery = text.trim().replace(/^\S+\s*/, '').trim();
          const quoted = getQuotedContext(content);
          const hasQuery = Boolean(rawQuery || (extractCommandText(quoted?.quotedMessage) || '').trim());
          const queuePosY = downloadQueue.activeCount + downloadQueue.pendingCount + 1;
          const ackPromise = hasQuery
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'yt', null, queuePosY))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} ("${rawQuery || 'citado'}") de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosY})`
          );
          downloadQueue.enqueue(() => handleYtVideoJob(msg, content, displayFirstToken, rawQuery, ackPromise));
          continue;
        }

        if (TOIMG_COMMANDS.has(firstToken)) {
          const quoted = getQuotedContext(content);
          const hasSticker = Boolean(getStickerFromMessage(quoted?.quotedMessage));
          const queuePosT = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = hasSticker
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'toimg', null, queuePosT))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${hasSticker ? 'sticker' : 'sin sticker'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosT})`
          );
          processingQueue.enqueue(() => handleToImgJob(msg, content, displayFirstToken, ackPromise));
          continue;
        }

        if (AUDIO_EXTRACT_COMMANDS.has(firstToken)) {
          const audioSource = resolveAudioExtractSource(msg, content, text);
          const targetQueue = audioSource?.kind === 'url' ? downloadQueue : processingQueue;
          const queuePosA = targetQueue.activeCount + targetQueue.pendingCount + 1;
          const ackPromise = audioSource
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'audio', null, queuePosA))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${audioSource ? (audioSource.platform || audioSource.mediaType) : 'sin fuente'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosA})`
          );
          targetQueue.enqueue(() => handleAudioExtractJob(msg, content, displayFirstToken, text, ackPromise, audioSource));
          continue;
        }

        const audioEffectSpec = AUDIO_EFFECT_COMMANDS[firstToken];
        if (audioEffectSpec) {
          const effectSource = resolveAudioExtractSource(msg, content, text);
          const targetQueue = effectSource?.kind === 'url' ? downloadQueue : processingQueue;
          const queuePosE = targetQueue.activeCount + targetQueue.pendingCount + 1;
          const ackPromise = effectSource
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, audioEffectSpec, 'effect', null, queuePosE))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${audioEffectSpec.label} · ${effectSource ? (effectSource.platform || effectSource.mediaType) : 'sin fuente'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosE})`
          );
          targetQueue.enqueue(() => handleAudioEffectJob(msg, content, displayFirstToken, audioEffectSpec, text, ackPromise, effectSource));
          continue;
        }

        if (SHAZAM_COMMANDS.has(firstToken)) {
          const shazamSource = resolveAudioExtractSource(msg, content, text);
          const targetQueue = shazamSource?.kind === 'url' ? downloadQueue : processingQueue;
          const queuePosZ = targetQueue.activeCount + targetQueue.pendingCount + 1;
          const ackPromise = shazamSource
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'shazam', null, queuePosZ))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${shazamSource ? (shazamSource.platform || shazamSource.mediaType) : 'sin fuente'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosZ})`
          );
          targetQueue.enqueue(() => handleShazamJob(msg, content, displayFirstToken, text, ackPromise, shazamSource));
          continue;
        }

        if (VIEW_ONCE_COMMANDS.has(firstToken)) {
          const voSource = resolveViewOnceSource(msg, content);
          const queuePosV = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = voSource
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, null, 'viewonce', null, queuePosV))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${voSource ? voSource.mediaType : 'sin view-once'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosV})`
          );
          processingQueue.enqueue(() => handleViewOnceJob(msg, content, displayFirstToken, ackPromise, voSource));
          continue;
        }

        if (NOBG_COMMANDS.has(firstToken)) {
          const noBgSources = resolveMediaSources(msg, content);
          const noBgSpec = withBlackBarTrim({ ...POSITIONS[1], keepTikTokOutro, label: 'sin fondo' });
          const queuePosN = processingQueue.activeCount + processingQueue.pendingCount + 1;
          const ackPromise = noBgSources
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, noBgSpec, 'nobg', noBgSources, queuePosN))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${noBgSources?.mode || 'sin medio'}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePosN})`
          );
          processingQueue.enqueue(() => handleNoBgJob(msg, content, displayFirstToken, noBgSpec, ackPromise, noBgSources));
          continue;
        }

        const loopCmd = parseLoopCommand(normalizedTokens);

        let longKey = firstToken;
        if (
          /^\/largo[1-7]?$/.test(firstToken)
          && (secondToken === 'n' || secondToken === 'nitido' || secondToken === 'nítido')
        ) {
          longKey = `/nitido${firstToken.slice(6)}`;
        }

        const stickerCommandName = loopCmd
          ? loopCmd.commandName
          : (COMMANDS[firstToken] ? firstToken : longKey);
        const displayStickerCommand = `${parsedPrefix.prefix}${stickerCommandName.slice(1)}`;
        const stickerSpec = withBlackBarTrim(loopCmd?.commandSpec || COMMANDS[firstToken] || LONG_STICKER_COMMANDS[longKey]);
        const staticSpec = withBlackBarTrim(STATIC_STICKER_COMMANDS[firstToken]);
        const cropSpec = CROP_COMMANDS[firstToken];
        if (!stickerSpec && !staticSpec && !cropSpec) {
          continue;
        }

        const queuePos = processingQueue.activeCount + processingQueue.pendingCount + 1;
        if (staticSpec) {
          const resolved = resolveStaticStickerAction(msg, content, secondToken);
          if (resolved.action === 'delete-cover') {
            logLine('INFO', `[COLA] [${jobTag(msg)}] ${displayFirstToken} borrar portada de ${jid}${msg.key.fromMe ? ' (propio)' : ''}`);
            processingQueue.enqueue(() => handleDeleteStaticCoverJob(msg, displayFirstToken));
          } else if (resolved.action === 'save-cover') {
            logLine('INFO', `[COLA] [${jobTag(msg)}] ${displayFirstToken} guardar portada (${staticSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`);
            processingQueue.enqueue(() => handleSaveStaticCoverJob(msg, resolved.imageSource, displayFirstToken, staticSpec));
          } else {
            const socialParsed = !resolved.sources
              ? parseStickerUrlFallback(msg, content, text, normalizedTokens, staticSpec, displayFirstToken)
              : null;
            if (socialParsed) {
              const ackPromise = scheduleAckReply(
                msg,
                buildAckText(socialParsed.commandName, socialParsed.commandSpec, 'tiktok', null, queuePos)
              );
              logLine(
                'INFO',
                `[COLA] [${jobTag(msg)}] ${socialParsed.commandName} (${socialParsed.commandSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
              );
              processingQueue.enqueue(() => handleSocialUrlStickerJob(msg, socialParsed, ackPromise));
            } else {
              const canAck = resolved.sources
                && (resolved.sources.mode !== 'saved-image+audio' || Boolean(await readSavedStaticCover(getCoverOwnerKey(msg))));
              const ackPromise = canAck
                ? scheduleAckReply(msg, buildAckText(displayFirstToken, staticSpec, 'sticker', resolved.sources, queuePos))
                : null;
              logLine(
                'INFO',
                `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${staticSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
              );
              processingQueue.enqueue(() => handleStickerJob(msg, content, displayFirstToken, staticSpec, ackPromise, resolved.sources));
            }
          }
        } else if (stickerSpec) {
          const sources = resolveMediaSources(msg, content);
          const socialParsed = !sources
            ? parseStickerUrlFallback(msg, content, text, normalizedTokens, stickerSpec, displayStickerCommand)
            : null;
          if (socialParsed) {
            const ackPromise = scheduleAckReply(
              msg,
              buildAckText(socialParsed.commandName, socialParsed.commandSpec, 'tiktok', null, queuePos)
            );
            logLine(
              'INFO',
              `[COLA] [${jobTag(msg)}] ${socialParsed.commandName} (${socialParsed.commandSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
            );
            processingQueue.enqueue(() => handleSocialUrlStickerJob(msg, socialParsed, ackPromise));
          } else {
            const ackPromise = sources
              ? scheduleAckReply(msg, buildAckText(displayStickerCommand, stickerSpec, 'sticker', sources, queuePos))
              : null;
            logLine(
              'INFO',
              `[COLA] [${jobTag(msg)}] ${displayStickerCommand} (${stickerSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
            );
            processingQueue.enqueue(() => handleStickerJob(msg, content, displayStickerCommand, stickerSpec, ackPromise, sources));
          }
        } else {
          const media = resolveCropMediaSource(msg, content);
          const ackPromise = media
            ? scheduleAckReply(msg, buildAckText(displayFirstToken, cropSpec, 'crop', media, queuePos))
            : null;
          logLine(
            'INFO',
            `[COLA] [${jobTag(msg)}] ${displayFirstToken} (${cropSpec.label}) de ${jid}${msg.key.fromMe ? ' (propio)' : ''} (posición: ${queuePos})`
          );
          if (media?.mediaType === 'sticker') {
            processingQueue.enqueue(() => handleStickerEditJob(msg, displayFirstToken, cropSpec, media, 'square', ackPromise));
          } else {
            processingQueue.enqueue(() => handleCropMediaJob(msg, content, displayFirstToken, cropSpec, ackPromise, media));
          }
        }
      }
    });
  } finally {
    isStarting = false;
  }
}

// ---------- Primera vinculación: pedir el número, mostrar el código y dejarlo en un archivo ----------
// Solo actúa cuando ./auth_session todavía no está vinculada; con una sesión vinculada no hace nada.
const PAIRING_CODE_FILE = path.resolve('./CODIGO-VINCULACION.txt');
const ENV_FILE = path.resolve('./.env');
const ENV_EXAMPLE_FILE = path.resolve('./.env.example');

const PAIRING_STEPS = [
  'En el teléfono del bot:',
  '  1. Abre WhatsApp > Ajustes (o el menú ⋮) > Dispositivos vinculados',
  '  2. Toca "Vincular un dispositivo"',
  '  3. Toca "Vincular con el número de teléfono"',
  '  4. Escribe el código',
];

function printBox(lines) {
  const width = Math.max(...lines.map((line) => [...line].length));
  const out = [
    `┌${'─'.repeat(width + 2)}┐`,
    ...lines.map((line) => `│ ${line}${' '.repeat(width - [...line].length)} │`),
    `└${'─'.repeat(width + 2)}┘`,
  ];
  console.log(`\n${out.join('\n')}\n`);
}

// Escribe solo en bot.log (logLine también imprime en la terminal y el recuadro ya se mostró)
function appendLogFileOnly(level, message) {
  fs.appendFile(LOG_FILE, `[${new Date().toISOString()}] [${level}] ${message}\n`).catch(() => {});
}

async function writePairingCodeFile(lines) {
  const text = [...lines, '', `(Creado por el bot el ${new Date().toLocaleString()}; se borra solo al vincular.)`, ''];
  await fs.writeFile(PAIRING_CODE_FILE, text.join(os.EOL), 'utf8').catch((err) => {
    logLine('WARN', `[VINCULACIÓN] No se pudo escribir ${path.basename(PAIRING_CODE_FILE)}: ${err?.message || err}`);
  });
}

function clearPairingCodeFile() {
  fs.rm(PAIRING_CODE_FILE, { force: true }).catch(() => {});
}

async function showPairingCode(code, number) {
  const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
  printBox([
    'VINCULAR WHATSAPP',
    '',
    `Código:  ${formatted}`,
    `Número:  +${number}`,
    '',
    ...PAIRING_STEPS,
    '',
    'Si el bot se reconecta, muestra un código nuevo: usa siempre el último.',
  ]);
  appendLogFileOnly('INFO', `[VINCULACIÓN] Código para +${number}: ${formatted} (también en ${path.basename(PAIRING_CODE_FILE)})`);
  await writePairingCodeFile([
    'CÓDIGO PARA VINCULAR EL BOT A WHATSAPP',
    '',
    `Código:  ${formatted}`,
    `Número:  +${number}`,
    '',
    ...PAIRING_STEPS,
    '',
    'Si el bot se reconecta, este archivo se actualiza con un código nuevo: usa siempre el último.',
  ]);
}

async function isSessionLinked() {
  try {
    const creds = JSON.parse(await fs.readFile(path.join(CONFIG.authDir, 'creds.json'), 'utf8'));
    return creds?.registered === true;
  } catch {
    return false;
  }
}

function parsePhoneInput(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  return digits;
}

// Cambia o agrega KEY=valor en .env (lo crea a partir de .env.example si no existe)
async function saveEnvValues(values) {
  let text;
  try {
    text = await fs.readFile(ENV_FILE, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    text = await fs.readFile(ENV_EXAMPLE_FILE, 'utf8').catch(() => '');
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  for (const [key, value] of Object.entries(values)) {
    const re = new RegExp(`^[ \\t]*${key}[ \\t]*=.*$`, 'm');
    if (re.test(text)) {
      text = text.replace(re, `${key}=${value}`);
    } else {
      text = `${text}${text && !text.endsWith('\n') ? eol : ''}${key}=${value}${eol}`;
    }
  }
  await fs.writeFile(ENV_FILE, text, 'utf8');
}

async function askNumbersInTerminal() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let answered = false;
  const cancel = () => {
    console.log('\nCancelado. Vuelve a abrir el bot cuando quieras vincularlo.');
    process.exit(0);
  };
  rl.on('SIGINT', cancel);
  // Ctrl+Z / Ctrl+D (fin de la entrada) a mitad de una pregunta: salir avisando, no quedarse colgado
  rl.on('close', () => { if (!answered) cancel(); });

  printBox([
    'PRIMERA VEZ: VAMOS A VINCULAR EL BOT',
    '',
    'Escribe el número de WhatsApp que será el bot,',
    'con código de país (ej: 573001234567 para Colombia).',
    'Puedes escribirlo con +, espacios o guiones.',
  ]);

  let botNumber = null;
  let ownerNumber = CONFIG.ownerNumber || '';
  try {
    while (!botNumber) {
      const candidate = parsePhoneInput(await rl.question('Número del bot: '));
      if (!candidate) {
        console.log('  Ese número no parece válido. Escribe el código de país y el número (ej: 573001234567).');
        continue;
      }
      const answer = (await rl.question(`  Se usará +${candidate}. ¿Es correcto? (S/n): `)).trim().toLowerCase();
      if (answer === '' || answer.startsWith('s') || answer.startsWith('y')) botNumber = candidate;
    }

    if (!ownerNumber) {
      console.log('\nOpcional: tu número personal (dueño). No tiene los límites anti-spam y puede usar /borderoff.');
      while (true) {
        const raw = (await rl.question('Tu número personal (Enter para omitir): ')).trim();
        if (!raw) break;
        const candidate = parsePhoneInput(raw);
        if (candidate) {
          ownerNumber = candidate;
          break;
        }
        console.log('  Ese número no parece válido. Escríbelo con código de país, o deja vacío para omitir.');
      }
    }
    answered = true;
  } finally {
    rl.close();
  }

  ENV.botNumber = botNumber;
  CONFIG.botNumber = botNumber;
  const toSave = { BOT_NUMBER: botNumber };
  if (ownerNumber && !ENV.ownerNumber) {
    ENV.ownerNumber = ownerNumber;
    CONFIG.ownerNumber = ownerNumber;
    toSave.OWNER_NUMBER = ownerNumber;
  }
  try {
    await saveEnvValues(toSave);
    console.log('\nGuardado en .env: la próxima vez no te lo preguntará.\nPidiendo el código de vinculación a WhatsApp...');
  } catch (err) {
    console.log(`\nNo se pudo guardar en .env (${err?.message || err}). Esta vez funciona igual; escríbelo a mano en .env para la próxima.`);
  }
}

async function prepareFirstLink() {
  if (await isSessionLinked()) {
    clearPairingCodeFile(); // por si quedó uno de una vinculación anterior
    return;
  }
  if (!CONFIG.usePairingCode || CONFIG.botNumber) return;

  if (process.stdin.isTTY && process.stdout.isTTY) {
    await askNumbersInTerminal();
    return;
  }

  // Sin terminal (arranque automático u oculto): no se puede preguntar, se deja el aviso en el archivo
  await writePairingCodeFile([
    'EL BOT NO ESTÁ VINCULADO Y FALTA SU NÚMERO',
    '',
    'Opción 1: abre una terminal en la carpeta del bot y ejecuta "npm start".',
    '          El bot te pedirá el número y te mostrará el código.',
    'Opción 2: escribe BOT_NUMBER=573001234567 (tu número, solo dígitos) en el archivo .env',
    '          y vuelve a abrir el bot. El código aparecerá en este archivo.',
  ]);
}

// Una sola copia del bot: dos copias con la misma sesión se expulsan entre sí (error 440 "conflict").
// Se usa un puerto local como candado; Windows/Linux lo liberan solos si el bot se cierra o se cae.
const SINGLE_INSTANCE_PORT = Number.parseInt(process.env.BOT_LOCK_PORT || '47391', 10) || 47391;
let singleInstanceServer = null;

function acquireSingleInstanceLock() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err?.code === 'EADDRINUSE') {
        resolve(false);
      } else {
        // Otro problema con el puerto: no se bloquea el arranque por eso
        console.warn(`[AVISO] No se pudo comprobar si hay otra copia del bot (${err?.code || err?.message}).`);
        resolve(true);
      }
    });
    server.listen({ port: SINGLE_INSTANCE_PORT, host: '127.0.0.1', exclusive: true }, () => {
      server.unref();
      singleInstanceServer = server;
      resolve(true);
    });
  });
}

// Errores que Baileys deja sin atrapar cuando la conexión se cae a mitad de un envío
// ("Connection Closed", 428, etc.). Antes cerraban el bot; ahora se registran y el bot se reconecta solo.
function isConnectionError(err) {
  const code = err?.output?.statusCode;
  const msg = String(err?.message || err || '');
  return Boolean(err?.isBoom)
    || [408, 428, 440, 500, 503, 515].includes(code)
    || /Connection (Closed|Lost|Terminated)|Timed Out|stream errored|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up/i.test(msg);
}

function registerCrashGuards() {
  process.on('unhandledRejection', (reason) => {
    const tag = isConnectionError(reason) ? 'conexión' : 'general';
    logThrottled(
      'ERR',
      `unhandled:${String(reason?.message || reason).slice(0, 60)}`,
      `[ERROR NO ATRAPADO · ${tag}] ${reason?.message || reason} (el bot sigue funcionando)`
    );
  });
  process.on('uncaughtException', (err) => {
    if (isConnectionError(err)) {
      logThrottled(
        'ERR',
        `uncaught:${String(err?.message).slice(0, 60)}`,
        `[ERROR NO ATRAPADO · conexión] ${err?.message} (el bot sigue funcionando)`
      );
      return;
    }
    // Un error desconocido puede dejar el bot en mal estado: mejor cerrar y que el lanzador lo reabra
    logLine('ERR', '[FATAL]', err?.stack || err?.message || err);
    process.exit(1);
  });
}

// Cierre limpio (Ctrl+C, cerrar consola, apagado): cierra el WebSocket y deja terminar
// las escrituras pendientes de credenciales para no dañar ./auth_session.
let isShuttingDown = false;
function registerShutdownHandlers() {
  const shutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logLine('INFO', `[APAGADO] Señal ${signal} recibida, cerrando conexión...`);
    stopVoiceWorker();
    stopBgWorker();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try {
      isSocketOpen = false;
      activeSock?.ev?.removeAllListeners?.('connection.update');
      activeSock?.ws?.close();
    } catch {}
    // Margen para que terminen de escribirse creds/keys y allowed_groups.json
    await Promise.race([allowedGroupsWriteChain.catch(() => {}), sleep(1500)]);
    await sleep(800);
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try {
      process.on(signal, () => { shutdown(signal); });
    } catch {}
  }
}

async function init() {
  if (!(await acquireSingleInstanceLock())) {
    const msg = '[YA ABIERTO] Ya hay otra copia del bot corriendo (puede estar oculta por el arranque automático). '
      + 'Ciérrala primero (por ejemplo con autoarranque\\detener-bot.cmd) y vuelve a intentar. '
      + 'Dos copias a la vez se desconectan entre sí (error 440).';
    console.error(msg);
    await fs.appendFile(LOG_FILE, `[${new Date().toISOString()}] [WARN] ${msg}\n`).catch(() => {});
    process.exit(2);
  }
  registerCrashGuards();
  verifyAudioStickerProtoSupport();
  await pruneOldLogs();
  setInterval(() => pruneOldLogs(), 60 * 60 * 1000).unref();

  await refreshExternalConfig(true);
  setInterval(() => refreshExternalConfig().catch(() => {}), 10_000).unref();

  await loadAllowedGroups();
  await loadBlackBarsChats();
  await loadAutoChatModes();
  await loadAudioStickersCache();
  await pruneIgnoredGroupSenderKeys();
  registerShutdownHandlers();

  await fs.rm(CONFIG.tempRoot, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(CONFIG.tempRoot, { recursive: true });
  await fs.mkdir(CONFIG.staticCoversDir, { recursive: true });

  await prepareFirstLink();
  ensureNotoEmojiFont(); // en segundo plano: no retrasa el arranque
  await startBot();
}

init().catch((err) => {
  logLine('ERR', '[FATAL]', err?.stack || err?.message || err);
  process.exit(1);
});
