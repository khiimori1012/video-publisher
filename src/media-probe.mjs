import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm']);
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const COVER_MAX_BYTES = 2 * 1024 * 1024;

export function resolveToolPath(name, envKey, preferredPaths = []) {
  const fromEnv = envKey && process.env[envKey] ? String(process.env[envKey]).trim() : '';
  if (fromEnv) return fromEnv;
  for (const candidate of preferredPaths) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return name;
}

export function getDefaultToolPaths(overrides = {}) {
  return {
    ffprobe:
      overrides.ffprobePath ||
      resolveToolPath('ffprobe', 'FFPROBE_PATH', ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe']),
    ffmpeg:
      overrides.ffmpegPath ||
      resolveToolPath('ffmpeg', 'FFMPEG_PATH', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']),
    sips: overrides.sipsPath || resolveToolPath('sips', 'SIPS_PATH', ['/usr/bin/sips']),
  };
}

export function guessMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.srt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

export function classifyAspectRatio(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return 'unknown';
  }
  const ratio = w / h;
  if (ratio <= 0.72) return '9:16';
  if (ratio >= 1.45) return '16:9';
  if (ratio >= 0.85 && ratio <= 1.18) return '1:1';
  return 'other';
}

function parseFrameRate(rawRate) {
  const str = String(rawRate || '').trim();
  if (!str || str === '0/0') return null;
  if (str.includes('/')) {
    const [num, den] = str.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return null;
  }
  const val = Number(str);
  return Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : null;
}

function getStreamRotation(stream) {
  const tagRot = Number(stream?.tags?.rotate);
  if (Number.isFinite(tagRot) && tagRot !== 0) return Math.abs(tagRot) % 360;
  if (Array.isArray(stream?.side_data_list)) {
    for (const item of stream.side_data_list) {
      const rot = Number(item?.rotation);
      if (Number.isFinite(rot) && rot !== 0) return Math.abs(rot) % 360;
    }
  }
  return 0;
}

export async function checkMediaTools(options = {}) {
  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;

  const probeTool = async (binPath, args) => {
    try {
      const { stdout, stderr } = await run(binPath, args, { timeout: 5000 });
      const firstLine = String(stdout || stderr || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      return { available: true, path: binPath, version: firstLine || 'ok' };
    } catch (err) {
      return {
        available: false,
        path: binPath,
        error: err && err.message ? err.message : 'unavailable',
      };
    }
  };

  const [ffprobe, ffmpeg, sips] = await Promise.all([
    probeTool(tools.ffprobe, ['-version']),
    probeTool(tools.ffmpeg, ['-version']),
    probeTool(tools.sips, ['--help']),
  ]);

  return {
    ready: ffprobe.available && ffmpeg.available,
    allReady: ffprobe.available && ffmpeg.available && sips.available,
    ffprobe,
    ffmpeg,
    sips,
  };
}

export async function probeVideo(filePath, options = {}) {
  const absPath = path.resolve(String(filePath || ''));
  if (!fs.existsSync(absPath)) {
    throw new Error(`找不到视频文件：${absPath}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`视频路径不是普通文件：${absPath}`);
  }

  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;
  const { stdout } = await run(
    tools.ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
    { timeout: options.timeoutMs || 15000, maxBuffer: 4 * 1024 * 1024 },
  );

  let parsed;
  try {
    parsed = JSON.parse(String(stdout || '{}'));
  } catch (err) {
    throw new Error(`解析 ffprobe 输出失败：${err.message}`);
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s && s.codec_type === 'video');
  if (!videoStream) {
    throw new Error(`文件不包含有效视频轨：${path.basename(absPath)}`);
  }
  const audioStream = streams.find((s) => s && s.codec_type === 'audio');

  let width = Number(videoStream.width) || 0;
  let height = Number(videoStream.height) || 0;
  const rotation = getStreamRotation(videoStream);
  if (rotation === 90 || rotation === 270) {
    [width, height] = [height, width];
  }

  const rawDuration = Number(parsed.format?.duration ?? videoStream.duration ?? 0);
  const durationSec = Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.round(rawDuration * 100) / 100 : 0;
  const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate) || null;
  const aspect = classifyAspectRatio(width, height);
  const aspectRatio = width > 0 && height > 0 ? Math.round((width / height) * 1000) / 1000 : null;

  return {
    filePath: absPath,
    fileName: path.basename(absPath),
    mimeType: guessMimeType(absPath),
    sizeBytes: stat.size,
    width,
    height,
    aspect,
    aspectRatio,
    durationSec,
    fps,
    codec: String(videoStream.codec_name || 'unknown'),
    hasAudio: Boolean(audioStream),
  };
}

function readPngDimensionsFallback(absPath) {
  try {
    const fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (
      bytesRead >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }
  } catch {
    // 忽略兜底解析异常
  }
  return { width: 0, height: 0 };
}

export async function probeImage(filePath, options = {}) {
  const absPath = path.resolve(String(filePath || ''));
  if (!fs.existsSync(absPath)) {
    throw new Error(`找不到图片文件：${absPath}`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`图片路径不是普通文件：${absPath}`);
  }

  let width = 0;
  let height = 0;
  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;

  try {
    const { stdout } = await run(
      tools.ffprobe,
      ['-v', 'error', '-print_format', 'json', '-show_streams', absPath],
      { timeout: options.timeoutMs || 10000, maxBuffer: 2 * 1024 * 1024 },
    );
    const parsed = JSON.parse(String(stdout || '{}'));
    const stream = (parsed.streams || []).find((s) => s && s.width && s.height);
    if (stream) {
      width = Number(stream.width) || 0;
      height = Number(stream.height) || 0;
    }
  } catch {
    const fallback = readPngDimensionsFallback(absPath);
    width = fallback.width;
    height = fallback.height;
  }

  const ratio = width > 0 && height > 0 ? width / height : 0;
  const aspect =
    ratio <= 0 ? 'unknown' : ratio < 0.9 ? '3:4' : ratio > 1.25 ? '16:9' : '1:1';

  return {
    filePath: absPath,
    fileName: path.basename(absPath),
    mimeType: guessMimeType(absPath),
    sizeBytes: stat.size,
    width,
    height,
    aspect,
  };
}

/**
 * 使用本机 ffmpeg 按指定秒数截取 16:9 或 3:4 PNG 封面，绝不改动原视频
 */
export async function extractCoverFrame(videoPath, outputPath, options = {}) {
  const absVideo = path.resolve(String(videoPath || ''));
  const absOut = path.resolve(String(outputPath || ''));
  if (!fs.existsSync(absVideo)) {
    throw new Error(`找不到源视频文件：${absVideo}`);
  }

  const targetAspect = options.targetAspect === '3:4' ? '3:4' : '16:9';
  const targetWidth = targetAspect === '3:4' ? 1080 : 1280;
  const targetHeight = targetAspect === '3:4' ? 1440 : 720;
  const requestedSec = Number(options.timestampSec);
  const timestampSec = Number.isFinite(requestedSec) && requestedSec >= 0 ? requestedSec : 2.0;

  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;
  const vf = `scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=increase,crop=${targetWidth}:${targetHeight}`;

  const runCaptureAt = async (sec) => {
    await run(
      tools.ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(sec),
        '-i',
        absVideo,
        '-frames:v',
        '1',
        '-vf',
        vf,
        absOut,
      ],
      { timeout: options.timeoutMs || 20000, maxBuffer: 4 * 1024 * 1024 },
    );
  };

  await runCaptureAt(timestampSec);
  if (!fs.existsSync(absOut) || fs.statSync(absOut).size === 0) {
    if (timestampSec > 0) {
      await runCaptureAt(0);
    }
  }

  if (!fs.existsSync(absOut) || fs.statSync(absOut).size === 0) {
    throw new Error('截帧失败：未能生成有效的 PNG 封面文件');
  }

  const info = await probeImage(absOut, options);
  return {
    ...info,
    targetAspect,
    timestampSec,
  };
}

/**
 * 封面超过 2MB 或为 .webp 时，调用 macOS sips 在临时目录转为 <=2MB JPEG，原图零改动
 */
export async function compressCoverForUpload(imagePath, options = {}) {
  const absImage = path.resolve(String(imagePath || ''));
  if (!fs.existsSync(absImage)) {
    throw new Error(`找不到封面图片：${absImage}`);
  }

  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : COVER_MAX_BYTES;
  const stat = fs.statSync(absImage);
  const ext = path.extname(absImage).toLowerCase();
  const isWebp = ext === '.webp';

  if (!isWebp && stat.size <= maxBytes) {
    return {
      path: absImage,
      converted: false,
      mimeType: guessMimeType(absImage),
      sizeBytes: stat.size,
      cleanup: () => {},
    };
  }

  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;
  const tmpFile = path.join(
    os.tmpdir(),
    `video-pub-cover-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jpg`,
  );

  const cleanup = () => {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // 忽略清理异常
    }
  };

  const attempts = [
    { quality: '88', maxDim: null },
    { quality: '78', maxDim: 1920 },
    { quality: '68', maxDim: 1440 },
    { quality: '55', maxDim: 1280 },
  ];

  try {
    let lastSize = stat.size;
    for (const attempt of attempts) {
      const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', attempt.quality];
      if (attempt.maxDim) {
        args.push('-Z', String(attempt.maxDim));
      }
      args.push(absImage, '--out', tmpFile);
      await run(tools.sips, args, { timeout: options.timeoutMs || 15000 });
      if (fs.existsSync(tmpFile)) {
        lastSize = fs.statSync(tmpFile).size;
        if (lastSize > 0 && lastSize <= maxBytes) {
          return {
            path: tmpFile,
            converted: true,
            mimeType: 'image/jpeg',
            sizeBytes: lastSize,
            cleanup,
          };
        }
      }
    }

    if (fs.existsSync(tmpFile) && fs.statSync(tmpFile).size > 0) {
      return {
        path: tmpFile,
        converted: true,
        mimeType: 'image/jpeg',
        sizeBytes: fs.statSync(tmpFile).size,
        cleanup,
      };
    }

    cleanup();
    throw new Error('封面压缩转换失败：未能输出有效的 JPEG 文件');
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * 100% 离线生成迷你合法 MP4（供 video-pub demo 与离线单测使用）
 */
export async function createDemoVideo(outputPath, options = {}) {
  const absOut = path.resolve(String(outputPath || ''));
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const aspect = options.aspect === '9:16' ? '9:16' : '16:9';
  const width = options.width || (aspect === '9:16' ? 360 : 640);
  const height = options.height || (aspect === '9:16' ? 640 : 360);
  const durationSec = Number(options.durationSec) > 0 ? Number(options.durationSec) : 3;
  const color = options.color || (aspect === '9:16' ? '#eff6ff' : '#f1f5f9');

  const tools = getDefaultToolPaths(options);
  const run = options.execFileImpl || execFileAsync;

  await run(
    tools.ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=${width}x${height}:r=24:d=${durationSec}`,
      '-f',
      'lavfi',
      '-i',
      `anullsrc=r=44100:cl=stereo:d=${durationSec}`,
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      absOut,
    ],
    { timeout: options.timeoutMs || 25000, maxBuffer: 4 * 1024 * 1024 },
  );

  return probeVideo(absOut, options);
}
