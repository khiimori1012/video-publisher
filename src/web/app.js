// 多平台视频分发台 v0.1.0 前端核心逻辑（零外部依赖）
// 安全红线：全链路只推草稿/停在发布按钮前，绝不触发自动公开发布

const MULTIPOST_ACTIONS = {
  CHECK_SERVICE_STATUS: 'MULTIPOST_EXTENSION_CHECK_SERVICE_STATUS',
  REQUEST_TRUST_DOMAIN: 'MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN',
  GET_ACCOUNT_INFOS: 'MULTIPOST_EXTENSION_GET_ACCOUNT_INFOS',
  PUBLISH: 'MULTIPOST_EXTENSION_PUBLISH',
};

const PLATFORM_ORDER = ['douyin', 'bilibili', 'xiaohongshu', 'weixinchannel', 'youtube', 'x'];
const PLATFORM_META = {
  douyin: { id: 'douyin', group: 'cn', name: '抖音', aspect: '9:16', channel: 'MultiPost', titleLimit: 30 },
  bilibili: { id: 'bilibili', group: 'cn', name: 'B站', aspect: '16:9', channel: 'MultiPost', titleLimit: 80 },
  xiaohongshu: { id: 'xiaohongshu', group: 'cn', name: '小红书', aspect: '9:16', channel: '推送到手机私密取件页', titleLimit: 20 },
  weixinchannel: { id: 'weixinchannel', group: 'cn', name: '微信视频号', aspect: '9:16', channel: 'MultiPost', titleLimit: 16, minSoft: 6 },
  youtube: { id: 'youtube', group: 'intl', name: 'YouTube', aspect: '16:9', channel: 'MultiPost', titleLimit: 100 },
  x: { id: 'x', group: 'intl', name: 'X', aspect: '16:9', channel: 'MultiPost', titleLimit: 280 },
};

const state = {
  health: null,
  projects: [],
  currentSlug: null,
  project: null,
  platforms: null,
  validation: null,
  currentTab: 'douyin',
  checked: {
    douyin: true,
    bilibili: true,
    xiaohongshu: true,
    weixinchannel: true,
    youtube: true,
    x: true,
  },
  rowState: {},
  queueRunning: false,
  queueAborted: false,
  queueDone: 0,
  queueTotal: 0,
  capturingCover: false,
  coverCacheBust: Date.now(),
  localModalTab: 'upload',
  selectedUploadFiles: [],

  multipost: { installed: false, trusted: false, connected: false, message: '未检测到 MultiPost 扩展' },
  saveTimer: null,
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(sec) {
  const s = Number(sec) || 0;
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
}

function countChars(str) {
  return Array.from(String(str || '').trim()).length;
}

function countXWeightedChars(raw) {
  const text = String(raw || '').trim();
  if (!text) return 0;
  let count = 0;
  const urlRe = /https?:\/\/[^\s]+/gi;
  let lastIdx = 0;
  let m;
  const addSeg = (seg) => {
    for (const ch of Array.from(seg)) {
      count += ch.codePointAt(0) <= 0x7f ? 1 : 2;
    }
  };
  while ((m = urlRe.exec(text)) !== null) {
    if (m.index > lastIdx) addSeg(text.slice(lastIdx, m.index));
    count += 23;
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) addSeg(text.slice(lastIdx));
  return count;
}

function toast(msg) {
  const el = $('toastBox');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__videoPubToastTimer);
  window.__videoPubToastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function copyText(text, label = '内容') {
  const str = String(text || '');
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      toast(`已复制${label} ✓`);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    toast(`已复制${label} ✓`);
    return true;
  } catch {
    toast(`复制${label}失败，请手动选中复制`);
    return false;
  }
}

function openModal(id) {
  const el = $(id);
  if (el) el.classList.add('show');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.remove('show');
}

function makeTraceId() {
  return `vp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function apiFetch(url, options = {}) {
  const resp = await fetch(url, options);
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  return { ok: resp.ok, status: resp.status, data };
}

function callMultiPostExtension(action, data = undefined, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const traceId = makeTraceId();
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      resolve({ ok: false, timeout: true, code: -1, message: '扩展未响应（超时）', data: null });
    }, timeoutMs);

    function onMessage(event) {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type !== 'response' || msg.traceId !== traceId) return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve({
        ok: msg.code === 0,
        timeout: false,
        code: msg.code,
        message: msg.message || '',
        data: msg.data ?? null,
      });
    }

    window.addEventListener('message', onMessage);
    window.postMessage(
      {
        type: 'request',
        traceId,
        action,
        ...(data !== undefined ? { data } : {}),
      },
      window.location.origin,
    );
  });
}

async function refreshConnectorStatuses() {
  const mpPing = await callMultiPostExtension(MULTIPOST_ACTIONS.CHECK_SERVICE_STATUS, undefined, 1200);
  if (mpPing.ok) {
    state.multipost = {
      installed: true,
      trusted: true,
      connected: true,
      message: 'MultiPost 已连（5站）',
    };
  } else if (mpPing.code === 403) {
    state.multipost = {
      installed: true,
      trusted: false,
      connected: false,
      message: 'MultiPost 未授权本机（点此信任）',
    };
  } else {
    state.multipost = {
      installed: false,
      trusted: false,
      connected: false,
      message: 'MultiPost 未连接（5站）',
    };
  }

  renderHeaderPills();
  renderBanners();
}

function renderHeaderPills() {
  const h = state.health;
  const pillTools = $('pillTools');
  if (h && h.tools) {
    const ok = Boolean(h.tools.ready);
    pillTools.className = `pill ${ok ? 'pill-ok' : 'pill-warn'}`;
    pillTools.innerHTML = `<span class="dot"></span>${ok ? '媒体工具就绪' : '缺少 ffprobe / ffmpeg'}`;
  }

  const pillMp = $('pillMp');
  pillMp.className = `pill ${state.multipost.connected ? 'pill-ok' : 'pill-warn'}`;
  pillMp.innerHTML = `<span class="dot"></span>${escapeHtml(state.multipost.message)}`;

  const pillStudio = $('pillStudio');
  if (h && h.studio) {
    const ok = Boolean(h.studio.available);
    pillStudio.className = `pill ${ok ? 'pill-ok' : 'pill-warn'}`;
    pillStudio.innerHTML = `<span class="dot"></span>${
      ok ? `视频工坊已连（${h.studio.bundleCount} 期成片）` : '视频工坊目录未找到'
    }`;
  }


}

function renderBanners() {
  const errBanner = $('errBanner');
  const warnBanner = $('warnBanner');
  const v = state.validation;

  if (state.project && v && !v.privacyClean) {
    const first = v.privacy.findings[0];
    const samples = v.privacy.findings
      .slice(0, 3)
      .map((f) => escapeHtml(f.reason))
      .join('；');
    $('errBannerText').innerHTML = `<strong>隐私硬拦截（${v.privacy.count} 处）：</strong>${samples}。修正后立即自动解锁。`;
    $('btnLocateError').dataset.targetTab = (first && first.platform) || state.currentTab;
    errBanner.classList.add('show');
  } else {
    errBanner.classList.remove('show');
  }

  warnBanner.classList.remove('show');
}

function showOkBanner(text) {
  $('okBannerText').innerHTML = `<strong>完成：</strong>${escapeHtml(text)}`;
  $('okBanner').classList.add('show');
}

function renderProjectSelect() {
  const sel = $('projectSelect');
  if (state.projects.length === 0) {
    sel.innerHTML = '<option value="">暂无项目</option>';
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = state.projects
    .map((p) => {
      const tag = p.sourceType === 'ai-video-studio' ? '视频工坊只读导入' : '本地视频';
      const selected = p.slug === state.currentSlug ? 'selected' : '';
      return `<option value="${escapeHtml(p.slug)}" ${selected}>${escapeHtml(p.name)}（${tag}）</option>`;
    })
    .join('');
}

function renderAssetOverview() {
  const host = $('assetOverview');
  const project = state.project;
  if (!project) return;

  $('sourceTypeLabel').textContent =
    project.sourceType === 'ai-video-studio' ? '只读引用 · 不占双倍空间' : '本地分发项目';

  const assets = Object.values(project.assets || {});
  const portrait = assets.find((a) => a.kind === 'video' && (a.role === 'portrait' || a.aspect === '9:16'));
  const landscape = assets.find((a) => a.kind === 'video' && (a.role === 'landscape' || a.aspect === '16:9'));

  const boxHtml = (label, asset, targetNames) => {
    if (!asset) {
      return `
        <div class="asset-box missing">
          <span class="asset-badge">${label}</span>
          <div><strong>暂未挂载</strong></div>
          <div class="asset-meta">将温和回退使用另一画幅版本</div>
        </div>
      `;
    }
    return `
      <div class="asset-box">
        <span class="asset-badge">${label}</span>
        <div><strong>${asset.width || '?'}×${asset.height || '?'}</strong> · ${Number(asset.durationSec || 0).toFixed(1)} 秒</div>
        <div class="asset-meta">${formatBytes(asset.sizeBytes)} · ${targetNames}</div>
      </div>
    `;
  };

  host.innerHTML =
    boxHtml('竖屏 9:16', portrait, '抖音 / 小红书 / 视频号') +
    boxHtml('横屏 16:9', landscape, 'B站 / YouTube / X');
}

function clearStaleRowState(pid) {
  if (pid && state.rowState[pid] && state.rowState[pid].type !== 'run') {
    delete state.rowState[pid];
  }
}

function getRowDisplayInfo(pid) {
  const meta = PLATFORM_META[pid];
  const platVal = state.validation?.platforms?.[pid];
  const st = state.rowState[pid];
  const privacyBlocked = Boolean(state.validation && !state.validation.privacyClean);
  const hardErr = platVal && !platVal.valid ? platVal.hardErrors[0] : null;

  if (hardErr && st?.type !== 'run') {
    return {
      cls: 'status-err',
      text: `需修正：${hardErr.message}`,
      dot: 'err',
      btnText: '单推',
      blocked: true,
    };
  }

  if (st) {
    return {
      cls:
        st.type === 'ok'
          ? 'status-ok'
          : st.type === 'err'
            ? 'status-err'
            : st.type === 'run'
              ? 'status-run'
              : st.type === 'aborted'
                ? 'status-aborted'
                : '',
      text: st.text,
      dot: st.type === 'ok' ? 'ok' : st.type === 'err' ? 'err' : 'warn',
      btnText: st.type === 'err' ? '重试' : '单推',
      blocked: Boolean(hardErr || privacyBlocked || st.type === 'run'),
    };
  }

  const aspectTag = platVal?.resolvedVideo?.aspectFallback
    ? `${platVal.resolvedVideo.aspect} 回退`
    : `${meta.aspect} 成片`;

  return {
    cls: '',
    text: `${aspectTag} · ${meta.channel} · 仅存草稿`,
    dot: platVal?.softWarnings?.length ? 'warn' : 'ok',
    btnText: '单推',
    blocked: privacyBlocked,
  };
}

function renderLists() {
  const gateChecked = Boolean($('privacyGate').checked);
  const privacyBlocked = Boolean(state.validation && !state.validation.privacyClean);

  const renderGroup = (group, elId) => {
    const host = $(elId);
    host.innerHTML = PLATFORM_ORDER.filter((pid) => PLATFORM_META[pid].group === group)
      .map((pid) => {
        const meta = PLATFORM_META[pid];
        const info = getRowDisplayInfo(pid);
        const rowRunning = state.rowState[pid]?.type === 'run';
        const disabled = state.queueRunning || rowRunning || !gateChecked || info.blocked;
        return `
          <div class="plat-row ${state.currentTab === pid ? 'active-tab' : ''} ${info.cls}" data-select-tab="${pid}">
            <div class="plat-left">
              <input type="checkbox" data-check-platform="${pid}" ${state.checked[pid] ? 'checked' : ''} ${
                state.queueRunning ? 'disabled' : ''
              } />
              <div>
                <div class="plat-name">
                  ${meta.name}
                  <span class="tag-mini">${meta.aspect}</span>
                  <span class="tag-mini ${pid === 'xiaohongshu' ? 'tag-helper' : ''}">${meta.channel}</span>
                </div>
                <div class="plat-sub">${escapeHtml(info.text)}</div>
              </div>
            </div>
            <button class="btn btn-sm btn-push-one" data-push-one="${pid}" ${disabled ? 'disabled' : ''}>${info.btnText}</button>
          </div>
        `;
      })
      .join('');
  };

  renderGroup('cn', 'cnPlatformList');
  renderGroup('intl', 'intlPlatformList');

  const gateBox = $('gateBox');
  gateBox.classList.toggle('blocked', privacyBlocked);
  $('gateHint').classList.toggle('show', !gateChecked && !privacyBlocked);

  const checkedPids = PLATFORM_ORDER.filter((pid) => state.checked[pid]);
  const pushablePids = checkedPids.filter((pid) => state.validation?.platforms?.[pid]?.valid);
  const btnAll = $('btnPushAll');
  const btnAbort = $('btnAbortQueue');

  btnAll.disabled = state.queueRunning || !gateChecked || privacyBlocked || pushablePids.length === 0;
  btnAll.textContent = state.queueRunning
    ? `正在逐站推入草稿箱（${state.queueDone} / ${state.queueTotal}）…`
    : `一键推入已勾选平台草稿箱（${pushablePids.length} 站 · 只进草稿）`;
  btnAbort.style.display = state.queueRunning ? 'inline-flex' : 'none';
}

function renderTabs() {
  const host = $('platformTabs');
  host.innerHTML = PLATFORM_ORDER.map((pid) => {
    const meta = PLATFORM_META[pid];
    const info = getRowDisplayInfo(pid);
    return `
      <button class="tab ${state.currentTab === pid ? 'active' : ''}" data-tab="${pid}">
        <span class="tab-dot ${info.dot}"></span>${meta.name}
      </button>
    `;
  }).join('');
}

function renderDetail() {
  const host = $('platformDetail');
  if (!state.project || !state.platforms) {
    host.innerHTML = '';
    return;
  }

  const pid = state.currentTab;
  const meta = PLATFORM_META[pid];
  const entry = state.platforms[pid] || {};
  const val = state.validation?.platforms?.[pid] || { hardErrors: [], softWarnings: [], stats: {}, deAiFindings: [], privacyFindings: [] };
  const resolvedVideo = val.resolvedVideo;
  const resolvedCover = val.resolvedCover;
  const videoAsset = resolvedVideo ? state.project.assets[resolvedVideo.id] : null;
  const coverAsset = resolvedCover ? state.project.assets[resolvedCover.id] : null;

  const videoUrl = resolvedVideo
    ? `/api/projects/${encodeURIComponent(state.project.slug)}/media/${encodeURIComponent(resolvedVideo.id)}`
    : '';
  const coverUrl = resolvedCover
    ? `/api/projects/${encodeURIComponent(state.project.slug)}/media/${encodeURIComponent(resolvedCover.id)}?t=${state.coverCacheBust}`
    : '';

  const titleStr = String(entry.title || '');
  const descStr = String(entry.description || '');
  const tagsStr = Array.isArray(entry.tags) ? entry.tags.join(', ') : String(entry.tags || '');
  const titleLen = countChars(titleStr);
  const titleOver = pid !== 'x' && titleLen > meta.titleLimit;
  const xWeighted = pid === 'x' ? countXWeightedChars(descStr) : 0;
  const xHasUrl = pid === 'x' && /https?:\/\/[^\s]+/i.test(descStr);

  let extraFieldsHtml = '';
  if (pid === 'bilibili') {
    const categories = (state.health && state.health.bilibiliCategories) || [
      { value: '软件应用', label: '科技 → 软件应用' },
      { value: '数码', label: '科技 → 数码' },
      { value: '野生技术协会', label: '知识 → 野生技术协会' },
      { value: '日常', label: '生活 → 日常' },
    ];
    const currentCat = entry.category || '软件应用';
    const currentOrig = entry.original !== false ? 'true' : 'false';
    extraFieldsHtml = `
      <div class="inline-row field">
        <div>
          <div class="field-head"><span>B站稿件分区</span></div>
          <select class="field-input" id="fieldBiliCategory">
            ${categories
              .map(
                (c) =>
                  `<option value="${escapeHtml(c.value)}" ${c.value === currentCat ? 'selected' : ''}>${escapeHtml(c.label)}</option>`,
              )
              .join('')}
          </select>
        </div>
        <div>
          <div class="field-head"><span>类型声明</span></div>
          <select class="field-input" id="fieldBiliOriginal">
            <option value="true" ${currentOrig === 'true' ? 'selected' : ''}>自制（原创声明）</option>
            <option value="false" ${currentOrig === 'false' ? 'selected' : ''}>转载</option>
          </select>
        </div>
      </div>`;
  } else if (pid === 'youtube') {
    const protectChecked = entry.appendTagsToTitle !== true;
    extraFieldsHtml = `
      <div class="notice-box">
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" id="fieldYtProtectTitle" ${protectChecked ? 'checked' : ''} />
          <span><strong>防标题污染保护（默认推荐）</strong>：标签附在简介末尾，向 MultiPost 传空标签，避免把 #标签 拼进标题撑爆 100 字符</span>
        </label>
      </div>`;
  } else if (pid === 'x') {
    const threadText = Array.isArray(entry.thread) ? entry.thread.join('\n\n') : '';
    extraFieldsHtml = `
      <div class="field">
        <div class="field-head">
          <span>一楼跟帖 / 补充串推（外链放这里，主帖 0 外链防降权；空行分隔多条）</span>
          <button class="btn btn-sm" id="btnCopyXThread">一键复制一楼跟帖</button>
        </div>
        <textarea id="fieldXThread" style="min-height:86px;" placeholder="把补充细节和外链放在这里，主帖发完后再发一楼跟帖">${escapeHtml(threadText)}</textarea>
      </div>`;
  }

  const fallbackWarning = val.softWarnings.find((w) => w.code === 'ASPECT_FALLBACK');
  const xUrlWarning = pid === 'x' && xHasUrl;
  const hardErrHtml =
    val.hardErrors.length > 0 || val.privacyFindings.length > 0
      ? `<div class="notice-box notice-err">
          <strong>当前站点硬拦截项（修正后解锁）：</strong>
          <ul class="notice-list">
            ${val.privacyFindings.map((f) => `<li>${escapeHtml(f.reason)}（${escapeHtml(f.suggestion)}）</li>`).join('')}
            ${val.hardErrors.map((e) => `<li>${escapeHtml(e.message)}</li>`).join('')}
          </ul>
        </div>`
      : '';

  const softWarnHtml =
    val.softWarnings.length > 0
      ? `<div class="notice-box notice-warn">
          <strong>平台温和提醒（不锁死推送）：</strong>
          <ul class="notice-list">
            ${val.softWarnings.map((w) => `<li>${escapeHtml(w.message)}</li>`).join('')}
          </ul>
        </div>`
      : '';

  const deAiHtml =
    val.deAiFindings && val.deAiFindings.length > 0
      ? `<div class="notice-box notice-warn">
          <strong>冷静白描去 AI 味软提醒（${val.deAiFindings.length} 处，不锁死）：</strong>
          <ul class="notice-list">
            ${val.deAiFindings
              .slice(0, 6)
              .map((f) => `<li>[${escapeHtml(f.label)}] 命中「${escapeHtml(f.hit)}」— ${escapeHtml(f.suggestion)}</li>`)
              .join('')}
          </ul>
        </div>`
      : `<div class="notice-box notice-ok"><strong>规则与冷静白描审校：</strong>${escapeHtml(
          (state.health?.platformSpecs?.[pid]?.tips) || '校验通过，隐私残留 0 处。',
        )} 冷静白描去 AI 味 0 处提醒。</div>`;

  const videoMetaText = videoAsset
    ? `${videoAsset.width || '?'}×${videoAsset.height || '?'} · ${Number(videoAsset.durationSec || 0).toFixed(1)} 秒 · ${formatBytes(videoAsset.sizeBytes)} · Range 流式播放`
    : '未绑定视频';

  host.innerHTML = `
    ${
      fallbackWarning
        ? `<div class="notice-box notice-warn" id="aspectFallbackBar"><strong>画幅回退提示：</strong>${escapeHtml(fallbackWarning.message)}</div>`
        : ''
    }
    ${
      xUrlWarning
        ? `<div class="notice-box notice-warn" id="xUrlWarnBar"><strong>X 防降权提醒：</strong>主推文包含 http/https 外链，容易被 X 限流，建议删掉外链并放到下方一楼跟帖。</div>`
        : ''
    }

    <div class="media-stage">
      <div class="video-box">
        <div class="card-head" style="margin-bottom:8px;">
          <span class="card-title">${meta.name} 绑定成片（${resolvedVideo ? resolvedVideo.aspect : meta.aspect}）</span>
          <span class="muted">${escapeHtml(videoMetaText)}</span>
        </div>
        <div class="video-frame">
          ${
            videoUrl
              ? `<video id="platformVideo" controls preload="metadata" src="${videoUrl}"></video>`
              : '<span class="muted" style="color:#cbd5e1;">暂无可用视频</span>'
          }
        </div>
        <div class="player-controls">
          <span class="muted" id="videoTimeReadout">当前时间：00:00.0 / ${formatTime(videoAsset?.durationSec || 0)}</span>
          <div class="capture-btns">
            <button class="btn btn-sm" id="btnCapture16x9" ${!resolvedVideo || state.capturingCover ? 'disabled' : ''}>${
              state.capturingCover ? '截帧中…' : '截取当前帧为横版封面 (16:9)'
            }</button>
            <button class="btn btn-sm" id="btnCapture3x4" ${!resolvedVideo || state.capturingCover ? 'disabled' : ''}>${
              state.capturingCover ? '截帧中…' : '截取当前帧为竖版封面 (3:4)'
            }</button>
          </div>
        </div>
      </div>

      <div class="cover-box">
        <div class="card-head" style="margin-bottom:8px;">
          <span class="card-title">封面预览</span>
          <span class="muted">${pid === 'x' ? 'X 使用视频首帧' : resolvedCover ? `${resolvedCover.aspect} · ${formatBytes(resolvedCover.sizeBytes)}` : '尚未设置'}</span>
        </div>
        <div class="cover-preview-wrap">
          ${
            pid === 'x'
              ? '<div class="muted">X 视频推文自动使用视频首帧，无需单独上传封面图</div>'
              : coverUrl
                ? `<img id="platformCoverImg" src="${coverUrl}" alt="${meta.name}封面预览" />`
                : '<div class="muted">暂无封面，可点左侧「截取当前帧」一键生成或替换本地图片</div>'
          }
        </div>
        ${
          pid !== 'x'
            ? `<div class="copy-bar">
                <button class="btn btn-sm" id="btnReplaceCover">替换本地封面</button>
              </div>`
            : ''
        }
      </div>
    </div>

    ${
      pid !== 'x'
        ? `
      <div class="field">
        <div class="field-head">
          <span>${pid === 'weixinchannel' ? '视频号短标题（建议 6～16 字，超 16 字拦截）' : '视频标题'}</span>
          <span class="counter ${titleOver ? 'over' : ''}" id="titleCounter">${titleLen} / ${meta.titleLimit} 字${
            titleOver ? '（超限拦截）' : ''
          }</span>
        </div>
        <input type="text" id="fieldTitle" value="${escapeHtml(titleStr)}" placeholder="输入 ${meta.name} 标题" />
      </div>`
        : ''
    }

    ${extraFieldsHtml}

    <div class="field">
      <div class="field-head">
        <span>${pid === 'x' ? 'X 主推文（建议 0 外链防降权）' : '视频简介 / 正文'}</span>
        <span class="counter ${pid === 'x' && xWeighted > 280 ? 'warn' : ''}" id="descCounter">${
          pid === 'x'
            ? `加权 ${xWeighted} / 280 字符 · ${xHasUrl ? '含外链（建议挪一楼）' : '0 外链 ✓'}`
            : `${countChars(descStr)} 字`
        }</span>
      </div>
      <textarea id="fieldDesc" placeholder="输入 ${meta.name} 简介或正文">${escapeHtml(descStr)}</textarea>
    </div>

    ${
      pid !== 'x'
        ? `
      <div class="field">
        <div class="field-head">
          <span>话题标签（逗号分隔${pid === 'douyin' ? '，抖音自动取前 5 个' : pid === 'bilibili' ? '，B站必填 1～10 个' : ''}）</span>
        </div>
        <input type="text" id="fieldTags" value="${escapeHtml(tagsStr)}" placeholder="例如：iPhone桌面整理, 极简桌面, AI实用技巧" />
      </div>`
        : ''
    }

    ${hardErrHtml}
    ${softWarnHtml}
    ${deAiHtml}

    <div class="copy-bar">
      <button class="btn btn-sm" id="btnCopyTitleDesc">一键复制标题简介</button>
      <button class="btn btn-sm" id="btnCopyVideoPath" ${!videoAsset ? 'disabled' : ''}>复制视频本机路径</button>
      ${
        pid === 'youtube' && state.project.subtitlePath
          ? '<button class="btn btn-sm" id="btnCopySrtPath">复制字幕 .srt 路径</button>'
          : ''
      }
      ${
        coverAsset
          ? '<button class="btn btn-sm" id="btnCopyCoverPath">复制封面本机路径</button>'
          : ''
      }
    </div>
  `;

  bindDetailEvents(pid, videoAsset, coverAsset);
}

function bindDetailEvents(pid, videoAsset, coverAsset) {
  const videoEl = $('platformVideo');
  if (videoEl) {
    videoEl.addEventListener('timeupdate', () => {
      const readout = $('videoTimeReadout');
      if (readout) {
        readout.textContent = `当前时间：${formatTime(videoEl.currentTime)} / ${formatTime(
          videoEl.duration || videoAsset?.durationSec || 0,
        )}`;
      }
    });
  }

  const bindCapture = (btnId, targetAspect) => {
    const btn = $(btnId);
    if (!btn || !videoAsset) return;
    btn.addEventListener('click', async () => {
      if (state.capturingCover) return;
      // 先读取当前播放进度再禁用按钮，避免重绘销毁 video 元素导致进度归零
      const ts =
        videoEl && Number.isFinite(videoEl.currentTime)
          ? Math.round(videoEl.currentTime * 100) / 100
          : 2.0;
      state.capturingCover = true;
      const b16 = $('btnCapture16x9');
      const b34 = $('btnCapture3x4');
      if (b16) {
        b16.disabled = true;
        b16.textContent = '截帧中…';
      }
      if (b34) {
        b34.disabled = true;
        b34.textContent = '截帧中…';
      }
      try {
        const res = await apiFetch(`/api/projects/${encodeURIComponent(state.currentSlug)}/capture-cover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoAssetId: videoAsset.id,
            timestampSec: ts,
            targetAspect,
            platformId: pid,
          }),
        });
        if (!res.ok || !res.data?.ok) {
          toast(res.data?.error || '截帧失败，请重试');
        } else {
          state.project = res.data.project;
          state.platforms = res.data.platforms;
          state.validation = res.data.validation;
          state.coverCacheBust = Date.now();
          clearStaleRowState(pid);
          toast(`已截取第 ${ts.toFixed(1)} 秒画面设为 ${targetAspect} 封面 ✓`);
        }
      } finally {
        state.capturingCover = false;
        renderAll();
        const restoredVideo = $('platformVideo');
        if (restoredVideo && ts > 0) {
          const restoreTime = () => {
            try {
              restoredVideo.currentTime = ts;
            } catch {
              // 忽略尚未就绪的 seek 异常
            }
          };
          if (restoredVideo.readyState >= 1) restoreTime();
          else restoredVideo.addEventListener('loadedmetadata', restoreTime, { once: true });
        }
      }
    });
  };
  bindCapture('btnCapture16x9', '16:9');
  bindCapture('btnCapture3x4', '3:4');

  const btnReplaceCover = $('btnReplaceCover');
  if (btnReplaceCover) {
    btnReplaceCover.addEventListener('click', () => {
      $('replaceCoverFileInput').value = '';
      $('replaceCoverFileInput').click();
    });
  }

  const scheduleSave = () => {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => persistCurrentPlatforms(), 280);
  };
  const saveOnBlur = () => {
    clearTimeout(state.saveTimer);
    setTimeout(() => persistCurrentPlatforms(), 20);
  };

  const titleInput = $('fieldTitle');
  if (titleInput) {
    titleInput.addEventListener('blur', saveOnBlur);
    titleInput.addEventListener('input', () => {
      state.platforms[pid].title = titleInput.value;
      clearStaleRowState(pid);
      const len = countChars(titleInput.value);
      const limit = PLATFORM_META[pid].titleLimit;
      const counter = $('titleCounter');
      if (counter) {
        counter.textContent = `${len} / ${limit} 字${len > limit ? '（超限拦截）' : ''}`;
        counter.classList.toggle('over', len > limit);
      }
      scheduleSave();
    });
  }

  const descInput = $('fieldDesc');
  if (descInput) {
    descInput.addEventListener('blur', saveOnBlur);
    descInput.addEventListener('input', () => {
      state.platforms[pid].description = descInput.value;
      clearStaleRowState(pid);
      const counter = $('descCounter');
      if (counter) {
        if (pid === 'x') {
          const w = countXWeightedChars(descInput.value);
          const hasUrl = /https?:\/\/[^\s]+/i.test(descInput.value);
          counter.textContent = `加权 ${w} / 280 字符 · ${hasUrl ? '含外链（建议挪一楼）' : '0 外链 ✓'}`;
          counter.classList.toggle('warn', w > 280 || hasUrl);
        } else {
          counter.textContent = `${countChars(descInput.value)} 字`;
        }
      }
      scheduleSave();
    });
  }

  const tagsInput = $('fieldTags');
  if (tagsInput) {
    tagsInput.addEventListener('blur', saveOnBlur);
    tagsInput.addEventListener('input', () => {
      state.platforms[pid].tags = tagsInput.value
        .split(/[,，\n]/)
        .map((s) => s.trim().replace(/^#+/, ''))
        .filter(Boolean);
      clearStaleRowState(pid);
      scheduleSave();
    });
  }

  const biliCat = $('fieldBiliCategory');
  if (biliCat) {
    biliCat.addEventListener('change', () => {
      state.platforms.bilibili.category = biliCat.value;
      clearStaleRowState('bilibili');
      persistCurrentPlatforms();
    });
  }
  const biliOrig = $('fieldBiliOriginal');
  if (biliOrig) {
    biliOrig.addEventListener('change', () => {
      state.platforms.bilibili.original = biliOrig.value === 'true';
      clearStaleRowState('bilibili');
      persistCurrentPlatforms();
    });
  }
  const ytProtect = $('fieldYtProtectTitle');
  if (ytProtect) {
    ytProtect.addEventListener('change', () => {
      state.platforms.youtube.appendTagsToTitle = !ytProtect.checked;
      clearStaleRowState('youtube');
      persistCurrentPlatforms();
    });
  }
  const xThread = $('fieldXThread');
  if (xThread) {
    xThread.addEventListener('blur', saveOnBlur);
    xThread.addEventListener('input', () => {
      state.platforms.x.thread = xThread.value
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
      clearStaleRowState('x');
      scheduleSave();
    });
  }

  const btnCopyXThread = $('btnCopyXThread');
  if (btnCopyXThread) {
    btnCopyXThread.addEventListener('click', () => {
      const txt = (state.platforms.x.thread || []).join('\n\n');
      copyText(txt, '一楼跟帖文案');
    });
  }

  const btnCopyTitleDesc = $('btnCopyTitleDesc');
  if (btnCopyTitleDesc) {
    btnCopyTitleDesc.addEventListener('click', () => {
      const entry = state.platforms[pid] || {};
      const parts = [];
      if (pid !== 'x' && entry.title) parts.push(entry.title);
      if (entry.description) parts.push(entry.description);
      copyText(parts.join('\n\n'), `${PLATFORM_META[pid].name}标题简介`);
    });
  }

  const btnCopyVideoPath = $('btnCopyVideoPath');
  if (btnCopyVideoPath && videoAsset) {
    btnCopyVideoPath.addEventListener('click', () => copyText(videoAsset.filePath, '视频本机路径'));
  }

  const btnCopyCoverPath = $('btnCopyCoverPath');
  if (btnCopyCoverPath && coverAsset) {
    btnCopyCoverPath.addEventListener('click', () => copyText(coverAsset.filePath, '封面本机路径'));
  }

  const btnCopySrtPath = $('btnCopySrtPath');
  if (btnCopySrtPath && state.project.subtitlePath) {
    btnCopySrtPath.addEventListener('click', () => copyText(state.project.subtitlePath, '字幕 .srt 路径'));
  }
}

async function persistCurrentPlatforms() {
  const revision = selection;
  if (!state.currentSlug || !state.platforms) return;
  const activeEl = document.activeElement;
  const activeId = activeEl && activeEl.id ? activeEl.id : null;
  const selStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
  const selEnd = activeEl && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

  const res = await apiFetch(`/api/projects/${encodeURIComponent(state.currentSlug)}/platforms`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      privacyConfirmed: Boolean($('privacyGate').checked),
      platforms: state.platforms,
    }),
  });
  if (selection!==revision) return false;
  if (res.ok && res.data?.ok) {
    state.project = res.data.project;
    state.platforms = res.data.platforms;
    state.validation = res.data.validation;
    renderBanners();
    renderLists();
    renderTabs();
    // 若焦点不在输入框内才重绘详情，防止打断中文输入法组合；在输入框内仅刷新底部提示区
    const isTyping = activeId === 'fieldTitle' || activeId === 'fieldDesc' || activeId === 'fieldTags' || activeId === 'fieldXThread';
    if (!isTyping) {
      renderDetail();
    } else if (state.currentTab === 'x') {
      const hasUrl = /https?:\/\/[^\s]+/i.test(state.platforms.x.description || '');
      const existingBar = $('xUrlWarnBar');
      if (hasUrl && !existingBar) {
        renderDetail();
        const restored = $(activeId);
        if (restored) {
          restored.focus();
          if (selStart !== null && selEnd !== null) restored.setSelectionRange(selStart, selEnd);
        }
      } else if (!hasUrl && existingBar) {
        existingBar.remove();
      }
    }
  }
  return Boolean(res.ok && res.data?.ok);
}

function renderAll() {
  const hasProject = Boolean(state.project);
  $('emptyState').classList.toggle('show', !hasProject);
  $('mainLayout').classList.toggle('show', hasProject);
  renderProjectSelect();
  renderHeaderPills();
  renderBanners();
  if (!hasProject) return;
  $('privacyGate').checked = Boolean(state.project.privacyConfirmed);
  renderAssetOverview();
  renderLists();
  renderTabs();
  renderDetail();
}

let selection = 0, displayed = 0;
async function loadProjectBySlug(slug) {
  const revision = ++selection;
  clearTimeout(state.saveTimer);
  showMobile(null);
  const res = await apiFetch(`/api/projects/${encodeURIComponent(slug)}`);
  if (!res.ok || !res.data?.ok) {
    toast(res.data?.error || '加载项目失败');
    return;
  }
  if (selection!==revision) return;
  displayed = revision;
  state.currentSlug = slug;
  state.project = res.data.project;
  state.platforms = res.data.platforms;
  state.validation = res.data.validation;
  state.rowState = {};
  renderAll();
}

async function refreshProjectsAndLoad(preferredSlug = null) {
  const res = await apiFetch('/api/projects');
  state.projects = res.ok && Array.isArray(res.data?.projects) ? res.data.projects : [];
  if (state.projects.length === 0) {
    state.currentSlug = null;
    state.project = null;
    state.platforms = null;
    state.validation = null;
    renderAll();
    return;
  }
  const targetSlug =
    preferredSlug && state.projects.some((p) => p.slug === preferredSlug)
      ? preferredSlug
      : state.currentSlug && state.projects.some((p) => p.slug === state.currentSlug)
        ? state.currentSlug
        : state.projects[0].slug;
  await loadProjectBySlug(targetSlug);
}

async function pushSinglePlatform(pid) {
  if (state.rowState[pid]?.type === 'run') {
    return false;
  }
  if (!$('privacyGate').checked) {
    toast('请先勾选左侧「隐私与发布安全总闸」');
    return false;
  }
  const revision = selection;
  if (pid==='xiaohongshu' && displayed!==selection) return false;
  if (pid==='xiaohongshu') showMobile(null);
  const saved = await persistCurrentPlatforms().catch(()=>false);
  if (selection!==revision) return false;
  if (pid === 'xiaohongshu' && !saved) { toast('内容尚未保存，请重试'); return false; }

  const meta = PLATFORM_META[pid];
  const confirmedPrivacyCheck = Boolean($('privacyGate').checked);

  if (pid === 'xiaohongshu') {
    showMobile(null);
    const slug = state.currentSlug;
    state.rowState[pid] = {type:'run',text:'正在推送到手机…'};
    renderLists();
    const prep = await apiFetch('/api/projects/'+encodeURIComponent(slug)+'/mobile-push',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmedPrivacyCheck}),
    }).catch(()=>({ok:false,data:{error:'无法连接本机工作台'}}));
    if (selection!==revision || state.currentSlug!==slug) return false;
    const ok = Boolean(prep.ok && prep.data?.url);
    if (ok) showMobile(prep.data);
    state.rowState[pid] = ok ? {type:'ok',text:'手机取件 ✓'} : {type:'err',text:prep.data?.error || '推送失败'};
    renderLists();
    renderTabs();
    return ok;
  }

  // 其余 5 站走 MultiPost 1.5.3 协议
  state.rowState[pid] = { type: 'run', text: `正在经 MultiPost 上传 ${meta.aspect} 成片…` };
  renderLists();
  renderTabs();

  const prep = await apiFetch(`/api/projects/${encodeURIComponent(state.currentSlug)}/prepare-multipost`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      platform: pid,
      confirmedPrivacyCheck,
      isAutoPublish: false,
    }),
  });

  if (!prep.ok || !prep.data?.syncData) {
    state.rowState[pid] = { type: 'err', text: prep.data?.error || '校验拦截，未推送' };
    renderLists();
    renderTabs();
    return false;
  }

  if (prep.data.syncData.isAutoPublish !== false) {
    state.rowState[pid] = { type: 'err', text: '安全拦截：严禁自动公开发布' };
    renderLists();
    renderTabs();
    return false;
  }

  const resp = await callMultiPostExtension(MULTIPOST_ACTIONS.PUBLISH, prep.data.syncData, 10000);
  if (resp.ok) {
    state.rowState[pid] = {
      type: 'ok',
      text: '已进待发页 ✓（已上传视频并填好文案，请到刚打开的页面核对封面/声明后手动发布）',
    };
    renderLists();
    renderTabs();
    return true;
  }

  const errText =
    resp.code === 403
      ? 'MultiPost 尚未授权信任本机地址，请点顶部 MultiPost 胶囊授权后点重试'
      : resp.timeout
        ? 'MultiPost 扩展未响应，请确认在已装插件的 Chrome 打开本页后点重试'
        : resp.message || `${meta.name}推送失败，请点重试`;

  state.rowState[pid] = { type: 'err', text: errText };
  renderLists();
  renderTabs();
  return false;
}

async function runPushQueue() {
  if (state.queueRunning) return;
  if (!$('privacyGate').checked) {
    toast('请先勾选左侧「隐私与发布安全总闸」');
    return;
  }
  await persistCurrentPlatforms();
  if (!state.validation?.privacyClean) {
    toast('检测到隐私残留，已硬拦截推送');
    return;
  }

  const targets = PLATFORM_ORDER.filter(
    (pid) => state.checked[pid] && state.validation?.platforms?.[pid]?.valid,
  );
  if (targets.length === 0) {
    toast('没有可推送的合规已勾选平台');
    return;
  }

  state.queueRunning = true;
  state.queueAborted = false;
  state.queueDone = 0;
  state.queueTotal = targets.length;
  for (const pid of targets) {
    state.rowState[pid] = { type: 'wait', text: '排队等待中…' };
  }
  renderLists();
  renderTabs();

  const intervalMs =
    typeof window.__VIDEO_PUB_QUEUE_INTERVAL_MS__ === 'number' && window.__VIDEO_PUB_QUEUE_INTERVAL_MS__ >= 0
      ? window.__VIDEO_PUB_QUEUE_INTERVAL_MS__
      : 2500;

  let okCount = 0;
  let failCount = 0;

  for (let i = 0; i < targets.length; i += 1) {
    const pid = targets[i];
    if (state.queueAborted) {
      state.rowState[pid] = { type: 'aborted', text: '已中止（未触发）' };
      continue;
    }

    const ok = await pushSinglePlatform(pid);
    state.queueDone += 1;
    if (ok) okCount += 1;
    else failCount += 1;
    renderLists();

    if (i < targets.length - 1 && !state.queueAborted && intervalMs > 0) {
      await new Promise((resolve) => {
        const start = Date.now();
        const tick = () => {
          if (state.queueAborted || Date.now() - start >= intervalMs) {
            resolve();
          } else {
            setTimeout(tick, 100);
          }
        };
        tick();
      });
    }
  }

  if (state.queueAborted) {
    for (const pid of targets) {
      if (state.rowState[pid]?.type === 'wait') {
        state.rowState[pid] = { type: 'aborted', text: '已中止（未触发）' };
      }
    }
  }

  state.queueRunning = false;
  renderLists();
  renderTabs();

  if (state.queueAborted) {
    toast('已中止后续队列，已打开的待发页不受影响');
  } else if (failCount === 0) {
    toast(`全部 ${okCount} 个平台已推入待发页（均未自动发布）✓`);
  } else {
    toast(`队列结束：${okCount} 站已进待发页，${failCount} 站需点行内重试`);
  }
}

async function openImportStudioModal() {
  openModal('importModal');
  const listEl = $('studioBundleList');
  listEl.innerHTML = '<div class="muted">正在扫描视频工坊成片包…</div>';
  const res = await apiFetch('/api/studio/bundles');
  if (!res.ok || !res.data?.ok) {
    listEl.innerHTML = '<div class="notice-box notice-err">扫描视频工坊失败，请稍后重试</div>';
    return;
  }
  const bundles = res.data.bundles || [];
  if (bundles.length === 0) {
    listEl.innerHTML = '<div class="notice-box">未在视频工坊输出目录发现 publish_bundle.json 成片包。</div>';
    return;
  }
  listEl.innerHTML = bundles
    .map((b) => {
      const tags = [
        b.hasPortraitVideo ? '竖屏 9:16' : null,
        b.hasLandscapeVideo ? '横屏 16:9' : null,
        b.hasCover3x4 ? '3:4 封面' : null,
        b.hasSubtitle ? '字幕' : null,
      ]
        .filter(Boolean)
        .join(' + ');
      return `
        <div class="bundle-item">
          <div>
            <strong>${escapeHtml(b.topic)}</strong>
            <div class="muted">${Number(b.durationSec || 0).toFixed(1)} 秒 · ${escapeHtml(tags || '成片包')} · ${escapeHtml(b.dirName)}</div>
          </div>
          <button class="btn btn-primary btn-sm" data-import-bundle="${escapeHtml(b.bundleDir)}">只读导入</button>
        </div>
      `;
    })
    .join('');
}

async function handleImportBundle(bundleDir, btnEl) {
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '导入中…';
  }
  const res = await apiFetch('/api/studio/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleDir }),
  });
  if (!res.ok || !res.data?.ok) {
    toast(res.data?.error || '只读导入失败');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = '只读导入';
    }
    return;
  }
  closeModal('importModal');
  await refreshProjectsAndLoad(res.data.project.slug);
  showOkBanner('只读引用导入成功，未改动原成片目录，六端文案与画幅已自动配好。');
  toast('只读引用导入成功 ✓');
}

function switchLocalModalTab(tab) {
  state.localModalTab = tab;
  $('tabLocalUpload').className = `btn btn-sm ${tab === 'upload' ? 'btn-primary' : ''}`;
  $('tabLocalPath').className = `btn btn-sm ${tab === 'path' ? 'btn-primary' : ''}`;
  $('localPanelUpload').style.display = tab === 'upload' ? 'block' : 'none';
  $('localPanelPath').style.display = tab === 'path' ? 'block' : 'none';
  $('localModalErr').style.display = 'none';
}

function showLocalModalErr(msg) {
  const box = $('localModalErr');
  box.textContent = msg;
  box.style.display = 'block';
}

async function handleCreateLocalProject() {
  $('localModalErr').style.display = 'none';
  const btn = $('btnCreateLocal');
  const name = $('localProjectName').value.trim() || '本地视频分发';

  btn.disabled = true;
  btn.textContent = '创建并体检中…';

  try {
    if (state.localModalTab === 'path') {
      const videoPath = $('localSinglePath').value.trim();
      const portraitVideoPath = $('localPortraitPath').value.trim();
      const landscapeVideoPath = $('localLandscapePath').value.trim();
      if (!videoPath && !portraitVideoPath && !landscapeVideoPath) {
        showLocalModalErr('请至少填写 1 个本机视频绝对路径');
        return;
      }
      const res = await apiFetch('/api/projects/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, videoPath, portraitVideoPath, landscapeVideoPath }),
      });
      if (!res.ok || !res.data?.ok) {
        showLocalModalErr(res.data?.error || '创建失败，请检查文件路径');
        return;
      }
      closeModal('newLocalModal');
      await refreshProjectsAndLoad(res.data.project.slug);
      toast('已创建本地视频项目并完成体检 ✓');
      return;
    }

    // 拖放 / 点选文件流式上传模式
    const files = state.selectedUploadFiles;
    if (!files || files.length === 0) {
      showLocalModalErr('请先拖入或选择至少 1 个本地视频文件');
      return;
    }
    const initRes = await apiFetch('/api/projects/local', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, allowEmpty: true }),
    });
    if (!initRes.ok || !initRes.data?.ok) {
      showLocalModalErr(initRes.data?.error || '初始化本地项目失败');
      return;
    }
    const slug = initRes.data.project.slug;

    for (const file of files) {
      const up = await apiFetch(
        `/api/projects/${encodeURIComponent(slug)}/upload-asset?filename=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        },
      );
      if (!up.ok || !up.data?.ok) {
        showLocalModalErr(up.data?.error || `上传视频 ${file.name} 失败`);
        return;
      }
    }

    const coverInput = $('localCoverInput');
    if (coverInput.files && coverInput.files[0]) {
      const cf = coverInput.files[0];
      await apiFetch(
        `/api/projects/${encodeURIComponent(slug)}/upload-asset?filename=${encodeURIComponent(cf.name)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: cf,
        },
      );
    }

    state.selectedUploadFiles = [];
    $('selectedUploadList').textContent = '尚未选择视频文件';
    closeModal('newLocalModal');
    await refreshProjectsAndLoad(slug);
    toast('本地视频已上传并完成体检 ✓');
  } finally {
    btn.disabled = false;
    btn.textContent = '创建并体检';
  }
}

function bindGlobalEvents() {
  $('projectSelect').addEventListener('change', (e) => {
    if (e.target.value) loadProjectBySlug(e.target.value);
  });

  $('btnOpenImport').addEventListener('click', openImportStudioModal);
  $('btnEmptyImport').addEventListener('click', openImportStudioModal);
  $('pillStudio').addEventListener('click', openImportStudioModal);
  $('btnRefreshBundles').addEventListener('click', openImportStudioModal);

  const openNewLocal = () => {
    $('localModalErr').style.display = 'none';
    openModal('newLocalModal');
  };
  $('btnOpenNewLocal').addEventListener('click', openNewLocal);
  $('btnEmptyNewLocal').addEventListener('click', openNewLocal);

  $('pillTools').addEventListener('click', () => {
    const t = state.health?.tools;
    toast(t?.allReady ? 'ffprobe / ffmpeg / sips 均已就绪 ✓' : '请检查本机 ffprobe / ffmpeg 安装状态');
  });
  $('pillMp').addEventListener('click', () => openModal('mpModal'));

  $('btnDismissOk').addEventListener('click', () => $('okBanner').classList.remove('show'));
  $('btnLocateError').addEventListener('click', () => {
    const target = $('btnLocateError').dataset.targetTab;
    if (target && PLATFORM_META[target]) {
      state.currentTab = target;
      renderLists();
      renderTabs();
      renderDetail();
    }
  });

  $('privacyGate').addEventListener('change', () => {
    if (state.project) state.project.privacyConfirmed = $('privacyGate').checked;
    renderLists();
    persistCurrentPlatforms();
  });

  $('btnPushAll').addEventListener('click', runPushQueue);
  $('btnAbortQueue').addEventListener('click', () => {
    state.queueAborted = true;
    toast('正在中止后续队列…');
  });

  // 左栏平台勾选、切换与单推事件代理
  const onListClick = (e) => {
    const pushBtn = e.target.closest('[data-push-one]');
    if (pushBtn) {
      e.stopPropagation();
      pushSinglePlatform(pushBtn.dataset.pushOne);
      return;
    }
    const chk = e.target.closest('[data-check-platform]');
    if (chk) {
      e.stopPropagation();
      state.checked[chk.dataset.checkPlatform] = chk.checked;
      renderLists();
      return;
    }
    const row = e.target.closest('[data-select-tab]');
    if (row) {
      state.currentTab = row.dataset.selectTab;
      renderLists();
      renderTabs();
      renderDetail();
    }
  };
  $('cnPlatformList').addEventListener('click', onListClick);
  $('intlPlatformList').addEventListener('click', onListClick);

  $('platformTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (!tab) return;
    state.currentTab = tab.dataset.tab;
    renderLists();
    renderTabs();
    renderDetail();
  });

  // 弹窗关闭按钮
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-mask').forEach((mask) => {
    mask.addEventListener('click', (e) => {
      if (e.target === mask) mask.classList.remove('show');
    });
  });

  // 视频工坊导入点击代理
  $('studioBundleList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-import-bundle]');
    if (btn) handleImportBundle(btn.dataset.importBundle, btn);
  });

  // 新建本地视频弹窗切换与拖放
  document.querySelectorAll('[data-local-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchLocalModalTab(btn.dataset.localTab));
  });
  const dropZone = $('localDropZone');
  const fileInput = $('localFileInput');
  const setSelectedFiles = (fileList) => {
    state.selectedUploadFiles = Array.from(fileList || []);
    $('selectedUploadList').textContent =
      state.selectedUploadFiles.length > 0
        ? `已选 ${state.selectedUploadFiles.length} 个文件：${state.selectedUploadFiles.map((f) => `${f.name} (${formatBytes(f.size)})`).join('，')}`
        : '尚未选择视频文件';
  };
  dropZone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => setSelectedFiles(fileInput.files));
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files) setSelectedFiles(e.dataTransfer.files);
  });
  $('btnCreateLocal').addEventListener('click', handleCreateLocalProject);

  // 替换本地封面
  $('replaceCoverFileInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !state.currentSlug) return;
    const pid = state.currentTab;
    const role = PLATFORM_META[pid].aspect === '9:16' ? 'cover_3x4' : 'cover_16x9';
    const res = await apiFetch(
      `/api/projects/${encodeURIComponent(state.currentSlug)}/upload-asset?filename=${encodeURIComponent(file.name)}&role=${role}&platformId=${pid}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      },
    );
    if (res.ok && res.data?.ok) {
      state.project = res.data.project;
      state.platforms = res.data.platforms;
      state.validation = res.data.validation;
      state.coverCacheBust = Date.now();
      clearStaleRowState(pid);
      renderAll();
      toast(`已替换 ${PLATFORM_META[pid].name} 本地封面 ✓`);
    } else {
      toast(res.data?.error || '替换封面失败');
    }
  });

  // MultiPost 授权与重检（用户确认授权弹窗耗时较长，超时放宽至 60 秒）
  $('btnRequestMpTrust').addEventListener('click', async () => {
    const btn = $('btnRequestMpTrust');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = '等待 MultiPost 确认授权…';
    toast('已发起本机域名信任申请，请在弹出的 MultiPost 窗口点击确认…');
    try {
      const resp = await callMultiPostExtension(MULTIPOST_ACTIONS.REQUEST_TRUST_DOMAIN, undefined, 60000);
      if (resp.ok) {
        await refreshConnectorStatuses();
        if (state.multipost.connected) {
          closeModal('mpModal');
          toast('MultiPost 已完成本机域名信任授权 ✓');
        } else {
          toast('已提交信任申请，若刚点击确认可再点一下「重新检测」');
        }
      } else if (resp.timeout) {
        toast('等待授权确认超时（60 秒），如已确认请点「重新检测」');
      } else {
        toast('未检测到 MultiPost 响应，请确认在已安装 MultiPost 的 Chrome 中打开');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '一键申请信任本机域名';
    }
  });
  $('btnRecheckMp').addEventListener('click', async () => {
    await refreshConnectorStatuses();
    if (state.multipost.connected) {
      closeModal('mpModal');
      toast('MultiPost 已连通（5 站就绪）✓');
    } else {
      toast(state.multipost.message);
    }
  });
}

async function boot() {
  bindGlobalEvents();
  const healthRes = await apiFetch('/api/health');
  if (healthRes.ok && healthRes.data) {
    state.health = healthRes.data;
  }
  await refreshProjectsAndLoad();
  await refreshConnectorStatuses();
}


function showMobile(data) {
  const box = $('mobileResult');
  box.replaceChildren();
  if (!data) return;
  const link = document.createElement('a'), copy = document.createElement('button');
  link.href = link.textContent = data.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  copy.type = 'button';
  copy.textContent = '复制私密链接';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(data.url); copy.textContent='已复制'; }
    catch { copy.textContent='请手动复制上方链接'; }
  };
  box.append(link,document.createElement('br'),copy);
  if (data.qr) {
    const img = document.createElement('img');
    img.width = 200;
    img.alt = '手机扫码取件';
    img.src = data.qr;
    box.append(document.createElement('br'),img);
  } else box.append('二维码生成失败，请复制链接');
}
boot();
