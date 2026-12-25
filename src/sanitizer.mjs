/**
 * 双层隐私脱敏与残留硬拦截引擎（零外部依赖）
 * - 第一层：sanitizeText / createSanitizerSession（自动脱敏替换并保留打码对照表）
 * - 第二层：scanResiduals / scanProjectResiduals（六平台全字段强扫描，命中即后端 400 硬拦截）
 */

const SAFE_USERNAMES = new Set(['demo', 'example', 'user', 'ubuntu', 'runner', 'admin']);

// 识别和替换共用同一套规则。其他私有域名可通过 PRIVATE_DOMAINS 补充。
function privateHostPattern() {
  return /\b([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.(?:internal\.test|synology\.me|quickconnect\.to|ddns\.net|oicp\.net|vicp\.fun|home\.arpa))\b/gi;
}

const DEFAULT_WHITELIST_DOMAINS = [
  'example.com',
  'nas.example.com',
  'blog.example.com',
  'demo.local',
  'localhost',
  'github.com',
  'raw.githubusercontent.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'youtu.be',
  'bilibili.com',
  'douyin.com',
  'xiaohongshu.com',
  'creator.xiaohongshu.com',
  'channels.weixin.qq.com',
  'multipost.app',
];

function parseCsvList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSafeIpv4(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 127 && b === 0 && c === 0) return true;
  if (a === 0 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

export function isPrivateLanIpv4(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isWhitelistedDomain(domain, whitelistSet) {
  const lower = String(domain || '').toLowerCase().replace(/\.$/, '');
  if (!lower) return false;
  if (whitelistSet.has(lower)) return true;
  for (const allowed of whitelistSet) {
    if (lower === allowed || lower.endsWith(`.${allowed}`)) {
      return true;
    }
  }
  return false;
}

export function maskSensitiveSample(raw, category = 'custom') {
  const s = String(raw || '');
  if (!s) return '***';

  if (category === 'path') {
    const m = s.match(/^(\/(?:Users|home)\/|[A-Za-z]:\\Users\\)([^/\\]+)(.*)$/);
    if (m) {
      const prefix = m[1];
      const user = m[2];
      const head = user.slice(0, Math.min(2, Math.max(1, user.length - 2)));
      return `${prefix}${head}***`;
    }
  }

  if (category === 'ipv4') {
    const parts = s.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.***.***`;
    }
  }

  if (category === 'domain') {
    const parts = s.split('.');
    if (parts.length >= 2) {
      const first = parts[0];
      const head = first.slice(0, Math.min(2, Math.max(1, first.length - 1)));
      return `${head}***.${parts.slice(1).join('.')}`;
    }
  }

  if (category === 'secret') {
    if (s.length <= 8) return '***';
    return `${s.slice(0, 5)}***`;
  }

  if (category === 'order') {
    return `${s.slice(0, 4)}****`;
  }

  if (category === 'email') {
    const [u, d] = s.split('@');
    return `${(u || '').slice(0, 2)}***@${d ? `${d.slice(0, 2)}***` : '***'}`;
  }

  if (category === 'phone') {
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }

  if (s.length <= 4) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 3)}***`;
}

export function buildSanitizerConfig(envValues = {}, options = {}) {
  const whitelistSet = new Set(DEFAULT_WHITELIST_DOMAINS);
  for (const d of parseCsvList(envValues.PUBLIC_WHITELIST_DOMAINS)) {
    whitelistSet.add(d.toLowerCase());
  }
  for (const d of options.whitelistDomains || []) {
    if (d) whitelistSet.add(String(d).toLowerCase());
  }

  const customPairs = [];
  const rawTerms = [...parseCsvList(envValues.PRIVATE_TERMS), ...(options.privateTerms || [])];
  for (const item of rawTerms) {
    if (typeof item === 'string') {
      const [orig, rep] = item.split('=>').map((x) => x.trim());
      if (orig) customPairs.push({ original: orig, replacement: rep || '[已脱敏]', category: 'custom' });
    } else if (item && item.original) {
      customPairs.push({
        original: String(item.original).trim(),
        replacement: String(item.replacement || '[已脱敏]').trim(),
        category: item.category || 'custom',
      });
    }
  }

  const privateDomains = [
    ...parseCsvList(envValues.PRIVATE_DOMAINS ?? process.env.PRIVATE_DOMAINS),
    ...(options.privateDomains || []),
  ].filter((d) => !isWhitelistedDomain(d, whitelistSet));

  const privateIps = [...parseCsvList(envValues.PRIVATE_IPS), ...(options.privateIps || [])].filter(
    (ip) => !isSafeIpv4(ip),
  );

  const privateUsernames = [
    ...parseCsvList(envValues.PRIVATE_USERNAMES),
    ...(options.privateUsernames || []),
  ].filter((u) => u && !SAFE_USERNAMES.has(u.toLowerCase()));

  return {
    whitelistSet,
    customPairs,
    privateDomains,
    privateIps,
    privateUsernames,
  };
}

export function createSanitizerSession(envValues = {}, options = {}) {
  const cfg = buildSanitizerConfig(envValues, options);
  const ipMap = new Map();
  const lanIpMap = new Map();
  const ipv6Map = new Map();
  let publicIpCounter = 10;
  let lanIpCounter = 10;
  let ipv6Counter = 1;
  const ledger = new Map();

  function record(original, replacement, category) {
    const maskedOriginal = maskSensitiveSample(original, category);
    const key = `${category}|${maskedOriginal}|${replacement}`;
    const existing = ledger.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      ledger.set(key, { maskedOriginal, replacement, category, count: 1 });
    }
  }

  function mapIpv4(ip) {
    if (isPrivateLanIpv4(ip)) {
      if (!lanIpMap.has(ip)) {
        lanIpMap.set(ip, `192.0.2.${lanIpCounter}`);
        lanIpCounter = lanIpCounter < 240 ? lanIpCounter + 1 : 240;
      }
      return lanIpMap.get(ip);
    }
    if (!ipMap.has(ip)) {
      ipMap.set(ip, `203.0.113.${publicIpCounter}`);
      publicIpCounter = publicIpCounter < 240 ? publicIpCounter + 1 : 240;
    }
    return ipMap.get(ip);
  }

  function sanitizeText(input) {
    if (typeof input !== 'string' || !input) return input ?? '';
    let text = input;

    for (const pair of [...cfg.customPairs].sort((a, b) => b.original.length - a.original.length)) {
      if (!pair.original || isWhitelistedDomain(pair.original, cfg.whitelistSet)) continue;
      const re = new RegExp(escapeRegExp(pair.original), 'g');
      text = text.replace(re, (match) => {
        record(match, pair.replacement, pair.category);
        return pair.replacement;
      });
    }

    for (const domain of [...cfg.privateDomains].sort((a, b) => b.length - a.length)) {
      const re = new RegExp(escapeRegExp(domain), 'gi');
      text = text.replace(re, (match) => {
        record(match, 'nas.example.com', 'domain');
        return 'nas.example.com';
      });
    }

    for (const ip of [...cfg.privateIps].sort((a, b) => b.length - a.length)) {
      const re = new RegExp(`(?<![\\d.])${escapeRegExp(ip)}(?![\\d.])`, 'g');
      text = text.replace(re, (match) => {
        const rep = mapIpv4(match);
        record(match, rep, 'ipv4');
        return rep;
      });
    }

    for (const uname of cfg.privateUsernames) {
      const reUnix = new RegExp(`(\\/(?:Users|home)\\/)${escapeRegExp(uname)}(?=[/\\\\\\s"'\\)\`]|$)`, 'g');
      text = text.replace(reUnix, (match, prefix) => {
        const rep = `${prefix}demo`;
        record(match, rep, 'path');
        return rep;
      });
    }

    text = text.replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      () => {
        record('PRIVATE_KEY_BLOCK', '<REDACTED_PRIVATE_KEY>', 'secret');
        return '<REDACTED_PRIVATE_KEY>';
      },
    );

    const secretRules = [
      { re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g, rep: '<REDACTED_API_KEY>' },
      { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g, rep: '<REDACTED_TOKEN>' },
      { re: /\bgithub_pat_[A-Za-z0-9_]{12,}\b/g, rep: '<REDACTED_TOKEN>' },
      { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, rep: '<REDACTED_TOKEN>' },
      { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, rep: '<REDACTED_API_KEY>' },
      { re: /\bAKIA[0-9A-Z]{16}\b/g, rep: '<REDACTED_ACCESS_KEY>' },
      { re: /\bBearer\s+(?!<REDACTED)[A-Za-z0-9._~+/=-]{8,}\b/g, rep: 'Bearer <REDACTED_TOKEN>' },
    ];
    for (const rule of secretRules) {
      text = text.replace(rule.re, (match) => {
        record(match, rule.rep, 'secret');
        return rule.rep;
      });
    }

    text = text.replace(
      privateHostPattern(),
      (match) => {
        if (isWhitelistedDomain(match, cfg.whitelistSet)) return match;
        record(match, 'nas.example.com', 'domain');
        return 'nas.example.com';
      },
    );

    text = text.replace(/(\/(?:Users|home)\/)([A-Za-z0-9._-]+)/g, (match, prefix, username) => {
      if (SAFE_USERNAMES.has(username.toLowerCase())) return match;
      const rep = `${prefix}demo`;
      record(match, rep, 'path');
      return rep;
    });
    text = text.replace(/([A-Za-z]:\\Users\\)([A-Za-z0-9._-]+)/g, (match, prefix, username) => {
      if (SAFE_USERNAMES.has(username.toLowerCase())) return match;
      const rep = `${prefix}demo`;
      record(match, rep, 'path');
      return rep;
    });

    text = text.replace(/(?<![A-Za-z0-9_.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/g, (match) => {
      if (isSafeIpv4(match)) return match;
      const rep = mapIpv4(match);
      record(match, rep, 'ipv4');
      return rep;
    });

    text = text.replace(
      /\b((?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){2,5}:[0-9a-fA-F]{1,4})\b/g,
      (match) => {
        const lower = match.toLowerCase();
        if (lower.startsWith('2001:db8:') || lower === '::1') return match;
        if (!ipv6Map.has(lower)) {
          ipv6Map.set(lower, `2001:db8::${ipv6Counter}`);
          ipv6Counter += 1;
        }
        const rep = ipv6Map.get(lower);
        record(match, rep, 'ipv6');
        return rep;
      },
    );

    text = text.replace(/\bE[A-Z]?\d{8,10}\b/g, (match) => {
      if (/^E0+$/.test(match)) return match;
      record(match, 'E000000000', 'order');
      return 'E000000000';
    });

    text = text.replace(/\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (match, domain) => {
      if (isWhitelistedDomain(domain, cfg.whitelistSet)) return match;
      record(match, 'user@example.com', 'email');
      return 'user@example.com';
    });

    text = text.replace(/(?<!\d)(1[3-9]\d{9})(?!\d)/g, (match) => {
      if (match === '13800138000') return match;
      record(match, '13800138000', 'phone');
      return '13800138000';
    });

    return text;
  }

  function getReport() {
    const replacements = [...ledger.values()].sort((a, b) => b.count - a.count);
    return {
      totalReplacements: replacements.reduce((sum, item) => sum + item.count, 0),
      replacements,
    };
  }

  return { config: cfg, sanitizeText, getReport };
}

export function sanitizeText(text, envValues = {}, options = {}) {
  const session = createSanitizerSession(envValues, options);
  return {
    text: session.sanitizeText(text),
    ...session.getReport(),
  };
}

export function scanResiduals(text, envValues = {}, options = {}) {
  const field = options.field || 'content';
  const platform = options.platform || null;
  const cfg = buildSanitizerConfig(envValues, options);
  const findings = [];
  if (typeof text !== 'string' || !text) {
    return { clean: true, count: 0, findings };
  }

  const lines = text.split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;

    for (const pair of cfg.customPairs) {
      if (!pair.original || isWhitelistedDomain(pair.original, cfg.whitelistSet)) continue;
      if (lineText.includes(pair.original)) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'custom',
          maskedSample: maskSensitiveSample(pair.original, 'custom'),
          reason: `${field}第 ${lineNo} 行命中私密词（${maskSensitiveSample(pair.original, 'custom')}）`,
          suggestion: `请替换为「${pair.replacement}」或删除敏感词`,
        });
      }
    }

    for (const domain of cfg.privateDomains) {
      if (lineText.toLowerCase().includes(domain.toLowerCase())) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'domain',
          maskedSample: maskSensitiveSample(domain, 'domain'),
          reason: `${field}第 ${lineNo} 行疑似残留私有域名 ${maskSensitiveSample(domain, 'domain')}`,
          suggestion: '请替换为公开占位域名 nas.example.com',
        });
      }
    }

    const ddnsRe = privateHostPattern();
    let m;
    while ((m = ddnsRe.exec(lineText)) !== null) {
      if (!isWhitelistedDomain(m[1], cfg.whitelistSet)) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'domain',
          maskedSample: maskSensitiveSample(m[1], 'domain'),
          reason: `${field}第 ${lineNo} 行疑似残留私有 NAS/DDNS 域名 ${maskSensitiveSample(m[1], 'domain')}`,
          suggestion: '请替换为 nas.example.com',
        });
      }
    }

    const ipv4Re = /(?<![A-Za-z0-9_.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/g;
    while ((m = ipv4Re.exec(lineText)) !== null) {
      if (!isSafeIpv4(m[1])) {
        const ipKind = isPrivateLanIpv4(m[1]) ? '内网 IP' : '公网 IP';
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'ipv4',
          maskedSample: maskSensitiveSample(m[1], 'ipv4'),
          reason: `${field}第 ${lineNo} 行疑似残留真实${ipKind} ${maskSensitiveSample(m[1], 'ipv4')}`,
          suggestion: '请替换为文档保留地址（如 192.0.2.10 或 203.0.113.10）',
        });
      }
    }

    const ipv6Re = /\b((?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){2,5}:[0-9a-fA-F]{1,4})\b/g;
    while ((m = ipv6Re.exec(lineText)) !== null) {
      const lower = m[1].toLowerCase();
      if (!lower.startsWith('2001:db8:') && lower !== '::1') {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'ipv6',
          maskedSample: maskSensitiveSample(m[1], 'ipv6'),
          reason: `${field}第 ${lineNo} 行疑似残留真实 IPv6 地址`,
          suggestion: '请替换为 2001:db8::1',
        });
      }
    }

    const pathRe = /(\/(?:Users|home)\/|[A-Za-z]:\\Users\\)([A-Za-z0-9._-]+)/g;
    while ((m = pathRe.exec(lineText)) !== null) {
      if (!SAFE_USERNAMES.has(m[2].toLowerCase())) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'path',
          maskedSample: maskSensitiveSample(m[0], 'path'),
          reason: `${field}第 ${lineNo} 行疑似残留本机真实路径 ${maskSensitiveSample(m[0], 'path')}`,
          suggestion: '请将用户名改为 /Users/demo 或去掉绝对路径',
        });
      }
    }

    const secretPatterns = [
      /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g,
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g,
      /\bgithub_pat_[A-Za-z0-9_]{12,}\b/g,
      /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
      /\bAIza[0-9A-Za-z_-]{20,}\b/g,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\bBearer\s+(?!<REDACTED)[A-Za-z0-9._~+/=-]{8,}\b/g,
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
    ];
    for (const sp of secretPatterns) {
      while ((m = sp.exec(lineText)) !== null) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'secret',
          maskedSample: maskSensitiveSample(m[0], 'secret'),
          reason: `${field}第 ${lineNo} 行疑似残留密钥或 Token ${maskSensitiveSample(m[0], 'secret')}`,
          suggestion: '请删除真实凭证或替换为 <REDACTED_TOKEN>',
        });
      }
    }

    const orderRe = /\bE[A-Z]?\d{8,10}\b/g;
    while ((m = orderRe.exec(lineText)) !== null) {
      if (!/^E0+$/.test(m[0])) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'order',
          maskedSample: maskSensitiveSample(m[0], 'order'),
          reason: `${field}第 ${lineNo} 行疑似残留订单号 ${maskSensitiveSample(m[0], 'order')}`,
          suggestion: '请替换为 E000000000 或删除订单号',
        });
      }
    }

    const emailRe = /\b([A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,}))\b/g;
    while ((m = emailRe.exec(lineText)) !== null) {
      if (!isWhitelistedDomain(m[2], cfg.whitelistSet)) {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'email',
          maskedSample: maskSensitiveSample(m[1], 'email'),
          reason: `${field}第 ${lineNo} 行疑似残留真实邮箱 ${maskSensitiveSample(m[1], 'email')}`,
          suggestion: '请替换为 user@example.com 或删除邮箱',
        });
      }
    }

    const phoneRe = /(?<!\d)(1[3-9]\d{9})(?!\d)/g;
    while ((m = phoneRe.exec(lineText)) !== null) {
      if (m[1] !== '13800138000') {
        findings.push({
          platform,
          field,
          line: lineNo,
          category: 'phone',
          maskedSample: maskSensitiveSample(m[1], 'phone'),
          reason: `${field}第 ${lineNo} 行疑似残留真实手机号 ${maskSensitiveSample(m[1], 'phone')}`,
          suggestion: '请删除手机号或替换为 13800138000',
        });
      }
    }
  });

  const dedup = [];
  const seen = new Set();
  for (const f of findings) {
    const k = `${f.platform}|${f.field}|${f.line}|${f.category}|${f.maskedSample}`;
    if (!seen.has(k)) {
      seen.add(k);
      dedup.push(f);
    }
  }

  return {
    clean: dedup.length === 0,
    count: dedup.length,
    findings: dedup,
  };
}

const PLATFORM_LABELS = {
  douyin: '抖音',
  bilibili: 'B站',
  xiaohongshu: '小红书',
  weixinchannel: '微信视频号',
  youtube: 'YouTube',
  x: 'X',
};

/**
 * 扫描六平台全部标题、简介、标签与 X 跟帖的隐私残留（只扫用户发布文案，不扫内部本机素材文件路径元数据）
 */
export function scanProjectResiduals(platformsMap = {}, envValues = {}, options = {}) {
  const findings = [];
  const check = (platform, field, text) => {
    if (typeof text === 'string' && text.trim()) {
      const res = scanResiduals(text, envValues, { ...options, platform, field });
      findings.push(...res.findings);
    }
  };

  for (const [pid, label] of Object.entries(PLATFORM_LABELS)) {
    const entry = platformsMap[pid];
    if (!entry || typeof entry !== 'object') continue;
    check(pid, `${label}标题`, entry.title || '');
    check(pid, `${label}${pid === 'x' ? '主推文' : '简介'}`, entry.description || '');
    const tagsStr = Array.isArray(entry.tags) ? entry.tags.join(' ') : String(entry.tags || '');
    check(pid, `${label}标签`, tagsStr);
    if (pid === 'x' && Array.isArray(entry.thread)) {
      entry.thread.forEach((tw, idx) => {
        check(pid, `X 一楼跟帖第 ${idx + 1} 条`, String(tw || ''));
      });
    }
  }

  return {
    clean: findings.length === 0,
    count: findings.length,
    findings,
  };
}
