if (typeof module === 'undefined' || !module.exports) throw new Error('已停用，请用手机取件');
// Video Publisher · 小红书视频伴侣 · Manifest V3 Service Worker（纯原生零构建零外部依赖）
// 绝对安全红线：仅拉取本机 127.0.0.1/localhost 受控媒体流、仅通过 2MB 分块传给小红书上传视频页、严禁点击任何发布按钮

const HELPER_VERSION = '0.1.0';
const HELPER_CHANNEL = 'video-pub-xhs-helper';
const STREAM_PORT_NAME = 'video-pub-xhs-stream';
const BRIDGE_PORT_NAME = 'video-pub-xhs-bridge';
const XHS_VIDEO_PUBLISH_URL = 'https://creator.xiaohongshu.com/publish/publish?target=video';
const DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024;

const ACTIONS = {
  PING: 'VIDEO_PUB_XHS_HELPER_PING',
  FILL: 'VIDEO_PUB_XHS_HELPER_FILL',
  RECEIVER_READY: 'VIDEO_PUB_XHS_RECEIVER_READY',
};

const LOCAL_PROJECT_MEDIA_URL_RE =
  /^http:\/\/(127\.0\.0\.1|localhost):\d+\/api\/projects\/[a-zA-Z0-9._-]+\/media\/[a-zA-Z0-9._-]+$/;

const pendingReadyResolvers = new Map();

/**
 * 防 SSRF 严格校验：仅允许 http://(127.0.0.1|localhost):<port>/api/projects/<slug>/media/<assetId>
 */
function isAllowedLocalMediaUrl(rawUrl) {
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
  if (parts.length !== 6) return false;
  const slug = parts[3];
  const assetId = parts[5];
  if (!slug || !assetId) return false;
  if (slug === '.' || slug === '..' || slug.includes('..')) return false;
  if (assetId === '.' || assetId === '..' || assetId.includes('..')) return false;

  return true;
}

/**
 * 校验来自本地工作台的填表负载（强制 draftOnly 且非自动发布 + 防 SSRF）
 */
function validateVideoFillPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '缺少有效的视频填表数据' };
  }
  if (payload.isAutoPublish !== false || payload.draftOnly !== true) {
    return {
      ok: false,
      code: 'DRAFT_ONLY_VIOLATION',
      message: '安全红线拦截：小红书视频伴侣强制仅填表暂存，严禁自动公开发布',
    };
  }
  if (!isAllowedLocalMediaUrl(payload.videoUrl)) {
    return {
      ok: false,
      code: 'INVALID_MEDIA_URL',
      message: '安全拦截：非法的视频来源地址（仅允许本机 127.0.0.1 / localhost 工作台受控媒体接口）',
    };
  }
  if (payload.coverUrl && !isAllowedLocalMediaUrl(payload.coverUrl)) {
    return {
      ok: false,
      code: 'INVALID_COVER_URL',
      message: '安全拦截：非法的封面来源地址（仅允许本机 127.0.0.1 / localhost 工作台受控媒体接口）',
    };
  }
  return { ok: true };
}

function uint8ArrayToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let part = '';
    for (let j = 0; j < slice.length; j += 1) {
      part += String.fromCharCode(slice[j]);
    }
    binary += part;
  }
  return btoa(binary);
}

function concatUint8Arrays(chunks, totalLength) {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

function waitForTabComplete(tabId, timeoutMs = 25000, chromeApi = chrome) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (timedOut) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (chromeApi.tabs && chromeApi.tabs.onUpdated && typeof chromeApi.tabs.onUpdated.removeListener === 'function') {
        chromeApi.tabs.onUpdated.removeListener(onUpdated);
      }
      resolve({ timedOut });
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo && changeInfo.status === 'complete') {
        finish(false);
      }
    };

    const timer = setTimeout(() => finish(true), timeoutMs);

    if (chromeApi.tabs && chromeApi.tabs.onUpdated && typeof chromeApi.tabs.onUpdated.addListener === 'function') {
      chromeApi.tabs.onUpdated.addListener(onUpdated);
    }

    if (chromeApi.tabs && typeof chromeApi.tabs.get === 'function') {
      try {
        const maybePromise = chromeApi.tabs.get(tabId, (tab) => {
          if (tab && tab.status === 'complete') finish(false);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise
            .then((tab) => {
              if (tab && tab.status === 'complete') finish(false);
            })
            .catch(() => {});
        }
      } catch {
        // 忽略即时查询异常
      }
    }
  });
}

/**
 * 经 chrome.tabs.connect 端口按 2MB 流式分块发送本机受控媒体，带逐块 ACK 背压防内存暴涨
 */
async function streamLocalMediaOverPort(port, mediaUrl, options = {}) {
  if (!isAllowedLocalMediaUrl(mediaUrl)) {
    throw Object.assign(new Error('安全拦截：检测到非法的本机媒体地址'), { code: 'INVALID_MEDIA_URL' });
  }

  const fetchImpl = options.fetchImpl || fetch;
  const chunkSize = Number(options.chunkSizeBytes) > 0 ? Number(options.chunkSizeBytes) : DEFAULT_CHUNK_BYTES;
  const kind = options.kind === 'cover' ? 'cover' : 'video';
  const transferId = options.transferId || '';
  const ackTimeoutMs = Number(options.ackTimeoutMs) > 0 ? Number(options.ackTimeoutMs) : 20000;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  const resp = await fetchImpl(mediaUrl, { cache: 'no-store' });
  if (!resp || !resp.ok) {
    throw Object.assign(new Error(`读取本机媒体失败（HTTP ${resp ? resp.status : 'unknown'}）`), {
      code: 'LOCAL_MEDIA_FETCH_FAILED',
    });
  }

  const headerLen =
    resp.headers && typeof resp.headers.get === 'function' ? Number(resp.headers.get('content-length') || 0) : 0;
  const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : Number(options.expectedSize || 0);
  const contentType =
    (resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-type')) ||
    options.mimeType ||
    (kind === 'cover' ? 'image/png' : 'video/mp4');

  const waitAck = (seq) =>
    new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        if (port.onMessage && typeof port.onMessage.removeListener === 'function') {
          port.onMessage.removeListener(onMsg);
        }
        reject(Object.assign(new Error(`分块 #${seq} 确认超时`), { code: 'CHUNK_ACK_TIMEOUT' }));
      }, ackTimeoutMs);

      const onMsg = (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'chunk-ack' && msg.seq === seq && (!msg.kind || msg.kind === kind)) {
          done = true;
          clearTimeout(timer);
          if (port.onMessage && typeof port.onMessage.removeListener === 'function') {
            port.onMessage.removeListener(onMsg);
          }
          resolve();
        } else if (msg.type === 'stream-abort') {
          done = true;
          clearTimeout(timer);
          if (port.onMessage && typeof port.onMessage.removeListener === 'function') {
            port.onMessage.removeListener(onMsg);
          }
          reject(Object.assign(new Error(msg.message || '目标页中止接收分块'), { code: msg.code || 'STREAM_ABORTED' }));
        }
      };

      port.onMessage.addListener(onMsg);
    });

  let seq = 0;
  let transferredBytes = 0;
  let pendingParts = [];
  let pendingLen = 0;

  const sendExactChunk = async (u8) => {
    seq += 1;
    const ackPromise = waitAck(seq);
    port.postMessage({
      type: kind === 'cover' ? 'cover-chunk' : 'video-chunk',
      transferId,
      kind,
      seq,
      byteLength: u8.byteLength,
      base64: uint8ArrayToBase64(u8),
    });
    await ackPromise;
    transferredBytes += u8.byteLength;
    const percent = totalBytes > 0 ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100)) : 50;
    onProgress({
      phase: kind === 'cover' ? 'cover' : 'streaming',
      transferredBytes,
      totalBytes,
      percent,
      seq,
    });
  };

  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const piece = value instanceof Uint8Array ? value : new Uint8Array(value);
      pendingParts.push(piece);
      pendingLen += piece.byteLength;

      while (pendingLen >= chunkSize) {
        const merged = concatUint8Arrays(pendingParts, pendingLen);
        const outChunk = merged.subarray(0, chunkSize);
        const rest = merged.subarray(chunkSize);
        await sendExactChunk(outChunk);
        if (rest.byteLength > 0) {
          pendingParts = [rest];
          pendingLen = rest.byteLength;
        } else {
          pendingParts = [];
          pendingLen = 0;
        }
      }
    }
    if (pendingLen > 0) {
      const finalChunk = concatUint8Arrays(pendingParts, pendingLen);
      await sendExactChunk(finalChunk);
    }
  } else {
    const buf = new Uint8Array(await resp.arrayBuffer());
    for (let offset = 0; offset < buf.byteLength; offset += chunkSize) {
      const slice = buf.subarray(offset, Math.min(offset + chunkSize, buf.byteLength));
      await sendExactChunk(slice);
    }
  }

  if (transferredBytes === 0) {
    throw Object.assign(new Error('读取到空媒体文件，无法推送'), { code: 'EMPTY_MEDIA_FILE' });
  }

  port.postMessage({
    type: kind === 'cover' ? 'cover-end' : 'video-end',
    transferId,
    kind,
    name: options.name || (kind === 'cover' ? 'cover.png' : 'video.mp4'),
    mimeType: String(contentType).split(';')[0].trim(),
    totalBytes: transferredBytes,
    chunkCount: seq,
  });

  return { totalBytes: transferredBytes, chunkCount: seq };
}

/**
 * 100% 单函数自包含注入脚本（零外部闭包变量、零 fetch('data:...')、硬锁绝不查询或点击任何发布按钮）
 * 通过 chrome.scripting.executeScript({ func: injectXhsVideoDraft, args: [meta] }) 孤立注入小红书页面。
 */
async function injectXhsVideoDraft(meta) {
  if (!meta || typeof meta !== 'object' || meta.isAutoPublish !== false || meta.draftOnly !== true) {
    return {
      ok: false,
      code: 'DRAFT_ONLY_VIOLATION',
      draftOnly: true,
      message: '安全红线拦截：小红书视频伴侣仅允许自动填表暂存，严禁自动公开发布',
    };
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isVisible(el) {
    if (!el || el.hidden === true || el.disabled === true) return false;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const st = window.getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
      } catch {
        // 忽略无样式环境异常
      }
    }
    return true;
  }

  function isLoginScreen() {
    const href = String((typeof location !== 'undefined' && location.href) || '').toLowerCase();
    const pathname = String((typeof location !== 'undefined' && location.pathname) || '').toLowerCase();
    if (pathname.includes('/login') || href.includes('/login?') || href.endsWith('/login')) {
      return true;
    }

    const loginInputSelectors = [
      'input[placeholder*="手机号"]',
      'input[placeholder*="手机号码"]',
      'input[placeholder*="验证码"]',
      'input[name="phone"]',
      'input[type="tel"][placeholder*="手机"]',
    ];
    for (let i = 0; i < loginInputSelectors.length; i += 1) {
      const el = document.querySelector(loginInputSelectors[i]);
      if (el && isVisible(el)) return true;
    }

    const loginBox = document.querySelector('.login-container, [class*="login-box"], [class*="login-wrapper"]');
    if (loginBox && isVisible(loginBox)) {
      const hasAnyFileInput = Boolean(document.querySelector('input[type="file"]'));
      if (!hasAnyFileInput) return true;
    }
    return false;
  }

  function decodeChunkToUint8Array(msg) {
    if (msg && msg.bytes instanceof Uint8Array) {
      return msg.bytes;
    }
    if (msg && Array.isArray(msg.bytes)) {
      return new Uint8Array(msg.bytes);
    }
    const base64Str = String((msg && msg.base64) || '').replace(/^data:[^;]+;base64,/, '');
    const binary = atob(base64Str);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function findVideoFileInput() {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    let fallback = null;
    for (let i = 0; i < inputs.length; i += 1) {
      const inp = inputs[i];
      const accept = String((inp.getAttribute && inp.getAttribute('accept')) || inp.accept || '').toLowerCase();
      const hasVideoToken =
        accept.includes('video') ||
        accept.includes('.mp4') ||
        accept.includes('.mov') ||
        accept.includes('.flv') ||
        accept.includes('.m4v') ||
        accept.includes('.webm');
      const isImageOnly =
        !hasVideoToken &&
        (accept.includes('image') || accept.includes('.png') || accept.includes('.jpg') || accept.includes('.jpeg'));

      if (hasVideoToken) return inp;
      if (!isImageOnly && !fallback) fallback = inp;
    }
    return fallback;
  }

  function findCoverImageInput() {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    for (let i = 0; i < inputs.length; i += 1) {
      const inp = inputs[i];
      const accept = String((inp.getAttribute && inp.getAttribute('accept')) || inp.accept || '').toLowerCase();
      const isImage =
        accept.includes('image') ||
        accept.includes('.png') ||
        accept.includes('.jpg') ||
        accept.includes('.jpeg') ||
        accept.includes('.webp');
      const hasVideo = accept.includes('video') || accept.includes('.mp4');
      if (isImage && !hasVideo) return inp;
    }
    return null;
  }

  function clickUploadVideoTab() {
    const candidates = Array.from(document.querySelectorAll('span, div, button, a, li'));
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!isVisible(el)) continue;
      const text = String(el.textContent || '').trim();
      if (text !== '上传视频') continue;
      if (el.children && el.children.length > 2) continue;
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    }
    return false;
  }

  function findTitleInput() {
    const selectors = [
      'input[placeholder*="填写标题"]',
      'input[placeholder*="标题"]',
      '.titleInput input',
      '.title-container input',
      'input.d-text[type="text"]',
      'textarea[placeholder*="标题"]',
    ];
    for (let i = 0; i < selectors.length; i += 1) {
      const list = Array.from(document.querySelectorAll(selectors[i]));
      for (let j = 0; j < list.length; j += 1) {
        if (isVisible(list[j])) return list[j];
      }
    }
    return null;
  }

  function findBodyEditor() {
    const selectors = [
      '#post-textarea',
      '.ql-editor[contenteditable="true"]',
      '.ProseMirror[contenteditable="true"]',
      '.tiptap[contenteditable="true"]',
      'div[contenteditable="true"][data-placeholder*="正文"]',
      'div[contenteditable="true"][placeholder*="正文"]',
      'div[contenteditable="true"][data-placeholder*="描述"]',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]',
      'textarea[placeholder*="正文"]',
      'textarea[placeholder*="描述"]',
    ];
    for (let i = 0; i < selectors.length; i += 1) {
      const list = Array.from(document.querySelectorAll(selectors[i]));
      for (let j = 0; j < list.length; j += 1) {
        if (isVisible(list[j])) return list[j];
      }
    }
    return null;
  }

  function setNativeInputValue(el, value) {
    const tag = String(el.tagName || '').toUpperCase();
    const proto =
      tag === 'TEXTAREA'
        ? typeof HTMLTextAreaElement !== 'undefined'
          ? HTMLTextAreaElement.prototype
          : null
        : typeof HTMLInputElement !== 'undefined'
          ? HTMLInputElement.prototype
          : null;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
    if (typeof el.dispatchEvent === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function buildBodyWithNonDuplicateTags(rawBody, rawTags) {
    const cleanBody = String(rawBody || '').replace(/\r\n/g, '\n').trim();
    const existingLower = new Set(
      (cleanBody.match(/#[^\s#]{1,40}/g) || []).map((t) => t.slice(1).toLowerCase()),
    );
    const tags = Array.isArray(rawTags)
      ? rawTags
          .map((t) => String(t || '').trim().replace(/^#+/, '').trim())
          .filter(Boolean)
      : [];
    const missing = [];
    const seen = new Set();
    for (let i = 0; i < tags.length; i += 1) {
      const key = tags[i].toLowerCase();
      if (existingLower.has(key) || seen.has(key)) continue;
      seen.add(key);
      missing.push(`#${tags[i]}`);
    }
    if (missing.length === 0) return cleanBody;
    return cleanBody ? `${cleanBody}\n\n${missing.join(' ')}` : missing.join(' ');
  }

  function writeBodyContent(el, text) {
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      setNativeInputValue(el, text);
      return;
    }
    if (typeof el.focus === 'function') el.focus();
    if (typeof document.createElement === 'function' && typeof el.appendChild === 'function') {
      while (el.firstChild) {
        el.removeChild(el.firstChild);
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const p = document.createElement('p');
        if (lines[i].length === 0) {
          p.appendChild(document.createElement('br'));
        } else {
          p.textContent = lines[i];
        }
        el.appendChild(p);
      }
    } else {
      el.textContent = text;
    }
    if (typeof el.dispatchEvent === 'function') {
      const inputEvt =
        typeof InputEvent === 'function'
          ? new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
          : new Event('input', { bubbles: true });
      el.dispatchEvent(inputEvt);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function assignFileToInput(fileInput, fileObj) {
    const dt = new DataTransfer();
    dt.items.add(fileObj);
    try {
      fileInput.files = dt.files;
    } catch {
      Object.defineProperty(fileInput, 'files', {
        value: dt.files,
        configurable: true,
      });
    }
    if (typeof fileInput.dispatchEvent === 'function') {
      fileInput.dispatchEvent(new Event('input', { bubbles: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  async function tryApplyCover(coverFile) {
    if (!coverFile) return { applied: false, warning: '' };
    let coverInput = findCoverImageInput();
    if (!coverInput) {
      const triggers = Array.from(document.querySelectorAll('button, span, div, a'));
      for (let i = 0; i < triggers.length; i += 1) {
        const el = triggers[i];
        if (!isVisible(el)) continue;
        const txt = String(el.textContent || '').trim();
        if (
          txt === '设置封面' ||
          txt === '更换封面' ||
          txt === '选择封面' ||
          txt === '上传封面' ||
          txt === '修改封面'
        ) {
          if (typeof el.click === 'function') {
            el.click();
            await sleep(300);
            coverInput = findCoverImageInput();
            if (coverInput) break;
          }
        }
      }
    }
    if (!coverInput) {
      return {
        applied: false,
        warning: '视频与文案已填好，请手动点一下封面替换',
      };
    }
    assignFileToInput(coverInput, coverFile);
    return { applied: true, warning: '' };
  }

  // 1. 立即检测登录状态（未登录秒停，绝不白等传输）
  if (isLoginScreen()) {
    return {
      ok: false,
      code: 'NOT_LOGGED_IN',
      draftOnly: true,
      message: '小红书创作者中心尚未登录，请先在刚打开的页面登录后点重试',
    };
  }

  // 2. 通过 chrome.runtime.onConnect 接收 Service Worker 2MB 流式分块
  const streamTimeoutMs = Number(meta.streamTimeoutMs) > 0 ? Number(meta.streamTimeoutMs) : 120000;
  const transferId = String(meta.transferId || '');
  const portName = String(meta.portName || 'video-pub-xhs-stream');

  const received = await new Promise((resolve, reject) => {
    const videoChunks = [];
    const coverChunks = [];
    let videoName = String(meta.videoName || 'video.mp4');
    let videoMimeType = String(meta.videoType || 'video/mp4');
    let videoTotalBytes = 0;
    let videoChunkCount = 0;
    let coverName = String(meta.coverName || 'cover.png');
    let coverMimeType = String(meta.coverType || 'image/png');
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (
        typeof chrome !== 'undefined' &&
        chrome.runtime &&
        chrome.runtime.onConnect &&
        typeof chrome.runtime.onConnect.removeListener === 'function'
      ) {
        chrome.runtime.onConnect.removeListener(onConnect);
      }
    };

    const fail = (code, message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject({ code, message });
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        videoChunks,
        videoName,
        videoMimeType,
        videoTotalBytes,
        videoChunkCount,
        coverChunks,
        coverName,
        coverMimeType,
      });
    };

    const timer = setTimeout(() => {
      fail('STREAM_TIMEOUT', '等待小红书视频伴侣分块传输超时，请点重试');
    }, streamTimeoutMs);

    const onConnect = (port) => {
      if (!port || port.name !== portName) return;

      port.onMessage.addListener((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (transferId && msg.transferId && msg.transferId !== transferId) return;

        if (msg.type === 'video-chunk') {
          try {
            const bytes = decodeChunkToUint8Array(msg);
            videoChunks.push(bytes);
            videoTotalBytes += bytes.byteLength;
            videoChunkCount += 1;
            port.postMessage({ type: 'chunk-ack', kind: 'video', seq: msg.seq });
          } catch {
            port.postMessage({ type: 'stream-abort', code: 'DECODE_FAILED', message: '视频分块解码失败' });
            fail('DECODE_FAILED', '视频分块解码失败');
          }
          return;
        }

        if (msg.type === 'video-end') {
          if (msg.name) videoName = String(msg.name);
          if (msg.mimeType) videoMimeType = String(msg.mimeType);
          return;
        }

        if (msg.type === 'cover-chunk') {
          try {
            const bytes = decodeChunkToUint8Array(msg);
            coverChunks.push(bytes);
            port.postMessage({ type: 'chunk-ack', kind: 'cover', seq: msg.seq });
          } catch {
            port.postMessage({ type: 'stream-abort', code: 'COVER_DECODE_FAILED', message: '封面解码失败' });
          }
          return;
        }

        if (msg.type === 'cover-end') {
          if (msg.name) coverName = String(msg.name);
          if (msg.mimeType) coverMimeType = String(msg.mimeType);
          return;
        }

        if (msg.type === 'stream-complete') {
          succeed();
        }
      });

      if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
        port.onDisconnect.addListener(() => {
          if (!settled) {
            fail('PORT_DISCONNECTED', '视频分块传输通道提前断开，请点重试');
          }
        });
      }
    };

    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      !chrome.runtime.onConnect ||
      typeof chrome.runtime.onConnect.addListener !== 'function'
    ) {
      fail('RUNTIME_UNAVAILABLE', '当前页面缺少 chrome.runtime.onConnect 接口');
      return;
    }

    chrome.runtime.onConnect.addListener(onConnect);

    if (typeof chrome.runtime.sendMessage === 'function') {
      try {
        chrome.runtime.sendMessage({
          channel: 'video-pub-xhs-helper',
          action: 'VIDEO_PUB_XHS_RECEIVER_READY',
          transferId,
        });
      } catch {
        // 忽略通知异常，由 Service Worker 连接重试兜底
      }
    }
  }).catch((err) => ({ __streamError: err }));

  if (received && received.__streamError) {
    return {
      ok: false,
      code: received.__streamError.code || 'STREAM_FAILED',
      draftOnly: true,
      message: received.__streamError.message || '接收视频分块失败，请点重试',
    };
  }

  if (!received || !received.videoChunks || received.videoChunks.length === 0) {
    return {
      ok: false,
      code: 'NO_VIDEO_DATA',
      draftOnly: true,
      message: '未收到可上传的视频分块数据',
    };
  }

  // 3. 定位「上传视频」控件并把收齐的 Uint8Array[] 直接拼为 File（零 fetch('data:...')）
  const pollIntervalMs = Number(meta.pollIntervalMs) > 0 ? Number(meta.pollIntervalMs) : 250;
  const uploadWaitMs = Number(meta.uploadWaitMs) > 0 ? Number(meta.uploadWaitMs) : 15000;
  const uploadDeadline = Date.now() + uploadWaitMs;
  let fileInput = findVideoFileInput();
  let tabClicked = false;

  while (!fileInput && Date.now() < uploadDeadline) {
    if (isLoginScreen()) {
      return {
        ok: false,
        code: 'NOT_LOGGED_IN',
        draftOnly: true,
        message: '小红书创作者中心尚未登录，请先在刚打开的页面登录后点重试',
      };
    }
    if (!tabClicked) {
      tabClicked = clickUploadVideoTab();
    }
    await sleep(pollIntervalMs);
    fileInput = findVideoFileInput();
  }

  if (!fileInput) {
    return {
      ok: false,
      code: 'UPLOAD_INPUT_NOT_FOUND',
      draftOnly: true,
      message: '未在小红书页面找到「上传视频」上传框，请确认页面加载完成后点重试',
    };
  }

  const videoFile = new File(received.videoChunks, received.videoName, {
    type: received.videoMimeType || 'video/mp4',
  });
  assignFileToInput(fileInput, videoFile);

  // 4. 轮询等待标题框与正文编辑区就绪（最长 90 秒，兼容大视频本地预处理）
  const editorWaitMs = Number(meta.editorWaitMs) > 0 ? Number(meta.editorWaitMs) : 90000;
  const editorDeadline = Date.now() + editorWaitMs;
  let titleEl = findTitleInput();
  let bodyEl = findBodyEditor();

  while ((!titleEl || !bodyEl) && Date.now() < editorDeadline) {
    if (isLoginScreen()) {
      return {
        ok: false,
        code: 'NOT_LOGGED_IN',
        draftOnly: true,
        message: '小红书创作者中心尚未登录，请先在刚打开的页面登录后点重试',
      };
    }
    await sleep(pollIntervalMs);
    titleEl = findTitleInput();
    bodyEl = findBodyEditor();
  }

  if (!titleEl && !bodyEl) {
    return {
      ok: false,
      code: 'EDITOR_NOT_READY',
      draftOnly: true,
      videoBytes: received.videoTotalBytes,
      videoChunkCount: received.videoChunkCount,
      message: '视频已触发上传，但小红书标题与正文区超时未就绪，请检查页面状态后点重试',
    };
  }

  // 5. 写入 <=20 字标题与不重拼 #标签 的完整正文
  const safeTitle = Array.from(String(meta.title || '').trim()).slice(0, 20).join('');
  const finalBody = buildBodyWithNonDuplicateTags(meta.body, meta.tags);

  let titleFilled = false;
  let bodyFilled = false;

  if (titleEl && safeTitle) {
    setNativeInputValue(titleEl, safeTitle);
    titleFilled = true;
  }
  if (bodyEl && finalBody) {
    writeBodyContent(bodyEl, finalBody);
    bodyFilled = true;
  }

  // 6. 尝试上传可选 3:4 封面（找不到封面按钮时温和提示，绝不令整条失败）
  let coverResult = { applied: false, warning: '' };
  if (received.coverChunks.length > 0) {
    const coverFile = new File(received.coverChunks, received.coverName, {
      type: received.coverMimeType || 'image/png',
    });
    coverResult = await tryApplyCover(coverFile);
  }

  // 7. 绝对安全硬锁：此处直接返回，代码内严禁查询或点击任何发布按钮
  const ok = titleFilled && bodyFilled;
  return {
    ok,
    code: ok ? 'OK' : 'PARTIAL_FILL',
    draftOnly: true,
    videoBytes: received.videoTotalBytes,
    videoChunkCount: received.videoChunkCount,
    titleFilled,
    bodyFilled,
    titleLength: Array.from(safeTitle).length,
    bodyLength: Array.from(finalBody).length,
    coverApplied: coverResult.applied,
    coverWarning: coverResult.warning,
    message: coverResult.warning
      ? coverResult.warning
      : ok
        ? '已流式上传视频并填好标题正文，稳稳停在发布按钮前等你核对'
        : '视频已上传，部分编辑区未就绪，请在小红书页面核对后补填',
  };
}

function waitForReceiverReady(transferId, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingReadyResolvers.delete(transferId);
      resolve(false);
    }, timeoutMs);
    pendingReadyResolvers.set(transferId, () => {
      clearTimeout(timer);
      pendingReadyResolvers.delete(transferId);
      resolve(true);
    });
  });
}

/**
 * Service Worker 主处理器：校验 -> 打开小红书视频页 -> 注入单函数接收器 -> 2MB 分块流式推送 -> 等待填表结果
 */
async function handleVideoFillRequest(payload, deps = {}) {
  const chromeApi = deps.chromeApi || chrome;
  const fetchImpl = deps.fetchImpl || fetch;
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : () => {};
  const tabWaitMs = deps.tabWaitMs ?? 25000;
  const settleDelayMs = deps.settleDelayMs ?? 300;
  const chunkSizeBytes =
    Number(deps.chunkSizeBytes || payload?.chunkSizeBytes) > 0
      ? Number(deps.chunkSizeBytes || payload.chunkSizeBytes)
      : DEFAULT_CHUNK_BYTES;

  const check = validateVideoFillPayload(payload);
  if (!check.ok) {
    return { ok: false, code: check.code, draftOnly: true, message: check.message };
  }

  let tab;
  try {
    tab = await chromeApi.tabs.create({
      url: XHS_VIDEO_PUBLISH_URL,
      active: true,
    });
  } catch (err) {
    return {
      ok: false,
      code: 'TAB_OPEN_FAILED',
      draftOnly: true,
      message: `打开小红书视频页失败：${(err && err.message) || '未知错误'}`,
    };
  }

  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, code: 'TAB_OPEN_FAILED', draftOnly: true, message: '无法获取新打开的小红书标签页编号' };
  }

  onProgress({ phase: 'opening', percent: 5, transferredBytes: 0, totalBytes: payload.videoSize || 0, message: '正在打开小红书上传视频页…' });
  await waitForTabComplete(tab.id, tabWaitMs, chromeApi);
  if (settleDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
  }

  const transferId = `xhs-vid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const readyPromise = waitForReceiverReady(transferId, deps.readyWaitMs ?? 3000);

  let execSettledEarly = false;
  let earlyExecResult = null;

  const execPromise = Promise.resolve()
    .then(() =>
      chromeApi.scripting.executeScript({
        target: { tabId: tab.id },
        func: injectXhsVideoDraft,
        args: [
          {
            transferId,
            portName: STREAM_PORT_NAME,
            title: String(payload.title || '').trim(),
            body: String(payload.body || ''),
            tags: Array.isArray(payload.tags) ? payload.tags.map(String) : [],
            videoName: payload.videoName || 'video.mp4',
            videoType: payload.videoType || 'video/mp4',
            coverName: payload.coverName || 'cover.png',
            coverType: payload.coverType || 'image/png',
            pollIntervalMs: deps.pollIntervalMs,
            uploadWaitMs: deps.uploadWaitMs,
            editorWaitMs: deps.editorWaitMs,
            streamTimeoutMs: deps.streamTimeoutMs,
            isAutoPublish: false,
            draftOnly: true,
          },
        ],
      }),
    )
    .then((res) => {
      execSettledEarly = true;
      earlyExecResult = res;
      return res;
    });

  // 等待接收器注册完毕，或者脚本因未登录直接提前返回
  await Promise.race([readyPromise, execPromise.catch(() => null)]);

  if (execSettledEarly) {
    const first = Array.isArray(earlyExecResult) ? earlyExecResult[0] : null;
    if (first && first.result && typeof first.result === 'object') {
      return { ...first.result, draftOnly: true, version: HELPER_VERSION, tabId: tab.id };
    }
  }

  let port;
  try {
    port = chromeApi.tabs.connect(tab.id, { name: STREAM_PORT_NAME });
  } catch (err) {
    return {
      ok: false,
      code: 'PORT_CONNECT_FAILED',
      draftOnly: true,
      message: `连接小红书页面分块通道失败：${(err && err.message) || '请刷新后重试'}`,
    };
  }

  try {
    const videoStats = await streamLocalMediaOverPort(port, payload.videoUrl, {
      fetchImpl,
      chunkSizeBytes,
      kind: 'video',
      transferId,
      name: payload.videoName || 'video.mp4',
      mimeType: payload.videoType || 'video/mp4',
      expectedSize: payload.videoSize || 0,
      onProgress,
    });

    let hasCover = false;
    if (payload.coverUrl) {
      await streamLocalMediaOverPort(port, payload.coverUrl, {
        fetchImpl,
        chunkSizeBytes,
        kind: 'cover',
        transferId,
        name: payload.coverName || 'cover.png',
        mimeType: payload.coverType || 'image/png',
        onProgress: () => {},
      });
      hasCover = true;
    }

    port.postMessage({
      type: 'stream-complete',
      transferId,
      totalVideoBytes: videoStats.totalBytes,
      videoChunkCount: videoStats.chunkCount,
      hasCover,
    });
    onProgress({
      phase: 'filling',
      percent: 100,
      transferredBytes: videoStats.totalBytes,
      totalBytes: videoStats.totalBytes,
      message: '视频分块送达，正在等待小红书编辑区并填表…',
    });
  } catch (err) {
    try {
      port.disconnect();
    } catch {
      // 忽略断开异常
    }
    return {
      ok: false,
      code: (err && err.code) || 'STREAM_FAILED',
      draftOnly: true,
      message: (err && err.message) || '流式传输视频分块失败，请确认本地预览台仍在运行',
    };
  }

  try {
    const execResults = await execPromise;
    const first = Array.isArray(execResults) ? execResults[0] : null;
    const result = first && first.result;
    if (!result || typeof result !== 'object') {
      return {
        ok: false,
        code: 'INJECT_EMPTY_RESULT',
        draftOnly: true,
        message: '小红书页面注入未返回结果，请检查是否已登录创作者中心后重试',
      };
    }
    return {
      ...result,
      draftOnly: true,
      version: HELPER_VERSION,
      tabId: tab.id,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'SCRIPT_INJECT_FAILED',
      draftOnly: true,
      message: `小红书视频页填表异常：${(err && err.message) || '请确认已授予小红书域名权限'}`,
    };
  } finally {
    try {
      port.disconnect();
    } catch {
      // 忽略断开异常
    }
  }
}

function isAllowedSender(sender) {
  if (!sender || typeof sender !== 'object' || !sender.url) return false;
  try {
    const parsed = new URL(sender.url);
    return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  } catch {
    return false;
  }
}

function isXhsSender(sender) {
  if (!sender || typeof sender !== 'object' || !sender.url) return false;
  try {
    const parsed = new URL(sender.url);
    return parsed.protocol === 'https:' && parsed.hostname === 'creator.xiaohongshu.com';
  } catch {
    return false;
  }
}

// 停用浏览器入口，不注册任何监听。以下仅供离线回归。
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    HELPER_VERSION,
    HELPER_CHANNEL,
    STREAM_PORT_NAME,
    BRIDGE_PORT_NAME,
    XHS_VIDEO_PUBLISH_URL,
    DEFAULT_CHUNK_BYTES,
    ACTIONS,
    LOCAL_PROJECT_MEDIA_URL_RE,
    isAllowedLocalMediaUrl,
    isAllowedSender,
    validateVideoFillPayload,
    uint8ArrayToBase64,
    streamLocalMediaOverPort,
    injectXhsVideoDraft,
    handleVideoFillRequest,
  };
}
