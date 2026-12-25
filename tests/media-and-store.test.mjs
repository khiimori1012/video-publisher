import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyAspectRatio,
  compressCoverForUpload,
  createDemoVideo,
  extractCoverFrame,
  probeImage,
  probeVideo,
} from '../src/media-probe.mjs';
import {
  captureProjectCover,
  createLocalProject,
  importAiVideoStudioBundle,
  registerUploadedAsset,
  resolveProjectAsset,
  scanAiVideoStudioBundles,
} from '../src/project-store.mjs';
import { buildMultiPostVideoPayload } from '../src/publishers/multipost-video.mjs';
import { buildXhsVideoHelperPayload } from '../src/publishers/xhs-video-helper.mjs';

function hashDirectorySnapshot(dir) {
  const entries = fs.readdirSync(dir).sort();
  const snapshot = {};
  for (const name of entries) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    snapshot[name] = { mtimeMs: stat.mtimeMs, size: stat.size, sha256 };
  }
  return snapshot;
}

test('classifyAspectRatio accurately distinguishes 9:16, 16:9, 1:1 and other', () => {
  assert.equal(classifyAspectRatio(1080, 1920), '9:16');
  assert.equal(classifyAspectRatio(1920, 1080), '16:9');
  assert.equal(classifyAspectRatio(1080, 1080), '1:1');
  assert.equal(classifyAspectRatio(1000, 800), 'other');
  assert.equal(classifyAspectRatio(0, 1080), 'unknown');
});

test('ffprobe probeVideo + ffmpeg extractCoverFrame (16:9 & 3:4) without touching source video', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-media-test-'));
  try {
    const vidPath = path.join(tmpDir, 'sample-16x9.mp4');
    const probed = await createDemoVideo(vidPath, { aspect: '16:9', durationSec: 2, width: 640, height: 360 });
    assert.equal(probed.width, 640);
    assert.equal(probed.height, 360);
    assert.equal(probed.aspect, '16:9');
    assert.ok(probed.durationSec >= 1.5);
    assert.ok(probed.sizeBytes > 1000);

    const beforeSha = crypto.createHash('sha256').update(fs.readFileSync(vidPath)).digest('hex');

    const cover16x9 = path.join(tmpDir, 'cover-16x9.png');
    const cap16 = await extractCoverFrame(vidPath, cover16x9, { timestampSec: 1.0, targetAspect: '16:9' });
    assert.equal(cap16.width, 1280);
    assert.equal(cap16.height, 720);
    assert.ok(cap16.sizeBytes > 100);

    const cover3x4 = path.join(tmpDir, 'cover-3x4.png');
    const cap34 = await extractCoverFrame(vidPath, cover3x4, { timestampSec: 0.5, targetAspect: '3:4' });
    assert.equal(cap34.width, 1080);
    assert.equal(cap34.height, 1440);
    assert.ok(cap34.sizeBytes > 100);

    const afterSha = crypto.createHash('sha256').update(fs.readFileSync(vidPath)).digest('hex');
    assert.equal(afterSha, beforeSha, '原视频 SHA-256 必须一字节未变');

    const imgInfo = await probeImage(cover16x9);
    assert.equal(imgInfo.width, 1280);
    assert.equal(imgInfo.height, 720);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('compressCoverForUpload converts oversized image in temp dir via sips and cleans up without touching original', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-sips-test-'));
  try {
    const vidPath = path.join(tmpDir, 'v.mp4');
    await createDemoVideo(vidPath, { aspect: '16:9', durationSec: 1, width: 640, height: 360 });
    const pngPath = path.join(tmpDir, 'cover.png');
    await extractCoverFrame(vidPath, pngPath, { timestampSec: 0, targetAspect: '16:9' });
    const origSha = crypto.createHash('sha256').update(fs.readFileSync(pngPath)).digest('hex');

    // 使用较小的 maxBytes 强制触发 sips 临时 JPEG 转换，避免构造超大测试文件
    const res = await compressCoverForUpload(pngPath, { maxBytes: 100 });
    assert.equal(res.converted, true);
    assert.equal(res.mimeType, 'image/jpeg');
    assert.notEqual(res.path, pngPath);
    assert.equal(fs.existsSync(res.path), true);

    res.cleanup();
    assert.equal(fs.existsSync(res.path), false, '临时压缩封面必须已清理');

    const afterSha = crypto.createHash('sha256').update(fs.readFileSync(pngPath)).digest('hex');
    assert.equal(afterSha, origSha, '原封面图 SHA-256 必须零变动');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AC-1: read-only zero-copy import of ai-video-studio bundle keeps source directory SHA-256 & mtime 100% unchanged', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-import-test-'));
  try {
    const outputsDir = path.join(tmpRoot, 'studio-outputs');
    const bundleDir = path.join(outputsDir, 'demo-home-screen-copy');
    const projectRoot = path.join(tmpRoot, 'video-pub-root');
    fs.mkdirSync(bundleDir, { recursive: true });

    const pVid = path.join(bundleDir, 'xiaohongshu_9x16.mp4');
    const lVid = path.join(bundleDir, 'x_16x9.mp4');
    const c34 = path.join(bundleDir, 'xhs_cover_3x4.png');
    const srt = path.join(bundleDir, 'subtitles.srt');
    await createDemoVideo(pVid, { aspect: '9:16', durationSec: 2, width: 360, height: 640 });
    await createDemoVideo(lVid, { aspect: '16:9', durationSec: 2, width: 640, height: 360 });
    await extractCoverFrame(pVid, c34, { timestampSec: 0.5, targetAspect: '3:4' });
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\n演示字幕\n', 'utf8');

    fs.writeFileSync(
      path.join(bundleDir, 'publish_bundle.json'),
      JSON.stringify(
        {
          job_id: 'demo-home-screen',
          topic: '整理手机桌面，常用工具放在首页',
          duration_sec: 2.0,
          xiaohongshu: {
            video_path: pVid,
            cover_path: c34,
            primary_title_approved_by_owner: '整理手机桌面，常用工具放在首页',
            body: '演示如何把常用的日历、相机和地图放在首页，其他工具放进分类文件夹。',
            tags: ['#iPhone桌面整理', '#极简桌面', '#苹果生态'],
          },
          x: {
            video_path: lVid,
            post: '把日历和相机留在首页，其他工具按用途归类。',
            thread: ['底栏放最常用的 4 个软件，下面两行放 8 个高频软件。'],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const beforeSnapshot = hashDirectorySnapshot(bundleDir);

    const scanned = scanAiVideoStudioBundles(outputsDir);
    assert.equal(scanned.available, true);
    assert.equal(scanned.bundles.length, 1);
    assert.equal(scanned.bundles[0].hasPortraitVideo, true);
    assert.equal(scanned.bundles[0].hasLandscapeVideo, true);

    const imported = await importAiVideoStudioBundle(bundleDir, { rootDir: projectRoot });
    const afterSnapshot = hashDirectorySnapshot(bundleDir);
    assert.deepEqual(afterSnapshot, beforeSnapshot, '源成片包目录全部文件 mtime 与 SHA-256 必须逐字节零变动');

    // 验证竖屏映射给抖音/小红书/视频号，横屏映射给B站/YouTube/X
    assert.equal(imported.platforms.douyin.videoAssetId, 'video-portrait');
    assert.equal(imported.platforms.xiaohongshu.videoAssetId, 'video-portrait');
    assert.equal(imported.platforms.weixinchannel.videoAssetId, 'video-portrait');
    assert.equal(imported.platforms.bilibili.videoAssetId, 'video-landscape');
    assert.equal(imported.platforms.youtube.videoAssetId, 'video-landscape');
    assert.equal(imported.platforms.x.videoAssetId, 'video-landscape');
    assert.equal(imported.platforms.youtube.appendTagsToTitle, false);
    assert.ok(imported.project.assets['cover-16x9-auto'], '应自动在项目目录生成 16:9 横封面');

    // 受控白名单防路径穿越
    assert.equal(resolveProjectAsset(imported.project, 'non-existent'), null);
    assert.throws(() => resolveProjectAsset(imported.project, '../project.json'), /非法/);

    // 播放器按秒截帧持久化到 projects/<slug>/covers/ 且不动原视频
    const capRes = await captureProjectCover(
      imported.project.slug,
      { videoAssetId: 'video-landscape', timestampSec: 1.0, targetAspect: '16:9', platformId: 'bilibili' },
      { rootDir: projectRoot },
    );
    assert.ok(capRes.asset.id.startsWith('cover-16x9-'));
    assert.equal(capRes.platforms.bilibili.coverAssetId, capRes.asset.id);
    assert.deepEqual(hashDirectorySnapshot(bundleDir), beforeSnapshot, '截帧后源目录仍必须零变动');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('createLocalProject supports single portrait video fallback without blocking landscape platforms', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-local-test-'));
  try {
    const pVid = path.join(tmpRoot, 'only-portrait.mp4');
    await createDemoVideo(pVid, { aspect: '9:16', durationSec: 2, width: 360, height: 640 });
    const created = await createLocalProject(
      { name: '单竖屏回退演练', videoPath: pVid },
      { rootDir: tmpRoot },
    );
    assert.equal(created.validation.platforms.bilibili.valid, true);
    assert.equal(created.validation.platforms.bilibili.resolvedVideo.aspectFallback, true);
    assert.ok(
      created.validation.platforms.bilibili.softWarnings.some((w) => w.code === 'ASPECT_FALLBACK'),
      'B站应给出画幅回退温和提醒而不阻断',
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Regression #1: newly captured or replaced cover overrides stale initial covers in Xiaohongshu, Bilibili & Douyin push payloads', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-cover-regression-'));
  try {
    const outputsDir = path.join(tmpRoot, 'studio');
    const bundleDir = path.join(outputsDir, 'demo-cover-bundle');
    const projectRoot = path.join(tmpRoot, 'root');
    fs.mkdirSync(bundleDir, { recursive: true });

    const pVid = path.join(bundleDir, 'xiaohongshu_9x16.mp4');
    const lVid = path.join(bundleDir, 'x_16x9.mp4');
    const oldCover3x4 = path.join(bundleDir, 'xhs_cover_3x4.png');
    await createDemoVideo(pVid, { aspect: '9:16', durationSec: 2, width: 360, height: 640 });
    await createDemoVideo(lVid, { aspect: '16:9', durationSec: 2, width: 640, height: 360 });
    await extractCoverFrame(pVid, oldCover3x4, { timestampSec: 0, targetAspect: '3:4' });
    fs.writeFileSync(
      path.join(bundleDir, 'publish_bundle.json'),
      JSON.stringify({
        job_id: 'cover-reg-job',
        topic: '封面覆盖回归测试',
        xiaohongshu: {
          video_path: pVid,
          cover_path: oldCover3x4,
          primary_title_approved_by_owner: '封面覆盖回归测试',
          body: '用于测试截帧与替换封面后推送负载不再误发旧封面。',
          tags: ['#封面测试'],
        },
        x: { video_path: lVid, post: '封面覆盖回归测试主推文。', thread: [] },
      }),
      'utf8',
    );

    const imported = await importAiVideoStudioBundle(bundleDir, { rootDir: projectRoot });
    const slug = imported.project.slug;
    assert.ok(imported.project.assets['cover-3x4'], '应存在旧 3:4 封面');
    assert.ok(imported.project.assets['cover-16x9-auto'], '应存在旧 16:9 自动封面');

    // 1. 小红书截取新 3:4 封面 -> coverUrl 必须指向新 assetId，而非旧 cover-3x4
    const xhsCap = await captureProjectCover(
      slug,
      { videoAssetId: 'video-portrait', timestampSec: 1.0, targetAspect: '3:4', platformId: 'xiaohongshu' },
      { rootDir: projectRoot },
    );
    const xhsPayload = buildXhsVideoHelperPayload(xhsCap.project, xhsCap.platforms);
    assert.ok(
      xhsPayload.coverUrl.endsWith(`/media/${xhsCap.asset.id}`),
      `小红书 coverUrl 应为新截帧 ${xhsCap.asset.id}，实际为 ${xhsPayload.coverUrl}`,
    );

    // 2. 抖音截取新 3:4 封面 -> cover 与 verticalCover 均必须指向新 assetId
    const dyCap = await captureProjectCover(
      slug,
      { videoAssetId: 'video-portrait', timestampSec: 1.2, targetAspect: '3:4', platformId: 'douyin' },
      { rootDir: projectRoot },
    );
    const dyPayload = buildMultiPostVideoPayload('douyin', dyCap.project, dyCap.platforms);
    assert.ok(dyPayload.data.cover.url.endsWith(`/media/${dyCap.asset.id}`));
    assert.ok(dyPayload.data.verticalCover.url.endsWith(`/media/${dyCap.asset.id}`));

    // 3. B站截取新 16:9 封面 -> cover 与 horizontalCover 均必须指向新 assetId（绝不能是旧 cover-16x9-auto）
    const biliCap = await captureProjectCover(
      slug,
      { videoAssetId: 'video-landscape', timestampSec: 1.4, targetAspect: '16:9', platformId: 'bilibili' },
      { rootDir: projectRoot },
    );
    const biliPayload = buildMultiPostVideoPayload('bilibili', biliCap.project, biliCap.platforms);
    assert.ok(biliPayload.data.cover.url.endsWith(`/media/${biliCap.asset.id}`));
    assert.ok(biliPayload.data.horizontalCover.url.endsWith(`/media/${biliCap.asset.id}`));
    assert.ok(!biliPayload.data.horizontalCover.url.includes('cover-16x9-auto'));

    // 4. B站替换本地封面文件后，horizontalCover 也必须切换到新替换文件
    const replacedFile = path.join(projectRoot, 'projects', slug, 'covers', 'manual-replaced.png');
    fs.copyFileSync(biliCap.asset.filePath, replacedFile);
    const biliRep = await registerUploadedAsset(slug, replacedFile, {
      rootDir: projectRoot,
      role: 'cover_16x9',
      platformId: 'bilibili',
    });
    const biliRepPayload = buildMultiPostVideoPayload('bilibili', biliRep.project, biliRep.platforms);
    assert.ok(biliRepPayload.data.horizontalCover.url.endsWith(`/media/${biliRep.asset.id}`));
    assert.ok(biliRepPayload.data.cover.url.endsWith(`/media/${biliRep.asset.id}`));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
