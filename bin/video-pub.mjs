#!/usr/bin/env node
import { mobilePush } from '../src/mobile.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMediaTools } from '../src/media-probe.mjs';
import { PLATFORM_ORDER } from '../src/platform-rules.mjs';
import {
  DEFAULT_STUDIO_OUTPUTS_DIR,
  REPO_ROOT_DIR,
  createLocalProject,
  createOfflineDemoProject,
  importAiVideoStudioBundle,
  listProjects,
  loadProject,
  scanAiVideoStudioBundles,
} from '../src/project-store.mjs';
import { DEFAULT_PORT, startServer } from '../src/server.mjs';
import { installSkillSymlinks } from '../scripts/install-skill.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] || 'help', args: positionals.slice(1), flags };
}

function printHelp() {
  console.log('mobile-push <slug> [--ttl-days N] [--json]   推送到手机私密取件页，自动填表已停用');
  console.log(`video-pub v0.1.0（多平台视频分发台 · 强制只进草稿箱）

用法：
  video-pub demo                          离线生成一份可演练的演示视频项目（不访问外网）
  video-pub import <dir> [--slug <slug>]  只读零拷贝导入 ai-video-studio 成片目录
  video-pub add --name <名> [--portrait <路径>] [--landscape <路径>] [--video <路径>]
                                          零拷贝挂载任意本机视频新建分发项目
  video-pub list                          列出已创建项目与可导入的视频工坊成片
  video-pub check <slug>                  执行六平台规则、隐私硬拦截与冷静白描去 AI 味检查
  video-pub preview [--port 18961] [--no-open]
                                          启动本地 127.0.0.1 单页预览分发台
  video-pub doctor                        检查本机 Node、ffprobe/ffmpeg/sips、手机取件与技能软链
`);
}

function openBrowserUrl(url) {
  try {
    const child = spawn('open', [url], { stdio: 'ignore', detached: true });
    child.unref();
  } catch {
    // 忽略无图形界面时的打开失败
  }
}

export async function runCli(argv = process.argv.slice(2), options = {}) {
  const { command, args, flags } = parseArgs(argv);
  const rootDir = options.rootDir || (flags['root-dir'] ? path.resolve(flags['root-dir']) : REPO_ROOT_DIR);
  const studioDir =
    options.studioOutputsDir ||
    (flags['studio-dir'] ? path.resolve(flags['studio-dir']) : DEFAULT_STUDIO_OUTPUTS_DIR);

  if (command === 'help' || flags.help) {
    printHelp();
    return 0;
  }

  if (command === 'mobile-push') {
    if (!args[0]) throw new Error('请提供项目名称');
    const ttlDays = flags['ttl-days'] === undefined ? 7 : Number(String(flags['ttl-days']));
    const result = await mobilePush(rootDir,args[0],{},{ttlDays});
    console.log(flags.json ? JSON.stringify(result) : result.url);
    return 0;
  }

  if (command === 'demo') {
    const res = await createOfflineDemoProject({
      rootDir,
      slug: typeof flags.slug === 'string' ? flags.slug : 'demo-local-video',
    });
    console.log(`已离线生成演示视频项目：${res.project.slug}`);
    console.log(`  名称：${res.project.name}`);
    console.log(`  素材数：${Object.keys(res.project.assets).length}`);
    console.log(`  下一步：运行 node bin/video-pub.mjs preview 启动本地预览台（127.0.0.1:${DEFAULT_PORT}）`);
    return 0;
  }

  if (command === 'import') {
    const targetDir = args[0];
    if (!targetDir) {
      console.error('请提供要导入的成片包目录，例如：video-pub import /path/to/outputs/job-id');
      return 1;
    }
    const res = await importAiVideoStudioBundle(targetDir, {
      rootDir,
      slug: typeof flags.slug === 'string' ? flags.slug : undefined,
    });
    console.log(`已只读零拷贝导入：${res.project.slug}（源目录零改动）`);
    console.log(`  项目名：${res.project.name}`);
    console.log(`  合规预检：${res.validation.ok ? '全部通过' : `需关注 ${res.validation.hardErrorCount} 处规则项`}`);
    return 0;
  }

  if (command === 'add') {
    const res = await createLocalProject(
      {
        name: typeof flags.name === 'string' ? flags.name : '本地视频项目',
        title: typeof flags.title === 'string' ? flags.title : undefined,
        description: typeof flags.desc === 'string' ? flags.desc : undefined,
        videoPath: typeof flags.video === 'string' ? flags.video : undefined,
        portraitVideoPath: typeof flags.portrait === 'string' ? flags.portrait : undefined,
        landscapeVideoPath: typeof flags.landscape === 'string' ? flags.landscape : undefined,
        coverVerticalPath: typeof flags['cover-vertical'] === 'string' ? flags['cover-vertical'] : undefined,
        coverHorizontalPath: typeof flags['cover-horizontal'] === 'string' ? flags['cover-horizontal'] : undefined,
        subtitlePath: typeof flags.srt === 'string' ? flags.srt : undefined,
      },
      {
        rootDir,
        slug: typeof flags.slug === 'string' ? flags.slug : undefined,
      },
    );
    console.log(`已新建本地视频项目：${res.project.slug}`);
    console.log(`  已绑定素材：${Object.keys(res.project.assets).join(', ')}`);
    return 0;
  }

  if (command === 'list') {
    const projects = listProjects(rootDir);
    const studio = scanAiVideoStudioBundles(studioDir);
    console.log(`已有分发项目（${projects.length} 个）：`);
    if (projects.length === 0) {
      console.log('  （暂无项目，可运行 video-pub demo 或 video-pub import <目录>）');
    } else {
      for (const p of projects) {
        console.log(`  - ${p.slug}  [${p.sourceType}]  ${p.name}`);
      }
    }
    console.log(`\n可只读导入的视频工坊成片（${studio.bundles.length} 期，目录：${studio.outputsDir}）：`);
    for (const b of studio.bundles.slice(0, 10)) {
      console.log(`  - ${b.dirName}  (${Number(b.durationSec || 0).toFixed(1)}s)  ${b.topic}`);
    }
    return 0;
  }

  if (command === 'check') {
    const slug = args[0];
    if (!slug) {
      console.error('请指定要检查的项目标识，例如：video-pub check demo-local-video');
      return 1;
    }
    const { project, validation } = loadProject(slug, rootDir);
    console.log(`项目检查：${project.slug}（${project.name}）`);
    console.log(`隐私残留硬扫描：${validation.privacyClean ? '通过（0 处残留）' : `拦截（${validation.privacy.count} 处残留）`}`);
    for (const f of validation.privacy.findings) {
      console.log(`  [隐私拦截] ${f.reason} — ${f.suggestion}`);
    }
    console.log('\n六平台规则校验：');
    for (const pid of PLATFORM_ORDER) {
      const pr = validation.platforms[pid];
      const status = pr.valid ? '通过' : `拦截 (${pr.hardErrors.length})`;
      console.log(`  - ${pr.name}（${pr.channel}）：${status} | 软提醒 ${pr.softWarnings.length} 条 | 去AI味 ${pr.deAiFindings.length} 条`);
      for (const e of pr.hardErrors) {
        console.log(`      [硬拦截] ${e.message}`);
      }
      for (const w of pr.softWarnings) {
        console.log(`      [软提醒] ${w.message}`);
      }
    }
    console.log(`\n冷静白描去 AI 味总计：${validation.deAi.totalFindings} 处软提醒（不阻断合法提交）`);
    return validation.ok ? 0 : 2;
  }

  if (command === 'doctor') {
    const tools = await checkMediaTools();
    const studio = scanAiVideoStudioBundles(studioDir);
    let skillStatus = null;
    try {
      skillStatus = installSkillSymlinks({ checkOnly: true });
    } catch {
      skillStatus = null;
    }
    const report = {
      nodeVersion: process.version,
      defaultBind: `http://127.0.0.1:${DEFAULT_PORT}`,
      draftOnlyEnforced: true,
      tools: {
        ready: tools.ready,
        allReady: tools.allReady,
        ffprobe: tools.ffprobe.available ? tools.ffprobe.path : 'missing',
        ffmpeg: tools.ffmpeg.available ? tools.ffmpeg.path : 'missing',
        sips: tools.sips.available ? tools.sips.path : 'missing',
      },
      studio: {
        available: studio.available,
        bundleCount: studio.bundles.length,
      },
      xiaohongshu: {channel:'mobile-drop', automatic:false},
      skillSymlinks: skillStatus ? skillStatus.results : [],
    };
    console.log(JSON.stringify(report, null, 2));
    return tools.ready ? 0 : 1;
  }

  if (command === 'preview') {
    const port = flags.port !== undefined ? Number(flags.port) : DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`无效端口：${flags.port}`);
      return 1;
    }
    const running = await startServer({
      rootDir,
      studioOutputsDir: studioDir,
      port,
    });
    console.log(`多平台视频分发台已启动：${running.url}（强制只进草稿箱，按 Ctrl+C 停止）`);
    if (!flags['no-open']) {
      openBrowserUrl(running.url);
    }
    await new Promise((resolve) => {
      const stop = async () => {
        await running.close().catch(() => {});
        resolve();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  }

  console.error(`未知命令：${command}`);
  printHelp();
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err && err.message ? err.message : String(err));
      process.exitCode = 1;
    });
}
