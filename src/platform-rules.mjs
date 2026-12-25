import { auditProjectDeAi } from './de-ai-rules.mjs';
import { scanProjectResiduals } from './sanitizer.mjs';

export const BILIBILI_CATEGORIES = [
  { value: '软件应用', label: '科技 → 软件应用' },
  { value: '数码', label: '科技 → 数码' },
  { value: '野生技术协会', label: '知识 → 野生技术协会' },
  { value: '日常', label: '生活 → 日常' },
  { value: '科技', label: '科技' },
  { value: '知识', label: '知识' },
  { value: '生活', label: '生活' },
];

export const PLATFORM_SPECS = {
  douyin: {
    id: 'douyin',
    group: 'cn',
    name: '抖音',
    channel: 'multipost',
    channelLabel: 'MultiPost',
    multipostName: 'VIDEO_DOUYIN',
    preferredVideoAspect: '9:16',
    preferredCoverAspect: '3:4',
    titleMax: 30,
    descMax: 1000,
    maxTags: 5,
    tips: '抖音自动取前 5 个话题标签；推入后停在「发布」按钮前，记得核对 AI 内容或原创声明开关。',
  },
  bilibili: {
    id: 'bilibili',
    group: 'cn',
    name: 'B站',
    channel: 'multipost',
    channelLabel: 'MultiPost',
    multipostName: 'VIDEO_BILIBILI',
    preferredVideoAspect: '16:9',
    preferredCoverAspect: '16:9',
    titleMax: 80,
    descMax: 2000,
    minTags: 1,
    maxTags: 10,
    tips: 'B站强校验标题、简介与 1～10 个标签均不能为空；默认勾选「自制」原创声明，停在「立即投稿」前。',
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    group: 'cn',
    name: '小红书',
    channel: 'mobile-drop',
    channelLabel: '手机取件',
    preferredVideoAspect: '9:16',
    preferredCoverAspect: '3:4',
    titleMax: 20,
    descSoftMax: 1000,
    tips: '推送至手机私密取件页，再到手机手动发布。',
  },
  weixinchannel: {
    id: 'weixinchannel',
    group: 'cn',
    name: '微信视频号',
    channel: 'multipost',
    channelLabel: 'MultiPost',
    multipostName: 'VIDEO_WEIXINCHANNEL',
    preferredVideoAspect: '9:16',
    preferredCoverAspect: '3:4',
    titleMinSoft: 6,
    titleMax: 16,
    descMax: 1000,
    tips: '视频号短标题建议 6～16 字，支持竖/横双封面透传；停在「发表」前由你确认声明。',
  },
  youtube: {
    id: 'youtube',
    group: 'intl',
    name: 'YouTube',
    channel: 'multipost',
    channelLabel: 'MultiPost',
    multipostName: 'VIDEO_YOUTUBE',
    preferredVideoAspect: '16:9',
    preferredCoverAspect: '16:9',
    titleMax: 100,
    descMax: 5000,
    tips: '默认把标签放到简介末尾并向插件传空标签，防止标题被 #标签 撑爆 100 字符；停在上传草稿弹窗由你选受众与可见性。',
  },
  x: {
    id: 'x',
    group: 'intl',
    name: 'X',
    channel: 'multipost',
    channelLabel: 'MultiPost',
    multipostName: 'DYNAMIC_X',
    preferredVideoAspect: '16:9',
    preferredCoverAspect: null,
    weightedSoftMax: 280,
    freeVideoMaxSec: 140,
    freeVideoMaxBytes: 512 * 1024 * 1024,
    tips: '主推文建议 0 外链防降权，补充说明放下方一楼跟帖一键复制；主帖绝不自动发推。',
  },
};

export const PLATFORM_ORDER = ['douyin', 'bilibili', 'xiaohongshu', 'weixinchannel', 'youtube', 'x'];

export function countChars(str) {
  return Array.from(String(str || '').trim()).length;
}

/**
 * X / Twitter 加权字符计算（URL 按 23 计，CJK/全角/Emoji 按 2 计，ASCII 按 1 计）
 */
export function countXWeightedChars(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  let count = 0;
  const urlRe = /https?:\/\/[^\s]+/gi;
  let lastIdx = 0;
  let m;

  const addSegment = (seg) => {
    for (const ch of Array.from(seg)) {
      const cp = ch.codePointAt(0);
      count += cp <= 0x7f ? 1 : 2;
    }
  };

  while ((m = urlRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      addSegment(text.slice(lastIdx, m.index));
    }
    count += 23;
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    addSegment(text.slice(lastIdx));
  }
  return count;
}

export function hasExternalUrl(raw) {
  return /https?:\/\/[^\s]+/i.test(String(raw || ''));
}

export function normalizeTags(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '')
        .split(/[,，\n]/)
        .map((s) => s.trim());
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function appendUniqueHashtagsToText(rawBody, rawTags) {
  const cleanBody = String(rawBody || '').replace(/\r\n/g, '\n').trim();
  const tags = normalizeTags(rawTags);
  if (tags.length === 0) return cleanBody;
  const existingLower = new Set(
    (cleanBody.match(/#[^\s#]{1,40}/g) || []).map((t) => t.slice(1).toLowerCase()),
  );
  const toAppend = tags.filter((t) => !existingLower.has(t.toLowerCase())).map((t) => `#${t}`);
  if (toAppend.length === 0) return cleanBody;
  return cleanBody ? `${cleanBody}\n\n${toAppend.join(' ')}` : toAppend.join(' ');
}

export function truncateChars(str, maxLen) {
  const chars = Array.from(String(str || '').trim());
  if (chars.length <= maxLen) return chars.join('');
  return chars.slice(0, maxLen).join('');
}

export function resolvePlatformVideo(project, platformId, platformConfig = {}) {
  const spec = PLATFORM_SPECS[platformId];
  const assets = project?.assets || {};
  const videoAssets = Object.values(assets).filter((a) => a && a.kind === 'video');

  let chosen = null;
  if (platformConfig.videoAssetId && assets[platformConfig.videoAssetId]?.kind === 'video') {
    chosen = assets[platformConfig.videoAssetId];
  }
  if (!chosen && spec?.preferredVideoAspect) {
    chosen = videoAssets.find((a) => a.aspect === spec.preferredVideoAspect) || null;
  }
  if (!chosen && videoAssets.length > 0) {
    chosen = videoAssets[0];
  }

  const aspectFallback = Boolean(
    chosen &&
      spec?.preferredVideoAspect &&
      chosen.aspect &&
      chosen.aspect !== 'unknown' &&
      chosen.aspect !== spec.preferredVideoAspect,
  );

  return {
    asset: chosen,
    preferredAspect: spec?.preferredVideoAspect || null,
    aspectFallback,
  };
}

export function resolvePlatformCovers(project, platformId, platformConfig = {}) {
  const spec = PLATFORM_SPECS[platformId];
  const assets = project?.assets || {};
  const coverAssets = Object.values(assets).filter((a) => a && a.kind === 'cover');

  let verticalCover =
    (platformConfig.verticalCoverAssetId && assets[platformConfig.verticalCoverAssetId]) ||
    coverAssets.find((a) => a.role === 'cover_3x4' || a.aspect === '3:4') ||
    null;
  let horizontalCover =
    (platformConfig.horizontalCoverAssetId && assets[platformConfig.horizontalCoverAssetId]) ||
    coverAssets.find((a) => a.role === 'cover_16x9' || a.aspect === '16:9') ||
    null;

  let primaryCover = null;
  if (platformConfig.coverAssetId && assets[platformConfig.coverAssetId]?.kind === 'cover') {
    primaryCover = assets[platformConfig.coverAssetId];
    if (primaryCover.role === 'cover_3x4' || primaryCover.aspect === '3:4') {
      verticalCover = primaryCover;
    } else if (primaryCover.role === 'cover_16x9' || primaryCover.aspect === '16:9') {
      horizontalCover = primaryCover;
    }
  } else if (spec?.preferredCoverAspect === '3:4') {
    primaryCover = verticalCover || horizontalCover || coverAssets[0] || null;
  } else if (spec?.preferredCoverAspect === '16:9') {
    primaryCover = horizontalCover || verticalCover || coverAssets[0] || null;
  }

  return {
    primaryCover,
    verticalCover,
    horizontalCover,
  };
}

export function validatePlatform(project, platformsMap, platformId) {
  const spec = PLATFORM_SPECS[platformId];
  if (!spec) {
    throw new Error(`未知平台：${platformId}`);
  }
  const entry = (platformsMap && platformsMap[platformId]) || {};
  const hardErrors = [];
  const softWarnings = [];

  const title = String(entry.title || '').trim();
  const description = String(entry.description || '').trim();
  const tags = normalizeTags(entry.tags);
  const titleLen = countChars(title);
  const descLen = countChars(description);

  const videoResolution = resolvePlatformVideo(project, platformId, entry);
  const coverResolution = resolvePlatformCovers(project, platformId, entry);

  if (!videoResolution.asset) {
    hardErrors.push({
      code: 'NO_VIDEO',
      field: 'video',
      message: `${spec.name}未绑定可用视频文件`,
    });
  } else if (videoResolution.aspectFallback) {
    const wantLabel = spec.preferredVideoAspect === '16:9' ? '16:9 横屏' : '9:16 竖屏';
    const actualLabel =
      videoResolution.asset.aspect === '9:16'
        ? '9:16 竖屏'
        : videoResolution.asset.aspect === '16:9'
          ? '16:9 横屏'
          : videoResolution.asset.aspect;
    softWarnings.push({
      code: 'ASPECT_FALLBACK',
      field: 'video',
      message: `当前未挂载 ${wantLabel}版本，将使用 ${actualLabel}发布（可随时补充对应画幅版本）`,
    });
  }

  const stats = {
    titleLen,
    descLen,
    tagCount: tags.length,
    aspectFallback: videoResolution.aspectFallback,
    videoAspect: videoResolution.asset?.aspect || null,
    isShorts: false,
    xWeightedChars: 0,
    xMainHasUrl: false,
    effectiveTags: tags,
  };

  if (platformId === 'douyin') {
    if (titleLen > spec.titleMax) {
      hardErrors.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: `抖音标题 ${titleLen} 字，超出 ${spec.titleMax} 字上限`,
      });
    } else if (titleLen === 0) {
      softWarnings.push({
        code: 'TITLE_EMPTY',
        field: 'title',
        message: '抖音标题为空，建议补一句简短标题',
      });
    }
    if (descLen > spec.descMax) {
      softWarnings.push({
        code: 'DESC_TOO_LONG',
        field: 'description',
        message: `抖音简介 ${descLen} 字，建议精简至 ${spec.descMax} 字以内`,
      });
    }
    if (tags.length > spec.maxTags) {
      softWarnings.push({
        code: 'TAGS_TRIMMED',
        field: 'tags',
        message: `抖音最多支持 ${spec.maxTags} 个话题标签，推送时将自动取前 5 个`,
      });
    }
    stats.effectiveTags = tags.slice(0, spec.maxTags);
  } else if (platformId === 'bilibili') {
    if (titleLen === 0) {
      hardErrors.push({
        code: 'TITLE_REQUIRED',
        field: 'title',
        message: 'B站稿件标题不能为空',
      });
    } else if (titleLen > spec.titleMax) {
      hardErrors.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: `B站标题 ${titleLen} 字，超出 ${spec.titleMax} 字上限`,
      });
    }
    if (descLen === 0) {
      hardErrors.push({
        code: 'DESC_REQUIRED',
        field: 'description',
        message: 'B站简介不能为空（MultiPost 投稿脚本强校验简介必填）',
      });
    } else if (descLen > spec.descMax) {
      hardErrors.push({
        code: 'DESC_TOO_LONG',
        field: 'description',
        message: `B站简介 ${descLen} 字，超出 ${spec.descMax} 字上限`,
      });
    }
    if (tags.length < spec.minTags) {
      hardErrors.push({
        code: 'TAGS_REQUIRED',
        field: 'tags',
        message: 'B站至少需要填写 1 个标签',
      });
    } else if (tags.length > spec.maxTags) {
      hardErrors.push({
        code: 'TAGS_TOO_MANY',
        field: 'tags',
        message: `B站最多允许 ${spec.maxTags} 个标签，当前有 ${tags.length} 个`,
      });
    }
    if (!coverResolution.horizontalCover && !coverResolution.primaryCover) {
      softWarnings.push({
        code: 'COVER_MISSING',
        field: 'cover',
        message: '尚未设置 16:9 横版封面，可在上方播放器点「截取当前帧为横版封面」一键生成',
      });
    }
  } else if (platformId === 'xiaohongshu') {
    if (titleLen === 0) {
      hardErrors.push({
        code: 'TITLE_REQUIRED',
        field: 'title',
        message: '小红书标题不能为空',
      });
    } else if (titleLen > spec.titleMax) {
      hardErrors.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: `小红书标题 ${titleLen} / ${spec.titleMax} 字超限，请先精简到 20 字以内`,
      });
    }
    if (descLen > spec.descSoftMax) {
      softWarnings.push({
        code: 'DESC_SOFT_OVERFLOW',
        field: 'description',
        message: `小红书正文 ${descLen} 字，超过 1,000 字可能被平台截断尾巴`,
      });
    }
  } else if (platformId === 'weixinchannel') {
    if (titleLen > spec.titleMax) {
      hardErrors.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: `微信视频号短标题 ${titleLen} 字，超出 ${spec.titleMax} 字硬上限`,
      });
    } else if (titleLen < spec.titleMinSoft) {
      softWarnings.push({
        code: 'SHORT_TITLE_TOO_SHORT',
        field: 'title',
        message: `微信视频号短标题建议 6～16 字，当前为 ${titleLen} 字`,
      });
    }
    if (descLen > spec.descMax) {
      softWarnings.push({
        code: 'DESC_TOO_LONG',
        field: 'description',
        message: `微信视频号描述 ${descLen} 字，建议控制在 ${spec.descMax} 字以内`,
      });
    }
  } else if (platformId === 'youtube') {
    const appendTagsToTitle = entry.appendTagsToTitle === true;
    const effectiveTitle = appendTagsToTitle && tags.length > 0
      ? `${title} ${tags.map((t) => `#${t}`).join(' ')}`
      : title;
    const effectiveTitleLen = countChars(effectiveTitle);
    stats.effectiveTitleLen = effectiveTitleLen;
    stats.appendTagsToTitle = appendTagsToTitle;

    if (titleLen === 0) {
      hardErrors.push({
        code: 'TITLE_REQUIRED',
        field: 'title',
        message: 'YouTube 标题不能为空',
      });
    } else if (effectiveTitleLen > spec.titleMax) {
      hardErrors.push({
        code: 'TITLE_TOO_LONG',
        field: 'title',
        message: appendTagsToTitle
          ? `YouTube 标题拼接标签后共 ${effectiveTitleLen} 字符，超出 ${spec.titleMax} 上限`
          : `YouTube 标题 ${titleLen} 字符，超出 ${spec.titleMax} 上限`,
      });
    }
    if (descLen > spec.descMax) {
      hardErrors.push({
        code: 'DESC_TOO_LONG',
        field: 'description',
        message: `YouTube 简介 ${descLen} 字符，超出 ${spec.descMax} 字符上限`,
      });
    }
    if (
      videoResolution.asset &&
      videoResolution.asset.aspect === '9:16' &&
      videoResolution.asset.durationSec > 0 &&
      videoResolution.asset.durationSec <= 60
    ) {
      stats.isShorts = true;
      softWarnings.push({
        code: 'YOUTUBE_SHORTS',
        field: 'video',
        message: '当前为 ≤60 秒竖屏视频，上传后将被 YouTube 识别为 Shorts',
      });
    }
    if (coverResolution.primaryCover && coverResolution.primaryCover.sizeBytes > 2 * 1024 * 1024) {
      softWarnings.push({
        code: 'COVER_AUTO_COMPRESS',
        field: 'cover',
        message: '封面超过 2MB，推送时服务端将自动在临时目录无损转为 ≤2MB JPEG（原图不改动）',
      });
    }
  } else if (platformId === 'x') {
    const weighted = countXWeightedChars(description);
    const hasUrl = hasExternalUrl(description);
    stats.xWeightedChars = weighted;
    stats.xMainHasUrl = hasUrl;

    if (descLen === 0) {
      hardErrors.push({
        code: 'DESC_REQUIRED',
        field: 'description',
        message: 'X 主推文不能为空',
      });
    }
    if (weighted > spec.weightedSoftMax) {
      softWarnings.push({
        code: 'X_WEIGHTED_OVER_280',
        field: 'description',
        message: `X 主推文加权 ${weighted} / 280 字符（普通号会超限，蓝V长推可忽略）`,
      });
    }
    if (hasUrl) {
      softWarnings.push({
        code: 'X_MAIN_POST_HAS_URL',
        field: 'description',
        message: '主推文检测到外链（http/https），容易被 X 限流降权，建议挪到下方一楼跟帖',
      });
    }
    if (videoResolution.asset) {
      if (
        videoResolution.asset.durationSec > spec.freeVideoMaxSec ||
        videoResolution.asset.sizeBytes > spec.freeVideoMaxBytes
      ) {
        softWarnings.push({
          code: 'X_VIDEO_LIMIT_WARN',
          field: 'video',
          message: '视频超过普通账号 140 秒或 512MB 限制（Premium 账号可正常上传）',
        });
      }
    }
  }

  return {
    platformId,
    name: spec.name,
    channel: spec.channel,
    valid: hardErrors.length === 0,
    hardErrors,
    softWarnings,
    stats,
    resolvedVideo: videoResolution.asset
      ? {
          id: videoResolution.asset.id,
          fileName: videoResolution.asset.fileName,
          aspect: videoResolution.asset.aspect,
          width: videoResolution.asset.width,
          height: videoResolution.asset.height,
          durationSec: videoResolution.asset.durationSec,
          sizeBytes: videoResolution.asset.sizeBytes,
          aspectFallback: videoResolution.aspectFallback,
        }
      : null,
    resolvedCover: coverResolution.primaryCover
      ? {
          id: coverResolution.primaryCover.id,
          fileName: coverResolution.primaryCover.fileName,
          aspect: coverResolution.primaryCover.aspect,
          sizeBytes: coverResolution.primaryCover.sizeBytes,
        }
      : null,
    verticalCoverId: coverResolution.verticalCover?.id || null,
    horizontalCoverId: coverResolution.horizontalCover?.id || null,
  };
}

export function validateProject(project, platformsMap, options = {}) {
  const privacy = scanProjectResiduals(platformsMap, options.envValues || {}, options.sanitizerOptions || {});
  const deAi = auditProjectDeAi(platformsMap);
  const byPlatform = {};
  let hardErrorCount = 0;

  for (const pid of PLATFORM_ORDER) {
    const res = validatePlatform(project, platformsMap, pid);
    res.deAiFindings = deAi.byPlatform[pid] || [];
    res.privacyFindings = privacy.findings.filter((f) => f.platform === pid);
    byPlatform[pid] = res;
    hardErrorCount += res.hardErrors.length;
  }

  return {
    ok: privacy.clean && hardErrorCount === 0,
    privacyClean: privacy.clean,
    privacy,
    deAi,
    hardErrorCount,
    platforms: byPlatform,
  };
}
