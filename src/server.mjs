import { mobilePush, preview, sameOrigin } from './mobile.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  checkMediaTools,
  compressCoverForUpload,
} from './media-probe.mjs';
import {
  BILIBILI_CATEGORIES,
  PLATFORM_ORDER,
  PLATFORM_SPECS,
  validateProject,
} from './platform-rules.mjs';
import {
  DEFAULT_STUDIO_OUTPUTS_DIR,
  REPO_ROOT_DIR,
  assertSafeAssetId,
  assertSafeSlug,
  captureProjectCover,
  createLocalProject,
  importAiVideoStudioBundle,
  listProjects,
  loadProject,
  registerUploadedAsset,
  resolveProjectAsset,
  saveProjectPlatforms,
  scanAiVideoStudioBundles,
} from './project-store.mjs';
import { buildMultiPostVideoPayload } from './publishers/multipost-video.mjs';
import {
  getXhsVideoHelperDir,
} from './publishers/xhs-video-helper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, 'web');

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 18961;
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB streaming upload cap

function isLoopbackOrigin(rawOrigin) {
  if (!rawOrigin) return true;
  let parsed;
  try {
    parsed = new URL(String(rawOrigin));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413, code: 'BODY_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('无效的 JSON 请求体'), { statusCode: 400, code: 'INVALID_JSON' }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed.startsWith('bytes=')) return { invalid: true };
  const rangePart = trimmed.slice(6).split(',')[0].trim();
  const dashIdx = rangePart.indexOf('-');
  if (dashIdx === -1) return { invalid: true };

  const startStr = rangePart.slice(0, dashIdx).trim();
  const endStr = rangePart.slice(dashIdx + 1).trim();

  let start;
  let end;
  if (startStr === '' && endStr !== '') {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? totalSize - 1 : Number(endStr);
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return { invalid: true };
  }

  return {
    invalid: false,
    start,
    end: Math.min(end, totalSize - 1),
  };
}

function getMediaCorsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type',
    'Access-Control-Allow-Private-Network': 'true',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

async function handleMediaRequest(req, res, slug, assetId, urlObj, options) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, getMediaCorsHeaders());
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 GET/HEAD/OPTIONS' });
    return;
  }

  let safeSlug;
  let safeAssetId;
  try {
    safeSlug = assertSafeSlug(slug);
    safeAssetId = assertSafeAssetId(assetId);
  } catch (err) {
    sendJson(res, 400, { ok: false, code: err.code || 'INVALID_PARAM', error: err.message });
    return;
  }

  let loaded;
  try {
    loaded = loadProject(safeSlug, options.rootDir);
  } catch (err) {
    sendJson(res, err.statusCode || 404, { ok: false, code: err.code || 'PROJECT_NOT_FOUND', error: err.message });
    return;
  }

  const asset = resolveProjectAsset(loaded.project, safeAssetId);
  if (!asset) {
    sendJson(res, 404, { ok: false, code: 'ASSET_NOT_FOUND', error: '找不到已登记的媒体素材' });
    return;
  }

  let servePath = asset.filePath;
  let mimeType = asset.mimeType || 'application/octet-stream';
  let cleanup = () => {};

  if (urlObj.searchParams.get('compat') === 'jpeg2mb' && asset.kind === 'cover') {
    try {
      const compressed = await compressCoverForUpload(asset.filePath, options.probeOptions);
      servePath = compressed.path;
      mimeType = compressed.mimeType;
      cleanup = compressed.cleanup;
    } catch (err) {
      sendJson(res, 500, { ok: false, code: 'COVER_COMPRESS_FAILED', error: err.message });
      return;
    }
  }

  let stat;
  try {
    stat = fs.statSync(servePath);
  } catch {
    cleanup();
    sendJson(res, 404, { ok: false, code: 'ASSET_MISSING', error: '媒体文件不存在' });
    return;
  }

  const totalSize = stat.size;
  const corsHeaders = getMediaCorsHeaders();
  const rangeHeader = req.headers.range;

  if (rangeHeader) {
    const parsedRange = parseByteRange(rangeHeader, totalSize);
    if (parsedRange && parsedRange.invalid) {
      cleanup();
      res.writeHead(416, {
        ...corsHeaders,
        'Content-Range': `bytes */${totalSize}`,
      });
      res.end();
      return;
    }
    if (parsedRange) {
      const { start, end } = parsedRange;
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        ...corsHeaders,
        'Content-Type': mimeType,
        'Content-Length': String(chunkLen),
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      });
      if (req.method === 'HEAD') {
        cleanup();
        res.end();
        return;
      }
      const stream = fs.createReadStream(servePath, { start, end });
      let cleaned = false;
      const runCleanup = () => {
        if (!cleaned) {
          cleaned = true;
          cleanup();
        }
      };
      res.on('close', runCleanup);
      res.on('finish', runCleanup);
      stream.on('error', () => {
        runCleanup();
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    ...corsHeaders,
    'Content-Type': mimeType,
    'Content-Length': String(totalSize),
  });
  if (req.method === 'HEAD') {
    cleanup();
    res.end();
    return;
  }

  const stream = fs.createReadStream(servePath);
  let cleaned = false;
  const runCleanup = () => {
    if (!cleaned) {
      cleaned = true;
      cleanup();
    }
  };
  res.on('close', runCleanup);
  res.on('finish', runCleanup);
  stream.on('error', () => {
    runCleanup();
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

function sanitizeUploadedFilename(rawName) {
  const base = path.basename(String(rawName || 'upload.mp4')).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_');
  const ext = path.extname(base).toLowerCase();
  if (!VIDEO_EXTENSIONS.has(ext) && !IMAGE_EXTENSIONS.has(ext)) {
    throw Object.assign(new Error(`不支持的文件格式：${ext || '无扩展名'}`), {
      statusCode: 400,
      code: 'UNSUPPORTED_FILE_TYPE',
    });
  }
  const stem = base.slice(0, -ext.length).slice(0, 64) || 'media';
  return `${stem}-${Date.now()}${ext}`;
}

function streamRequestToFile(req, destPath, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const out = fs.createWriteStream(destPath);
    let received = 0;
    let failed = false;

    const fail = (err) => {
      if (failed) return;
      failed = true;
      out.destroy();
      try {
        fs.rmSync(destPath, { force: true });
      } catch {
        // 忽略清理异常
      }
      reject(err);
    };

    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        req.destroy();
        fail(Object.assign(new Error('上传文件超过大小上限'), { statusCode: 413, code: 'FILE_TOO_LARGE' }));
      }
    });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (failed) return;
      if (received === 0) {
        try {
          fs.rmSync(destPath, { force: true });
        } catch {
          // 忽略
        }
        reject(Object.assign(new Error('上传文件为空'), { statusCode: 400, code: 'EMPTY_UPLOAD' }));
        return;
      }
      resolve({ bytes: received, path: destPath });
    });
    req.pipe(out);
  });
}

function serveStaticFile(res, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const content = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(content);
}

function assertSameOriginForApi(req) {
  const origin = req.headers.origin;
  if (origin && !isLoopbackOrigin(origin)) {
    throw Object.assign(new Error('安全拦截：禁止非本机来源调用分发接口'), {
      statusCode: 403,
      code: 'FORBIDDEN_ORIGIN',
    });
  }
}

function getBaseUrlFromReq(req, fallbackPort) {
  const hostHeader = String(req.headers.host || '').trim();
  if (/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader)) {
    return `http://${hostHeader}`;
  }
  return `http://127.0.0.1:${fallbackPort}`;
}

export function createAppServer(options = {}) {
  const rootDir = path.resolve(options.rootDir || REPO_ROOT_DIR);
  const studioOutputsDir = path.resolve(options.studioOutputsDir || DEFAULT_STUDIO_OUTPUTS_DIR);
  const probeOptions = options.probeOptions || {};
  const envValues = options.envValues || {};
  let boundPort = options.port ?? DEFAULT_PORT;

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${boundPort || DEFAULT_PORT}`);
      const pathname = urlObj.pathname;
      const method = req.method || 'GET';

      // 静态前端页
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        serveStaticFile(res, path.join(WEB_DIR, 'index.html'), 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && pathname === '/app.js') {
        serveStaticFile(res, path.join(WEB_DIR, 'app.js'), 'application/javascript; charset=utf-8');
        return;
      }

      // 受控媒体流（白名单 assetId + Range 206 + CORS / Private-Network）
      const mediaMatch = pathname.match(/^\/api\/projects\/([^/]+)\/media\/([^/]+)$/);
      if (mediaMatch) {
        let slugParam;
        let assetParam;
        try {
          slugParam = decodeURIComponent(mediaMatch[1]);
          assetParam = decodeURIComponent(mediaMatch[2]);
        } catch {
          sendJson(res, 400, { ok: false, code: 'BAD_ENCODING', error: '非法的 URL 编码' });
          return;
        }
        await handleMediaRequest(req, res, slugParam, assetParam, urlObj, { rootDir, probeOptions });
        return;
      }

      // 非 GET 的全部 API 必须经过同源校验
      if (pathname.startsWith('/api/') && method !== 'GET') {
        assertSameOriginForApi(req);
      }

      // 健康检查与环境状态
      if (method === 'GET' && pathname === '/api/health') {
        const tools = await checkMediaTools(probeOptions);
        const studio = scanAiVideoStudioBundles(studioOutputsDir);
        sendJson(res, 200, {
          ok: true,
          version: '0.1.0',
          host: DEFAULT_HOST,
          port: boundPort,
          draftOnly: true,
          tools,
          studio: {
            available: studio.available,
            outputsDir: studio.outputsDir,
            bundleCount: studio.bundles.length,
          },
          xhsHelperEnabled: false,
          xhsHelperDir: getXhsVideoHelperDir(rootDir),
          platformSpecs: PLATFORM_SPECS,
          platformOrder: PLATFORM_ORDER,
          bilibiliCategories: BILIBILI_CATEGORIES,
        });
        return;
      }

      // 扫描视频工坊成片包
      if (method === 'GET' && pathname === '/api/studio/bundles') {
        const studio = scanAiVideoStudioBundles(studioOutputsDir);
        sendJson(res, 200, { ok: true, ...studio });
        return;
      }

      // 只读零拷贝导入视频工坊成片包
      if (method === 'POST' && pathname === '/api/studio/import') {
        const body = await readJsonBody(req);
        const bundleDir = body.bundleDir
          ? path.resolve(String(body.bundleDir))
          : body.dirName
            ? path.join(studioOutputsDir, path.basename(String(body.dirName)))
            : '';
        if (!bundleDir) {
          sendJson(res, 400, { ok: false, code: 'BUNDLE_DIR_REQUIRED', error: '请指定要导入的视频工坊成片目录' });
          return;
        }
        const imported = await importAiVideoStudioBundle(bundleDir, {
          rootDir,
          slug: body.slug,
          probeOptions,
        });
        sendJson(res, 200, {
          ok: true,
          message: '只读引用导入成功，未改动原成片目录',
          ...imported,
        });
        return;
      }

      // 项目列表
      if (method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, { ok: true, projects: listProjects(rootDir) });
        return;
      }

      // 新建本地视频项目（零拷贝路径或初始化空壳供后续上传）
      if (method === 'POST' && pathname === '/api/projects/local') {
        const body = await readJsonBody(req);
        const created = await createLocalProject(body, {
          rootDir,
          slug: body.slug,
          probeOptions,
        });
        sendJson(res, 200, { ok: true, ...created });
        return;
      }

      // 流式上传本地视频或封面到指定项目
      const uploadMatch = pathname.match(/^\/api\/projects\/([^/]+)\/upload-asset$/);
      if (method === 'POST' && uploadMatch) {
        const slug = assertSafeSlug(decodeURIComponent(uploadMatch[1]));
        const loaded = loadProject(slug, rootDir);
        const rawFilename = urlObj.searchParams.get('filename') || req.headers['x-file-name'] || 'upload.mp4';
        const safeFileName = sanitizeUploadedFilename(rawFilename);
        const role = urlObj.searchParams.get('role') || '';
        const platformId = urlObj.searchParams.get('platformId') || '';
        const ext = path.extname(safeFileName).toLowerCase();
        const subDir = IMAGE_EXTENSIONS.has(ext) ? 'covers' : 'media';
        const destPath = path.join(loaded.projectDir, subDir, safeFileName);
        await streamRequestToFile(req, destPath);
        const updated = await registerUploadedAsset(slug, destPath, {
          rootDir,
          role,
          platformId,
          probeOptions,
        });
        sendJson(res, 200, { ok: true, ...updated });
        return;
      }

      // 单个项目详情
      const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
      if (method === 'GET' && projectMatch) {
        const slug = assertSafeSlug(decodeURIComponent(projectMatch[1]));
        const loaded = loadProject(slug, rootDir);
        const validation = validateProject(loaded.project, loaded.platforms, { envValues });
        sendJson(res, 200, {
          ok: true,
          project: loaded.project,
          platforms: loaded.platforms,
          validation,
        });
        return;
      }

      // 保存六平台编辑与隐私勾选状态
      const saveMatch = pathname.match(/^\/api\/projects\/([^/]+)\/platforms$/);
      if (method === 'PUT' && saveMatch) {
        const slug = assertSafeSlug(decodeURIComponent(saveMatch[1]));
        const body = await readJsonBody(req);
        const saved = saveProjectPlatforms(slug, body, rootDir);
        const validation = validateProject(saved.project, saved.platforms, { envValues });
        sendJson(res, 200, {
          ok: true,
          project: saved.project,
          platforms: saved.platforms,
          validation,
        });
        return;
      }

      // 截帧做封面
      const captureMatch = pathname.match(/^\/api\/projects\/([^/]+)\/capture-cover$/);
      if (method === 'POST' && captureMatch) {
        const slug = assertSafeSlug(decodeURIComponent(captureMatch[1]));
        const body = await readJsonBody(req);
        const captured = await captureProjectCover(slug, body, { rootDir, probeOptions });
        sendJson(res, 200, { ok: true, ...captured });
        return;
      }

      // 全量校验（六平台规则 + 隐私硬扫 + 去 AI 味软提醒）
      const validateMatch = pathname.match(/^\/api\/projects\/([^/]+)\/validate$/);
      if (method === 'GET' && validateMatch) {
        const slug = assertSafeSlug(decodeURIComponent(validateMatch[1]));
        const loaded = loadProject(slug, rootDir);
        const validation = validateProject(loaded.project, loaded.platforms, { envValues });
        sendJson(res, 200, { ok: true, validation });
        return;
      }

      // 准备 MultiPost 5 站安全草稿负载
      const mpMatch = pathname.match(/^\/api\/projects\/([^/]+)\/prepare-multipost$/);
      if (method === 'POST' && mpMatch) {
        const body = await readJsonBody(req);
        if (['xhs','xiaohongshu','rednote','video_rednote'].includes(String(body.platform).trim().toLowerCase()))
          return sendJson(res,410,{ok:false,code:'XHS_LOCKED',error:'自动填表和上传已永久停用，请推送到手机私密取件页'});

        const slug = assertSafeSlug(decodeURIComponent(mpMatch[1]));
        if (body.isAutoPublish !== undefined && body.isAutoPublish !== false) {
          sendJson(res, 400, {
            ok: false,
            code: 'DRAFT_ONLY_VIOLATION',
            error: '安全红线拦截：严禁自动公开发布，仅允许推入草稿箱/待发页',
          });
          return;
        }
        if (body.confirmedPrivacyCheck !== true) {
          sendJson(res, 400, {
            ok: false,
            code: 'PRIVACY_CONFIRM_REQUIRED',
            error: '请先勾选左侧「已核对视频画面与六端文案无隐私泄露」安全总闸',
          });
          return;
        }

        const loaded = loadProject(slug, rootDir);
        const validation = validateProject(loaded.project, loaded.platforms, { envValues });
        if (!validation.privacyClean) {
          sendJson(res, 400, {
            ok: false,
            code: 'PRIVACY_RESIDUAL_BLOCKED',
            error: `检测到 ${validation.privacy.count} 处疑似隐私残留，已硬拦截，请先脱敏修正`,
            findings: validation.privacy.findings,
          });
          return;
        }

        const platformKey = String(body.platform || '').trim();
        const platReport = validation.platforms[platformKey];
        if (!platReport) {
          sendJson(res, 400, { ok: false, code: 'UNSUPPORTED_PLATFORM', error: `不支持的平台：${platformKey}` });
          return;
        }
        if (!platReport.valid) {
          sendJson(res, 400, {
            ok: false,
            code: 'PLATFORM_VALIDATION_FAILED',
            error: platReport.hardErrors.map((e) => e.message).join('；'),
            hardErrors: platReport.hardErrors,
          });
          return;
        }

        const baseUrl = getBaseUrlFromReq(req, boundPort);
        const syncData = buildMultiPostVideoPayload(platformKey, loaded.project, loaded.platforms, {
          baseUrl,
          isAutoPublish: false,
        });
        sendJson(res, 200, {
          ok: true,
          platform: platformKey,
          syncData,
          validation: platReport,
        });
        return;
      }

      const mobile = pathname.match(/^\/api\/projects\/([^/]+)\/mobile-push$/);
      if (method === 'POST' && mobile) {
        if (!sameOrigin(req)) return sendJson(res,403,{ok:false,error:'只允许本机预览台推送'});
        const body = await readJsonBody(req);
        if (body.confirmedPrivacyCheck!==true || body.isAutoPublish || body.draftOnly===false)
          return sendJson(res,400,{ok:false,error:'请先核对隐私，仅支持手动发布'});
        try {
          const slug = decodeURIComponent(mobile[1]);
          const result = await mobilePush(rootDir,slug,envValues);
          return sendJson(res,200,preview(result));
        } catch (err) {
          return sendJson(res,400,{ok:false,error:err.message});
        }
      }

      const xhsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/prepare-xhs-helper$/);
      if (method === 'POST' && xhsMatch) {
        return sendJson(res,410,{ok:false,code:'XHS_LOCKED',error:'自动填表和上传已永久停用，请推送到手机私密取件页'});
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: '接口不存在' });
    } catch (err) {
      const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
      sendJson(res, status, {
        ok: false,
        code: (err && err.code) || 'INTERNAL_ERROR',
        error: (err && err.message) || '本地服务处理失败',
      });
    }
  });

  return {
    server,
    setBoundPort(port) {
      boundPort = port;
    },
  };
}

export async function startServer(options = {}) {
  const host = options.host || DEFAULT_HOST;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`安全红线拦截：本地视频分发台仅允许绑定 127.0.0.1，拒绝绑定 ${host}`);
  }
  const requestedPort = options.port !== undefined ? Number(options.port) : DEFAULT_PORT;
  const app = createAppServer({ ...options, port: requestedPort });

  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(requestedPort, DEFAULT_HOST, () => {
      app.server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = app.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  app.setBoundPort(actualPort);

  return {
    server: app.server,
    host: DEFAULT_HOST,
    port: actualPort,
    url: `http://${DEFAULT_HOST}:${actualPort}`,
    close: () =>
      new Promise((resolve, reject) => {
        app.server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
