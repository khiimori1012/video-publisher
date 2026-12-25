import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  countChars,
  normalizeTags,
  resolvePlatformCovers,
  resolvePlatformVideo,
} from '../platform-rules.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_DIR = path.resolve(__dirname, '../..');

export const XHS_VIDEO_HELPER_VERSION = '0.1.0';
export const XHS_VIDEO_HELPER_CHANNEL = 'video-pub-xhs-helper';
export const XHS_VIDEO_STREAM_PORT_NAME = 'video-pub-xhs-stream';
export const XHS_VIDEO_BRIDGE_PORT_NAME = 'video-pub-xhs-bridge';
export const XHS_VIDEO_TARGET_URL = 'https://creator.xiaohongshu.com/publish/publish?target=video';
export const XHS_VIDEO_CHUNK_BYTES = 2 * 1024 * 1024;

export const XHS_VIDEO_HELPER_ACTIONS = {
  PING: 'VIDEO_PUB_XHS_HELPER_PING',
  FILL: 'VIDEO_PUB_XHS_HELPER_FILL',
  PROGRESS: 'VIDEO_PUB_XHS_HELPER_PROGRESS',
};

export const LOCAL_PROJECT_MEDIA_URL_RE =
  /^http:\/\/(127\.0\.0\.1|localhost):\d+\/api\/projects\/[a-zA-Z0-9._-]+\/media\/[a-zA-Z0-9._-]+$/;

export function getXhsVideoHelperDir(rootDir) {
  if (rootDir) {
    const candidate = path.join(rootDir, 'extensions', 'xhs-video-helper');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(REPO_ROOT_DIR, 'extensions', 'xhs-video-helper');
}

/**
 * 防 SSRF 严格校验：仅允许指向本机 127.0.0.1 / localhost 工作台的受控项目媒体 URL
 */
export function isSafeLoopbackProjectMediaUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!LOCAL_PROJECT_MEDIA_URL_RE.test(trimmed)) return false;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:') return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;

  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;

  const parts = parsed.pathname.split('/');
  // ['', 'api', 'projects', slug, 'media', assetId]
  if (parts.length !== 6) return false;
  const slug = parts[3];
  const assetId = parts[5];
  if (!slug || !assetId) return false;
  if (slug === '.' || slug === '..' || slug.includes('..')) return false;
  if (assetId === '.' || assetId === '..' || assetId.includes('..')) return false;

  return true;
}

/**
 * 强校验小红书视频伴侣负载：
 * 1. 永远强制锁定 draftOnly 为 true 且 isAutoPublish 为 false
 * 2. videoUrl 与可选 coverUrl 必须通过本机防 SSRF 校验
 * 3. 标题严格 <= 20 字
 */
export function assertDraftOnlyXhsVideoPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw Object.assign(new Error('安全红线拦截：小红书视频伴侣负载不能为空！'), {
      statusCode: 400,
      code: 'INVALID_PAYLOAD',
    });
  }
  if (payload.isAutoPublish !== false || payload.draftOnly !== true) {
    throw Object.assign(
      new Error('安全红线拦截：小红书视频伴侣负载必须显式锁定 draftOnly 为 true 且 isAutoPublish 为 false，严禁自动公开发布！'),
      { statusCode: 400, code: 'DRAFT_ONLY_VIOLATION' },
    );
  }
  if (!isSafeLoopbackProjectMediaUrl(payload.videoUrl)) {
    throw Object.assign(
      new Error(`安全红线拦截：非法的本机视频地址 ${String(payload.videoUrl || '').slice(0, 80)}`),
      { statusCode: 400, code: 'INVALID_MEDIA_URL' },
    );
  }
  if (payload.coverUrl && !isSafeLoopbackProjectMediaUrl(payload.coverUrl)) {
    throw Object.assign(
      new Error(`安全红线拦截：非法的本机封面地址 ${String(payload.coverUrl || '').slice(0, 80)}`),
      { statusCode: 400, code: 'INVALID_MEDIA_URL' },
    );
  }
  const titleLen = countChars(payload.title);
  if (titleLen === 0 || titleLen > 20) {
    throw Object.assign(new Error(`小红书标题需在 1～20 字之间，当前为 ${titleLen} 字`), {
      statusCode: 400,
      code: 'TITLE_INVALID',
    });
  }
  return payload;
}

export function buildXhsVideoHelperPayload(project, platformsMap, options = {}) {
  if (
    (options.isAutoPublish !== undefined && options.isAutoPublish !== false) ||
    (options.draftOnly !== undefined && options.draftOnly !== true)
  ) {
    throw Object.assign(
      new Error('安全红线拦截：小红书视频伴侣严禁自动公开发布，仅允许草稿填表！'),
      { statusCode: 400, code: 'DRAFT_ONLY_VIOLATION' },
    );
  }
  if (!project || !project.slug) {
    throw new Error('缺少有效的项目数据');
  }

  const baseUrl = String(options.baseUrl || 'http://127.0.0.1:18961').replace(/\/+$/, '');
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw new Error(`非法的本地预览台地址：${baseUrl}`);
  }
  if (parsedBase.protocol !== 'http:' || (parsedBase.hostname !== '127.0.0.1' && parsedBase.hostname !== 'localhost')) {
    throw new Error(`安全红线拦截：伴侣扩展仅允许本机 127.0.0.1 或 localhost，拒绝 ${baseUrl}`);
  }

  const entry = (platformsMap && platformsMap.xiaohongshu) || {};
  const videoRes = resolvePlatformVideo(project, 'xiaohongshu', entry);
  if (!videoRes.asset) {
    throw Object.assign(new Error('小红书缺少可用视频文件'), { statusCode: 400, code: 'NO_VIDEO' });
  }
  const covers = resolvePlatformCovers(project, 'xiaohongshu', entry);
  const coverAsset = covers.primaryCover || covers.verticalCover || null;

  const videoUrl = `${baseUrl}/api/projects/${encodeURIComponent(project.slug)}/media/${encodeURIComponent(videoRes.asset.id)}`;
  const coverUrl = coverAsset
    ? `${baseUrl}/api/projects/${encodeURIComponent(project.slug)}/media/${encodeURIComponent(coverAsset.id)}`
    : null;

  const payload = {
    title: String(entry.title || '').trim(),
    body: String(entry.description || '').trim(),
    tags: normalizeTags(entry.tags),
    videoUrl,
    videoName: videoRes.asset.fileName || 'video.mp4',
    videoType: videoRes.asset.mimeType || 'video/mp4',
    videoSize: videoRes.asset.sizeBytes || 0,
    ...(coverUrl
      ? {
          coverUrl,
          coverName: coverAsset.fileName || 'cover.png',
          coverType: coverAsset.mimeType || 'image/png',
        }
      : {}),
    chunkSizeBytes: XHS_VIDEO_CHUNK_BYTES,
    targetUrl: XHS_VIDEO_TARGET_URL,
    isAutoPublish: false,
    draftOnly: true,
  };

  return assertDraftOnlyXhsVideoPayload(payload);
}
