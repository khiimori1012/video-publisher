import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { auditProjectDeAi, scanTextDeAi } from '../src/de-ai-rules.mjs';
import { countXWeightedChars, validateProject } from '../src/platform-rules.mjs';
import { REPO_ROOT_DIR, buildDefaultPlatforms } from '../src/project-store.mjs';
import {
  assertManualConfirmMultiPostPayload,
  buildMultiPostVideoPayload,
} from '../src/publishers/multipost-video.mjs';
import {
  assertDraftOnlyXhsVideoPayload,
  buildXhsVideoHelperPayload,
} from '../src/publishers/xhs-video-helper.mjs';
import { sanitizeText, scanProjectResiduals, scanResiduals } from '../src/sanitizer.mjs';

function makeFixtureProject() {
  const project = {
    slug: 'fixture-video',
    name: '测试视频',
    assets: {
      'video-portrait': {
        id: 'video-portrait',
        kind: 'video',
        role: 'portrait',
        fileName: 'portrait.mp4',
        filePath: '/tmp/portrait.mp4',
        mimeType: 'video/mp4',
        aspect: '9:16',
        width: 1080,
        height: 1920,
        durationSec: 45,
        sizeBytes: 12 * 1024 * 1024,
      },
      'video-landscape': {
        id: 'video-landscape',
        kind: 'video',
        role: 'landscape',
        fileName: 'landscape.mp4',
        filePath: '/tmp/landscape.mp4',
        mimeType: 'video/mp4',
        aspect: '16:9',
        width: 1920,
        height: 1080,
        durationSec: 45,
        sizeBytes: 14 * 1024 * 1024,
      },
      'cover-3x4': {
        id: 'cover-3x4',
        kind: 'cover',
        role: 'cover_3x4',
        fileName: 'cover-3x4.png',
        filePath: '/tmp/cover-3x4.png',
        mimeType: 'image/png',
        aspect: '3:4',
        sizeBytes: 400 * 1024,
      },
      'cover-16x9': {
        id: 'cover-16x9',
        kind: 'cover',
        role: 'cover_16x9',
        fileName: 'cover-16x9.png',
        filePath: '/tmp/cover-16x9.png',
        mimeType: 'image/png',
        aspect: '16:9',
        sizeBytes: 600 * 1024,
      },
    },
  };
  const platforms = buildDefaultPlatforms({
    title: '整理手机桌面，常用工具放在首页',
    description: '把常用的手机应用移到首页，出门时更容易找到地图和相机。',
    xPost: '把常用的手机应用移到首页，出门时更容易找到地图和相机。',
    xThread: ['底栏放四个最常用软件，上面放高频八个软件。'],
    tags: ['iPhone整理', '极简桌面', '苹果生态', 'Mac效率', 'AI实用', '第六个标签'],
    portraitVideoId: 'video-portrait',
    landscapeVideoId: 'video-landscape',
    verticalCoverId: 'cover-3x4',
    horizontalCoverId: 'cover-16x9',
  });
  return { project, platforms };
}

test('AC-3: six platform rules enforce exact hard blocks and soft warnings', () => {
  const { project, platforms } = makeFixtureProject();

  // 1. 抖音：>30 字标题拦截 + 自动前 5 标签
  platforms.douyin.title = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一'; // 31 字
  platforms.douyin.tags = ['标签1', '标签2', '标签3', '标签4', '标签5', '标签6'];
  // 2. B站：空简介 + 0 标签 + >80 字标题拦截
  platforms.bilibili.title = '测'.repeat(81);
  platforms.bilibili.description = '';
  platforms.bilibili.tags = [];
  // 3. 小红书：>20 字硬拦截
  platforms.xiaohongshu.title = '这是一个超过二十个字的测试小红书视频标题肯定被拦截';
  // 4. 微信视频号：>16 字短标题拦截
  platforms.weixinchannel.title = '一二三四五六七八九十一二三四五六七'; // 17 字
  // 5. YouTube：>100 字拦截
  platforms.youtube.title = 'A'.repeat(101);
  // 6. X：含 https:// 触发防降权提醒 + 加权字数准确
  platforms.x.description = '测试主推文含外链 https://example.com/demo 会触发降权提醒';

  const report = validateProject(project, platforms);
  assert.equal(report.ok, false);
  assert.equal(report.platforms.douyin.valid, false);
  assert.ok(report.platforms.douyin.hardErrors.some((e) => e.code === 'TITLE_TOO_LONG'));
  assert.equal(report.platforms.douyin.stats.effectiveTags.length, 5);

  assert.equal(report.platforms.bilibili.valid, false);
  const biliCodes = new Set(report.platforms.bilibili.hardErrors.map((e) => e.code));
  assert.ok(biliCodes.has('TITLE_TOO_LONG'));
  assert.ok(biliCodes.has('DESC_REQUIRED'));
  assert.ok(biliCodes.has('TAGS_REQUIRED'));

  assert.equal(report.platforms.xiaohongshu.valid, false);
  assert.ok(report.platforms.xiaohongshu.hardErrors.some((e) => e.code === 'TITLE_TOO_LONG'));

  assert.equal(report.platforms.weixinchannel.valid, false);
  assert.ok(report.platforms.weixinchannel.hardErrors.some((e) => e.code === 'TITLE_TOO_LONG'));

  assert.equal(report.platforms.youtube.valid, false);
  assert.ok(report.platforms.youtube.hardErrors.some((e) => e.code === 'TITLE_TOO_LONG'));

  assert.equal(report.platforms.x.valid, true, 'X 外链提醒为软提醒，不硬锁死');
  assert.equal(report.platforms.x.stats.xMainHasUrl, true);
  assert.ok(report.platforms.x.softWarnings.some((w) => w.code === 'X_MAIN_POST_HAS_URL'));

  // 验证 X 加权字数（中文按 2、ASCII 按 1、URL 按 23）
  assert.equal(countXWeightedChars('你好ab'), 6);
  assert.equal(countXWeightedChars('看 https://example.com/very/long/url/path'), 2 + 1 + 23);
});

test('AC-3: MultiPost 5-platform payloads lock isAutoPublish=false, keep YouTube tags out of title, pass Bilibili original/category & WeChat dual covers', () => {
  const { project, platforms } = makeFixtureProject();

  // 抖音仅取前 5 标签
  platforms.douyin.tags = ['a', 'b', 'c', 'd', 'e', 'f'];
  const dy = buildMultiPostVideoPayload('douyin', project, platforms);
  assert.equal(dy.isAutoPublish, false);
  assert.equal(dy.platforms[0].name, 'VIDEO_DOUYIN');
  assert.equal(dy.data.tags.length, 5);

  // B站 original / category 透传
  platforms.bilibili.original = true;
  platforms.bilibili.category = '数码';
  const bili = buildMultiPostVideoPayload('bilibili', project, platforms);
  assert.equal(bili.isAutoPublish, false);
  assert.equal(bili.platforms[0].name, 'VIDEO_BILIBILI');
  assert.equal(bili.data.original, true);
  assert.equal(bili.data.category, '数码');
  assert.ok(bili.data.description.length > 0);

  // 微信视频号双封面透传
  const wx = buildMultiPostVideoPayload('weixinchannel', project, platforms);
  assert.equal(wx.isAutoPublish, false);
  assert.equal(wx.platforms[0].name, 'VIDEO_WEIXINCHANNEL');
  assert.ok(wx.data.verticalCover?.url.includes('/media/cover-3x4'));
  assert.ok(wx.data.horizontalCover?.url.includes('/media/cover-16x9'));

  // YouTube 默认 tags: [] 不污染标题，标签自动附加在简介末尾
  platforms.youtube.tags = ['iPhone', 'Mac'];
  platforms.youtube.appendTagsToTitle = false;
  const yt = buildMultiPostVideoPayload('youtube', project, platforms);
  assert.equal(yt.isAutoPublish, false);
  assert.equal(yt.platforms[0].name, 'VIDEO_YOUTUBE');
  assert.deepEqual(yt.data.tags, []);
  assert.ok(yt.data.description.includes('#iPhone #Mac'));

  // X 仅传 videos 数组且 title 为空
  const x = buildMultiPostVideoPayload('x', project, platforms);
  assert.equal(x.isAutoPublish, false);
  assert.equal(x.platforms[0].name, 'DYNAMIC_X');
  assert.equal(x.data.title, '');
  assert.equal(x.data.videos.length, 1);

  // 禁止小红书走 MultiPost
  assert.throws(() => buildMultiPostVideoPayload('xiaohongshu', project, platforms), /手机取件页/);
});

test('AC-2: auto-publish violation is always rejected and privacy residuals are hard-blocked', () => {
  const { project, platforms } = makeFixtureProject();
  const forbiddenFlag = Boolean(1);

  assert.throws(
    () => buildMultiPostVideoPayload('douyin', project, platforms, { isAutoPublish: forbiddenFlag }),
    /安全红线/,
  );
  assert.throws(
    () => assertManualConfirmMultiPostPayload({ platforms: [], isAutoPublish: forbiddenFlag, data: {} }),
    /安全红线/,
  );
  assert.throws(
    () => buildXhsVideoHelperPayload(project, platforms, { isAutoPublish: forbiddenFlag }),
    /安全红线/,
  );
  assert.throws(
    () =>
      assertDraftOnlyXhsVideoPayload({
        title: '合法标题',
        videoUrl: 'http://127.0.0.1:18961/api/projects/a/media/v',
        isAutoPublish: false,
        draftOnly: false,
      }),
    /安全红线/,
  );

  // 隐私残留硬扫描
  platforms.douyin.description = '连上我家内网 192.168.1.88 和 nas.internal.test';
  platforms.bilibili.description = '文件路径 /Users/alice/secret 与 sk-live-test1234567890abcdef';
  const scan = scanProjectResiduals(platforms);
  assert.equal(scan.clean, false);
  assert.ok(scan.count >= 4);
  const categories = new Set(scan.findings.map((f) => f.category));
  assert.ok(categories.has('ipv4'));
  assert.ok(categories.has('domain'));
  assert.ok(categories.has('path'));
  assert.ok(categories.has('secret'));
  // 确保脱敏打码，不原样吐出敏感值
  for (const f of scan.findings) {
    assert.ok(!f.maskedSample.includes('192.168.1.88'));
    assert.ok(!f.maskedSample.includes('nas.internal.test'));
    assert.ok(!f.maskedSample.includes('/Users/alice'));
    assert.ok(!f.maskedSample.includes('sk-live-test1234567890abcdef'));
  }
});

test('AC-3: 2026-12-09 calm plain-prose de-AI audit flags new rules as soft warnings without blocking', () => {
  const sample =
    '对了，真不怪它，这意思谁都懂，幸亏多嘴问了一句。先看这四样：汇率 6.6740 折合 ¥333.70，顺手记录了模型上下文协议（Model Context Protocol）的几个隐藏坑。';
  const hits = scanTextDeAi(sample, { location: '测试正文' });
  const cats = new Set(hits.map((h) => h.category));
  assert.ok(cats.has('fake_buddy_chatter'), '应命中装熟人唠嗑腔');
  assert.ok(cats.has('colon_marketing_shell'), '应命中数词预告冒号清单壳');
  assert.ok(cats.has('over_precise_numbers'), '应命中四位小数/精确到分折算');
  assert.ok(cats.has('verbose_english_parens'), '应命中冗长英文括号全称');
  assert.ok(cats.has('second_gen_ai_flavor'), '应命中第二代 AI 味');
  assert.ok(hits.every((h) => h.severity === 'warn'));

  const { project, platforms } = makeFixtureProject();
  platforms.douyin.title = '64GB M5 Pro 实测结果';
  platforms.douyin.description = sample;
  const validation = validateProject(project, platforms);
  assert.equal(validation.ok, true, '去 AI 味仅为软提醒，绝不阻断合法提交');
  assert.ok(validation.deAi.totalFindings >= 5);
  assert.ok(auditProjectDeAi(platforms).countsByCategory.title_hardware_deterrent >= 1);
});

test('AC-2: static repository scan confirms zero auto-publish assignment or publish-button clicking code', () => {
  const scanDirs = ['src', 'extensions', 'bin', 'scripts'];
  const forbiddenAutoPublish = new RegExp(`isAutoPublish\\s*:\\s*${'tr' + 'ue'}`, 'g');
  const forbiddenXhsPublishClick = /(?:发布笔记|立即投稿|发帖|Publish|Post)[^\n]{0,40}\.click\s*\(/i;

  const walk = (dir) => {
    const files = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) files.push(...walk(full));
      else if (/\.(mjs|js|html|json)$/.test(ent.name)) files.push(full);
    }
    return files;
  };

  for (const rel of scanDirs) {
    const abs = path.join(REPO_ROOT_DIR, rel);
    for (const file of walk(abs)) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        forbiddenAutoPublish.test(content),
        false,
        `文件 ${path.relative(REPO_ROOT_DIR, file)} 严禁出现自动发布配置`,
      );
      if (file.includes('extensions/xhs-video-helper')) {
        assert.equal(
          forbiddenXhsPublishClick.test(content),
          false,
          `小红书伴侣扩展 ${path.basename(file)} 严禁包含点击发布按钮逻辑`,
        );
      }
    }
  }
});

test('内置和自定义私人域名均会被拦截、替换，且检查结果不含原文', () => {
  const env = { PRIVATE_DOMAINS: 'vault.example.test, files.example.test' };
  const hosts = ['demo.synology.me', 'demo.quickconnect.to', 'nas.internal.test', 'files.example.test'];
  for (const host of hosts) {
    const input = 'https://' + host + '/notes';
    const scan = scanResiduals(input, env);
    assert.ok(scan.findings.some(f => f.category === 'domain'));
    assert.ok(!JSON.stringify(scan).includes(host));
    const out = sanitizeText(input, env);
    assert.equal(out.text, 'https://nas.example.com/notes');
    assert.ok(!JSON.stringify(out.replacements).includes(host));
    assert.equal(scanResiduals(out.text, env).clean, true);
  }
  assert.equal(sanitizeText('https://blog.example.com/', env).text, 'https://blog.example.com/');
});
