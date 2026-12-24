/**
 * 静态站导出后的体积优化（不改变主题外观）：
 *   1. 图片：压缩为大尺寸 WebP（背景、封面、头像等），并改写所有 HTML/CSS/XML 中的引用；
 *   2. CSS：把主题用到的 8 个样式表合并为 1 个 site-bundle.css，减少请求；
 *   3. JS / 图片加载：外部脚本加 defer，内联脚本延后到 DOMContentLoaded 执行；
 *      <img> 统一加上 loading="lazy" decoding="async"（隐藏抽屉、评论表情等不再抢占首屏带宽）。
 *
 * 依赖 sharp（package.json 中声明）；若环境中未安装 sharp，则跳过优化并给出警告，导出仍可正常完成。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THEME_CSS = [
  'mdui.min.css',
  'atom-one-dark.min.css',
  'iconfont.min.css',
  'tocbot.min.css',
  'fancybox.min.css',
  'katex.min.css',
  'cuckoo.min.css',
  'style.min.css',
];

// 所有页面都会用到的主题脚本（合并为 site-bundle.js）
const THEME_JS = [
  'tocbot.min.js',
  'nprogress.min.js',
  'mdui.min.js',
  'lazyload.min.js',
  'fancybox.umd.min.js',
  'qrcode.min.js',
  'clipboard.min.js',
  'smoothscroll.min.js',
  'infinite-scroll.pkgd.min.js',
  'pjax.min.js',
  'cuckoo.min.js',
  'comments.min.js',
  'jquery.min.js',
  'snowfall.jquery.js',
];
// 仅当站点页面确实包含代码块 / 数学公式时才打进 bundle
const THEME_JS_CODE = ['highlight.min.js'];
const THEME_JS_MATH = ['katex.min.js', 'katex-auto-render.min.js'];
// 需要从页面里清理/替换掉的脚本文件名（无论是否打进 bundle）
const ALL_THEME_SCRIPTS = [...THEME_JS, ...THEME_JS_CODE, ...THEME_JS_MATH];

const IMAGE_EXT_RE = /\.(jpe?g|png)$/i;

// 1x1 透明 GIF：替代 573KB 的 loading.gif（封面加载占位）
const TINY_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

function listFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** 按文件返回压缩参数：{ width, quality } */
function imageSpec(rel) {
  const r = rel.toLowerCase();
  if (r.includes('/assets/images/bg.jpg')) return { width: 1600, quality: 66 };
  if (r.includes('/assets/images/phone-bg.jpg')) return { width: 1080, quality: 70 };
  if (r.includes('/assets/images/sidebar.jpg')) return { width: 700, quality: 72 };
  if (r.includes('/assets/images/logo.jpg')) return { width: 256, quality: 80 };
  if (r.includes('/assets/images/drawer.png')) return { width: 600, quality: 76 };
  if (r.includes('/assets/images/textarea.png')) return { width: 500, quality: 70 };
  if (r.includes('/assets/images/loading.jpg')) return { width: 900, quality: 70 };
  if (r.includes('/random/')) return { width: 1000, quality: 66 };
  if (r.includes('/assets/images/')) return { width: 900, quality: 74 };
  return { width: 1200, quality: 74 };
}

function shouldOptimizeImage(rel, size) {
  const r = rel.toLowerCase();
  if (!IMAGE_EXT_RE.test(r)) return false;
  if (r.includes('/images/owo/')) return false; // 评论表情本身很小，且数量多
  if (r.includes('/images/flake')) return false; // 雪花小图
  if (r.includes('/assets/images/favicon')) return false;
  if (size < 40 * 1024) return false;
  return true;
}

async function optimizeImages(out, sharp) {
  const assetsRoot = path.join(out, 'usr', 'themes', 'Cuckoo');
  const files = listFiles(assetsRoot).map((f) => path.relative(out, f));
  const uploaded = listFiles(path.join(out, 'usr', 'uploads')).map((f) => path.relative(out, f));
  const map = new Map(); // 旧相对路径 -> 新相对路径
  let before = 0;
  let after = 0;
  let count = 0;

  for (const relRaw of [...files, ...uploaded]) {
    const rel = toPosix(relRaw);
    if (!/\.(jpe?g|png|gif)$/i.test(rel)) continue;

    // 封面占位 gif 直接替换成 1x1 透明图
    if (rel === 'usr/themes/Cuckoo/assets/images/loading.gif') {
      const full = path.join(out, rel);
      const oldSize = fs.statSync(full).size;
      fs.writeFileSync(full, TINY_GIF);
      before += oldSize;
      after += TINY_GIF.length;
      count++;
      continue;
    }

    const full = path.join(out, rel);
    const stat = fs.statSync(full);
    if (!shouldOptimizeImage(rel, stat.size)) continue;

    const spec = imageSpec(rel);
    const newRel = rel.replace(IMAGE_EXT_RE, '.webp');
    const dst = path.join(out, newRel);
    try {
      // 先读入内存再交给 sharp，避免 Windows 上 libvips 占用原文件导致随后无法删除
      const input = fs.readFileSync(full);
      const img = sharp(input, { failOn: 'none', animated: false });
      const meta = await img.metadata();
      let pipe = img.rotate();
      if (meta.width && meta.width > spec.width) {
        pipe = pipe.resize({ width: spec.width, withoutEnlargement: true });
      }
      await pipe.webp({ quality: spec.quality, effort: 4 }).toFile(dst);
      const newSize = fs.statSync(dst).size;
      if (newSize >= stat.size) {
        fs.rmSync(dst, { force: true });
        continue;
      }
      fs.rmSync(full, { force: true });
      map.set(rel, newRel);
      before += stat.size;
      after += newSize;
      count++;
    } catch (e) {
      console.warn(`[optimize] 图片跳过 ${rel}: ${e.message}`);
      try {
        fs.rmSync(dst, { force: true });
      } catch {}
    }
  }

  if (count) {
    console.log(
      `[optimize] 图片 ${count} 张：${(before / 1048576).toFixed(1)}MB -> ${(after / 1048576).toFixed(2)}MB`
    );
  }
  return map;
}

function rewriteImageRefs(out, map) {
  if (!map.size) return;
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  const textExt = /\.(html|htm|css|js|json|xml|txt)$/i;
  const files = listFiles(out).filter((f) => textExt.test(f));
  for (const file of files) {
    const rel = toPosix(path.relative(out, file));
    if (rel.startsWith('admin/')) continue;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    let changed = false;
    for (const oldRel of keys) {
      if (!text.includes(oldRel)) continue;
      text = text.split(oldRel).join(map.get(oldRel));
      changed = true;
    }
    if (changed) fs.writeFileSync(file, text, 'utf8');
  }
}

function buildCssBundle(out) {
  const cssDir = path.join(out, 'usr', 'themes', 'Cuckoo', 'assets', 'css');
  const parts = [];
  for (const name of THEME_CSS) {
    const f = path.join(cssDir, name);
    if (fs.existsSync(f)) parts.push(`/* ${name} */\n` + fs.readFileSync(f, 'utf8'));
  }
  if (!parts.length) return false;
  // 封面加载前的占位底色（loading.gif 已替换为透明 1x1）
  parts.push('.index-img{background-color:#f3eef1}');
  fs.writeFileSync(path.join(cssDir, 'site-bundle.css'), parts.join('\n'), 'utf8');
  return true;
}

function detectNeeds(out) {
  let needCode = false;
  let needMath = false;
  const files = listFiles(out).filter((f) => /\.html?$/i.test(f));
  for (const file of files) {
    const rel = toPosix(path.relative(out, file)).toLowerCase();
    if (rel.startsWith('admin/') || rel === 'search.html' || rel === '404.html') continue;
    let html;
    try {
      html = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!html.includes('static-enhance.js')) continue;
    if (/<pre[\s>]/i.test(html)) needCode = true;
    const body = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '');
    if (/\$\$[\s\S]+?\$\$|\$[^\s$][^$\n]*\$|\\\(|\\\[/.test(body)) needMath = true;
  }
  return { needCode, needMath };
}

function buildJsBundle(out, needCode, needMath) {
  const jsDir = path.join(out, 'usr', 'themes', 'Cuckoo', 'assets', 'js');
  const list = [
    ...THEME_JS,
    ...(needCode ? THEME_JS_CODE : []),
    ...(needMath ? THEME_JS_MATH : []),
  ];
  const parts = [];
  for (const name of list) {
    const f = path.join(jsDir, name);
    if (!fs.existsSync(f)) continue;
    let code = fs.readFileSync(f, 'utf8');
    // cuckoo.min.js 的 pjax:complete 里会直接调用 hljs；未打包 highlight 时加上存在性判断
    if (name === 'cuckoo.min.js') {
      code = code.replace(/hljs\.highlightElement\(block\)/g, 'if(window.hljs)hljs.highlightElement(block)');
    }
    parts.push(`/* ${name} */\n` + code);
  }
  if (!parts.length) return false;
  let bundle = parts.join(';\n');
  if (!needMath) {
    // 主题开启了 KaTeX，页脚脚本会定义/调用 renderMath；未打包 KaTeX 时用空实现兜底
    bundle = 'window.renderMathInElement=window.renderMathInElement||function(){};\n' + bundle;
  }
  fs.writeFileSync(path.join(jsDir, 'site-bundle.js'), bundle, 'utf8');
  return true;
}

function installFavicon(out, metaDir) {
  const pngSrc = path.join(metaDir, 'favicon.png');
  const dst = path.join(out, 'usr', 'themes', 'Cuckoo', 'assets', 'images', 'favicon.png');
  if (!fs.existsSync(pngSrc) || !fs.existsSync(path.dirname(dst))) return false;
  fs.copyFileSync(pngSrc, dst);
  return true;
}

function rewriteHtml(out, hasCssBundle, hasJsBundle, hasFaviconPng, bgWebpRel) {
  const files = listFiles(out).filter((f) => /\.html?$/i.test(f));
  const cssRe = new RegExp(
    `[ \\t]*<link\\b[^>]*\\bhref=["'][^"']*\\/assets\\/css\\/(?:${THEME_CSS.map((n) =>
      n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    ).join('|')})["'][^>]*>[ \\t]*\\r?\\n?`,
    'gi'
  );
  for (const file of files) {
    const rel = toPosix(path.relative(out, file));
    let html = fs.readFileSync(file, 'utf8');

    // 0) 小尺寸 PNG favicon（所有页面，含后台）
    if (hasFaviconPng) {
      html = html.split('assets/images/favicon.ico').join('assets/images/favicon.png');
    }

    if (rel.startsWith('admin/')) {
      if (hasFaviconPng) fs.writeFileSync(file, html, 'utf8');
      continue;
    }
    const isThemePage = html.includes('static-enhance.js');
    if (!isThemePage) {
      if (hasFaviconPng) fs.writeFileSync(file, html, 'utf8');
      continue;
    }

    // 1) CSS：合并为单个 site-bundle.css
    if (hasCssBundle) {
      let inserted = false;
      html = html.replace(cssRe, (m) => {
        if (inserted) return '';
        inserted = true;
        return `<link rel="stylesheet" href="${bundleHref(html)}">\n`;
      });
    }

    // 2) 背景图 preload（压缩后的 WebP）
    if (bgWebpRel && !/<link[^>]+rel=["']preload["'][^>]+bg\.webp/.test(html)) {
      const href = `${siteBaseFromHtml(html)}/${bgWebpRel}`;
      const tag = `<link rel="preload" as="image" href="${href}" fetchpriority="high">`;
      html = html.replace(/<\/head>/i, `  ${tag}\n</head>`);
    }

    // 2.5) JS：合并为单个 site-bundle.js（放在 head 并 defer）
    if (hasJsBundle) {
      const jsRe = new RegExp(
        `<script\\b[^>]*\\bsrc=["'][^"']*\\/assets\\/js\\/(?:${ALL_THEME_SCRIPTS.map((n) =>
          n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        ).join('|')})["'][^>]*>\\s*<\\/script>[ \\t]*\\r?\\n?`,
        'gi'
      );
      html = html.replace(jsRe, '');
      // 没有代码块时，hljs 调用加保护
      html = html.split('hljs.highlightAll();').join('if(window.hljs)hljs.highlightAll();');
      const base = siteBaseFromHtml(html.replace(/static-enhance/g, 'static-enhance'));
      // 使用与页面注入脚本相同的前缀
      const scriptBase = (html.match(/<script\b[^>]*src=["']([^"']*)\/static-enhance\.js["']/i) || [])[1] || base;
      const tag = `<script src="${scriptBase}/usr/themes/Cuckoo/assets/js/site-bundle.js" defer></script>`;
      html = html.replace(/<\/head>/i, `  ${tag}\n</head>`);
    }

    // 3) 外部脚本统一加 defer（已有 defer/async 的跳过）
    html = html.replace(/<script\b([^>]*?)\ssrc=([^>]*?)>/gi, (m, pre, post) => {
      const attrs = pre + ' src=' + post;
      if (/\b(?:defer|async)\b/i.test(attrs)) return m;
      return `<script${pre} src=${post} defer>`;
    });

    // 4) 内联脚本延后到 DOMContentLoaded（此时所有 defer 外部脚本均已执行）
    html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs, body) => {
      if (/\bsrc=/i.test(attrs)) return m;
      if (/type=["']application\/(?:ld\+)?json["']/i.test(attrs)) return m;
      if (!body.trim()) return m;
      if (body.includes("DOMContentLoaded")) return m;
      return `<script${attrs}>document.addEventListener('DOMContentLoaded',function(){${body}});</script>`;
    });

    // 5) 图片懒加载
    html = html.replace(/<img\b([^>]*?)>/gi, (m, attrs) => {
      if (/\bloading=/i.test(attrs)) return m;
      return `<img${attrs} loading="lazy" decoding="async">`;
    });

    fs.writeFileSync(file, html, 'utf8');
  }
}

function siteBaseFromHtml(html) {
  const m = html.match(/<script\b[^>]*src=["']([^"']*)\/static-enhance\.js["']/i);
  if (m) return m[1];
  const m2 = html.match(/<link\b[^>]*href=["']([^"']*)\/usr\/themes\//i);
  return m2 ? m2[1] : '';
}

function bundleHref(html) {
  return `${siteBaseFromHtml(html)}/usr/themes/Cuckoo/assets/css/site-bundle.css`;
}

export async function optimizeSite(out) {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
  } catch (e) {
    console.warn('[optimize] 未安装 sharp，跳过静态资源优化（npm install 后可启用）');
    return;
  }
  const map = await optimizeImages(out, sharp);
  rewriteImageRefs(out, map);

  const hasCss = buildCssBundle(out);
  if (hasCss) console.log('[optimize] CSS 合并为 site-bundle.css');
  const { needCode, needMath } = detectNeeds(out);
  const hasJs = buildJsBundle(out, needCode, needMath);
  if (hasJs) console.log(`[optimize] JS 合并为 site-bundle.js（代码高亮:${needCode ? '需要' : '跳过'}，公式:${needMath ? '需要' : '跳过'}）`);
  const hasFaviconPng = installFavicon(out, path.dirname(fileURLToPath(import.meta.url)));
  if (hasFaviconPng) console.log('[optimize] favicon 替换为 64px PNG');

  const bgWebpRel = map.get('usr/themes/Cuckoo/assets/images/bg.jpg') || null;
  rewriteHtml(out, hasCss, hasJs, hasFaviconPng, bgWebpRel);
  console.log('[optimize] 页面脚本 defer / 内联脚本延后 / 图片懒加载已处理');
}
