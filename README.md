# 多平台视频分发台 · video-publisher

在本机导入视频、截取封面、检查文案和隐私。抖音、B站、微信视频号、YouTube 和 X 只送到草稿箱或待发页，小红书由作者在手机上手动发布。

需要 Node.js 20 或更新版本，无需安装第三方运行库。预览台仅监听 `127.0.0.1:18961`。默认从同级目录 `ai-video-studio/outputs` 查找成片。启动前可以设置 `AI_VIDEO_STUDIO_OUTPUTS_DIR` 指定其他目录，设置 `PRIVATE_DOMAINS` 补充需要拦截的私人域名，例如 `nas.internal.test,files.example.test`。

## 核心特性

- **双入口零拷贝导入**：
  - 一键只读导入 `ai-video-studio/outputs/*/publish_bundle.json` 成片包（自动绑定 `9:16` 竖屏、`16:9` 横屏、`3:4` 封面与 `.srt` 字幕，原目录零改动）；
  - 也支持在工作台直接拖入本地视频上传，或粘贴本机路径零拷贝新建项目。
- **本机媒体体检与按秒截帧**：
  - 自动调用 `ffprobe` 识别分辨率、画幅比、时长、帧率与编码；
  - 工作台播放器内按任意画面一键调用 `ffmpeg` 截取 `16:9` 横封面或 `3:4` 竖封面；
  - YouTube / B站封面超过 2MB 或为 `.webp` 时，服务端按需通过 `sips` 在临时目录转为 `<= 2MB` JPEG 传输并自动清理，原图零改动。
- **六平台精准规则与双层安全门禁**：
  - 抖音 `<=30` 字 + 自动前 5 标签；B站必填简介与 `1~10` 标签 + 原创/分区；小红书 `<=20` 字硬锁；视频号 `6~16` 字短标题 + 双封面；YouTube `<=100` 字符且默认标签进简介不污染标题；X 主帖 0 外链降权提醒 + 加权字数 + 一楼跟帖一键复制。
  - 双层隐私扫描（真实 IP、私密域名、真实本机路径、密钥/Token、真实邮箱、订单号/手机号）后端 `400` 硬拦截；新版冷静白描去 AI 味（含 2026-12-09 熟人唠嗑腔、数词冒号壳、四位小数折算、冗长英文括号）作为软提醒不锁死合法推送。
- **五站送稿与手机取件**：
  - 抖音 / B站 / 微信视频号 / YouTube / X 复用本机 Chrome MultiPost 1.5.3，逐站间隔 2.5 秒排队派发，支持随时「中止后续队列」与单站独立重试；
  - 小红书通过手机取件。旧版伴侣仅保留作离线测试，请勿加载。

---

## 快速上手

### 1. 环境体检

```bash
node bin/video-pub.mjs doctor
```

### 2. 离线体验 Demo 或导入视频

```bash
# 100% 离线生成一份迷你演示视频项目（不访问外网）
node bin/video-pub.mjs demo

# 或只读零拷贝导入视频工坊成片目录
node bin/video-pub.mjs import "/Users/yourname/workspace/ai-video-studio/outputs/demo"

# 或零拷贝挂载任意本机视频
node bin/video-pub.mjs add --name "我的视频" --video "/path/to/video.mp4"
```

### 3. 启动本地单页预览台（默认 `127.0.0.1:18961`）

```bash
npm run preview
# 或不自动拉起浏览器：
node bin/video-pub.mjs preview --no-open
```

### 4. 小红书手机取件

取件服务需另行配置。在启动前将环境变量 `MOBILE_DROP_CLI` 指向可信的取件工具。默认查找同级目录下的 `vps/deployment/mobile-drop/cli/mobile-drop.mjs`。

确认素材可以外发后，在预览台选择小红书，或运行 `node bin/video-pub.mjs mobile-push <slug>`。这会把标题、正文、标签、视频和选定的封面交给取件服务。二维码在本机生成，链接仅供本人使用。可用 `--ttl-days 1` 设置一天后到期，支持 1 到 30 天。

## 安装与校验 Orca 技能软链

```bash
npm run install-skill
npm run check-skill
```

## 运行全量离线自动化测试

```bash
npm test
```

全部测试 100% 离线运行，不触碰外部仓库、不访问真实外网、不发起任何真实平台发文。
