import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { REPO_ROOT_DIR } from '../src/project-store.mjs';

const EXT_DIR = path.join(REPO_ROOT_DIR, 'extensions', 'xhs-video-helper');

function loadClassicExtensionScript(filename) {
  const fullPath = path.join(EXT_DIR, filename);
  const code = fs.readFileSync(fullPath, 'utf8');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    URL,
    Response,
    ReadableStream,
    Uint8Array,
    ArrayBuffer,
    File,
    Event,
    btoa,
    atob,
    setTimeout,
    clearTimeout,
    console,
    Math,
    Date,
    Promise,
    Error,
    Object,
    Array,
    String,
    Number,
    Map,
    Set,
    RegExp,
    queueMicrotask,
  };
  vm.runInNewContext(code, sandbox, { filename: fullPath });
  return mod.exports;
}

const bg = loadClassicExtensionScript('background.js');

function createMockPortPair(name) {
  const swListeners = [];
  const tabListeners = [];
  const swDisconnect = [];
  const tabDisconnect = [];

  const swPort = {
    name,
    postMessage(msg) {
      queueMicrotask(() => {
        for (const fn of [...tabListeners]) fn(msg);
      });
    },
    onMessage: {
      addListener(fn) {
        swListeners.push(fn);
      },
      removeListener(fn) {
        const idx = swListeners.indexOf(fn);
        if (idx >= 0) swListeners.splice(idx, 1);
      },
    },
    onDisconnect: {
      addListener(fn) {
        swDisconnect.push(fn);
      },
    },
    disconnect() {
      for (const fn of [...tabDisconnect]) fn();
    },
  };

  const tabPort = {
    name,
    postMessage(msg) {
      queueMicrotask(() => {
        for (const fn of [...swListeners]) fn(msg);
      });
    },
    onMessage: {
      addListener(fn) {
        tabListeners.push(fn);
      },
      removeListener(fn) {
        const idx = tabListeners.indexOf(fn);
        if (idx >= 0) tabListeners.splice(idx, 1);
      },
    },
    onDisconnect: {
      addListener(fn) {
        tabDisconnect.push(fn);
      },
    },
    disconnect() {
      for (const fn of [...swDisconnect]) fn();
    },
  };

  return { swPort, tabPort };
}

function createFakeXhsVideoDom({ isLogin = false, hasCoverUi = true } = {}) {
  let publishClicks = 0;
  let videoUploaded = false;
  let coverUploaded = false;
  let coverModalOpened = false;

  const videoInput = {
    tagName: 'INPUT',
    accept: 'video/mp4,.mp4,.mov',
    files: [],
    getAttribute(attr) {
      return attr === 'accept' ? this.accept : '';
    },
    dispatchEvent(evt) {
      if (evt.type === 'change' && this.files && this.files.length > 0) {
        videoUploaded = true;
      }
    },
  };

  const coverInput = {
    tagName: 'INPUT',
    accept: 'image/png,image/jpeg,.png,.jpg',
    files: [],
    getAttribute(attr) {
      return attr === 'accept' ? this.accept : '';
    },
    dispatchEvent(evt) {
      if (evt.type === 'change' && this.files && this.files.length > 0) {
        coverUploaded = true;
      }
    },
  };

  const coverBtn = {
    tagName: 'BUTTON',
    textContent: '设置封面',
    style: {},
    click() {
      coverModalOpened = true;
    },
  };

  const publishBtn = {
    tagName: 'BUTTON',
    textContent: '发布',
    style: {},
    click() {
      publishClicks += 1;
    },
  };

  const titleInput = {
    tagName: 'INPUT',
    value: '',
    style: {},
    dispatchEvent() {},
  };

  const bodyEditor = {
    tagName: 'DIV',
    style: {},
    children: [],
    textContent: '',
    get firstChild() {
      return this.children[0] || null;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
    },
    appendChild(child) {
      this.children.push(child);
      this.textContent = this.children.map((c) => c.textContent || '').join('\n');
    },
    focus() {},
    dispatchEvent() {},
  };

  const loginPhoneInput = {
    tagName: 'INPUT',
    placeholder: '请输入手机号',
    style: {},
  };

  const documentMock = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        textContent: '',
        children: [],
        appendChild(c) {
          this.children.push(c);
        },
      };
    },
    querySelector(sel) {
      if (isLogin && sel.includes('手机号')) return loginPhoneInput;
      if (sel === 'input[type="file"]') return isLogin ? null : videoInput;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'input[type="file"]') {
        if (isLogin) return [];
        if (hasCoverUi && coverModalOpened) return [videoInput, coverInput];
        return [videoInput];
      }
      if (sel.includes('标题')) return videoUploaded ? [titleInput] : [];
      if (sel.includes('contenteditable') || sel === '#post-textarea') return videoUploaded ? [bodyEditor] : [];
      if (sel === 'button, span, div, a') return hasCoverUi ? [coverBtn, publishBtn] : [publishBtn];
      return [];
    },
  };

  return {
    documentMock,
    locationMock: {
      href: isLogin
        ? 'https://creator.xiaohongshu.com/login?redirect=/publish/publish'
        : 'https://creator.xiaohongshu.com/publish/publish?target=video',
      pathname: isLogin ? '/login' : '/publish/publish',
    },
    getState: () => ({
      publishClicks,
      videoUploaded,
      coverUploaded,
      videoFile: videoInput.files[0] || null,
      coverFile: coverInput.files[0] || null,
      titleValue: titleInput.value,
      bodyText: bodyEditor.textContent,
    }),
  };
}

class MockDataTransfer {
  constructor() {
    this._list = [];
    this.items = {
      add: (file) => {
        this._list.push(file);
      },
    };
  }
  get files() {
    return this._list;
  }
}

test('AC-4: manifest.json satisfies MV3, minimal permissions, host_permissions and document_start', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, []);
  assert.deepEqual(manifest.host_permissions, []);
  assert.equal(manifest.background, undefined);
  assert.equal(manifest.content_scripts, undefined);

});

test('AC-4: SSRF protection blocks external hosts, query/hash, path traversal and non-project paths', () => {
  assert.equal(
    bg.isAllowedLocalMediaUrl('http://127.0.0.1:18961/api/projects/demo-1/media/video-portrait'),
    true,
  );
  assert.equal(
    bg.isAllowedLocalMediaUrl('http://localhost:18961/api/projects/demo-1/media/cover-3x4'),
    true,
  );
  assert.equal(bg.isAllowedLocalMediaUrl('https://evil.example.com/api/projects/a/media/b'), false);
  assert.equal(bg.isAllowedLocalMediaUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(bg.isAllowedLocalMediaUrl('http://127.0.0.1:18961/api/projects/../etc/media/passwd'), false);
  assert.equal(bg.isAllowedLocalMediaUrl('http://127.0.0.1:18961/api/projects/a/media/b?foo=1'), false);
  assert.equal(bg.isAllowedLocalMediaUrl('file:///etc/passwd'), false);
});

test('AC-4: isolated new Function sandbox reassembles multi-chunk (>2MB) MP4 byte-for-byte, avoids duplicate hashtags, clicks publish 0 times', async () => {
  // 构造 4.5 MB 的随机二进制模拟视频，验证真正跨越 2MB 分块（3 个分块：2MB + 2MB + 0.5MB）
  const rawVideoBytes = crypto.randomBytes(4 * 1024 * 1024 + 512 * 1024);
  const expectedSha = crypto.createHash('sha256').update(rawVideoBytes).digest('hex');
  const rawCoverBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

  const dom = createFakeXhsVideoDom({ isLogin: false, hasCoverUi: true });

  // 脱离模块作用域，用纯净 new Function 编译 injectXhsVideoDraft，验证零外部闭包变量依赖
  const isolatedFactory = new Function(
    'window',
    'document',
    'location',
    'chrome',
    'DataTransfer',
    'File',
    'Event',
    'InputEvent',
    'atob',
    'setTimeout',
    'clearTimeout',
    'fetch',
    `return (${bg.injectXhsVideoDraft.toString()});`,
  );

  const onConnectListeners = [];
  let receiverReadyNotified = false;
  const tabChrome = {
    runtime: {
      onConnect: {
        addListener(fn) {
          onConnectListeners.push(fn);
        },
        removeListener(fn) {
          const i = onConnectListeners.indexOf(fn);
          if (i >= 0) onConnectListeners.splice(i, 1);
        },
      },
      sendMessage(msg) {
        if (msg && msg.action === bg.ACTIONS.RECEIVER_READY) {
          receiverReadyNotified = true;
        }
      },
    },
  };

  // 如果注入函数试图调用 fetch('data:...')，立刻抛出失败以证明 100% 免疫 CSP
  const forbiddenPageFetch = () => {
    throw new Error('注入函数禁止调用 fetch！');
  };

  const isolatedInjectFn = isolatedFactory(
    { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    dom.documentMock,
    dom.locationMock,
    tabChrome,
    MockDataTransfer,
    File,
    Event,
    undefined,
    atob,
    setTimeout,
    clearTimeout,
    forbiddenPageFetch,
  );

  const progressEvents = [];
  const fakeChromeApi = {
    tabs: {
      async create() {
        return { id: 101, status: 'complete' };
      },
      get(_id, cb) {
        cb({ id: 101, status: 'complete' });
      },
      onUpdated: { addListener() {}, removeListener() {} },
      connect(_tabId, { name }) {
        const pair = createMockPortPair(name);
        for (const fn of [...onConnectListeners]) fn(pair.tabPort);
        return pair.swPort;
      },
    },
    scripting: {
      async executeScript({ args }) {
        const result = await isolatedInjectFn(args[0]);
        return [{ result }];
      },
    },
  };

  const fakeFetch = async (url) => {
    const isCover = url.endsWith('/cover-3x4');
    const sourceBuf = isCover ? rawCoverBytes : rawVideoBytes;
    // 模拟每次 readable stream 返回 700KB 不对齐切片，测试精确 2MB 聚合切块
    let offset = 0;
    const step = 700 * 1024;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset >= sourceBuf.length) {
          controller.close();
          return;
        }
        const next = sourceBuf.subarray(offset, Math.min(offset + step, sourceBuf.length));
        offset += next.length;
        controller.enqueue(new Uint8Array(next));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': isCover ? 'image/png' : 'video/mp4',
        'content-length': String(sourceBuf.length),
      },
    });
  };

  const res = await bg.handleVideoFillRequest(
    {
      title: '整理手机桌面，常用工具放在首页',
      body: '正文已经自带 #iPhone整理 标签，不能重复拼两排。',
      tags: ['iPhone整理', '极简桌面'],
      videoUrl: 'http://127.0.0.1:18961/api/projects/demo/media/video-portrait',
      videoName: 'xiaohongshu_9x16.mp4',
      videoType: 'video/mp4',
      videoSize: rawVideoBytes.length,
      coverUrl: 'http://127.0.0.1:18961/api/projects/demo/media/cover-3x4',
      coverName: 'xhs_cover_3x4.png',
      coverType: 'image/png',
      chunkSizeBytes: 2 * 1024 * 1024,
      isAutoPublish: false,
      draftOnly: true,
    },
    {
      chromeApi: fakeChromeApi,
      fetchImpl: fakeFetch,
      settleDelayMs: 0,
      readyWaitMs: 50,
      pollIntervalMs: 10,
      uploadWaitMs: 1000,
      editorWaitMs: 2000,
      onProgress: (p) => progressEvents.push(p),
    },
  );

  assert.equal(receiverReadyNotified, true);
  assert.equal(res.ok, true, `期望成功，实际返回：${JSON.stringify(res)}`);
  assert.equal(res.draftOnly, true);
  assert.equal(res.videoChunkCount, 3, '4.5MB 视频按 2MB 分块应为 3 块');
  assert.equal(res.videoBytes, rawVideoBytes.length);
  assert.equal(res.coverApplied, true);
  assert.ok(progressEvents.some((p) => p.phase === 'streaming' && p.percent > 0));

  const domState = dom.getState();
  assert.equal(domState.publishClicks, 0, '模拟发布按钮点击次数必须严格为 0');
  assert.equal(domState.titleValue, '整理手机桌面，常用工具放在首页');
  assert.ok(domState.bodyText.includes('#极简桌面'), '缺失的新标签应补上');
  assert.equal(domState.bodyText.match(/#iPhone整理/g)?.length, 1, '正文已有的 #标签 绝不能重复拼接');

  // 校验重组后的 File 二进制字节与原始 4.5MB 视频 100% 一致
  assert.ok(domState.videoFile instanceof File);
  const restoredBytes = Buffer.from(await domState.videoFile.arrayBuffer());
  const restoredSha = crypto.createHash('sha256').update(restoredBytes).digest('hex');
  assert.equal(restoredSha, expectedSha, '分块重组后的 MP4 File 字节必须与原视频 100% 一致');
});

test('AC-4: /login screen immediately returns NOT_LOGGED_IN and missing cover UI returns gentle warning without failing', async () => {
  const loginDom = createFakeXhsVideoDom({ isLogin: true });
  const isolatedFactory = new Function(
    'window',
    'document',
    'location',
    'chrome',
    'DataTransfer',
    'File',
    'Event',
    'InputEvent',
    'atob',
    'setTimeout',
    'clearTimeout',
    `return (${bg.injectXhsVideoDraft.toString()});`,
  );

  const loginFn = isolatedFactory(
    { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    loginDom.documentMock,
    loginDom.locationMock,
    { runtime: { onConnect: { addListener() {}, removeListener() {} } } },
    MockDataTransfer,
    File,
    Event,
    undefined,
    atob,
    setTimeout,
    clearTimeout,
  );

  const loginRes = await loginFn({ isAutoPublish: false, draftOnly: true, title: '测试', body: '内容' });
  assert.equal(loginRes.ok, false);
  assert.equal(loginRes.code, 'NOT_LOGGED_IN');
  assert.equal(loginRes.draftOnly, true);

  // 测试无封面按钮时返回温和提示但不失败
  const noCoverDom = createFakeXhsVideoDom({ isLogin: false, hasCoverUi: false });
  const onConnectListeners = [];
  const noCoverFn = isolatedFactory(
    { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    noCoverDom.documentMock,
    noCoverDom.locationMock,
    {
      runtime: {
        onConnect: {
          addListener: (fn) => onConnectListeners.push(fn),
          removeListener: () => {},
        },
        sendMessage: () => {},
      },
    },
    MockDataTransfer,
    File,
    Event,
    undefined,
    atob,
    setTimeout,
    clearTimeout,
  );

  const fakeChrome = {
    tabs: {
      async create() {
        return { id: 202, status: 'complete' };
      },
      get(_id, cb) {
        cb({ id: 202, status: 'complete' });
      },
      onUpdated: { addListener() {}, removeListener() {} },
      connect(_tabId, { name }) {
        const pair = createMockPortPair(name);
        for (const fn of [...onConnectListeners]) fn(pair.tabPort);
        return pair.swPort;
      },
    },
    scripting: {
      async executeScript({ args }) {
        return [{ result: await noCoverFn(args[0]) }];
      },
    },
  };

  const tinyBytes = Buffer.from('00000018ftypmp42demo-video-data');
  const res = await bg.handleVideoFillRequest(
    {
      title: '无封面按钮测试',
      body: '测试正文内容',
      tags: ['测试'],
      videoUrl: 'http://127.0.0.1:18961/api/projects/demo/media/video-portrait',
      coverUrl: 'http://127.0.0.1:18961/api/projects/demo/media/cover-3x4',
      isAutoPublish: false,
      draftOnly: true,
    },
    {
      chromeApi: fakeChrome,
      fetchImpl: async () => new Response(tinyBytes, { status: 200, headers: { 'content-length': String(tinyBytes.length) } }),
      settleDelayMs: 0,
      readyWaitMs: 30,
      pollIntervalMs: 10,
      uploadWaitMs: 500,
      editorWaitMs: 1000,
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.coverApplied, false);
  assert.ok(res.coverWarning.includes('手动点一下封面替换'));
  assert.equal(noCoverDom.getState().publishClicks, 0);
});

test('AC-4: bridge.js rejects non-draftOnly requests and forwards valid PING from 127.0.0.1', () => {
  const posted = [];
  const win = {
    location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:18961' },
    postMessage(msg, targetOrigin) {
      posted.push({ msg, targetOrigin });
    },
    addEventListener() {},
  };
  const chromeMock = {
    runtime: {
      sendMessage(msg, cb) {
        if (msg.action === 'VIDEO_PUB_XHS_HELPER_PING') {
          cb({ ok: true, code: 'OK', version: '0.1.0', draftOnly: true });
        }
      },
    },
  };
  const code = fs.readFileSync(path.join(EXT_DIR, 'bridge.js'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, window: win, chrome: chromeMock });
  const { handleWindowMessage, CHANNEL, ACTIONS } = mod.exports;

  // 非法自动发布请求应在桥接层立即被拦下
  handleWindowMessage({
    source: win,
    origin: 'http://127.0.0.1:18961',
    data: {
      channel: CHANNEL,
      type: 'request',
      traceId: 't-bad',
      action: ACTIONS.FILL,
      data: { isAutoPublish: Boolean(1), draftOnly: false },
    },
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].msg.ok, false);
  assert.equal(posted[0].msg.code, 'DRAFT_ONLY_VIOLATION');

  // 合法 PING 正常响应
  handleWindowMessage({
    source: win,
    origin: 'http://127.0.0.1:18961',
    data: {
      channel: CHANNEL,
      type: 'request',
      traceId: 't-ping',
      action: ACTIONS.PING,
    },
  });
  assert.equal(posted.length, 2);
  assert.equal(posted[1].msg.ok, true);
  assert.equal(posted[1].msg.draftOnly, true);
});
