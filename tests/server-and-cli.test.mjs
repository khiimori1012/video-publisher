import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { runCli } from '../bin/video-pub.mjs';
import { installSkillSymlinks } from '../scripts/install-skill.mjs';
import { REPO_ROOT_DIR, createOfflineDemoProject } from '../src/project-store.mjs';
import { startServer } from '../src/server.mjs';

test('AC-1 & AC-2: HTTP Range 206 media streaming, CORS/PNA headers, path traversal block, same-origin 403 & privacy 400 gate', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-server-test-'));
  const running = await startServer({ rootDir: tmpRoot, port: 0, studioOutputsDir: path.join(tmpRoot, 'empty-studio') });

  try {
    // 1. 空状态 API
    const emptyList = await fetch(`${running.url}/api/projects`).then((r) => r.json());
    assert.equal(emptyList.ok, true);
    assert.equal(emptyList.projects.length, 0);

    // 2. 创建离线演示项目
    const demo = await createOfflineDemoProject({ rootDir: tmpRoot, slug: 'demo-srv' });
    const slug = demo.project.slug;

    // 3. OPTIONS 预检返回 204 与 CORS + Private-Network 头
    const mediaUrl = `${running.url}/api/projects/${slug}/media/video-portrait`;
    const optRes = await fetch(mediaUrl, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(optRes.headers.get('access-control-allow-private-network'), 'true');

    // 4. Range: bytes=0-1023 返回 206 Partial Content 与精确 1024 字节
    const rangeRes = await fetch(mediaUrl, { headers: { Range: 'bytes=0-1023' } });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(rangeRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(rangeRes.headers.get('access-control-allow-private-network'), 'true');
    assert.ok(rangeRes.headers.get('content-range')?.startsWith('bytes 0-1023/'));
    const sliceBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(sliceBuf.length, 1024);

    // 5. 非法 assetId / 路径穿越返回 400 或 404
    const badRes1 = await fetch(`${running.url}/api/projects/${slug}/media/..%2Fproject.json`);
    assert.equal(badRes1.status, 400);
    const badRes2 = await fetch(`${running.url}/api/projects/${slug}/media/not-registered-id`);
    assert.equal(badRes2.status, 404);

    // 6. 非本机 Origin 调用 prepare-multipost / prepare-xhs-helper 必返 403
    const evilMp = await fetch(`${running.url}/api/projects/${slug}/prepare-multipost`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ platform: 'douyin', confirmedPrivacyCheck: true }),
    });
    assert.equal(evilMp.status, 403);

    const evilXhs = await fetch(`${running.url}/api/projects/${slug}/prepare-xhs-helper`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ confirmedPrivacyCheck: true }),
    });
    assert.equal(evilXhs.status, 403);

    // 7. 未勾选隐私核对返回 400
    const noGate = await fetch(`${running.url}/api/projects/${slug}/prepare-multipost`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ platform: 'douyin', confirmedPrivacyCheck: false }),
    });
    assert.equal(noGate.status, 400);
    assert.equal((await noGate.json()).code, 'PRIVACY_CONFIRM_REQUIRED');

    // 8. 传入非 false 的 isAutoPublish 必返 400 拒绝
    const autoFlag = Boolean(1);
    const badAuto = await fetch(`${running.url}/api/projects/${slug}/prepare-multipost`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ platform: 'douyin', confirmedPrivacyCheck: true, isAutoPublish: autoFlag }),
    });
    assert.equal(badAuto.status, 400);
    assert.equal((await badAuto.json()).code, 'DRAFT_ONLY_VIOLATION');

    // 9. 正常请求返回 200 且强锁 isAutoPublish === false / draftOnly === true
    const okMp = await fetch(`${running.url}/api/projects/${slug}/prepare-multipost`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ platform: 'youtube', confirmedPrivacyCheck: true }),
    });
    assert.equal(okMp.status, 200);
    const mpJson = await okMp.json();
    assert.equal(mpJson.syncData.isAutoPublish, false);
    assert.deepEqual(mpJson.syncData.data.tags, []);

    const okXhs = await fetch(`${running.url}/api/projects/${slug}/prepare-xhs-helper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ confirmedPrivacyCheck: true }),
    });
    assert.equal(okXhs.status,410);
    assert.equal((await okXhs.json()).helperPayload,undefined);

    // 10. 写入疑似真实内网 IP 后，后端 prepare-* 接口返回 400 PRIVACY_RESIDUAL_BLOCKED 硬拦截
    await fetch(`${running.url}/api/projects/${slug}/platforms`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({
        platforms: {
          douyin: { description: '内网地址 192.168.10.22 未脱敏' },
        },
      }),
    });

    const blockedMp = await fetch(`${running.url}/api/projects/${slug}/prepare-multipost`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ platform: 'douyin', confirmedPrivacyCheck: true }),
    });
    assert.equal(blockedMp.status, 400);
    assert.equal((await blockedMp.json()).code, 'PRIVACY_RESIDUAL_BLOCKED');

    const blockedXhs = await fetch(`${running.url}/api/projects/${slug}/prepare-xhs-helper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ confirmedPrivacyCheck: true }),
    });
    assert.equal(blockedXhs.status, 410);
    assert.equal((await blockedXhs.json()).code, 'XHS_LOCKED');

    // 11. 截帧接口实测可用
    const capRes = await fetch(`${running.url}/api/projects/${slug}/capture-cover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({
        videoAssetId: 'video-landscape',
        timestampSec: 1.0,
        targetAspect: '16:9',
        platformId: 'bilibili',
      }),
    });
    assert.equal(capRes.status, 200);
    const capJson = await capRes.json();
    assert.equal(capJson.asset.aspect, '16:9');
    assert.ok(capJson.asset.sizeBytes > 100);

    // 12. 封面 compat=jpeg2mb 与二进制流式上传接口实测
    const compatRes = await fetch(
      `${running.url}/api/projects/${slug}/media/${capJson.asset.id}?compat=jpeg2mb`,
    );
    assert.equal(compatRes.status, 200);
    assert.ok((await compatRes.arrayBuffer()).byteLength > 100);

    const initLocal = await fetch(`${running.url}/api/projects/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: running.url },
      body: JSON.stringify({ name: '流式上传测试', allowEmpty: true }),
    }).then((r) => r.json());
    assert.equal(initLocal.ok, true);

    const sampleMp4Bytes = fs.readFileSync(demo.project.assets['video-portrait'].filePath);
    const uploadRes = await fetch(
      `${running.url}/api/projects/${initLocal.project.slug}/upload-asset?filename=dragged.mp4`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Origin: running.url },
        body: sampleMp4Bytes,
      },
    );
    assert.equal(uploadRes.status, 200);
    const upJson = await uploadRes.json();
    assert.equal(upJson.ok, true);
    assert.equal(upJson.asset.kind, 'video');
    assert.equal(upJson.asset.aspect, '9:16');

    // 13. 首页 HTML 与前端脚本可正常访问
    const htmlRes = await fetch(`${running.url}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('多平台视频分发台'));
    const jsRes = await fetch(`${running.url}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((await jsRes.text()).includes('/mobile-push'));
  } finally {
    await running.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('CLI demo / list / check / doctor and install-skill symlink check work 100% offline', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-cli-test-'));
  const fakeSkillsDir = path.join(tmpRoot, 'skills-target');
  try {
    const codeDemo = await runCli(['demo', '--slug', 'cli-demo'], {
      rootDir: tmpRoot,
      studioOutputsDir: path.join(tmpRoot, 'no-studio'),
    });
    assert.equal(codeDemo, 0);

    const codeCheck = await runCli(['check', 'cli-demo'], {
      rootDir: tmpRoot,
      studioOutputsDir: path.join(tmpRoot, 'no-studio'),
    });
    assert.equal(codeCheck, 0);

    const codeList = await runCli(['list'], {
      rootDir: tmpRoot,
      studioOutputsDir: path.join(tmpRoot, 'no-studio'),
    });
    assert.equal(codeList, 0);

    const codeDoctor = await runCli(['doctor'], {
      rootDir: tmpRoot,
      studioOutputsDir: path.join(tmpRoot, 'no-studio'),
    });
    assert.equal(codeDoctor, 0);

    const installed = installSkillSymlinks({ targetDirs: [fakeSkillsDir] });
    assert.equal(installed.results[0].action, 'linked');

    const checked = installSkillSymlinks({ targetDirs: [fakeSkillsDir], checkOnly: true });
    assert.equal(checked.results[0].linked, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Regression #2: workbench getRowDisplayInfo turns red on hard error even after previous push ok, and clearStaleRowState preserves running state', () => {
  const appSource = fs.readFileSync(path.join(REPO_ROOT_DIR, 'src', 'web', 'app.js'), 'utf8');
  // 去掉末尾自启动 boot()，在纯净 vm 沙箱里直接单测前端状态机逻辑
  const testableSource = appSource.replace(/\nboot\(\);\s*$/, '\nglobalThis.__EXPORTS__ = { state, getRowDisplayInfo, clearStaleRowState };\n');
  const sandbox = {
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    window: { location: { origin: 'http://127.0.0.1:18961' }, addEventListener() {}, removeEventListener() {}, postMessage() {} },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(testableSource, sandbox, { filename: 'src/web/app.js' });

  const { state, getRowDisplayInfo, clearStaleRowState } = sandbox.__EXPORTS__;
  state.validation = {
    privacyClean: true,
    platforms: {
      xiaohongshu: {
        valid: false,
        hardErrors: [{ code: 'TITLE_TOO_LONG', message: '小红书标题 27 / 20 字超限，请先精简到 20 字以内' }],
        softWarnings: [],
      },
    },
  };

  // 场景 1：推送曾变绿 ok，但随后编辑触发超限硬错 -> 左侧行与标签圆点必须立刻转红「需修正」
  state.rowState.xiaohongshu = { type: 'ok', text: '已进待发页 ✓' };
  const afterOver = getRowDisplayInfo('xiaohongshu');
  assert.equal(afterOver.cls, 'status-err');
  assert.equal(afterOver.dot, 'err');
  assert.equal(afterOver.blocked, true);
  assert.ok(afterOver.text.startsWith('需修正：'));

  // 场景 2：clearStaleRowState 清除陈旧 ok 状态，不误清 run 运行态
  clearStaleRowState('xiaohongshu');
  assert.equal(state.rowState.xiaohongshu, undefined);

  state.rowState.xiaohongshu = { type: 'run', text: '伴侣分块传输中 50%…' };
  clearStaleRowState('xiaohongshu');
  assert.equal(state.rowState.xiaohongshu?.type, 'run');
  const duringRun = getRowDisplayInfo('xiaohongshu');
  assert.equal(duringRun.cls, 'status-run');
  assert.equal(duringRun.blocked, true, '运行态单推按钮必须禁用防连点');
});
