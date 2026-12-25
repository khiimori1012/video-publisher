import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VIDEO_EXTENSIONS,
  IMAGE_EXTENSIONS,
  createDemoVideo,
  extractCoverFrame,
  guessMimeType,
  probeImage,
  probeVideo,
} from './media-probe.mjs';
import {
  PLATFORM_ORDER,
  normalizeTags,
  truncateChars,
  validateProject,
} from './platform-rules.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT_DIR = path.resolve(__dirname, '..');
export const DEFAULT_STUDIO_OUTPUTS_DIR =
  process.env.AI_VIDEO_STUDIO_OUTPUTS_DIR || path.resolve(REPO_ROOT_DIR, '..', 'ai-video-studio', 'outputs');

const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;

export function getProjectsRoot(rootDir = REPO_ROOT_DIR) {
  return path.join(path.resolve(rootDir), 'projects');
}

export function assertSafeSlug(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '.' || s === '..' || s.includes('..') || !SAFE_ID_RE.test(s)) {
    throw Object.assign(new Error(`非法的项目标识：${s}`), { statusCode: 400, code: 'INVALID_SLUG' });
  }
  return s;
}

export function assertSafeAssetId(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '.' || s === '..' || s.includes('..') || !SAFE_ID_RE.test(s)) {
    throw Object.assign(new Error(`非法的媒体素材标识：${s}`), { statusCode: 400, code: 'INVALID_ASSET_ID' });
  }
  return s;
}

export function makeSafeSlug(rawName, fallbackPrefix = 'video') {
  const cleaned = String(rawName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  if (cleaned && SAFE_ID_RE.test(cleaned) && !cleaned.includes('..')) {
    return cleaned;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return `${fallbackPrefix}-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

export function ensureUniqueSlug(desiredSlug, projectsRoot) {
  const base = assertSafeSlug(desiredSlug);
  let candidate = base;
  let counter = 2;
  while (fs.existsSync(path.join(projectsRoot, candidate, 'project.json'))) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function buildShortTitle(rawTitle) {
  const clean = String(rawTitle || '').trim();
  if (!clean) return '';
  if (Array.from(clean).length <= 16) return clean;
  const parts = clean
    .split(/[，,。！？!?\s|｜:：—]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const len = Array.from(parts[i]).length;
    if (len >= 6 && len <= 16) return parts[i];
  }
  return truncateChars(clean, 16);
}

export function buildDefaultPlatforms({
  title = '',
  xhsTitle = '',
  description = '',
  xPost = '',
  xThread = [],
  tags = [],
  portraitVideoId = null,
  landscapeVideoId = null,
  verticalCoverId = null,
  horizontalCoverId = null,
}) {
  const cleanTags = normalizeTags(tags);
  const safeBaseTitle = String(title || '未命名视频').trim();
  const safeDesc = String(description || safeBaseTitle).trim();
  const safeBiliTags = cleanTags.length > 0 ? cleanTags.slice(0, 10) : ['科技', '效率工具'];
  const safeXhsTitle = truncateChars(xhsTitle || safeBaseTitle, 20);
  const safeShortTitle = buildShortTitle(xhsTitle || safeBaseTitle);
  const safeXPost = String(xPost || safeDesc || safeBaseTitle).trim();
  const safeThread = Array.isArray(xThread) ? xThread.map((s) => String(s || '').trim()).filter(Boolean) : [];

  const verticalVideo = portraitVideoId || landscapeVideoId || null;
  const horizontalVideo = landscapeVideoId || portraitVideoId || null;
  const vCover = verticalCoverId || horizontalCoverId || null;
  const hCover = horizontalCoverId || verticalCoverId || null;

  return {
    douyin: {
      enabled: true,
      title: truncateChars(safeBaseTitle, 30),
      description: truncateChars(safeDesc, 1000),
      tags: cleanTags.slice(0, 5),
      videoAssetId: verticalVideo,
      coverAssetId: vCover,
    },
    bilibili: {
      enabled: true,
      title: truncateChars(safeBaseTitle, 80),
      description: truncateChars(safeDesc, 2000),
      tags: safeBiliTags,
      original: true,
      category: '软件应用',
      videoAssetId: horizontalVideo,
      coverAssetId: hCover,
    },
    xiaohongshu: {
      enabled: true,
      title: safeXhsTitle,
      description: safeDesc,
      tags: cleanTags,
      videoAssetId: verticalVideo,
      coverAssetId: vCover,
    },
    weixinchannel: {
      enabled: true,
      title: safeShortTitle,
      description: truncateChars(safeXPost || safeDesc, 1000),
      tags: cleanTags.slice(0, 5),
      videoAssetId: verticalVideo,
      coverAssetId: vCover,
      verticalCoverAssetId: verticalCoverId || null,
      horizontalCoverAssetId: horizontalCoverId || null,
    },
    youtube: {
      enabled: true,
      title: truncateChars(safeBaseTitle, 100),
      description: truncateChars(safeDesc, 5000),
      tags: cleanTags,
      appendTagsToTitle: false,
      videoAssetId: horizontalVideo,
      coverAssetId: hCover,
    },
    x: {
      enabled: true,
      title: '',
      description: safeXPost,
      tags: [],
      thread: safeThread,
      videoAssetId: horizontalVideo,
      coverAssetId: null,
    },
  };
}

/**
 * 扫描 ai-video-studio/outputs 下各期成片的 publish_bundle.json（严格只读，按修改时间倒序）
 */
export function scanAiVideoStudioBundles(outputsDir = DEFAULT_STUDIO_OUTPUTS_DIR) {
  const absDir = path.resolve(String(outputsDir || DEFAULT_STUDIO_OUTPUTS_DIR));
  if (!fs.existsSync(absDir)) {
    return { available: false, outputsDir: absDir, bundles: [] };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return { available: false, outputsDir: absDir, bundles: [] };
  }

  const bundles = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const bundleDir = path.join(absDir, ent.name);
    const bundleJsonPath = path.join(bundleDir, 'publish_bundle.json');
    if (!fs.existsSync(bundleJsonPath)) continue;
    try {
      const stat = fs.statSync(bundleJsonPath);
      const data = readJsonFile(bundleJsonPath);
      const portraitPath = resolveBundleFile(bundleDir, data?.xiaohongshu?.video_path, 'xiaohongshu_9x16.mp4');
      const landscapePath = resolveBundleFile(bundleDir, data?.x?.video_path, 'x_16x9.mp4');
      const cover3x4Path = resolveBundleFile(bundleDir, data?.xiaohongshu?.cover_path, 'xhs_cover_3x4.png');
      const subtitlePath = resolveBundleFile(bundleDir, null, 'subtitles.srt');
      bundles.push({
        jobId: String(data.job_id || ent.name),
        dirName: ent.name,
        bundleDir,
        topic: String(
          data?.xiaohongshu?.primary_title_approved_by_owner ||
            data?.xiaohongshu?.titles?.[0] ||
            data?.topic ||
            ent.name,
        ),
        durationSec: Number(data?.duration_sec || data?.production?.actual_duration_xhs_sec || 0),
        updatedAt: String(data?.updated_at || data?.created_at || stat.mtime.toISOString()),
        mtimeMs: stat.mtimeMs,
        hasPortraitVideo: Boolean(portraitPath),
        hasLandscapeVideo: Boolean(landscapePath),
        hasCover3x4: Boolean(cover3x4Path),
        hasSubtitle: Boolean(subtitlePath),
      });
    } catch {
      // 跳过损坏或不完整的 bundle
    }
  }

  bundles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { available: true, outputsDir: absDir, bundles };
}

function resolveBundleFile(bundleDir, jsonPath, defaultFileName) {
  // 优先解析 bundleDir 内部的同名文件（确保隔离测试副本与真实目录均严格自包含只读）
  if (jsonPath) {
    const insideByBase = path.join(bundleDir, path.basename(String(jsonPath)));
    if (fs.existsSync(insideByBase) && fs.statSync(insideByBase).isFile()) {
      return insideByBase;
    }
  }
  if (defaultFileName) {
    const insideDefault = path.join(bundleDir, defaultFileName);
    if (fs.existsSync(insideDefault) && fs.statSync(insideDefault).isFile()) {
      return insideDefault;
    }
  }
  if (jsonPath) {
    const abs = path.resolve(String(jsonPath));
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return abs;
    }
  }
  return null;
}

/**
 * 入口 A：一键只读零拷贝导入 ai-video-studio 成片包（严禁改动源目录任何文件）
 */
export async function importAiVideoStudioBundle(bundleDir, options = {}) {
  const absBundleDir = path.resolve(String(bundleDir || ''));
  const bundleJsonPath = path.join(absBundleDir, 'publish_bundle.json');
  if (!fs.existsSync(bundleJsonPath)) {
    throw new Error(`找不到 publish_bundle.json：${bundleJsonPath}`);
  }

  const bundle = readJsonFile(bundleJsonPath);
  const rootDir = options.rootDir || REPO_ROOT_DIR;
  const projectsRoot = getProjectsRoot(rootDir);
  fs.mkdirSync(projectsRoot, { recursive: true });

  const baseSlug = makeSafeSlug(options.slug || bundle.job_id || path.basename(absBundleDir), 'studio');
  const slug = options.overwrite ? assertSafeSlug(baseSlug) : ensureUniqueSlug(baseSlug, projectsRoot);
  const projectDir = path.join(projectsRoot, slug);
  fs.mkdirSync(path.join(projectDir, 'covers'), { recursive: true });

  const portraitPath = resolveBundleFile(absBundleDir, bundle?.xiaohongshu?.video_path, 'xiaohongshu_9x16.mp4');
  const landscapePath = resolveBundleFile(absBundleDir, bundle?.x?.video_path, 'x_16x9.mp4');
  const cover3x4Path = resolveBundleFile(absBundleDir, bundle?.xiaohongshu?.cover_path, 'xhs_cover_3x4.png');
  const subtitlePath = resolveBundleFile(absBundleDir, null, 'subtitles.srt');

  if (!portraitPath && !landscapePath) {
    throw new Error('该成片包中未找到任何可用视频文件（缺少 xiaohongshu_9x16.mp4 与 x_16x9.mp4）');
  }

  const assets = {};
  let portraitVideoId = null;
  let landscapeVideoId = null;
  let verticalCoverId = null;
  let horizontalCoverId = null;

  if (portraitPath) {
    const info = await probeVideo(portraitPath, options.probeOptions);
    portraitVideoId = 'video-portrait';
    assets[portraitVideoId] = {
      id: portraitVideoId,
      kind: 'video',
      role: 'portrait',
      readOnly: true,
      ...info,
    };
  }

  if (landscapePath) {
    const info = await probeVideo(landscapePath, options.probeOptions);
    landscapeVideoId = 'video-landscape';
    assets[landscapeVideoId] = {
      id: landscapeVideoId,
      kind: 'video',
      role: 'landscape',
      readOnly: true,
      ...info,
    };
  }

  if (cover3x4Path) {
    const info = await probeImage(cover3x4Path, options.probeOptions);
    verticalCoverId = 'cover-3x4';
    assets[verticalCoverId] = {
      id: verticalCoverId,
      kind: 'cover',
      role: 'cover_3x4',
      readOnly: true,
      ...info,
      aspect: '3:4',
    };
  }

  // 为横屏平台自动抽取 16:9 默认封面（落在 video-publisher/projects/<slug>/covers/，绝不写源目录）
  if (landscapePath && options.autoExtractCover !== false) {
    try {
      const autoCoverPath = path.join(projectDir, 'covers', 'cover-16x9-auto.png');
      const sec = assets[landscapeVideoId]?.durationSec
        ? Math.min(2.0, Math.max(0, assets[landscapeVideoId].durationSec / 3))
        : 2.0;
      const cap = await extractCoverFrame(landscapePath, autoCoverPath, {
        ...options.probeOptions,
        timestampSec: Math.round(sec * 100) / 100,
        targetAspect: '16:9',
      });
      horizontalCoverId = 'cover-16x9-auto';
      assets[horizontalCoverId] = {
        id: horizontalCoverId,
        kind: 'cover',
        role: 'cover_16x9',
        readOnly: false,
        ...cap,
        aspect: '16:9',
      };
    } catch {
      // 截帧失败不阻断导入，用户可在工作台手动截取或上传
    }
  }

  if (subtitlePath) {
    const stat = fs.statSync(subtitlePath);
    assets['subtitle-srt'] = {
      id: 'subtitle-srt',
      kind: 'subtitle',
      role: 'subtitle',
      readOnly: true,
      filePath: subtitlePath,
      fileName: path.basename(subtitlePath),
      mimeType: 'text/plain; charset=utf-8',
      sizeBytes: stat.size,
    };
  }

  const baseTitle = String(
    bundle?.xiaohongshu?.primary_title_approved_by_owner ||
      bundle?.xiaohongshu?.titles?.[0] ||
      bundle?.topic ||
      slug,
  ).trim();
  const xhsBody = String(bundle?.xiaohongshu?.body || bundle?.x?.post || baseTitle).trim();
  const xhsTags = normalizeTags(bundle?.xiaohongshu?.tags || []);
  const xPost = String(bundle?.x?.post || xhsBody).trim();
  const xThread = Array.isArray(bundle?.x?.thread) ? bundle.x.thread : [];

  const now = new Date().toISOString();
  const project = {
    slug,
    name: baseTitle,
    sourceType: 'ai-video-studio',
    sourceDir: absBundleDir,
    sourceJobId: String(bundle.job_id || path.basename(absBundleDir)),
    createdAt: now,
    updatedAt: now,
    privacyConfirmed: false,
    subtitlePath: subtitlePath || null,
    aiDisclosureNote: String(bundle?.safety_gate?.xhs_ai_disclosure_note || ''),
    assets,
  };

  const platforms = buildDefaultPlatforms({
    title: baseTitle,
    xhsTitle: baseTitle,
    description: xhsBody,
    xPost,
    xThread,
    tags: xhsTags,
    portraitVideoId,
    landscapeVideoId,
    verticalCoverId,
    horizontalCoverId,
  });

  writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  writeJsonAtomic(path.join(projectDir, 'platforms.json'), platforms);

  return {
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

/**
 * 入口 B：任意本地视频新建分发项目（支持零拷贝绝对路径，也支持后续流式上传）
 */
export async function createLocalProject(params = {}, options = {}) {
  const rootDir = options.rootDir || REPO_ROOT_DIR;
  const projectsRoot = getProjectsRoot(rootDir);
  fs.mkdirSync(projectsRoot, { recursive: true });

  const name = String(params.name || params.title || '本地视频分发').trim();
  const slug = options.overwrite
    ? assertSafeSlug(makeSafeSlug(options.slug || name, 'local'))
    : ensureUniqueSlug(makeSafeSlug(options.slug || name, 'local'), projectsRoot);
  const projectDir = path.join(projectsRoot, slug);
  fs.mkdirSync(path.join(projectDir, 'covers'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'media'), { recursive: true });

  const assets = {};
  let portraitVideoId = null;
  let landscapeVideoId = null;
  let verticalCoverId = null;
  let horizontalCoverId = null;

  const registerVideoPath = async (rawPath, preferredRole = null) => {
    if (!rawPath) return;
    const abs = path.resolve(String(rawPath).trim());
    const ext = path.extname(abs).toLowerCase();
    if (!VIDEO_EXTENSIONS.has(ext)) {
      throw new Error(`不支持的视频格式（仅支持 .mp4/.mov/.m4v/.webm）：${path.basename(abs)}`);
    }
    const info = await probeVideo(abs, options.probeOptions);
    const role = preferredRole || (info.aspect === '9:16' ? 'portrait' : 'landscape');
    const id = role === 'portrait' && !assets['video-portrait']
      ? 'video-portrait'
      : role === 'landscape' && !assets['video-landscape']
        ? 'video-landscape'
        : `video-${role}-${Object.keys(assets).length + 1}`;
    assets[id] = {
      id,
      kind: 'video',
      role,
      readOnly: true,
      ...info,
    };
    if (role === 'portrait' && !portraitVideoId) portraitVideoId = id;
    if (role === 'landscape' && !landscapeVideoId) landscapeVideoId = id;
  };

  if (params.portraitVideoPath) await registerVideoPath(params.portraitVideoPath, 'portrait');
  if (params.landscapeVideoPath) await registerVideoPath(params.landscapeVideoPath, 'landscape');
  if (params.videoPath) await registerVideoPath(params.videoPath, null);

  const registerCoverPath = async (rawPath, role) => {
    if (!rawPath) return;
    const abs = path.resolve(String(rawPath).trim());
    const ext = path.extname(abs).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`不支持的封面图片格式（仅支持 .png/.jpg/.jpeg/.webp）：${path.basename(abs)}`);
    }
    const info = await probeImage(abs, options.probeOptions);
    const id = role === 'cover_3x4' ? 'cover-3x4' : 'cover-16x9';
    assets[id] = {
      id,
      kind: 'cover',
      role,
      readOnly: true,
      ...info,
      aspect: role === 'cover_3x4' ? '3:4' : '16:9',
    };
    if (role === 'cover_3x4') verticalCoverId = id;
    if (role === 'cover_16x9') horizontalCoverId = id;
  };

  if (params.coverVerticalPath) await registerCoverPath(params.coverVerticalPath, 'cover_3x4');
  if (params.coverHorizontalPath) await registerCoverPath(params.coverHorizontalPath, 'cover_16x9');

  if (!params.allowEmpty && !portraitVideoId && !landscapeVideoId) {
    throw new Error('请至少提供 1 个本地视频文件（竖屏或横屏均可）');
  }

  // 自动从现有视频抽取默认封面（如果未手动提供）
  if (options.autoExtractCover !== false) {
    const primaryForH = assets[landscapeVideoId] || assets[portraitVideoId];
    const primaryForV = assets[portraitVideoId] || assets[landscapeVideoId];
    if (primaryForH && !horizontalCoverId) {
      try {
        const outH = path.join(projectDir, 'covers', 'cover-16x9-auto.png');
        const sec = primaryForH.durationSec ? Math.min(2.0, primaryForH.durationSec / 3) : 0;
        const cap = await extractCoverFrame(primaryForH.filePath, outH, {
          ...options.probeOptions,
          timestampSec: Math.round(sec * 100) / 100,
          targetAspect: '16:9',
        });
        horizontalCoverId = 'cover-16x9-auto';
        assets[horizontalCoverId] = {
          id: horizontalCoverId,
          kind: 'cover',
          role: 'cover_16x9',
          readOnly: false,
          ...cap,
          aspect: '16:9',
        };
      } catch {
        // 截帧失败不阻断创建
      }
    }
    if (primaryForV && !verticalCoverId) {
      try {
        const outV = path.join(projectDir, 'covers', 'cover-3x4-auto.png');
        const sec = primaryForV.durationSec ? Math.min(2.0, primaryForV.durationSec / 3) : 0;
        const cap = await extractCoverFrame(primaryForV.filePath, outV, {
          ...options.probeOptions,
          timestampSec: Math.round(sec * 100) / 100,
          targetAspect: '3:4',
        });
        verticalCoverId = 'cover-3x4-auto';
        assets[verticalCoverId] = {
          id: verticalCoverId,
          kind: 'cover',
          role: 'cover_3x4',
          readOnly: false,
          ...cap,
          aspect: '3:4',
        };
      } catch {
        // 截帧失败不阻断创建
      }
    }
  }

  let subtitlePath = null;
  if (params.subtitlePath && fs.existsSync(path.resolve(String(params.subtitlePath)))) {
    subtitlePath = path.resolve(String(params.subtitlePath));
    assets['subtitle-srt'] = {
      id: 'subtitle-srt',
      kind: 'subtitle',
      role: 'subtitle',
      readOnly: true,
      filePath: subtitlePath,
      fileName: path.basename(subtitlePath),
      mimeType: 'text/plain; charset=utf-8',
      sizeBytes: fs.statSync(subtitlePath).size,
    };
  }

  const now = new Date().toISOString();
  const project = {
    slug,
    name,
    sourceType: 'local',
    sourceDir: null,
    createdAt: now,
    updatedAt: now,
    privacyConfirmed: false,
    subtitlePath,
    assets,
  };

  const platforms = buildDefaultPlatforms({
    title: params.title || name,
    description: params.description || `${name} 的多平台视频简介`,
    tags: params.tags || ['原创视频', '效率工具'],
    portraitVideoId,
    landscapeVideoId,
    verticalCoverId,
    horizontalCoverId,
  });

  writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  writeJsonAtomic(path.join(projectDir, 'platforms.json'), platforms);

  return {
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

export function listProjects(rootDir = REPO_ROOT_DIR) {
  const projectsRoot = getProjectsRoot(rootDir);
  if (!fs.existsSync(projectsRoot)) return [];
  const entries = fs.readdirSync(projectsRoot, { withFileTypes: true });
  const list = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const pj = path.join(projectsRoot, ent.name, 'project.json');
    if (!fs.existsSync(pj)) continue;
    try {
      const data = readJsonFile(pj);
      list.push({
        slug: data.slug || ent.name,
        name: data.name || ent.name,
        sourceType: data.sourceType || 'local',
        createdAt: data.createdAt || '',
        updatedAt: data.updatedAt || '',
        assetCount: Object.keys(data.assets || {}).length,
      });
    } catch {
      // 忽略损坏项目
    }
  }
  list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return list;
}

export function loadProject(slug, rootDir = REPO_ROOT_DIR) {
  const safeSlug = assertSafeSlug(slug);
  const projectDir = path.join(getProjectsRoot(rootDir), safeSlug);
  const projectFile = path.join(projectDir, 'project.json');
  const platformsFile = path.join(projectDir, 'platforms.json');
  if (!fs.existsSync(projectFile) || !fs.existsSync(platformsFile)) {
    throw Object.assign(new Error(`找不到视频项目：${safeSlug}`), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
  }
  const project = readJsonFile(projectFile);
  const platforms = readJsonFile(platformsFile);
  return {
    projectDir,
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

export function saveProjectPlatforms(slug, updates = {}, rootDir = REPO_ROOT_DIR) {
  const loaded = loadProject(slug, rootDir);
  const { projectDir, project, platforms } = loaded;

  if (typeof updates.privacyConfirmed === 'boolean') {
    project.privacyConfirmed = updates.privacyConfirmed;
  }
  if (typeof updates.name === 'string' && updates.name.trim()) {
    project.name = updates.name.trim();
  }

  const incomingPlatforms = updates.platforms && typeof updates.platforms === 'object' ? updates.platforms : updates;
  for (const pid of PLATFORM_ORDER) {
    const patch = incomingPlatforms[pid];
    if (!patch || typeof patch !== 'object') continue;
    const prev = platforms[pid] || {};
    const next = { ...prev };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.title === 'string') next.title = patch.title;
    if (typeof patch.description === 'string') next.description = patch.description;
    if (patch.tags !== undefined) next.tags = normalizeTags(patch.tags);
    if (typeof patch.videoAssetId === 'string' && project.assets[patch.videoAssetId]?.kind === 'video') {
      next.videoAssetId = patch.videoAssetId;
    }
    if (typeof patch.coverAssetId === 'string' && project.assets[patch.coverAssetId]?.kind === 'cover') {
      next.coverAssetId = patch.coverAssetId;
    }
    if (pid === 'bilibili') {
      if (typeof patch.original === 'boolean') next.original = patch.original;
      if (typeof patch.category === 'string') next.category = patch.category.trim();
    }
    if (pid === 'youtube') {
      if (typeof patch.appendTagsToTitle === 'boolean') next.appendTagsToTitle = patch.appendTagsToTitle;
    }
    if (pid === 'x') {
      if (Array.isArray(patch.thread)) {
        next.thread = patch.thread.map((s) => String(s || ''));
      } else if (typeof patch.threadText === 'string') {
        next.thread = patch.threadText
          .split(/\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    platforms[pid] = next;
  }

  project.updatedAt = new Date().toISOString();
  writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  writeJsonAtomic(path.join(projectDir, 'platforms.json'), platforms);

  return {
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

/**
 * 受控白名单解析：仅允许访问登记在 project.assets 中的 assetId，彻底杜绝路径穿越
 */
export function resolveProjectAsset(project, assetId) {
  const safeId = assertSafeAssetId(assetId);
  const asset = project?.assets?.[safeId];
  if (!asset || !asset.filePath) {
    return null;
  }
  const absPath = path.resolve(asset.filePath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    return null;
  }
  return {
    ...asset,
    filePath: absPath,
    mimeType: asset.mimeType || guessMimeType(absPath),
  };
}

/**
 * 将浏览器流式上传落盘后的文件注册到项目白名单并自动体检绑定
 */
export async function registerUploadedAsset(slug, savedFilePath, options = {}) {
  const rootDir = options.rootDir || REPO_ROOT_DIR;
  const loaded = loadProject(slug, rootDir);
  const { projectDir, project, platforms } = loaded;

  const absPath = path.resolve(savedFilePath);
  const expectedMediaRoot = path.resolve(projectDir);
  if (!absPath.startsWith(expectedMediaRoot + path.sep)) {
    throw new Error('安全拦截：上传文件必须位于当前项目目录内');
  }

  const ext = path.extname(absPath).toLowerCase();
  const isVideo = VIDEO_EXTENSIONS.has(ext);
  const isImage = IMAGE_EXTENSIONS.has(ext);
  if (!isVideo && !isImage) {
    throw new Error(`不支持的上传文件类型：${ext}`);
  }

  let asset;
  if (isVideo) {
    const info = await probeVideo(absPath, options.probeOptions);
    const requestedRole = options.role === 'portrait' || options.role === 'landscape' ? options.role : null;
    const role = requestedRole || (info.aspect === '9:16' ? 'portrait' : 'landscape');
    const id =
      role === 'portrait' && !project.assets['video-portrait']
        ? 'video-portrait'
        : role === 'landscape' && !project.assets['video-landscape']
          ? 'video-landscape'
          : `video-${role}-${Date.now()}`;
    asset = {
      id,
      kind: 'video',
      role,
      readOnly: false,
      ...info,
    };
    project.assets[id] = asset;

    // 自动为未绑定或画幅更匹配的平台更新绑定
    for (const pid of PLATFORM_ORDER) {
      const p = platforms[pid];
      if (!p) continue;
      const wantsPortrait = pid === 'douyin' || pid === 'xiaohongshu' || pid === 'weixinchannel';
      if (!p.videoAssetId || (wantsPortrait && role === 'portrait') || (!wantsPortrait && role === 'landscape')) {
        p.videoAssetId = id;
      }
    }

    // 如果项目尚缺对应方向封面，顺手抽一张默认封面
    const targetCoverRole = role === 'portrait' ? 'cover_3x4' : 'cover_16x9';
    const hasCoverForRole = Object.values(project.assets).some(
      (a) => a && a.kind === 'cover' && a.role === targetCoverRole,
    );
    if (!hasCoverForRole && options.autoExtractCover !== false) {
      try {
        const aspect = role === 'portrait' ? '3:4' : '16:9';
        const outCover = path.join(projectDir, 'covers', `cover-${aspect.replace(':', 'x')}-auto.png`);
        const sec = info.durationSec ? Math.min(2.0, info.durationSec / 3) : 0;
        const cap = await extractCoverFrame(absPath, outCover, {
          ...options.probeOptions,
          timestampSec: Math.round(sec * 100) / 100,
          targetAspect: aspect,
        });
        const cid = `cover-${aspect.replace(':', 'x')}-auto`;
        project.assets[cid] = {
          id: cid,
          kind: 'cover',
          role: targetCoverRole,
          readOnly: false,
          ...cap,
          aspect,
        };
        for (const pid of PLATFORM_ORDER) {
          const wantsV = pid === 'douyin' || pid === 'xiaohongshu' || pid === 'weixinchannel';
          if (pid !== 'x' && ((wantsV && role === 'portrait') || (!wantsV && role === 'landscape'))) {
            if (!platforms[pid].coverAssetId) platforms[pid].coverAssetId = cid;
          }
          if (pid === 'weixinchannel') {
            if (role === 'portrait' && !platforms[pid].verticalCoverAssetId) platforms[pid].verticalCoverAssetId = cid;
            if (role === 'landscape' && !platforms[pid].horizontalCoverAssetId) platforms[pid].horizontalCoverAssetId = cid;
          }
        }
      } catch {
        // 忽略默认抽帧失败
      }
    }
  } else {
    const info = await probeImage(absPath, options.probeOptions);
    const role = options.role === 'cover_3x4' ? 'cover_3x4' : options.role === 'cover_16x9' ? 'cover_16x9' : info.aspect === '3:4' ? 'cover_3x4' : 'cover_16x9';
    const id = `cover-${role === 'cover_3x4' ? '3x4' : '16x9'}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    asset = {
      id,
      kind: 'cover',
      role,
      readOnly: false,
      ...info,
      aspect: role === 'cover_3x4' ? '3:4' : '16:9',
    };
    project.assets[id] = asset;
    if (options.platformId && platforms[options.platformId]) {
      const targetPlat = platforms[options.platformId];
      targetPlat.coverAssetId = id;
      if (role === 'cover_3x4') targetPlat.verticalCoverAssetId = id;
      else targetPlat.horizontalCoverAssetId = id;
    } else {
      for (const pid of PLATFORM_ORDER) {
        if (pid === 'x') continue;
        const wantsV = pid === 'douyin' || pid === 'xiaohongshu' || pid === 'weixinchannel';
        if ((wantsV && role === 'cover_3x4') || (!wantsV && role === 'cover_16x9')) {
          platforms[pid].coverAssetId = id;
        }
        if (role === 'cover_3x4' && (wantsV || pid === 'weixinchannel')) {
          platforms[pid].verticalCoverAssetId = id;
        } else if (role === 'cover_16x9' && (!wantsV || pid === 'weixinchannel')) {
          platforms[pid].horizontalCoverAssetId = id;
        }
      }
    }
  }

  project.updatedAt = new Date().toISOString();
  writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  writeJsonAtomic(path.join(projectDir, 'platforms.json'), platforms);

  return {
    asset,
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

/**
 * 在播放器中按指定秒数截取当前帧作为 16:9 或 3:4 封面，持久化到 projects/<slug>/covers/
 */
export async function captureProjectCover(slug, params = {}, options = {}) {
  const rootDir = options.rootDir || REPO_ROOT_DIR;
  const loaded = loadProject(slug, rootDir);
  const { projectDir, project, platforms } = loaded;

  const videoAsset = resolveProjectAsset(project, params.videoAssetId);
  if (!videoAsset || videoAsset.kind !== 'video') {
    throw Object.assign(new Error('找不到指定的源视频素材，无法截帧'), {
      statusCode: 404,
      code: 'VIDEO_ASSET_NOT_FOUND',
    });
  }

  const targetAspect = params.targetAspect === '3:4' ? '3:4' : '16:9';
  const timestampSec = Number.isFinite(Number(params.timestampSec)) && Number(params.timestampSec) >= 0
    ? Math.round(Number(params.timestampSec) * 100) / 100
    : 2.0;
  const stamp = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const aspectSlug = targetAspect === '3:4' ? '3x4' : '16x9';
  const assetId = `cover-${aspectSlug}-${stamp}`;
  const outPath = path.join(projectDir, 'covers', `${assetId}.png`);

  const captured = await extractCoverFrame(videoAsset.filePath, outPath, {
    ...options.probeOptions,
    timestampSec,
    targetAspect,
  });

  const role = targetAspect === '3:4' ? 'cover_3x4' : 'cover_16x9';
  const asset = {
    id: assetId,
    kind: 'cover',
    role,
    readOnly: false,
    ...captured,
    aspect: targetAspect,
  };
  project.assets[assetId] = asset;

  if (params.platformId && platforms[params.platformId]) {
    const targetPlat = platforms[params.platformId];
    targetPlat.coverAssetId = assetId;
    if (targetAspect === '3:4') targetPlat.verticalCoverAssetId = assetId;
    else targetPlat.horizontalCoverAssetId = assetId;
  } else {
    for (const pid of PLATFORM_ORDER) {
      if (pid === 'x') continue;
      const wantsV = pid === 'douyin' || pid === 'xiaohongshu' || pid === 'weixinchannel';
      if ((wantsV && targetAspect === '3:4') || (!wantsV && targetAspect === '16:9')) {
        platforms[pid].coverAssetId = assetId;
      }
      if (targetAspect === '3:4' && (wantsV || pid === 'weixinchannel')) {
        platforms[pid].verticalCoverAssetId = assetId;
      } else if (targetAspect === '16:9' && (!wantsV || pid === 'weixinchannel')) {
        platforms[pid].horizontalCoverAssetId = assetId;
      }
    }
  }

  project.updatedAt = new Date().toISOString();
  writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  writeJsonAtomic(path.join(projectDir, 'platforms.json'), platforms);

  return {
    asset,
    project,
    platforms,
    validation: validateProject(project, platforms),
  };
}

/**
 * 100% 离线创建可演练的迷你视频项目（不访问外网、不改动外部仓库）
 */
export async function createOfflineDemoProject(options = {}) {
  const rootDir = options.rootDir || REPO_ROOT_DIR;
  const projectsRoot = getProjectsRoot(rootDir);
  const slug = assertSafeSlug(options.slug || 'demo-local-video');
  const projectDir = path.join(projectsRoot, slug);
  const mediaDir = path.join(projectDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const portraitPath = path.join(mediaDir, 'demo-portrait-9x16.mp4');
  const landscapePath = path.join(mediaDir, 'demo-landscape-16x9.mp4');
  const srtPath = path.join(mediaDir, 'demo-subtitles.srt');

  await createDemoVideo(portraitPath, { aspect: '9:16', durationSec: 3, color: '#dbeafe', ...options.probeOptions });
  await createDemoVideo(landscapePath, { aspect: '16:9', durationSec: 3, color: '#e2e8f0', ...options.probeOptions });
  fs.writeFileSync(
    srtPath,
    '1\n00:00:00,000 --> 00:00:03,000\n本地多平台视频分发离线演示片段。\n',
    'utf8',
  );

  const created = await createLocalProject(
    {
      name: '整理手机桌面，常用工具放在首页（演示）',
      title: '整理手机桌面，常用工具放在首页',
      description:
        '演示如何把常用的日历、相机和地图放在首页，其他工具放进分类文件夹。',
      tags: ['iPhone桌面整理', '极简桌面', '苹果生态', 'Mac效率', 'AI实用技巧'],
      portraitVideoPath: portraitPath,
      landscapeVideoPath: landscapePath,
      subtitlePath: srtPath,
    },
    {
      rootDir,
      slug,
      overwrite: true,
      probeOptions: options.probeOptions,
    },
  );

  // 补齐 X 一楼跟帖示例
  return saveProjectPlatforms(
    slug,
    {
      x: {
        description:
          '演示如何把常用的日历、相机和地图放在首页，其他工具放进分类文件夹。',
        thread: [
          '最底栏 4 个放最常用的沟通和电话，下方两行放平时高频软件，顶部留一个叠放小组件看天气和备忘录，其余按使用频率放进文件夹。',
          '动手前可以截一张图，整理完对照看看，有没有漏掉常用的软件。',
        ],
      },
      youtube: {
        title: 'How to Organize Your iPhone Home Screen',
        description:
          'Keep your everyday apps on the first page and group the rest into folders.',
        tags: ['iPhone', 'Productivity', 'Mac', 'AI'],
        appendTagsToTitle: false,
      },
    },
    rootDir,
  );
}
