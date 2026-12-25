/**
 * 新版冷静白描去 AI 味审校引擎（含 2026-12-09 最新定调规则）
 * 严格定位：全部作为「软提醒」展示，绝不锁死合法推送，列出命中词和改写建议供用户参考。
 */

export const DE_AI_DIMENSIONS = [
  {
    id: 'fake_buddy_chatter',
    label: '装熟人唠嗑腔（2026-12-09 新规）',
    shortLabel: '熟人唠嗑腔',
    description: '“真不怪它 / 这意思谁都懂 / 对了 / 反正 / 幸亏多嘴”等假装和读者套近乎的 AI 聊天腔。',
  },
  {
    id: 'colon_marketing_shell',
    label: '数词预告 / 模板冒号清单壳',
    shortLabel: '冒号清单壳',
    description: '“避坑必看：/ 先看这四样：/ 一文看懂：”等预告式冒号套壳。',
  },
  {
    id: 'second_gen_ai_flavor',
    label: '第二代 AI 味 / 假随性营销壳',
    shortLabel: '第二代AI腔',
    description: '“顺手… / 几个隐藏坑 / 最意外的一刀 / 避坑结论 / 拆成几条规则”等假随性套壳。',
  },
  {
    id: 'false_sincerity',
    label: '装真诚 / 自我辩护腔',
    shortLabel: '装真诚',
    description: '“说句实话 / 不吹牛 / 坦白讲 / 客观来说”等典型 AI 垫话。',
  },
  {
    id: 'false_contrast',
    label: '二分假对比 / 本质宣言壳',
    shortLabel: '假对比/本质壳',
    description: '“不是……而是…… / 底层逻辑 / 本质上”等先抑后扬式 AI 腔。',
  },
  {
    id: 'ai_transition',
    label: 'AI 报幕词 / 公文套话',
    shortLabel: '报幕词/公文腔',
    description: '“下面我们来 / 值得注意的是 / 综上所述 / 赋能 / 闭环”等报幕与公文水词。',
  },
  {
    id: 'forced_slang_ending',
    label: '硬拗网感 / 空泛收尾 / 图标堆砌',
    shortLabel: '硬拗网感',
    description: '“直接起飞 / 狠狠拿捏 / 希望你永远用不上 / 欢迎评论区讨论”或满屏列表 Emoji。',
  },
  {
    id: 'title_hardware_deterrent',
    label: '标题高配硬件劝退词',
    shortLabel: '标题劝退门槛',
    description: '标题直接甩 64GB / 128GB / M5 Pro / RTX 4090 等高配参数易劝退普通观众。',
  },
  {
    id: 'over_precise_numbers',
    label: '过度精确小数折算（2026-12-09 新规）',
    shortLabel: '小数折算过细',
    description: '口播或短视频文案写四位小数汇率（如 6.6740）或带角分的精确折算（如 ¥333.70），读着像机器直算。',
  },
  {
    id: 'verbose_english_parens',
    label: '冗长英文括号全称（2026-12-09 新规）',
    shortLabel: '冗长英文括号',
    description: '中文后面套长英文括号全称显得像翻译腔，直接说中文白话或简短常用名更顺口。',
  },
];

const FAKE_BUDDY_CHATTER_RULES = [
  { pattern: /真不怪它/g, suggestion: '删掉装熟人唠嗑词“真不怪它”，直接陈述具体原因或现象' },
  { pattern: /这意思谁都懂/g, suggestion: '删掉假共情垫话“这意思谁都懂”，直接把结论说清楚' },
  { pattern: /(?:^|[\n。！？!?，,\s])(对了[，,：:])/g, group: 1, suggestion: '删掉假随性插话“对了”，自然另起一句写补充事实' },
  { pattern: /幸亏多嘴/g, suggestion: '删掉套近乎口头禅“幸亏多嘴”，直接写当时多核实了哪一步' },
  { pattern: /(?:^|[\n。！？!?，,\s])(反正[^，。！？\n]{0,2})/g, group: 1, suggestion: '减少“反正”这类随意敷衍腔，直接交代取舍依据' },
  { pattern: /咱就是说|懂的都懂|别的不说/g, suggestion: '删掉硬装熟人唠嗑词，平实把事实摊开即可' },
];

const COLON_MARKETING_RULES = [
  {
    pattern: /(?:^|[\n。！？!?]\s*)([\u4e00-\u9fa5]{1,5}必[\u4e00-\u9fa5]{1,5}[：:])/gm,
    group: 1,
    suggestion: '去掉四字营销冒号壳，直接平实说明具体后果',
  },
  {
    pattern:
      /(?:一文看懂|真相揭秘|血泪教训|干货预警|保姆级教程|保姆级攻略|硬核解析|深度剖析|深度解析|痛点剖析|核心痛点|避坑指南|避坑必看|终极指南|终极方案|重磅揭秘|效率翻倍|实战干货|踩坑实录预警)[：:]/g,
    suggestion: '去掉模板冒号壳，直接陈述本段要讲的具体事实',
  },
  {
    pattern: /(?:先看这|先说这|记住这|盯紧这|重点看这|核心这)[一二三四五六七八九十两\d]+[样点条步件事招坑项][：:]/g,
    suggestion: '去掉数词预告冒号清单壳（如“先看这四样：”），直接按时间或操作顺序展开',
  },
  {
    pattern: /(?:这)[一二三四五六七八九十两\d]+[样点条步件事招坑项](?:必看|一定要注意|别踩)[：:]/g,
    suggestion: '去掉数词预告冒号壳，直接把问题和做法写清楚',
  },
];

const FALSE_SINCERITY_RULES = [
  { pattern: /说句实话[：:，,]?/g, suggestion: '删掉垫话，直接写具体事实或数据结果' },
  { pattern: /实话实说[：:，,]?/g, suggestion: '删掉自我表白，直接把真实边界说出来' },
  { pattern: /不吹牛[，,：:]?/g, suggestion: '删掉口头禅，直接拿真实数字说话' },
  { pattern: /说心里话[：:，,]?/g, suggestion: '删掉抒情垫话，改成客观具体的经历描述' },
  { pattern: /不要误会[，,：:]?/g, suggestion: '删掉提前辩护，直接说明适用条件' },
  { pattern: /客观来说[，,：:]?/g, suggestion: '删掉“客观来说”，直接列出优点与局限' },
  { pattern: /坦白讲[，,：:]?/g, suggestion: '删掉“坦白讲”，直接说踩过的坑' },
  { pattern: /老实说[，,：:]?/g, suggestion: '删掉“老实说”，直接交代事实' },
  { pattern: /毫不夸张地说|毫不夸张/g, suggestion: '删掉夸张修饰，改用具体耗时或现象' },
  { pattern: /掏心窝子[地说的]*/g, suggestion: '删掉煽情铺垫，直接说真实做法' },
];

const FALSE_CONTRAST_RULES = [
  { pattern: /不是[^，。！？；;\n]{1,36}[，,]?\s*而是/g, suggestion: '删掉“不是……而是……”垫话，直接陈述后者核心事实' },
  { pattern: /并非[^，。！？；;\n]{1,36}[，,]?\s*而是/g, suggestion: '删掉“并非……而是……”反差壳，直接写真正原因' },
  { pattern: /不在于[^，。！？；;\n]{1,36}[，,]?\s*而在于/g, suggestion: '删掉绕弯句式，直接点出关键点' },
  { pattern: /不只是[^，。！？；;\n]{1,36}[，,]?\s*更是/g, suggestion: '去掉递进套壳，直接说明这件事解决了什么' },
  { pattern: /不仅仅是[^，。！？；;\n]{1,36}[，,]?\s*更是/g, suggestion: '去掉递进套壳，挑最核心事实直接写' },
  { pattern: /与其说[^，。！？；;\n]{1,36}[，,]?\s*不如说/g, suggestion: '去掉“与其说……不如说”，直接下判断' },
  { pattern: /真正重要的是[：:，,]?/g, suggestion: '删掉拔高宣言，直接说具体要做什么' },
  { pattern: /本质上[，,：:]?/g, suggestion: '删掉“本质上”，直接解释真实原因' },
  { pattern: /底层逻辑/g, suggestion: '换成具体规则或做法，别用“底层逻辑”泛指' },
  { pattern: /核心在于[：:，,]?/g, suggestion: '删掉空泛过渡，直接写关键机制' },
  { pattern: /归根结底[，,：:]?/g, suggestion: '删掉总结腔，直接写最终原因' },
];

const AI_TRANSITION_RULES = [
  { pattern: /下面我们来[看讲聊说说]?/g, suggestion: '去掉报幕词，直接进入下一段事实' },
  { pattern: /接下来我会[带大家]?/g, suggestion: '去掉报幕词，直接写出操作步骤' },
  { pattern: /接下来我们[来看一起]?/g, suggestion: '去掉报幕词，直接写具体内容' },
  { pattern: /值得注意的是[，,：:]?/g, suggestion: '删掉“值得注意的是”，直接把注意点写出来' },
  { pattern: /需要指出的是[，,：:]?/g, suggestion: '删掉书面报幕，直接陈述事实' },
  { pattern: /综上所述[，,：:]?/g, suggestion: '删掉公文总结词，用一句具体结果收尾' },
  { pattern: /总而言之[，,：:]?/g, suggestion: '删掉公文套话，直接交代最终结论' },
  { pattern: /说白了[，,：:]?/g, suggestion: '删掉“说白了”，直接写白话解释' },
  { pattern: /划重点[：:，,]?/g, suggestion: '删掉营销报幕，直接列要点' },
  { pattern: /一、核心痛点|核心痛点|痛点剖析/g, suggestion: '改成具体麻烦，别写“核心痛点”' },
  { pattern: /解决方案/g, suggestion: '改成“怎么修的 / 具体做法”' },
  { pattern: /赋能|闭环|抓手|降本增效|全链路|生态位/g, suggestion: '删掉互联网公文黑话，换成具体动作和效果' },
  { pattern: /首先，|其次，|再次，|最后，/g, suggestion: '删掉“首先/其次/最后”八股连接词，按时间顺序自然叙述' },
  { pattern: /毋庸置疑|不难发现|由此可见|显而易见/g, suggestion: '删掉书面推论词，直接摆实测结果' },
];

const FORCED_SLANG_ENDING_RULES = [
  { pattern: /直接起飞|彻底炸裂|家人们谁懂啊|狠狠拿捏|绝绝子|原地封神|直接封神|闭眼冲/g, suggestion: '删掉硬拗网感词，用真实耗时或前后对比替代' },
  { pattern: /你觉得呢[？?]/g, suggestion: '删掉机械互动反问，自然收束即可' },
  { pattern: /欢迎评论区讨论|欢迎在评论区留言|评论区聊聊/g, suggestion: '删掉模板求评尾巴' },
  { pattern: /希望你永远用不上/g, suggestion: '删掉套路化祝福收尾' },
  { pattern: /希望对(?:你|大家)有帮助/g, suggestion: '删掉客套尾巴，直接收在具体结果' },
  { pattern: /觉得有用记得点赞收藏|点赞收藏防走丢/g, suggestion: '删掉营销号诱导话术' },
];

const SECOND_GEN_AI_RULES = [
  { pattern: /顺手(?:把|解决|记录|留|避|改|修|整理|查(?!到))/g, suggestion: '删掉假随性的“顺手…”，直接写具体动作' },
  { pattern: /(?:几个|[三四五六七八九十\d]+个).{0,6}隐藏坑/g, suggestion: '去掉“几个隐藏坑”数词营销壳，直接交代具体问题' },
  { pattern: /避坑结论/g, suggestion: '删掉“避坑结论”总结壳，直接写出限制和注意点' },
  { pattern: /最意外的一刀/g, suggestion: '删掉戏谑词“最意外的一刀”，直接交代哪项改动影响最大' },
  { pattern: /拆成.{0,6}条.{0,6}规则/g, suggestion: '去掉“拆成几条规则”方法论套壳，直接说明怎么配' },
  { pattern: /改一行.{0,4}(?:快|翻).{0,3}倍/g, suggestion: '去掉“改一行快 N 倍”标题党句式，写清改了什么和前后实测值' },
];

const OVER_PRECISE_NUMBERS_RULES = [
  {
    pattern: /(?<![A-Za-z0-9_.])\d+\.\d{4,}(?![A-Za-z0-9_.])/g,
    suggestion: '四位小数折算（如汇率精确到 4 位）像机器直算，建议写成约数或保留 1～2 位',
  },
  {
    pattern: /[¥￥]\s*\d+\.\d{2}(?!\d)/g,
    suggestion: '人民币折算精确到分（如 ¥333.70）偏生硬，视频文案写“约 330 多块”更自然',
  },
  {
    pattern: /折合(?:人民币)?\s*\d+\.\d{2}(?!\d)/g,
    suggestion: '精确到两位的折算金额偏翻译腔，改成大致整数更顺口',
  },
];

const VERBOSE_ENGLISH_PARENS_RULES = [
  {
    pattern: /[\u4e00-\u9fa5][（(]([A-Za-z][A-Za-z0-9-]+(?:\s+[A-Za-z0-9-]+){1,6})[）)]/g,
    group: 1,
    suggestion: '中文后括号带完整英文词组偏书面翻译腔，可直接保留中文白话或常用简称',
  },
];

export const TITLE_HARDWARE_DETERRENT_RE =
  /(?<![A-Za-z0-9])(?:(?:64|128|192|256|512)\s*GB?|M[1-9]\s*(?:Pro|Max|Ultra)|RTX\s*[45]090)(?![A-Za-z0-9])/gi;

const LIST_EMOJI_RE = /[📌💡🚀✨🔥✅👉⭐🎯⚡🌟📣]/gu;
const LINE_START_EMOJI_RE = /^\s*[📌💡🚀✨🔥✅👉⭐🎯⚡🌟📣]/gmu;

const RULE_GROUPS = [
  { category: 'fake_buddy_chatter', label: '装熟人唠嗑腔', rules: FAKE_BUDDY_CHATTER_RULES },
  { category: 'colon_marketing_shell', label: '数词/模板冒号壳', rules: COLON_MARKETING_RULES },
  { category: 'second_gen_ai_flavor', label: '第二代 AI 味', rules: SECOND_GEN_AI_RULES },
  { category: 'false_sincerity', label: '装真诚 / 自我辩护', rules: FALSE_SINCERITY_RULES },
  { category: 'false_contrast', label: '二分假对比 / 本质壳', rules: FALSE_CONTRAST_RULES },
  { category: 'ai_transition', label: 'AI 报幕词 / 公文腔', rules: AI_TRANSITION_RULES },
  { category: 'forced_slang_ending', label: '硬拗网感 / 空泛收尾', rules: FORCED_SLANG_ENDING_RULES },
  { category: 'over_precise_numbers', label: '过度精确小数折算', rules: OVER_PRECISE_NUMBERS_RULES },
  { category: 'verbose_english_parens', label: '冗长英文括号全称', rules: VERBOSE_ENGLISH_PARENS_RULES },
];

function getLineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

export function scanTitleHardwareDeterrent(title, location = '标题', platform = null) {
  const text = String(title || '').trim();
  if (!text) return [];
  const findings = [];
  const seen = new Set();
  const re = new RegExp(TITLE_HARDWARE_DETERRENT_RE.source, TITLE_HARDWARE_DETERRENT_RE.flags);
  let m;
  while ((m = re.exec(text)) !== null) {
    const hit = m[0].trim();
    const key = hit.toLowerCase();
    if (!hit || seen.has(key)) continue;
    seen.add(key);
    findings.push({
      platform,
      category: 'title_hardware_deterrent',
      label: '标题高配硬件劝退词',
      severity: 'warn',
      location,
      line: 1,
      hit,
      suggestion: '标题尽量用结果反差开头，高配硬件参数放在简介或视频里一笔带过即可',
    });
  }
  return findings;
}

export function scanTextDeAi(rawText, options = {}) {
  const baseLocation = options.location || '正文';
  const platform = options.platform || null;
  const includeLineNumber = Boolean(options.includeLineNumber);
  const checkEmojiList = options.checkEmojiList !== false;

  const text = String(rawText || '');
  if (!text.trim()) return [];

  const findings = [];
  const seen = new Set();

  for (const group of RULE_GROUPS) {
    for (const rule of group.rules) {
      const re = new RegExp(rule.pattern.source, rule.pattern.flags);
      let m;
      while ((m = re.exec(text)) !== null) {
        const hit = (rule.group ? m[rule.group] : m[0]).trim();
        if (!hit) continue;
        // 放行纯版本号如 1.2.3.4，避免被 4 位小数误伤；英文括号需长度 >= 12 或 >= 2 词且非纯 App 短名
        if (group.category === 'verbose_english_parens' && hit.length < 12) continue;
        const matchOffset = rule.group ? m.index + m[0].indexOf(m[rule.group]) : m.index;
        const line = getLineNumberAt(text, matchOffset);
        const location = includeLineNumber ? `${baseLocation}第 ${line} 行` : baseLocation;
        const key = `${platform}|${group.category}|${location}|${hit}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({
            platform,
            category: group.category,
            label: group.label,
            severity: 'warn',
            location,
            line,
            hit,
            suggestion: rule.suggestion,
          });
        }
        if (m.index === re.lastIndex) re.lastIndex += 1;
      }
    }
  }

  if (checkEmojiList) {
    const allEmojis = text.match(LIST_EMOJI_RE) || [];
    const lineStartEmojis = text.match(LINE_START_EMOJI_RE) || [];
    const emojiCount =
      lineStartEmojis.length >= 2 ? lineStartEmojis.length : allEmojis.length >= 3 ? allEmojis.length : 0;
    if (emojiCount > 0) {
      findings.push({
        platform,
        category: 'forced_slang_ending',
        label: '列表小图标堆砌',
        severity: 'warn',
        location: baseLocation,
        line: 1,
        hit: `${emojiCount} 处列表 Emoji`,
        suggestion: '去掉行首营销号小图标，用自然分段保持真实感',
      });
    }
  }

  return findings;
}

const PLATFORM_LABELS = {
  douyin: '抖音',
  bilibili: 'B站',
  xiaohongshu: '小红书',
  weixinchannel: '微信视频号',
  youtube: 'YouTube',
  x: 'X',
};

export function auditProjectDeAi(platformsMap = {}) {
  const findings = [];
  const byPlatform = {};

  for (const [pid, label] of Object.entries(PLATFORM_LABELS)) {
    const entry = platformsMap[pid];
    const platFindings = [];
    if (entry && typeof entry === 'object') {
      if (pid !== 'x' && entry.title) {
        platFindings.push(
          ...scanTextDeAi(entry.title, {
            location: `${label}标题`,
            platform: pid,
            checkEmojiList: false,
          }),
        );
        platFindings.push(...scanTitleHardwareDeterrent(entry.title, `${label}标题`, pid));
      }
      if (entry.description) {
        platFindings.push(
          ...scanTextDeAi(entry.description, {
            location: `${label}${pid === 'x' ? '主推文' : '简介'}`,
            platform: pid,
            includeLineNumber: true,
          }),
        );
      }
      if (pid === 'x' && Array.isArray(entry.thread)) {
        entry.thread.forEach((tw, idx) => {
          platFindings.push(
            ...scanTextDeAi(String(tw || ''), {
              location: `X 一楼跟帖第 ${idx + 1} 条`,
              platform: pid,
            }),
          );
        });
      }
    }
    byPlatform[pid] = platFindings;
    findings.push(...platFindings);
  }

  const countsByCategory = {};
  for (const dim of DE_AI_DIMENSIONS) {
    countsByCategory[dim.id] = 0;
  }
  for (const f of findings) {
    if (countsByCategory[f.category] !== undefined) {
      countsByCategory[f.category] += 1;
    }
  }

  return {
    passed: findings.length === 0,
    totalFindings: findings.length,
    countsByCategory,
    byPlatform,
    dimensions: DE_AI_DIMENSIONS,
    findings,
  };
}
