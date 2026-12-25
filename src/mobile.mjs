import { renderQrSvg } from './qr-svg.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

async function deliver(options) {
  const cli = process.env.MOBILE_DROP_CLI || fileURLToPath(new URL('../../vps/deployment/mobile-drop/cli/mobile-drop.mjs',import.meta.url));
  if (!fs.existsSync(cli)) throw new Error('请先设置手机取件工具路径 MOBILE_DROP_CLI');
  const {push} = await import(pathToFileURL(cli));
  return push(options);
}

export function preview({url}) {
  const svg = renderQrSvg(url, {pixelSize: 200});
  return {ok:true,url,qr:'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64')};
}

export function sameOrigin(req) {
  const host = req.headers.host;
  return ['127.0.0.1','localhost'].some(n=>host===n+':'+req.socket.localPort)
    && !['cross-site','same-site'].includes(req.headers['sec-fetch-site'])
    && (!req.headers.origin || req.headers.origin==='http://'+host)
    && req.headers['content-type']?.split(';')[0]==='application/json';
}

import {loadProject,resolveProjectAsset} from './project-store.mjs';
import {validateProject,resolvePlatformVideo,resolvePlatformCovers,appendUniqueHashtagsToText} from './platform-rules.mjs';

export function mobilePush(root,slug,envValues={},{ttlDays=7}={}) {
  const {project,platforms} = loadProject(slug,root);
  const key = 'xiaohongshu', entry = platforms[key];
  const body = appendUniqueHashtagsToText(entry.description,entry.tags);
  const v = validateProject(project,{...platforms,[key]:{...entry,description:body}},{envValues});
  if (!v.privacyClean || !v.platforms[key].valid) throw new Error('请检查隐私残留和小红书文案、素材');
  const video = resolvePlatformVideo(project,key,entry).asset;
  const cover = resolvePlatformCovers(project,key,entry).primaryCover;
  if (!['9:16','16:9'].includes(video?.aspect)) throw new Error('请先选择竖屏或横屏成片');
  const asset = a => {
    const file = resolveProjectAsset(project,a.id)?.filePath;
    if (!file || fs.lstatSync(file).isSymbolicLink()) throw new Error('原片或封面不存在，或不是原始文件');
    return file;
  };
  return deliver({slug,ttlDays,title:entry.title,body,media:[asset(video)],cover:cover ? asset(cover) : undefined});
}
