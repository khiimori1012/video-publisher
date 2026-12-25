import {
  appendUniqueHashtagsToText,
  normalizeTags,
  resolvePlatformCovers,
  resolvePlatformVideo,
} from '../platform-rules.mjs';

/**
 * 对齐本机 Chrome MultiPost 1.5.3 源码的 5 站视频协议常量
 * 仅覆盖单函数自包含且已实查的 5 站：抖音、B站、微信视频号、YouTube、X
 * 小红书视频因 MultiPost 1.5.3 VideoRednote 存在 Parcel 打包断链 Bug，严禁走本模块，改走内置伴侣扩展
 */
export const MULTIPOST_ACTIONS = {
  CHECK_SERVICE_STATUS: 'MULTIPOST_EXTENSION_CHECK_SERVICE_STATUS',
  REQUEST_TRUST_DOMAIN: 'MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN',
  GET_ACCOUNT_INFOS: 'MULTIPOST_EXTENSION_GET_ACCOUNT_INFOS',
  PUBLISH: 'MULTIPOST_EXTENSION_PUBLISH',
};

export const MULTIPOST_VIDEO_PLATFORMS = {
  douyin: {
    name: 'VIDEO_DOUYIN',
    accountKey: 'douyin',
    label: '抖音',
    injectUrl: 'https://creator.douyin.com/creator-micro/content/upload',
  },
  bilibili: {
    name: 'VIDEO_BILIBILI',
    accountKey: 'bilibili',
    label: 'B站',
    injectUrl: 'https://member.bilibili.com/platform/upload/video/frame',
  },
  weixinchannel: {
    name: 'VIDEO_WEIXINCHANNEL',
    accountKey: 'weixinchannel',
    label: '微信视频号',
    injectUrl: 'https://channels.weixin.qq.com/platform/post/create',
  },
  youtube: {
    name: 'VIDEO_YOUTUBE',
    accountKey: 'youtube',
    label: 'YouTube',
    injectUrl: 'https://studio.youtube.com/',
  },
  x: {
    name: 'DYNAMIC_X',
    accountKey: 'x',
    label: 'X',
    injectUrl: 'https://x.com/home',
  },
};

function assertLoopbackBaseUrl(rawBaseUrl) {
  const baseUrl = String(rawBaseUrl || 'http://127.0.0.1:18961').replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`非法的本地预览台地址：${baseUrl}`);
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error(`安全红线拦截：视频媒体地址仅允许本机 127.0.0.1 或 localhost，拒绝 ${baseUrl}`);
  }
  return baseUrl;
}

function toMediaFileData(projectSlug, asset, baseUrl, options = {}) {
  if (!asset || !asset.id) return null;
  const needsJpeg2mb =
    Boolean(options.preferJpeg2mb) &&
    (asset.sizeBytes > 2 * 1024 * 1024 || /\.webp$/i.test(asset.fileName || ''));
  const query = needsJpeg2mb ? '?compat=jpeg2mb' : '';
  const fileName = needsJpeg2mb
    ? String(asset.fileName || `${asset.id}.jpg`).replace(/\.[^.]+$/, '.jpg')
    : asset.fileName || `${asset.id}`;
  return {
    name: fileName,
    url: `${baseUrl}/api/projects/${encodeURIComponent(projectSlug)}/media/${encodeURIComponent(asset.id)}${query}`,
    type: needsJpeg2mb ? 'image/jpeg' : asset.mimeType || 'application/octet-stream',
    size: asset.sizeBytes || 0,
  };
}

/**
 * 绝对安全硬锁：任何 MultiPost 负载都必须显式锁定 isAutoPublish 为 false
 */
export function assertManualConfirmMultiPostPayload(payload) {
  if (!payload || typeof payload !== 'object' || payload.isAutoPublish !== false) {
    throw Object.assign(
      new Error('安全红线拦截：MultiPost 负载必须显式设置 isAutoPublish 为 false，严禁自动公开发布！'),
      { statusCode: 400, code: 'DRAFT_ONLY_VIOLATION' },
    );
  }
  return payload;
}

/**
 * 构建单平台 MultiPost 1.5.3 视频分发负载
 */
export function buildMultiPostVideoPayload(platformKey, project, platformsMap, options = {}) {
  if (platformKey === 'xiaohongshu' || platformKey === 'VIDEO_REDNOTE') {
    throw Object.assign(
      new Error('小红书视频不走存在打包故障的 MultiPost 通道，请改用手机取件页。'),
      { statusCode: 410, code: 'XHS_LOCKED' },
    );
  }

  if (options.isAutoPublish !== undefined && options.isAutoPublish !== false) {
    throw Object.assign(
      new Error('安全红线拦截：严禁启用自动公开发布，isAutoPublish 只能为 false！'),
      { statusCode: 400, code: 'DRAFT_ONLY_VIOLATION' },
    );
  }

  const meta = MULTIPOST_VIDEO_PLATFORMS[platformKey];
  if (!meta) {
    throw Object.assign(new Error(`不支持通过 MultiPost 推送的视频平台：${platformKey}`), {
      statusCode: 400,
      code: 'UNSUPPORTED_PLATFORM',
    });
  }
  if (!project || !project.slug) {
    throw new Error('缺少有效的项目数据');
  }

  const baseUrl = assertLoopbackBaseUrl(options.baseUrl);
  const entry = (platformsMap && platformsMap[platformKey]) || {};
  const videoRes = resolvePlatformVideo(project, platformKey, entry);
  if (!videoRes.asset) {
    throw Object.assign(new Error(`${meta.label}缺少可用视频文件`), {
      statusCode: 400,
      code: 'NO_VIDEO',
    });
  }

  const covers = resolvePlatformCovers(project, platformKey, entry);
  const videoFile = toMediaFileData(project.slug, videoRes.asset, baseUrl);
  const preferJpeg2mb = platformKey === 'youtube' || platformKey === 'bilibili';
  const primaryCover = toMediaFileData(project.slug, covers.primaryCover, baseUrl, { preferJpeg2mb });
  const verticalCover = toMediaFileData(project.slug, covers.verticalCover, baseUrl, { preferJpeg2mb });
  const horizontalCover = toMediaFileData(project.slug, covers.horizontalCover, baseUrl, { preferJpeg2mb });

  const title = String(entry.title || '').trim();
  const description = String(entry.description || '').trim();
  const tags = normalizeTags(entry.tags);

  let data;
  if (platformKey === 'douyin') {
    const usePrimaryAsVertical =
      !entry.coverAssetId ||
      !primaryCover ||
      !covers.primaryCover ||
      covers.primaryCover.role === 'cover_3x4' ||
      covers.primaryCover.aspect === '3:4';
    data = {
      title,
      content: description,
      video: videoFile,
      tags: tags.slice(0, 5),
      ...(primaryCover ? { cover: primaryCover } : {}),
      ...(usePrimaryAsVertical && verticalCover ? { verticalCover } : {}),
      ...(horizontalCover ? { horizontalCover } : {}),
    };
  } else if (platformKey === 'bilibili') {
    const usePrimaryAsHorizontal =
      !entry.coverAssetId ||
      !primaryCover ||
      !covers.primaryCover ||
      covers.primaryCover.role === 'cover_16x9' ||
      covers.primaryCover.aspect === '16:9';
    data = {
      title,
      content: description,
      description,
      video: videoFile,
      tags: tags.slice(0, 10),
      original: entry.original !== false,
      category: String(entry.category || '软件应用').trim(),
      ...(primaryCover ? { cover: primaryCover } : {}),
      ...(usePrimaryAsHorizontal && horizontalCover ? { horizontalCover } : {}),
      ...(verticalCover ? { verticalCover } : {}),
    };
  } else if (platformKey === 'weixinchannel') {
    data = {
      title,
      content: description,
      description,
      video: videoFile,
      tags,
      ...(verticalCover || primaryCover ? { cover: verticalCover || primaryCover } : {}),
      ...(verticalCover ? { verticalCover } : {}),
      ...(horizontalCover ? { horizontalCover } : {}),
    };
  } else if (platformKey === 'youtube') {
    const appendTagsToTitle = entry.appendTagsToTitle === true;
    // 默认将标签附在简介末尾、向 MultiPost 传空 tags: []，避免 VideoYoutube 把 #标签 硬拼进标题撑爆 100 字符
    const finalDescription = appendTagsToTitle ? description : appendUniqueHashtagsToText(description, tags);
    const mpTags = appendTagsToTitle ? tags : [];
    data = {
      title,
      content: finalDescription,
      description: finalDescription,
      video: videoFile,
      tags: mpTags,
      ...(primaryCover ? { cover: primaryCover } : {}),
    };
  } else if (platformKey === 'x') {
    data = {
      title: '',
      content: description,
      images: [],
      videos: [videoFile],
      tags: [],
    };
  }

  const payload = {
    platforms: [
      {
        name: meta.name,
        injectUrl: meta.injectUrl,
      },
    ],
    isAutoPublish: false,
    data,
  };

  return assertManualConfirmMultiPostPayload(payload);
}
