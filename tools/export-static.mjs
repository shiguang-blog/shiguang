#!/usr/bin/env node
/**
 * 把 Typecho（Cuckoo 主题）站点导出为纯静态文件，用于 GitHub Pages。
 *
 * 原理：
 *   1. 启动本地 PHP 内置服务器（与平时 `http://127.0.0.1:8080` 运行的是同一套源码与数据库）；
 *   2. 从首页开始按真实链接抓取所有页面（首页/分页/文章/页面/分类/标签/日期归档/订阅源）；
 *   3. 把页面里的站点地址替换为 GitHub Pages 公开地址，其余 HTML、样式、JS 一字不改；
 *   4. 主题目录（含全部背景图、随机封面图、字体）与上传目录原样复制。
 *
 * 因此部署后的主题、配色、背景与本地原博客完全一致。
 *
 * 用法：
 *   node tools/export-static.mjs --out=dist --public-url=https://shiguang-blog.github.io/shiguang
 * 可选参数：
 *   --php=php             PHP 可执行文件（默认取环境变量 PHP_BIN 或 PATH 中的 php）
 *   --port=8099           导出时临时 PHP 服务器端口
 *   --site=site           Typecho 站点目录（相对仓库根目录）
 *   --src-url=http://127.0.0.1:8080  页面里原本的站点地址（即数据库 siteUrl）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { optimizeSite } from './optimize-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function opt(name, def) {
  const hit = process.argv.slice(2).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}

const OUT = path.resolve(ROOT, String(opt('out', 'dist')));
const SITE = path.resolve(ROOT, String(opt('site', 'site')));
const PUBLIC_URL = String(opt('public-url', 'https://shiguang-blog.github.io/shiguang')).replace(/\/+$/, '');
const SRC_URL = String(opt('src-url', 'http://127.0.0.1:8080')).replace(/\/+$/, '');
const PHP = String(opt('php', process.env.PHP_BIN || 'php'));
const PORT = Number(opt('port', '8099'));
const LOCAL = `http://127.0.0.1:${PORT}`;
const CONTENT = path.resolve(ROOT, String(opt('content', 'content')));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 用 node:http 抓取（PHP 内置服务器以 Connection: close 结束响应，Node 的 fetch/undici 会因此报错）
function httpGet(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: encodeURI(pathname),
        method: 'GET',
        headers: { 'User-Agent': 'shiguang-static-export', Connection: 'close' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('请求超时: ' + pathname)));
    req.end();
  });
}

const warned = new Set();
const warn = (msg) => {
  if (!warned.has(msg)) {
    warned.add(msg);
    console.warn('[warn] ' + msg);
  }
};

/* ---------------- 路径映射 ---------------- */

function urlToFile(urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(OUT, p.replace(/^\/+/, ''));
  if (file !== OUT && !file.startsWith(OUT + path.sep)) throw new Error('非法的 URL 路径: ' + urlPath);
  return file;
}

const ASSET_RE = /\.(css|js|mjs|map|json|png|jpe?g|gif|webp|svg|ico|bmp|woff2?|ttf|eot|otf|mp3|mp4|webm|ogg|zip|rar|7z|pdf)$/i;
const SKIP_RE = /^\/(usr|var|admin|action|install|index\.php)(\/|$|\.)/;

function isAssetOrAction(p) {
  return ASSET_RE.test(p) || SKIP_RE.test(p);
}

/* ---------------- 页面解析 ---------------- */

function extractLinks(html) {
  const out = new Set();
  const re = /(?:href|src|action)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim().replace(/&amp;/g, '&');
    if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(raw)) continue;
    let p = null;
    if (raw.startsWith(PUBLIC_URL)) p = raw.slice(PUBLIC_URL.length) || '/';
    else if (raw.startsWith(SRC_URL)) p = raw.slice(SRC_URL.length) || '/';
    else if (raw.startsWith('/') && !raw.startsWith('//')) {
      warn('发现站内根相对链接（需留意子路径部署）: ' + raw.slice(0, 80));
      continue;
    } else continue;
    p = p.split('#')[0];
    if (p.includes('?')) {
      warn('跳过带查询参数的内链: ' + raw.slice(0, 80));
      continue;
    }
    if (!p.startsWith('/')) continue;
    if (isAssetOrAction(p)) continue;
    out.add(p);
  }
  return [...out];
}

const decodeEntities = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));

function stripTags(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function buildIndexEntry(html, urlPath) {
  const titleM = html.match(/<title>([\s\S]*?)<\/title>/i);
  let title = titleM ? decodeEntities(titleM[1]).trim() : urlPath;
  const parts = title.split(' - ');
  if (parts.length > 1) title = parts.slice(0, -1).join(' - ');

  const dateM = html.match(/property="article:published_time"\s+content="([^"]+)"/i);
  let date = dateM ? dateM[1].slice(0, 10) : '';
  if (!date) {
    const dm = html.match(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})/i);
    if (dm) date = dm[1];
  }

  const tags = [];
  const tagRe = new RegExp(`href="${PUBLIC_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/tag/[^"]+"[^>]*>([^<]+)<`, 'g');
  let tm;
  while ((tm = tagRe.exec(html))) {
    const t = decodeEntities(tm[1]).replace(/^#/, '').trim();
    if (t && !tags.includes(t)) tags.push(t);
  }

  // 只截取正文区域（post-content 到 emoji 弹窗之前），避免把导航/侧边栏/标签云等公共文字混进搜索索引
  const ci = html.search(/<div class="post-content[^"]*"/);
  let scope = html;
  if (ci >= 0) {
    const endMark = html.indexOf('emoji-dialog', ci);
    scope = endMark > ci ? html.slice(ci, endMark) : html.slice(ci, ci + 80000);
  }
  const body = stripTags(scope);
  return { title, url: urlPath, date, tags, text: body.slice(0, 6000) };
}

/* ---------------- 背景音乐列表（来自 content/meta.json） ---------------- */

function resolveAssetUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (/^(https?:)?\/\//i.test(u) || /^data:/i.test(u)) return u;
  if (u.startsWith('content/music/')) return PUBLIC_URL + '/music/' + encodeURI(u.slice('content/music/'.length));
  if (u.startsWith('/content/music/')) return PUBLIC_URL + '/music/' + encodeURI(u.slice('/content/music/'.length));
  if (u.startsWith('/')) return PUBLIC_URL + encodeURI(u);
  return PUBLIC_URL + '/' + encodeURI(u);
}

function loadMusicTracks() {
  const metaPath = path.join(CONTENT, 'meta.json');
  if (!fs.existsSync(metaPath)) return [];
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const list = Array.isArray(meta.music) ? meta.music : [];
    return list
      .filter((t) => t && (t.url || t.pendingUrl))
      .map((t) => ({
        title: String(t.title || ''),
        artist: String(t.artist || ''),
        url: resolveAssetUrl(t.url || t.pendingUrl),
        cover: t.cover ? resolveAssetUrl(String(t.cover)) : '',
      }));
  } catch (e) {
    warn('读取背景音乐列表失败: ' + e.message);
    return [];
  }
}

function loadSiteTitle() {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(CONTENT, 'meta.json'), 'utf8'));
    const t = meta && meta.site && String(meta.site.title || '').trim();
    return t || '拾光';
  } catch (e) {
    return '拾光';
  }
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ---------------- 背景音乐播放器（注入到 static-enhance.js） ---------------- */

function musicPlayerJs() {
  return `
  /* ---------- 背景音乐播放器（纯前端，无第三方依赖） ---------- */
  (function () {
  var BASE = ${JSON.stringify(PUBLIC_URL)};
  function sgMusicPlayer() {
    if (!window.fetch || !window.Audio) return;
    fetch(BASE + '/music.json').then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      if (!list || !list.length) return;
      initMusic(list);
    }).catch(function () {});

    function initMusic(list) {
      var NOTE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>';
      var PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
      var PAUSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
      var PREV = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>';
      var NEXT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>';
      var CSS = '#sgMpFab{position:fixed;right:24px;bottom:84px;z-index:9998;width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;background:linear-gradient(135deg,#ff5f8f,#ff8fb0);color:#fff;box-shadow:0 6px 20px rgba(255,79,129,.45);display:flex;align-items:center;justify-content:center;padding:0;transition:transform .2s,box-shadow .2s}'
        + '#sgMpFab:hover{transform:scale(1.07);box-shadow:0 8px 24px rgba(255,79,129,.55)}'
        + '#sgMpFab.sg-playing svg{animation:sgMpSpin 3.2s linear infinite}'
        + '@keyframes sgMpSpin{to{transform:rotate(360deg)}}'
        + '#sgMpPanel{position:fixed;right:24px;bottom:140px;z-index:9999;width:300px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:14px 14px 10px;border-radius:16px;background:rgba(30,20,38,.94);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.14);box-shadow:0 16px 48px rgba(0,0,0,.45);color:#f6eef4;font-size:13px;line-height:1.5;text-align:left;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}'
        + '#sgMpPanel[hidden]{display:none}'
        + '#sgMpPanel *{box-sizing:border-box}'
        + '#sgMpPanel .sg-mp-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}'
        + '#sgMpPanel .sg-mp-title{font-size:13px;font-weight:600;letter-spacing:.08em;color:#ffd2df}'
        + '#sgMpPanel .sg-mp-close{background:none;border:0;color:rgba(255,255,255,.6);font-size:20px;line-height:1;cursor:pointer;padding:0 2px}'
        + '#sgMpPanel .sg-mp-close:hover{color:#fff}'
        + '#sgMpPanel .sg-mp-now{display:flex;align-items:center;gap:10px;margin-bottom:12px}'
        + '#sgMpPanel .sg-mp-disc{width:44px;height:44px;flex:none;border-radius:50%;background:linear-gradient(135deg,#ff5f8f,#a855f7);display:flex;align-items:center;justify-content:center;overflow:hidden;color:#fff;position:relative;box-shadow:0 0 0 2px rgba(255,255,255,.18)}'
        + '#sgMpPanel.sg-on .sg-mp-disc{animation:sgMpSpin 6s linear infinite}'
        + '#sgMpPanel .sg-mp-cover{width:100%;height:100%;object-fit:cover;display:none}'
        + '#sgMpPanel .sg-mp-note{display:flex;align-items:center;justify-content:center}'
        + '#sgMpPanel .sg-mp-disc.has-cover .sg-mp-note{display:none}'
        + '#sgMpPanel .sg-mp-disc.has-cover .sg-mp-cover{display:block}'
        + '#sgMpPanel .sg-mp-info{min-width:0;flex:1}'
        + '#sgMpPanel .sg-mp-name{font-size:14px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + '#sgMpPanel .sg-mp-artist{font-size:12px;color:rgba(255,255,255,.6);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + '#sgMpPanel .sg-mp-bar{height:4px;border-radius:2px;background:rgba(255,255,255,.16);cursor:pointer;position:relative}'
        + '#sgMpPanel .sg-mp-bar-in{height:100%;width:0;border-radius:2px;background:linear-gradient(90deg,#ff6f95,#ffb3c7);position:relative;pointer-events:none}'
        + '#sgMpPanel .sg-mp-times{display:flex;justify-content:space-between;font-size:11px;opacity:.55;margin-top:5px;font-variant-numeric:tabular-nums}'
        + '#sgMpPanel .sg-mp-ctrl{display:flex;align-items:center;justify-content:center;gap:18px;margin:8px 0 4px}'
        + '#sgMpPanel .sg-mp-ctrl button{border:0;background:transparent;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;width:32px;height:32px;border-radius:50%;transition:background .2s}'
        + '#sgMpPanel .sg-mp-ctrl button:hover{background:rgba(255,255,255,.1)}'
        + '#sgMpPanel .sg-mp-ctrl .sg-mp-play{width:38px;height:38px;background:linear-gradient(135deg,#ff5f8f,#ff8fb0);box-shadow:0 4px 14px rgba(255,79,129,.4)}'
        + '#sgMpPanel .sg-mp-ctrl .sg-mp-play:hover{filter:brightness(1.06);background:linear-gradient(135deg,#ff5f8f,#ff8fb0)}'
        + '#sgMpPanel .sg-mp-list{list-style:none;margin:8px 0 0;padding:8px 0 0;border-top:1px solid rgba(255,255,255,.1);max-height:150px;overflow-y:auto;scrollbar-width:thin}'
        + '#sgMpPanel .sg-mp-list li{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer;font-size:12.5px;color:rgba(255,255,255,.8)}'
        + '#sgMpPanel .sg-mp-list li:hover{background:rgba(255,255,255,.07)}'
        + '#sgMpPanel .sg-mp-list li.sg-active{background:rgba(255,79,129,.2);color:#ffd2df}'
        + '#sgMpPanel .sg-mp-idx{width:14px;flex:none;text-align:center;opacity:.5;font-size:11px}'
        + '#sgMpPanel .sg-mp-ltitle{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        + '#sgMpPanel .sg-mp-lartist{flex:none;max-width:78px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;opacity:.55}'
        + '@media (max-width:600px){#sgMpFab{right:16px;bottom:78px;width:42px;height:42px}#sgMpPanel{right:16px;bottom:130px;width:calc(100vw - 32px);max-width:320px}}';

      var style = document.createElement('style');
      style.id = 'sgMpStyle';
      style.textContent = CSS;
      document.head.appendChild(style);

      var fab = document.createElement('button');
      fab.type = 'button'; fab.id = 'sgMpFab'; fab.title = '背景音乐'; fab.setAttribute('aria-label', '背景音乐');
      fab.innerHTML = NOTE;
      var panel = document.createElement('div');
      panel.id = 'sgMpPanel';
      panel.hidden = true;
      panel.innerHTML = '<div class="sg-mp-head"><span class="sg-mp-title">背景音乐</span><button type="button" class="sg-mp-close" aria-label="收起">×</button></div>'
        + '<div class="sg-mp-now"><div class="sg-mp-disc"><img class="sg-mp-cover" alt=""><span class="sg-mp-note">' + NOTE + '</span></div>'
        + '<div class="sg-mp-info"><div class="sg-mp-name"></div><div class="sg-mp-artist"></div></div></div>'
        + '<div class="sg-mp-progress"><div class="sg-mp-bar"><div class="sg-mp-bar-in"></div></div><div class="sg-mp-times"><span class="sg-mp-cur">0:00</span><span class="sg-mp-dur">0:00</span></div></div>'
        + '<div class="sg-mp-ctrl"><button type="button" class="sg-mp-prev" aria-label="上一首">' + PREV + '</button><button type="button" class="sg-mp-play" aria-label="播放">' + PLAY + '</button><button type="button" class="sg-mp-next" aria-label="下一首">' + NEXT + '</button></div>'
        + '<ul class="sg-mp-list"></ul>';
      document.body.appendChild(fab);
      document.body.appendChild(panel);

      function $(sel) { return panel.querySelector(sel); }
      var nameEl = $('.sg-mp-name'), artistEl = $('.sg-mp-artist'), coverEl = $('.sg-mp-cover'), discEl = $('.sg-mp-disc');
      var playBtn = $('.sg-mp-play'), barEl = $('.sg-mp-bar'), barIn = $('.sg-mp-bar-in');
      var curEl = $('.sg-mp-cur'), durEl = $('.sg-mp-dur'), listEl = $('.sg-mp-list');

      list.forEach(function (tr, i) {
        var li = document.createElement('li');
        var num = document.createElement('span'); num.className = 'sg-mp-idx'; num.textContent = String(i + 1);
        var tt = document.createElement('span'); tt.className = 'sg-mp-ltitle'; tt.textContent = tr.title || ('曲目 ' + (i + 1));
        li.appendChild(num); li.appendChild(tt);
        if (tr.artist) { var ar = document.createElement('span'); ar.className = 'sg-mp-lartist'; ar.textContent = tr.artist; li.appendChild(ar); }
        li.addEventListener('click', function () { selectTrack(i, true); });
        listEl.appendChild(li);
      });

      var audio = new Audio();
      audio.preload = 'metadata';
      audio.volume = 0.8;
      var idx = 0, wantPlay = false, pending = false, saveT = 0, startT = 0;
      var SKEY = 'sg_music_state_v1', st = {};
      try { st = JSON.parse(sessionStorage.getItem(SKEY) || '{}') || {}; } catch (e) { st = {}; }

      function save() {
        try {
          sessionStorage.setItem(SKEY, JSON.stringify({ i: idx, t: audio.currentTime || 0, want: wantPlay }));
        } catch (e) {}
      }
      function fmt(s) {
        if (!isFinite(s) || s < 0) return '0:00';
        s = Math.floor(s);
        var m = Math.floor(s / 60), ss = s % 60;
        return m + ':' + (ss < 10 ? '0' : '') + ss;
      }
      function paintList() {
        var lis = listEl.children;
        for (var i = 0; i < lis.length; i++) lis[i].className = (i === idx ? 'sg-active' : '');
      }
      function setPlayingUI(on) {
        if (on) { fab.classList.add('sg-playing'); panel.classList.add('sg-on'); }
        else { fab.classList.remove('sg-playing'); panel.classList.remove('sg-on'); }
        playBtn.innerHTML = on ? PAUSE : PLAY;
        playBtn.setAttribute('aria-label', on ? '暂停' : '播放');
      }
      function attempt() {
        var p = audio.play();
        if (p && p.catch) p.catch(function () { pending = true; setPlayingUI(false); });
      }
      function selectTrack(i, autoplay) {
        idx = ((i % list.length) + list.length) % list.length;
        var tr = list[idx];
        nameEl.textContent = tr.title || '未命名曲目';
        artistEl.textContent = tr.artist || '';
        if (tr.cover) {
          coverEl.src = tr.cover;
          discEl.classList.add('has-cover');
        } else {
          coverEl.removeAttribute('src');
          discEl.classList.remove('has-cover');
        }
        audio.src = tr.url;
        barIn.style.width = '0%';
        curEl.textContent = '0:00';
        durEl.textContent = '0:00';
        paintList();
        wantPlay = !!autoplay;
        pending = false;
        if (autoplay) attempt();
        save();
      }

      var errStreak = 0;
      audio.addEventListener('play', function () { pending = false; setPlayingUI(true); save(); });
      audio.addEventListener('playing', function () { errStreak = 0; });
      audio.addEventListener('pause', function () { setPlayingUI(false); save(); });
      audio.addEventListener('error', function () {
        // 音源失效：自动跳到下一首；全部失败则停止播放并恢复按钮状态
        if (!wantPlay) { pending = false; setPlayingUI(false); return; }
        errStreak++;
        if (list.length > 1 && errStreak < list.length) { selectTrack(idx + 1, true); }
        else { pending = false; wantPlay = false; errStreak = 0; setPlayingUI(false); save(); }
      });
      audio.addEventListener('loadedmetadata', function () {
        errStreak = 0;
        durEl.textContent = fmt(audio.duration);
        if (startT > 0) {
          try { audio.currentTime = Math.min(startT, Math.max(0, audio.duration - 0.5)); } catch (e) {}
          startT = 0;
        }
      });
      audio.addEventListener('timeupdate', function () {
        if (!audio.duration || !isFinite(audio.duration)) return;
        barIn.style.width = ((audio.currentTime / audio.duration) * 100).toFixed(2) + '%';
        curEl.textContent = fmt(audio.currentTime);
        var now = Date.now();
        if (now - saveT > 900) { saveT = now; save(); }
      });
      audio.addEventListener('ended', function () {
        if (list.length > 1) selectTrack(idx + 1, true);
        else { wantPlay = false; setPlayingUI(false); save(); }
      });

      fab.addEventListener('click', function () { panel.hidden = !panel.hidden; });
      $('.sg-mp-close').addEventListener('click', function () { panel.hidden = true; });
      playBtn.addEventListener('click', function () {
        if (audio.paused || audio.ended || audio.error) {
          if (audio.error) { errStreak = 0; selectTrack(idx, true); return; }
          wantPlay = true; pending = false; attempt();
        }
        else { wantPlay = false; pending = false; audio.pause(); }
        save();
      });
      $('.sg-mp-prev').addEventListener('click', function () { selectTrack(idx - 1, true); });
      $('.sg-mp-next').addEventListener('click', function () { selectTrack(idx + 1, true); });
      barEl.addEventListener('click', function (e) {
        if (!audio.duration || !isFinite(audio.duration)) return;
        var r = barEl.getBoundingClientRect();
        var ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        try { audio.currentTime = ratio * audio.duration; } catch (err) {}
        barIn.style.width = (ratio * 100) + '%';
      });
      function resumeOnGesture() {
        if (pending && wantPlay) { pending = false; attempt(); }
      }
      document.addEventListener('pointerdown', resumeOnGesture, true);
      document.addEventListener('keydown', resumeOnGesture, true);
      window.addEventListener('pagehide', save);

      if (typeof st.i === 'number' && st.i >= 0 && st.i < list.length) idx = st.i;
      if (typeof st.t === 'number' && st.t > 1) startT = st.t;
      var shouldPlay = !!st.want;
      selectTrack(idx, shouldPlay);
      if (!shouldPlay) setPlayingUI(false);
    }
  }
  sgMusicPlayer();
  })();
`;
}

/* ---------------- 增强脚本（仅增强交互，不改主题外观） ---------------- */


function enhanceJs() {
  return `(function () {
  var BASE = ${JSON.stringify(PUBLIC_URL)};
  // 1) 搜索：静态站没有服务端搜索，改为跳转到站内静态搜索页
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f && f.id === 'search') {
      e.preventDefault();
      e.stopImmediatePropagation();
      var inp = f.querySelector('input[name="s"]');
      var q = (inp && inp.value || '').trim();
      if (q) location.href = BASE + '/search.html?q=' + encodeURIComponent(q);
    }
  }, true);
  // 2) 评论：原提交地址是 PHP 接口，静态托管下给出友好提示
  function patchComments() {
    if (window.Comments && !window.Comments.__sgPatched) {
      window.Comments.__sgPatched = true;
      window.Comments.submit = function () {
        var msg = '本站为纯静态托管，暂不支持在线评论。欢迎到 GitHub 仓库留言～';
        if (window.mdui && window.mdui.snackbar) window.mdui.snackbar({ message: msg, position: 'right-bottom' });
        else alert(msg);
        return false;
      };
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', patchComments);
  else patchComments();
  window.addEventListener('load', patchComments);
})();
${musicPlayerJs()}`;
}

function injectEnhance(html) {
  const tag = `<script src="${PUBLIC_URL}/static-enhance.js" defer></script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${tag}\n</body>`);
  return html + '\n' + tag;
}

const SHELL_CSS = `*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif;color:#f4eef2;background:#14101b center/cover fixed no-repeat;background-image:linear-gradient(rgba(18,10,26,.62),rgba(18,10,26,.78)),url("${PUBLIC_URL}/usr/themes/Cuckoo/assets/images/bg.jpg")}
a{color:inherit;text-decoration:none}
.topbar{display:flex;align-items:center;gap:12px;padding:14px 20px;background:rgba(20,12,28,.72);backdrop-filter:blur(10px);border-bottom:1px solid rgba(255,255,255,.08);position:sticky;top:0;z-index:5}
.topbar .brand{font-size:18px;font-weight:700;letter-spacing:.06em}
.topbar .brand:hover{color:#ff88a6}
.topbar .sub{opacity:.6;font-size:13px}
.wrap{max-width:760px;margin:0 auto;padding:36px 18px 60px}
.searchbar{display:flex;gap:10px;margin-bottom:22px}
.searchbar input{flex:1;min-width:0;padding:13px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(28,18,36,.72);color:#fff;font-size:15px;outline:none;transition:border-color .2s,box-shadow .2s}
.searchbar input:focus{border-color:#ff6f95;box-shadow:0 0 0 3px rgba(255,111,149,.22)}
.searchbar button{padding:0 22px;border:0;border-radius:10px;background:#ff4f81;color:#fff;font-size:15px;font-weight:600;cursor:pointer;transition:background .2s}
.searchbar button:hover{background:#ff6f95}
.stats{font-size:13px;opacity:.72;margin:0 0 14px;min-height:18px}
.card{display:block;padding:18px 20px;margin-bottom:14px;border-radius:12px;background:rgba(28,18,36,.74);border:1px solid rgba(255,255,255,.09);backdrop-filter:blur(8px);transition:transform .18s,border-color .18s}
.card:hover{transform:translateY(-2px);border-color:rgba(255,111,149,.55)}
.card h3{margin:0 0 8px;font-size:17px;line-height:1.5;color:#ffd7e2}
.card p{margin:0 0 10px;font-size:14px;line-height:1.75;color:rgba(244,238,242,.86)}
.card .meta{font-size:12px;opacity:.6}
.empty{padding:40px 10px;text-align:center;opacity:.75;font-size:14px}
.back{display:inline-block;margin-top:8px;color:#ff88a6;font-size:14px}
.back:hover{text-decoration:underline}`;

function searchHtml() {
  const SITE_TITLE = escapeHtml(loadSiteTitle());
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>搜索 - ${SITE_TITLE}</title>
<link rel="shortcut icon" href="${PUBLIC_URL}/usr/themes/Cuckoo/assets/images/favicon.ico">
<style>${SHELL_CSS}</style>
</head>
<body>
<div class="topbar"><a class="brand" href="${PUBLIC_URL}/">${SITE_TITLE}</a><span class="sub">搜索</span></div>
<div class="wrap">
  <div class="searchbar">
    <input id="q" type="search" placeholder="输入关键词搜索文章…" autocomplete="off">
    <button id="btn" type="button">搜索</button>
  </div>
  <p class="stats" id="stats"></p>
  <div id="results"></div>
</div>
<script>
(function () {
  var BASE = ${JSON.stringify(PUBLIC_URL)};
  var input = document.getElementById('q');
  var results = document.getElementById('results');
  var stats = document.getElementById('stats');
  var INDEX = null;
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function load() {
    if (!INDEX) INDEX = fetch(BASE + '/search-index.json').then(function (r) { return r.json(); });
    return INDEX;
  }
  function run(q) {
    q = String(q || '').trim();
    if (!q) { stats.textContent = ''; results.innerHTML = '<div class="empty">输入关键词，搜索站内文章</div>'; return; }
    load().then(function (idx) {
      var words = q.toLowerCase().split(/\\s+/).filter(Boolean);
      var hits = [];
      idx.forEach(function (p) {
        var hay = (p.title + ' ' + (p.tags || []).join(' ') + ' ' + p.text).toLowerCase();
        if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) return;
        var text = p.text || '';
        var pos = text.toLowerCase().indexOf(words[0]);
        var start = Math.max(0, pos - 40);
        var snippet = (start > 0 ? '…' : '') + text.slice(start, start + 110) + '…';
        hits.push({ p: p, snippet: snippet });
      });
      stats.textContent = hits.length ? '共找到 ' + hits.length + ' 篇文章' : '';
      results.innerHTML = hits.length
        ? hits.map(function (h) {
            return '<a class="card" href="' + BASE + h.p.url + '"><h3>' + esc(h.p.title) + '</h3><p>' + esc(h.snippet) +
              '</p><div class="meta">' + esc(h.p.date || '') + (h.p.tags && h.p.tags.length ? ' · ' + esc(h.p.tags.join(' / ')) : '') + '</div></a>';
          }).join('')
        : '<div class="empty">没有找到相关文章，换个关键词试试～</div>';
    }).catch(function () {
      results.innerHTML = '<div class="empty">搜索数据加载失败，请稍后再试</div>';
    });
  }
  var q0 = new URLSearchParams(location.search).get('q') || '';
  input.value = q0;
  run(q0);
  document.getElementById('btn').addEventListener('click', function () { run(input.value); });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(input.value); });
})();
</script>
</body>
</html>
`;
}

function notFoundHtml() {
  const SITE_TITLE = escapeHtml(loadSiteTitle());
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>页面走丢了 - ${SITE_TITLE}</title>
<link rel="shortcut icon" href="${PUBLIC_URL}/usr/themes/Cuckoo/assets/images/favicon.ico">
<style>${SHELL_CSS}</style>
</head>
<body>
<div class="topbar"><a class="brand" href="${PUBLIC_URL}/">${SITE_TITLE}</a><span class="sub">404</span></div>
<div class="wrap"><div class="empty">这个页面走丢了，就像散落在时光里的句子。<div><a class="back" href="${PUBLIC_URL}/">← 回到首页</a></div></div></div>
</body>
</html>
`;
}

/* ---------------- 主流程 ---------------- */

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await httpGet('/');
      if (r.status === 200) return;
    } catch {}
    await sleep(500);
  }
  throw new Error(`PHP 内置服务器未能在 ${LOCAL} 启动（php=${PHP}）`);
}

async function main() {
  if (!fs.existsSync(path.join(SITE, 'index.php'))) throw new Error('未找到站点目录: ' + SITE);
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  console.log(`[export] site=${SITE}`);
  console.log(`[export] ${SRC_URL} -> ${PUBLIC_URL}`);

  const php = spawn(PHP, ['-S', `127.0.0.1:${PORT}`, '-t', SITE, path.join(SITE, 'router.php')], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  php.on('error', (e) => console.error('[php] ' + e.message));

  try {
    await waitForServer();

    const seen = new Set();
    const queue = ['/'];
    const saved = [];
    const index = [];

    while (queue.length) {
      const u = queue.shift();
      if (seen.has(u)) continue;
      seen.add(u);

      let res;
      try {
        res = await httpGet(u);
      } catch (e) {
        console.warn(`[skip] ${u} 抓取失败: ${e.message}`);
        continue;
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.location || '';
        warn(`跳转未跟随: ${u} -> ${loc}`);
        continue;
      }
      if (res.status !== 200) {
        console.warn(`[skip] ${u} -> HTTP ${res.status}`);
        continue;
      }

      const ct = String(res.headers['content-type'] || '').toLowerCase();
      const buf = res.body;
      const isHtml = ct.includes('text/html') || u.endsWith('.html');
      const isText = isHtml || ct.startsWith('text/') || ct.includes('xml') || ct.includes('json') || ct.includes('javascript');

      const file = urlToFile(u);
      fs.mkdirSync(path.dirname(file), { recursive: true });

      if (isText) {
        // Typecho 会按请求 Host 生成链接，所以本机临时端口和数据库里的站点地址都要替换成公开地址
        let text = buf.toString('utf8').split(LOCAL).join(PUBLIC_URL).split(SRC_URL).join(PUBLIC_URL);
        if (isHtml) {
          if (/^\/archives\/\d+\/$/.test(u)) index.push(buildIndexEntry(text, u));
          text = injectEnhance(text);
          for (const link of extractLinks(text)) if (!seen.has(link) && !queue.includes(link)) queue.push(link);
        }
        fs.writeFileSync(file, text, 'utf8');
      } else {
        fs.writeFileSync(file, buf);
      }
      saved.push(u);
    }

    /* 复制静态资源（主题里的全部背景/随机封面/字体/脚本 + 上传目录） */
    const copyDirs = ['usr/themes/Cuckoo', 'usr/uploads', 'usr/plugins'];
    for (const rel of copyDirs) {
      const from = path.join(SITE, rel);
      if (fs.existsSync(from)) {
        fs.cpSync(from, path.join(OUT, rel), { recursive: true });
        console.log(`[copy] ${rel}`);
      }
    }

    /* 搜索索引、增强脚本（含音乐播放器）、静态搜索页、404、.nojekyll、音乐数据 */
    index.sort((a, b) => (a.date < b.date ? 1 : -1));
    fs.writeFileSync(path.join(OUT, 'search-index.json'), JSON.stringify(index), 'utf8');
    fs.writeFileSync(path.join(OUT, 'static-enhance.js'), enhanceJs(), 'utf8');
    fs.writeFileSync(path.join(OUT, 'search.html'), searchHtml(), 'utf8');
    fs.writeFileSync(path.join(OUT, '404.html'), notFoundHtml(), 'utf8');
    fs.writeFileSync(path.join(OUT, '.nojekyll'), '', 'utf8');

    const tracks = loadMusicTracks();
    fs.writeFileSync(path.join(OUT, 'music.json'), JSON.stringify(tracks), 'utf8');
    if (tracks.length) console.log(`[music] 背景音乐 ${tracks.length} 首`);
    const musicSrc = path.join(CONTENT, 'music');
    if (fs.existsSync(musicSrc)) {
      fs.cpSync(musicSrc, path.join(OUT, 'music'), { recursive: true });
      console.log('[copy] music');
    }

    /* 在线管理后台（纯静态 SPA，直接用 GitHub API 读写 content/） */
    const adminSrc = path.join(ROOT, 'admin');
    if (fs.existsSync(adminSrc)) {
      fs.cpSync(adminSrc, path.join(OUT, 'admin'), { recursive: true });
      console.log('[copy] admin');
    }

    /* 体积优化：图片压缩为 WebP、CSS 合并、脚本 defer、图片懒加载（不改主题外观） */
    await optimizeSite(OUT);

    console.log(`[done] 页面 ${saved.length} 个，搜索索引文章 ${index.length} 篇`);
    console.log('[done] ' + saved.sort().join(' '));
  } finally {
    try {
      php.kill();
    } catch {}
  }
}

main().catch((e) => {
  console.error('[export] 失败: ' + e.message);
  process.exit(1);
});
