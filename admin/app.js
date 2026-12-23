/* 拾光笔记 · 在线内容后台
 * 纯静态单页应用：通过 GitHub REST API 读取/提交仓库里的 content/ 内容层，
 * 提交后由 GitHub Actions 重新导入 Typecho、导出静态站并部署到 Pages。
 */
(function () {
  'use strict';

  /* ================= 配置与状态 ================= */

  var CFG = { owner: 'shiguang-blog', repo: 'shiguang', branch: 'main' };
  var API = 'https://api.github.com';
  var LS_TOKEN = 'sg_admin_token_v1';
  var BLOG_ROOT = new URL('../', location.href).href;

  var COLORS = [
    ['pink', '粉色（默认）'], ['red', '红色'], ['deep-orange', '深橙'], ['orange', '橙色'], ['amber', '琥珀'],
    ['yellow', '黄色'], ['lime', '青柠'], ['light-green', '浅绿'], ['green', '绿色'], ['teal', '青色'],
    ['cyan', '青蓝'], ['light-blue', '浅蓝'], ['blue', '蓝色'], ['indigo', '靛蓝'], ['deep-purple', '深紫'],
    ['purple', '紫色'], ['blue-grey', '蓝灰'], ['brown', '棕色'], ['grey', '灰色']
  ];
  var PAGE_TEMPLATES = [
    ['page.php', '默认页面（page.php）'],
    ['links.php', '友链页（links.php）'],
    ['bangumi.php', '番剧页（bangumi.php）']
  ];

  var state = {
    token: '',
    canWrite: false,
    meta: null,
    posts: [],
    pages: [],
    covers: [],
    view: 'posts',
    editing: null,
    postFilter: { q: '', status: 'all' },
    musicDraft: null
  };
  var musicUid = 1;

  /* ================= DOM 引用 ================= */

  var loginView, mainView, contentEl, toastEl, modalEl, tokenInput, loginError;

  /* ================= 基础工具 ================= */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

  function slugify(s) {
    return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  }

  function uniqueSlug(base, usedSet) {
    var s = base, n = 2;
    while (usedSet[s]) { s = base + '-' + n; n++; }
    return s;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function toLocalInput(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fromLocalInput(v) {
    if (!v) return new Date().toISOString();
    var d = new Date(v);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  function fmtDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function fmtSize(bytes) {
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }
  function splitTags(v) {
    var out = [], seen = {};
    String(v || '').split(/[,，、]/).forEach(function (t) {
      t = t.trim();
      if (t && !seen[t]) { seen[t] = 1; out.push(t); }
    });
    return out;
  }
  function b64encode(text) {
    var bytes = new TextEncoder().encode(String(text));
    var bin = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64decodeUtf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  var toastTimer = null;
  function toast(msg, type) {
    toastEl.textContent = msg;
    toastEl.className = 'toast' + (type ? ' ' + type : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, type === 'error' ? 4600 : 3200);
  }

  function confirmDialog(title, text, okLabel, danger) {
    return new Promise(function (resolve) {
      var ok = $('#modalOk'), cancel = $('#modalCancel');
      $('#modalTitle').textContent = title;
      $('#modalText').textContent = text;
      ok.textContent = okLabel || '确定';
      ok.className = 'btn ' + (danger ? 'danger' : 'primary');
      modalEl.hidden = false;
      function done(val) {
        modalEl.hidden = true;
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        modalEl.removeEventListener('click', onBg);
        document.removeEventListener('keydown', onKey);
        resolve(val);
      }
      function onOk() { done(true); }
      function onCancel() { done(false); }
      function onBg(e) { if (e.target === modalEl) done(false); }
      function onKey(e) { if (e.key === 'Escape') done(false); }
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      modalEl.addEventListener('click', onBg);
      document.addEventListener('keydown', onKey);
    });
  }

  /* ================= Markdown 预览（轻量，仅用于后台预览） ================= */

  function safeUrl(u) {
    if (/^(https?:)?\/\//i.test(u) || /^data:image\//i.test(u)) return u;
    if (/^\/(?!\/)[\w./%#?=&-]*$/.test(u) || /^\.\.?\//.test(u)) return u;
    return '#';
  }
  function mdInline(line) {
    var codes = [];
    var s = String(line).replace(/`([^`]+)`/g, function (m, c) {
      codes.push('<code>' + c + '</code>');
      return '\u0001C' + (codes.length - 1) + '\u0001';
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (m, alt, url) {
      return '<img src="' + safeUrl(url) + '" alt="' + alt + '">';
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (m, text, url) {
      return '<a href="' + safeUrl(url) + '" target="_blank" rel="noopener">' + text + '</a>';
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\u0001C(\d+)\u0001/g, function (m, i) { return codes[Number(i)] || ''; });
    return s;
  }
  function mdToHtml(src) {
    var s = esc(String(src || '').replace(/\r\n/g, '\n'));
    var blocks = [];
    s = s.replace(/```([\w-]*)\n([\s\S]*?)```/g, function (m, lang, code) {
      blocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>');
      return '\n\u0000B' + (blocks.length - 1) + '\u0000\n';
    });
    var lines = s.split('\n');
    var html = '', i = 0;
    function isBlank(l) { return !l || !l.trim(); }
    function isBlockStart(l) {
      return /^(#{1,6}\s|&gt;\s?|\s*[-*+]\s+|\s*\d+[.)]\s+|\u0000B\d+\u0000|&lt;!--more--&gt;)/.test(l) || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l);
    }
    while (i < lines.length) {
      var line = lines[i], m;
      if (isBlank(line)) { i++; continue; }
      if (/^\s*&lt;!--more--&gt;\s*$/.test(line)) {
        html += '<div style="margin:18px 0;padding:6px 0;text-align:center;font-size:12px;color:#b3a6bd;border-top:1px dashed #e5dbea;letter-spacing:.08em">以上为首页摘要，以下为正文</div>';
        i++; continue;
      }
      if ((m = line.match(/^\u0000B(\d+)\u0000$/))) { html += blocks[Number(m[1])] || ''; i++; continue; }
      if (/^&gt;\s?/.test(line)) {
        var qb = [];
        while (i < lines.length && /^&gt;\s?/.test(lines[i])) { qb.push(lines[i].replace(/^&gt;\s?/, '')); i++; }
        html += '<blockquote>' + mdInline(qb.join('<br>')) + '</blockquote>';
        continue;
      }
      if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
        var lv = Math.min(m[1].length, 4);
        html += '<h' + lv + '>' + mdInline(m[2].replace(/\s+#+\s*$/, '')) + '</h' + lv + '>';
        i++; continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { html += '<hr>'; i++; continue; }
      if (/^\s*[-*+]\s+/.test(line)) {
        var ub = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { ub.push(lines[i].replace(/^\s*[-*+]\s+/, '')); i++; }
        html += '<ul>' + ub.map(function (x) { return '<li>' + mdInline(x) + '</li>'; }).join('') + '</ul>';
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        var ob = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { ob.push(lines[i].replace(/^\s*\d+[.)]\s+/, '')); i++; }
        html += '<ol>' + ob.map(function (x) { return '<li>' + mdInline(x) + '</li>'; }).join('') + '</ol>';
        continue;
      }
      var pb = [];
      while (i < lines.length && !isBlank(lines[i]) && !isBlockStart(lines[i])) { pb.push(lines[i]); i++; }
      html += '<p>' + mdInline(pb.join('<br>')) + '</p>';
    }
    return html || '<p class="hint">（暂无正文，右侧输入 Markdown 后这里会实时预览）</p>';
  }

  /* ================= GitHub API ================= */

  function gh(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (opts.accept) headers['Accept'] = opts.accept;
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      if (res.status === 404) return null;
      if (res.status === 204) return null;
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          var msg = data && data.message ? data.message : ('HTTP ' + res.status);
          if (res.status === 401) msg = '令牌无效或已过期，请重新填写';
          if (res.status === 403 && /rate limit/i.test(msg)) {
            msg = 'GitHub API 访问频率超限，请稍后再试，或填写令牌提高额度';
          }
          if (res.status === 403 && /not accessible|Resource not accessible/i.test(msg)) {
            msg = '令牌权限不足：请确认该令牌对仓库 shiguang 的 Contents 拥有 Read and write 权限';
          }
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        });
      }
      return res.json();
    }, function (e) {
      throw new Error('网络请求失败，无法连接 GitHub API（' + (e && e.message ? e.message : '网络异常') + '）');
    });
  }

  function repoPath(sub) { return '/repos/' + CFG.owner + '/' + CFG.repo + sub; }

  function getFile(path) {
    return gh(repoPath('/contents/' + path + '?ref=' + CFG.branch)).then(function (f) {
      if (!f) return null;
      return { sha: f.sha, text: b64decodeUtf8(f.content) };
    });
  }
  function listDir(path) {
    return gh(repoPath('/contents/' + path + '?ref=' + CFG.branch)).then(function (r) {
      return Array.isArray(r) ? r : [];
    });
  }

  /* 通过 Git Data API 一次提交多文件改动（原子提交） */
  function commitViaGitData(changes, message) {
    var headSha, base;
    return gh(repoPath('/git/ref/heads/' + CFG.branch)).then(function (ref) {
      if (!ref || !ref.object) throw new Error('无法读取分支 ' + CFG.branch);
      headSha = ref.object.sha;
      return gh(repoPath('/git/commits/' + headSha));
    }).then(function (commit) {
      base = commit;
      return Promise.all(changes.map(function (c) {
        if (c.delete) {
          return Promise.resolve({ path: c.path, mode: '100644', type: 'blob', sha: null });
        }
        var body = c.base64 ? { content: c.base64, encoding: 'base64' } : { content: c.text, encoding: 'utf-8' };
        return gh(repoPath('/git/blobs'), { method: 'POST', body: body }).then(function (blob) {
          return { path: c.path, mode: '100644', type: 'blob', sha: blob.sha };
        });
      }));
    }).then(function (tree) {
      return gh(repoPath('/git/trees'), { method: 'POST', body: { base_tree: base.tree.sha, tree: tree } });
    }).then(function (newTree) {
      return gh(repoPath('/git/commits'), { method: 'POST', body: { message: message, tree: newTree.sha, parents: [headSha] } });
    }).then(function (newCommit) {
      return gh(repoPath('/git/refs/heads/' + CFG.branch), { method: 'PATCH', body: { sha: newCommit.sha, force: false } });
    });
  }

  /* 回退方案：逐文件用 Contents API 提交 */
  function commitViaContents(changes, message) {
    return changes.reduce(function (p, c) {
      return p.then(function () {
        var path = repoPath('/contents/' + c.path);
        return gh(path + '?ref=' + CFG.branch).then(function (meta) {
          if (c.delete) {
            if (!meta) return null;
            return gh(path, { method: 'DELETE', body: { message: message, sha: meta.sha, branch: CFG.branch } });
          }
          var body = { message: message, content: c.base64 || b64encode(c.text), branch: CFG.branch };
          if (meta && meta.sha) body.sha = meta.sha;
          return gh(path, { method: 'PUT', body: body });
        });
      });
    }, Promise.resolve());
  }

  function commitChanges(changes, message) {
    if (!state.token || !state.canWrite) return Promise.reject(new Error('当前为只读模式，无法保存'));
    return commitViaGitData(changes, message).catch(function (e) {
      if (e.status === 401) throw e;
      return commitViaContents(changes, message).catch(function () { throw e; });
    });
  }

  /* ================= 内容文件解析 / 序列化 ================= */

  var FM_ORDER = ['title', 'slug', 'cid', 'date', 'updated', 'status', 'category', 'tags', 'cover', 'template', 'order', 'allowComment', 'articleType'];

  function parseContentFile(text) {
    var raw = String(text || '').replace(/\r\n/g, '\n');
    if (raw.indexOf('---\n') !== 0) return { fm: {}, body: raw.trim() };
    var rest = raw.slice(4);
    var pos = rest.indexOf('\n---');
    if (pos < 0) return { fm: {}, body: raw.trim() };
    var fmRaw = rest.slice(0, pos);
    var after = rest.slice(pos + 4);
    if (after.charAt(0) === '\n') after = after.slice(1);
    var fm = {};
    fmRaw.split('\n').forEach(function (line) {
      if (!line.trim()) return;
      var i = line.indexOf(':');
      if (i < 0) return;
      var k = line.slice(0, i).trim();
      var v = line.slice(i + 1).trim();
      if (!k) return;
      if (v === '') { fm[k] = ''; return; }
      try { fm[k] = JSON.parse(v); } catch (e) { fm[k] = v.replace(/^["']|["']$/g, ''); }
    });
    return { fm: fm, body: after.replace(/^\n+/, '').replace(/\s+$/, '') };
  }

  function serializeContentFile(fm, body) {
    var out = '---\n';
    FM_ORDER.forEach(function (k) {
      if (fm[k] === undefined || fm[k] === null) return;
      out += k + ': ' + JSON.stringify(fm[k]) + '\n';
    });
    out += '---\n\n';
    out += String(body || '').replace(/\r\n/g, '\n').trim() + '\n';
    return out;
  }

  /* ================= 载入仓库内容 ================= */

  function loadAll() {
    return Promise.all([
      getFile('content/meta.json'),
      listDir('content/posts'),
      listDir('content/pages'),
      listDir('site/usr/uploads/covers').catch(function () { return []; })
    ]).then(function (res) {
      var metaFile = res[0], postEntries = res[1], pageEntries = res[2], coverEntries = res[3];
      if (!metaFile) throw new Error('仓库里缺少 content/meta.json，请先确认内容层已提交');
      var meta;
      try { meta = JSON.parse(metaFile.text); } catch (e) { throw new Error('content/meta.json 不是合法的 JSON'); }
      meta.site = meta.site || {};
      meta.categories = meta.categories || [];
      meta.tags = meta.tags || [];
      meta.music = meta.music || [];

      var postFiles = postEntries.filter(function (e) { return e.type === 'file' && /\.md$/i.test(e.name); });
      var pageFiles = pageEntries.filter(function (e) { return e.type === 'file' && /\.md$/i.test(e.name); });
      return Promise.all([
        Promise.all(postFiles.map(function (e) {
          return getFile(e.path).then(function (f) {
            var parsed = parseContentFile(f ? f.text : '');
            return { file: e.path, name: e.name, fm: parsed.fm, body: parsed.body };
          });
        })),
        Promise.all(pageFiles.map(function (e) {
          return getFile(e.path).then(function (f) {
            var parsed = parseContentFile(f ? f.text : '');
            return { file: e.path, name: e.name, fm: parsed.fm, body: parsed.body };
          });
        })),
        meta, coverEntries
      ]);
    }).then(function (res) {
      state.meta = res[2];
      state.posts = res[0];
      state.pages = res[1];
      state.covers = (res[3] || []).filter(function (e) { return e.type === 'file'; }).map(function (e) {
        return '/usr/' + String(e.path || '').replace(/^site\/usr\//, '');
      });
    });
  }

  function nextCid() {
    var max = 0;
    state.posts.concat(state.pages).forEach(function (p) {
      var c = Number(p.fm.cid) || 0;
      if (c > max) max = c;
    });
    return max + 1;
  }

  function metaText(meta) { return JSON.stringify(meta || state.meta, null, 2) + '\n'; }

  function setBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) {
      btn.dataset.origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = busyText || '提交中…';
    } else {
      btn.disabled = false;
      if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
    }
  }

  /* ================= 登录 / 会话 ================= */

  function showLoginError(msg) {
    loginError.textContent = msg;
    loginError.hidden = !msg;
  }
  function showLogin(msg) {
    mainView.hidden = true;
    loginView.hidden = false;
    tokenInput.value = '';
    showLoginError(msg || '');
    setTimeout(function () { tokenInput.focus(); }, 50);
  }

  function verifyAndEnter(token, auto) {
    token = String(token || '').trim();
    if (!token) { showLoginError('请先填写 GitHub 令牌，或点击下方「只读浏览」'); return Promise.resolve(); }
    var btn = $('#loginBtn');
    setBusy(btn, true, '验证中…');
    state.token = token;
    return gh(repoPath('')).then(function (repo) {
      if (!repo) throw new Error('找不到仓库 ' + CFG.owner + '/' + CFG.repo);
      state.canWrite = !!(repo.permissions && repo.permissions.push);
      if (!state.canWrite) {
        state.token = '';
        showLoginError('令牌可以读取仓库，但没有写入权限。请把该令牌的 Contents 权限设为 Read and write 后重试。');
        return;
      }
      localStorage.setItem(LS_TOKEN, token);
      return enterApp();
    }).catch(function (e) {
      state.token = '';
      state.canWrite = false;
      if (auto) localStorage.removeItem(LS_TOKEN);
      if (auto) showLogin('');
      else showLoginError(e.message || '登录失败');
    }).then(function () { setBusy(btn, false); });
  }

  function logout() {
    localStorage.removeItem(LS_TOKEN);
    state.token = '';
    state.canWrite = false;
    state.meta = null;
    state.posts = [];
    state.pages = [];
    state.editing = null;
    state.musicDraft = null;
    showLogin('');
  }

  function enterApp() {
    loginView.hidden = true;
    mainView.hidden = false;
    if (!state.view) state.view = 'posts';
    return refreshAll(true);
  }

  function refreshAll(showLoading) {
    if (showLoading) contentEl.innerHTML = '<div class="loading"><div class="spinner"></div><div>正在读取仓库内容…</div></div>';
    return loadAll().then(function () {
      render();
    }).catch(function (e) {
      if (e.status === 401) { logout(); showLoginError(e.message); return; }
      contentEl.innerHTML = '<div class="card"><div class="empty"><strong>读取内容失败</strong>' + esc(e.message || '未知错误') +
        '<div style="margin-top:14px"><button class="btn primary" data-action="reload">重新加载</button></div></div></div>';
    });
  }

  /* ================= 渲染入口 ================= */

  function bannerHtml() {
    if (state.canWrite) return '';
    var msg = state.token
      ? '当前令牌只有读取权限，无法保存。请更换带 Contents 读写权限的令牌。'
      : '当前为只读预览（未填写令牌）：可以查看全部内容，保存操作需要先填写 GitHub 令牌。';
    return '<div class="banner"><span>' + msg + '</span><button type="button" class="btn sm primary" data-action="open-login">填写令牌</button></div>';
  }

  function updateNav() {
    var base = state.view === 'posts-editor' ? 'posts' : state.view === 'pages-editor' ? 'pages' : state.view;
    $all('.nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === base);
    });
  }

  function render() {
    updateNav();
    if (!state.meta) return;
    var v = state.view;
    if (v === 'posts') viewPosts();
    else if (v === 'posts-editor') viewPostEditor();
    else if (v === 'pages') viewPages();
    else if (v === 'pages-editor') viewPageEditor();
    else if (v === 'taxonomies') viewTaxonomies();
    else if (v === 'settings') viewSettings();
    else if (v === 'music') viewMusic();
    else { state.view = 'posts'; viewPosts(); }
  }

  /* ================= 文章列表 ================= */

  function postCategory(p) { return p.fm.category || ''; }
  function postTags(p) { return Array.isArray(p.fm.tags) ? p.fm.tags : []; }
  function isDraft(p) { return p.fm.status === 'draft'; }

  function viewPosts() {
    var all = state.posts.slice().sort(function (a, b) {
      return (Number(b.fm.cid) || 0) - (Number(a.fm.cid) || 0);
    });
    var pub = all.filter(function (p) { return !isDraft(p); }).length;
    var drafts = all.length - pub;
    contentEl.innerHTML = bannerHtml() +
      '<div class="page-head"><div><h2>文章</h2><div class="sub">共 ' + all.length + ' 篇 · 已发布 ' + pub + ' · 草稿 ' + drafts + '</div></div>' +
      '<button type="button" class="btn primary" data-action="new-post">＋ 新建文章</button></div>' +
      '<div class="toolbar">' +
      '<input type="search" id="postSearch" placeholder="搜索标题、标签、分类…" value="' + esc(state.postFilter.q) + '">' +
      '<div class="tabs" id="postTabs">' +
      tabHtml('all', '全部', all.length) + tabHtml('publish', '已发布', pub) + tabHtml('draft', '草稿', drafts) +
      '</div></div>' +
      '<div class="list" id="postList"></div>';
    renderPostList();
  }
  function tabHtml(key, label, n) {
    return '<button type="button" class="tab' + (state.postFilter.status === key ? ' active' : '') + '" data-status="' + key + '">' + label + ' ' + n + '</button>';
  }
  function renderPostList() {
    var wrap = $('#postList');
    if (!wrap) return;
    var f = state.postFilter;
    var q = f.q.trim().toLowerCase();
    var list = state.posts.filter(function (p) {
      if (f.status === 'publish' && isDraft(p)) return false;
      if (f.status === 'draft' && !isDraft(p)) return false;
      if (!q) return true;
      var hay = [p.fm.title, p.fm.slug, postCategory(p), postTags(p).join(' '), p.fm.cid].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    }).sort(function (a, b) { return (Number(b.fm.cid) || 0) - (Number(a.fm.cid) || 0); });

    if (!state.posts.length) {
      wrap.innerHTML = '<div class="card"><div class="empty"><strong>还没有文章</strong>点击右上角「新建文章」写下第一篇吧。<div style="margin-top:14px"><button type="button" class="btn primary" data-action="new-post">＋ 新建文章</button></div></div></div>';
      return;
    }
    if (!list.length) {
      wrap.innerHTML = '<div class="card"><div class="empty">没有符合条件的文章</div></div>';
      return;
    }
    wrap.innerHTML = list.map(function (p) {
      var tags = postTags(p).map(function (t) { return '<span class="tag-pill">' + esc(t) + '</span>'; }).join('');
      return '<div class="item"><div class="item-main">' +
        '<div class="item-title"><span class="t">' + esc(p.fm.title || '（无标题）') + '</span>' +
        (isDraft(p) ? '<span class="badge draft">草稿</span>' : '<span class="badge publish">已发布</span>') + '</div>' +
        '<div class="item-meta">' + (isDraft(p) ? '创建于 ' + esc(fmtDate(p.fm.date)) : esc(fmtDate(p.fm.date))) +
        (postCategory(p) ? '<span class="dot">' + esc(postCategory(p)) + '</span>' : '') +
        tags + '<span class="dot">#' + esc(p.fm.cid || '?') + '</span></div></div>' +
        '<div class="item-actions">' +
        (!isDraft(p) && p.fm.cid ? '<a class="btn ghost" href="' + esc(BLOG_ROOT + 'archives/' + p.fm.cid + '/') + '" target="_blank" rel="noopener">查看</a>' : '') +
        '<button type="button" class="btn ghost" data-action="edit-post" data-file="' + esc(p.file) + '">编辑</button>' +
        '<button type="button" class="btn danger-ghost" data-action="delete-post" data-file="' + esc(p.file) + '">删除</button>' +
        '</div></div>';
    }).join('');
  }

  /* ================= 文章编辑器 ================= */

  function openPostEditor(post) {
    state.view = 'posts-editor';
    if (post) {
      var d = post.fm;
      state.editing = {
        type: 'post', file: post.file, isNew: false, slugTouched: true,
        data: {
          title: d.title || '', slug: d.slug || '', cid: Number(d.cid) || nextCid(),
          date: d.date || '', status: d.status === 'draft' ? 'draft' : 'publish',
          category: d.category || '', tags: Array.isArray(d.tags) ? d.tags.slice() : [],
          cover: d.cover || '', articleType: d.articleType || 'article',
          allowComment: d.allowComment !== false, body: post.body || ''
        }
      };
    } else {
      var cats = state.meta.categories || [];
      state.editing = {
        type: 'post', file: null, isNew: true, slugTouched: false,
        data: {
          title: '', slug: '', cid: nextCid(), date: new Date().toISOString(), status: 'publish',
          category: cats.length ? cats[0].name : '', tags: [], cover: '', articleType: 'article',
          allowComment: true, body: ''
        }
      };
    }
    render();
  }

  function coverOptionsHtml() {
    return (state.covers || []).map(function (c) { return '<option value="' + esc(c) + '"></option>'; }).join('');
  }
  function categoryOptionsHtml(selected) {
    return state.meta.categories.map(function (c) {
      return '<option value="' + esc(c.name) + '"' + (c.name === selected ? ' selected' : '') + '>' + esc(c.name) + '</option>';
    }).join('');
  }
  function tagOptionsHtml() {
    return state.meta.tags.map(function (t) { return '<option value="' + esc(t.name) + '"></option>'; }).join('');
  }
  function articleTypeOptionsHtml(sel) {
    var opts = [['article', '普通文章'], ['daily', '日常'], ['normal', '无封面']];
    return opts.map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === sel ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('');
  }

  function viewPostEditor() {
    var ed = state.editing;
    if (!ed || ed.type !== 'post') { state.view = 'posts'; viewPosts(); return; }
    var d = ed.data;
    contentEl.innerHTML = bannerHtml() +
      '<div class="editor-head"><button type="button" class="btn ghost" data-action="back-posts">← 返回列表</button>' +
      '<div class="editor-actions">' +
      (!ed.isNew ? '<button type="button" class="btn danger-ghost" data-action="delete-editing">删除</button>' : '') +
      '<button type="button" class="btn primary" data-action="save-post">保存文章</button></div></div>' +
      '<h2 style="margin:0 0 14px;font-size:19px">' + (ed.isNew ? '新建文章' : '编辑文章') + '</h2>' +
      '<div class="editor-grid"><div class="card">' +
      '<label class="field"><span>标题</span><input id="fTitle" type="text" placeholder="写下一个好标题…" value="' + esc(d.title) + '"></label>' +
      '<div class="row2">' +
      '<label class="field"><span>链接别名（slug，用于文件命名）</span><input id="fSlug" type="text" placeholder="留空将自动生成" value="' + esc(d.slug) + '"></label>' +
      '<label class="field"><span>状态</span><select id="fStatus"><option value="publish"' + (d.status === 'publish' ? ' selected' : '') + '>已发布（保存后上线）</option><option value="draft"' + (d.status === 'draft' ? ' selected' : '') + '>草稿（不对外展示）</option></select></label>' +
      '</div>' +
      '<div class="row2">' +
      '<label class="field"><span>发布日期</span><input id="fDate" type="datetime-local" value="' + esc(toLocalInput(d.date)) + '"></label>' +
      '<label class="field"><span>分类</span><select id="fCategory">' + categoryOptionsHtml(d.category) + '</select></label>' +
      '</div>' +
      '<label class="field"><span>标签（用逗号分隔，可用已有标签）</span><input id="fTags" type="text" list="tagList" placeholder="阅读, 经济" value="' + esc(d.tags.join(', ')) + '"><datalist id="tagList">' + tagOptionsHtml() + '</datalist></label>' +
      '<div class="field"><div class="field-head"><span>正文（Markdown）</span>' +
      '<div class="seg"><button type="button" id="tabWrite" class="active" data-action="mode-write">编辑</button><button type="button" id="tabPreview" data-action="mode-preview">预览</button></div></div>' +
      '<textarea id="fBody" class="code" spellcheck="false" placeholder="在这里用 Markdown 写作…">' + esc(d.body) + '</textarea>' +
      '<div id="fPreview" class="md-preview" hidden></div>' +
      '<p class="hint">支持 Markdown 与 Typecho 短代码。首页卡片摘要会自动截取正文开头；在正文中插入一行 <code>&lt;!--more--&gt;</code> 可手动指定摘要截断位置（它之前的内容作为摘要，且不会出现在摘要文本里）。</p>' +
      '</div></div>' +
      '<aside class="editor-side card"><h3>封面与样式</h3>' +
      '<label class="field"><span>封面图（留空使用随机初音封面）</span><input id="fCover" type="text" list="coverList" placeholder="/usr/uploads/covers/xxx.svg 或 https://…" value="' + esc(d.cover) + '"><datalist id="coverList">' + coverOptionsHtml() + '</datalist></label>' +
      '<img id="coverPreview" class="cover-preview" alt="封面预览" hidden>' +
      '<label class="field"><span>文章类型</span><select id="fArticleType">' + articleTypeOptionsHtml(d.articleType) + '</select></label>' +
      '<p class="hint">「普通文章」在卡片顶部显示封面图；「无封面」不显示封面区。文章访问地址为 <code>/archives/' + esc(d.cid) + '/</code>，slug 仅用于文件命名，不影响文章链接。</p>' +
      '</aside></div>';
    syncCoverPreview();
  }

  function previewUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (/^(https?:)?\/\//i.test(u) || /^data:/i.test(u)) return u;
    if (u.charAt(0) === '/') return BLOG_ROOT + u.replace(/^\/+/, '');
    return BLOG_ROOT + u.replace(/^\.\//, '');
  }
  function syncCoverPreview() {
    var inp = $('#fCover'), img = $('#coverPreview');
    if (!inp || !img) return;
    var u = inp.value.trim();
    if (!u) { img.hidden = true; img.removeAttribute('src'); return; }
    img.onload = function () { img.hidden = false; };
    img.onerror = function () { img.hidden = true; };
    img.src = previewUrl(u);
  }

  function collectPostFromEditor() {
    var ed = state.editing;
    var title = $('#fTitle').value.trim();
    if (!title) { toast('请填写文章标题', 'error'); $('#fTitle').focus(); return null; }
    var cat = $('#fCategory').value;
    if (!state.meta.categories.some(function (c) { return c.name === cat; })) {
      toast('请先在「分类与标签」里创建分类', 'error'); return null;
    }
    var cid = Number(ed.data.cid) || nextCid();
    var usedSlugs = {};
    state.posts.forEach(function (p) { if (p.file !== ed.file) usedSlugs[p.fm.slug] = 1; });
    var base = slugify($('#fSlug').value) || ('post-' + cid);
    var slug = uniqueSlug(base, usedSlugs);
    return {
      title: title,
      slug: slug,
      cid: cid,
      date: fromLocalInput($('#fDate').value),
      updated: new Date().toISOString(),
      status: $('#fStatus').value === 'draft' ? 'draft' : 'publish',
      category: cat,
      tags: splitTags($('#fTags').value),
      cover: $('#fCover').value.trim(),
      articleType: $('#fArticleType').value || 'article',
      allowComment: ed.data.allowComment !== false,
      body: $('#fBody').value.replace(/\r\n/g, '\n').trim()
    };
  }

  function savePostEditing() {
    if (!requireWrite()) return;
    var ed = state.editing;
    if (!ed || ed.type !== 'post') return;
    var data = collectPostFromEditor();
    if (!data) return;
    var status = data.status;
    var body = data.body; delete data.body;
    var meta = deepClone(state.meta);
    var metaDirty = false;
    var existingTags = {};
    meta.tags.forEach(function (t) { existingTags[t.name] = 1; });
    data.tags.forEach(function (t) {
      if (!existingTags[t]) {
        var base = slugify(t) || ('tag-' + (meta.tags.length + 1));
        var used = {};
        meta.tags.forEach(function (x) { used[x.slug] = 1; });
        meta.tags.push({ name: t, slug: uniqueSlug(base, used) });
        existingTags[t] = 1;
        metaDirty = true;
      }
    });
    var targetPath = 'content/posts/' + data.slug + '.md';
    var changes = [];
    if (ed.file && ed.file !== targetPath) changes.push({ path: ed.file, 'delete': true });
    changes.push({ path: targetPath, text: serializeContentFile(data, body) });
    if (metaDirty) changes.push({ path: 'content/meta.json', text: metaText(meta) });
    var message = (ed.isNew ? '新建' : '更新') + (status === 'draft' ? '草稿' : '文章') + '《' + data.title + '》';
    var btn = $('[data-action="save-post"]');
    setBusy(btn, true);
    commitChanges(changes, message).then(function () {
      state.editing = null;
      state.view = 'posts';
      return loadAll();
    }).then(function () {
      render();
      toast('已保存并提交：「' + message + '」。GitHub Actions 正在重新部署，约 1–2 分钟生效' + (status === 'draft' ? '（草稿不会出现在线上）' : ''), 'ok');
    }).catch(function (e) {
      handleError(e);
      setBusy(btn, false);
    });
  }

  function deleteCurrentEditing() {
    if (!requireWrite()) return;
    var ed = state.editing;
    if (!ed || !ed.file) return;
    var title = (ed.data && ed.data.title) || '未命名';
    confirmDialog('删除' + (ed.type === 'post' ? '文章' : '页面'), '确定删除《' + title + '》吗？\n删除会提交到 GitHub 并在部署后从线上移除，此操作不可撤销（仍可在 GitHub 提交历史中找回）。', '删除', true).then(function (ok) {
      if (!ok) return;
      commitChanges([{ path: ed.file, 'delete': true }], '删除' + (ed.type === 'post' ? '文章' : '页面') + '《' + title + '》').then(function () {
        state.editing = null;
        state.view = ed.type === 'post' ? 'posts' : 'pages';
        return loadAll();
      }).then(function () {
        render();
        toast('已删除《' + title + '》，Actions 正在重新部署', 'ok');
      }).catch(handleError);
    });
  }

  /* ================= 独立页面 ================= */

  function viewPages() {
    var pages = state.pages.slice().sort(function (a, b) {
      return (Number(a.fm.order) || 0) - (Number(b.fm.order) || 0) || (Number(a.fm.cid) || 0) - (Number(b.fm.cid) || 0);
    });
    var rows = pages.map(function (p) {
      var tpl = p.fm.template || 'page.php';
      return '<div class="item"><div class="item-main">' +
        '<div class="item-title"><span class="t">' + esc(p.fm.title || '（无标题）') + '</span>' +
        (p.fm.status === 'draft' ? '<span class="badge draft">草稿</span>' : '<span class="badge publish">已发布</span>') + '</div>' +
        '<div class="item-meta"><span>/' + esc(p.fm.slug || '') + '.html</span><span class="dot">模板 ' + esc(tpl) + '</span><span class="dot">排序 ' + esc(p.fm.order || 0) + '</span></div></div>' +
        '<div class="item-actions">' +
        (p.fm.status !== 'draft' ? '<a class="btn ghost" href="' + esc(BLOG_ROOT + (p.fm.slug || '') + '.html') + '" target="_blank" rel="noopener">查看</a>' : '') +
        '<button type="button" class="btn ghost" data-action="edit-page" data-file="' + esc(p.file) + '">编辑</button>' +
        '<button type="button" class="btn danger-ghost" data-action="delete-page" data-file="' + esc(p.file) + '">删除</button>' +
        '</div></div>';
    }).join('');
    contentEl.innerHTML = bannerHtml() +
      '<div class="page-head"><div><h2>独立页面</h2><div class="sub">「关于」「归档」等通过导航菜单访问的页面</div></div>' +
      '<button type="button" class="btn primary" data-action="new-page">＋ 新建页面</button></div>' +
      (pages.length ? '<div class="list">' + rows + '</div>'
        : '<div class="card"><div class="empty"><strong>还没有独立页面</strong>点击右上角「新建页面」创建一个吧。</div></div>');
  }

  function templateOptionsHtml(sel) {
    var list = PAGE_TEMPLATES.slice();
    if (sel && !list.some(function (t) { return t[0] === sel; })) list.push([sel, sel]);
    return list.map(function (t) {
      return '<option value="' + esc(t[0]) + '"' + (t[0] === (sel || 'page.php') ? ' selected' : '') + '>' + esc(t[1]) + '</option>';
    }).join('');
  }

  function openPageEditor(page) {
    state.view = 'pages-editor';
    if (page) {
      var d = page.fm;
      state.editing = {
        type: 'page', file: page.file, isNew: false, slugTouched: true,
        data: {
          title: d.title || '', slug: d.slug || '', cid: Number(d.cid) || nextCid(),
          date: d.date || '', status: d.status === 'draft' ? 'draft' : 'publish',
          template: d.template || 'page.php', order: Number(d.order) || 0, body: page.body || ''
        }
      };
    } else {
      var maxOrder = 0;
      state.pages.forEach(function (p) { if ((Number(p.fm.order) || 0) > maxOrder) maxOrder = Number(p.fm.order) || 0; });
      state.editing = {
        type: 'page', file: null, isNew: true, slugTouched: false,
        data: { title: '', slug: '', cid: nextCid(), date: new Date().toISOString(), status: 'publish', template: 'page.php', order: maxOrder + 1, body: '' }
      };
    }
    render();
  }

  function viewPageEditor() {
    var ed = state.editing;
    if (!ed || ed.type !== 'page') { state.view = 'pages'; viewPages(); return; }
    var d = ed.data;
    contentEl.innerHTML = bannerHtml() +
      '<div class="editor-head"><button type="button" class="btn ghost" data-action="back-pages">← 返回页面列表</button>' +
      '<div class="editor-actions">' +
      (!ed.isNew ? '<button type="button" class="btn danger-ghost" data-action="delete-editing">删除</button>' : '') +
      '<button type="button" class="btn primary" data-action="save-page">保存页面</button></div></div>' +
      '<h2 style="margin:0 0 14px;font-size:19px">' + (ed.isNew ? '新建页面' : '编辑页面') + '</h2>' +
      '<div class="editor-grid"><div class="card">' +
      '<label class="field"><span>页面标题</span><input id="fTitle" type="text" value="' + esc(d.title) + '"></label>' +
      '<div class="row2">' +
      '<label class="field"><span>页面别名（slug，决定访问地址）</span><input id="fSlug" type="text" placeholder="about" value="' + esc(d.slug) + '"></label>' +
      '<label class="field"><span>状态</span><select id="fStatus"><option value="publish"' + (d.status === 'publish' ? ' selected' : '') + '>已发布</option><option value="draft"' + (d.status === 'draft' ? ' selected' : '') + '>草稿</option></select></label>' +
      '</div>' +
      '<div class="row2">' +
      '<label class="field"><span>页面模板</span><select id="fTemplate">' + templateOptionsHtml(d.template) + '</select></label>' +
      '<label class="field"><span>导航排序（数字越小越靠前）</span><input id="fOrder" type="number" value="' + esc(d.order) + '"></label>' +
      '</div>' +
      '<label class="field"><span>发布日期</span><input id="fDate" type="datetime-local" value="' + esc(toLocalInput(d.date)) + '"></label>' +
      '<div class="field"><div class="field-head"><span>页面内容（Markdown）</span>' +
      '<div class="seg"><button type="button" id="tabWrite" class="active" data-action="mode-write">编辑</button><button type="button" id="tabPreview" data-action="mode-preview">预览</button></div></div>' +
      '<textarea id="fBody" class="code" spellcheck="false">' + esc(d.body) + '</textarea>' +
      '<div id="fPreview" class="md-preview" hidden></div>' +
      '</div></div>' +
      '<aside class="editor-side card"><h3>页面说明</h3>' +
      '<p class="hint">页面访问地址为 <code>/' + esc(d.slug || 'slug') + '.html</code>。修改别名会改变页面地址，请留意站内链接与导航菜单。</p>' +
      '<p class="hint">导航菜单（关于、归档等）由主题配置决定；新建页面后如需出现在菜单里，可在主题设置中调整。</p>' +
      '</aside></div>';
  }

  function savePageEditing() {
    if (!requireWrite()) return;
    var ed = state.editing;
    if (!ed || ed.type !== 'page') return;
    var title = $('#fTitle').value.trim();
    if (!title) { toast('请填写页面标题', 'error'); $('#fTitle').focus(); return; }
    var cid = Number(ed.data.cid) || nextCid();
    var usedSlugs = {};
    state.pages.forEach(function (p) { if (p.file !== ed.file) usedSlugs[p.fm.slug] = 1; });
    var base = slugify($('#fSlug').value) || ('page-' + cid);
    var slug = uniqueSlug(base, usedSlugs);
    if (!$('#fSlug').value.trim() && ed.isNew) {
      // 用户没填别名且标题无法转写时，用 page-<cid>
    }
    var data = {
      title: title, slug: slug, cid: cid,
      date: fromLocalInput($('#fDate').value), updated: new Date().toISOString(),
      status: $('#fStatus').value === 'draft' ? 'draft' : 'publish',
      template: $('#fTemplate').value || 'page.php',
      order: Number($('#fOrder').value) || 0
    };
    var body = $('#fBody').value.replace(/\r\n/g, '\n').trim();
    var targetPath = 'content/pages/' + slug + '.md';
    var changes = [];
    if (ed.file && ed.file !== targetPath) changes.push({ path: ed.file, 'delete': true });
    changes.push({ path: targetPath, text: serializeContentFile(data, body) });
    var message = (ed.isNew ? '新建' : '更新') + '页面《' + title + '》';
    var btn = $('[data-action="save-page"]');
    setBusy(btn, true);
    commitChanges(changes, message).then(function () {
      state.editing = null;
      state.view = 'pages';
      return loadAll();
    }).then(function () {
      render();
      toast('已保存并提交：「' + message + '」。GitHub Actions 正在重新部署，约 1–2 分钟生效', 'ok');
    }).catch(function (e) {
      handleError(e);
      setBusy(btn, false);
    });
  }

  function deletePageByFile(file) {
    if (!requireWrite()) return;
    var page = state.pages.filter(function (p) { return p.file === file; })[0];
    if (!page) return;
    confirmDialog('删除页面', '确定删除页面《' + page.fm.title + '》吗？\n删除会提交到 GitHub 并在部署后从线上移除。', '删除', true).then(function (ok) {
      if (!ok) return;
      commitChanges([{ path: file, 'delete': true }], '删除页面《' + page.fm.title + '》').then(function () {
        return loadAll();
      }).then(function () {
        render();
        toast('已删除页面《' + page.fm.title + '》，Actions 正在重新部署', 'ok');
      }).catch(handleError);
    });
  }

  /* ================= 分类与标签 ================= */

  function catRowHtml(c, idx) {
    c = c || { name: '', slug: '', description: '', order: idx + 1 };
    return '<div class="tax-row" data-orig-name="' + esc(c._origName || '') + '">' +
      '<input type="text" class="tx-name" placeholder="分类名称" value="' + esc(c.name) + '">' +
      '<input type="text" class="tx-slug" placeholder="slug（英文）" value="' + esc(c.slug) + '">' +
      '<input type="number" class="tx-order" title="排序" value="' + esc(c.order) + '">' +
      '<button type="button" class="remove" data-action="del-tax-row" title="移除">×</button>' +
      '<input type="text" class="tx-desc" placeholder="分类描述（可选，显示在分类页）" value="' + esc(c.description || '') + '"></div>';
  }
  function tagRowHtml(t) {
    t = t || { name: '', slug: '' };
    return '<div class="tax-row tags" data-orig-name="' + esc(t._origName || '') + '">' +
      '<input type="text" class="tx-name" placeholder="标签名称" value="' + esc(t.name) + '">' +
      '<input type="text" class="tx-slug" placeholder="slug（英文）" value="' + esc(t.slug) + '">' +
      '<button type="button" class="remove" data-action="del-tax-row" title="移除">×</button></div>';
  }

  function viewTaxonomies() {
    var catRows = state.meta.categories.map(function (c, i) {
      return catRowHtml({ name: c.name, slug: c.slug, description: c.description || '', order: c.order || i + 1, _origName: c.name }, i);
    }).join('');
    var tagRows = state.meta.tags.map(function (t) {
      return tagRowHtml({ name: t.name, slug: t.slug, _origName: t.name });
    }).join('');
    contentEl.innerHTML = bannerHtml() +
      '<div class="page-head"><div><h2>分类与标签</h2><div class="sub">重命名分类/标签会自动同步到相关文章；修改后点击右上角「保存修改」</div></div>' +
      '<button type="button" class="btn primary" data-action="save-tax">保存修改</button></div>' +
      '<div class="tax-grid">' +
      '<div class="card"><div class="tax-card-head"><h3>分类</h3><button type="button" class="btn sm ghost" data-action="add-cat">＋ 添加分类</button></div>' +
      '<div class="tax-col-labels"><span>名称</span><span>slug</span><span>排序</span><span></span></div>' +
      '<div id="catRows">' + catRows + '</div>' +
      '<p class="hint">分类 slug 用于地址 <code>/category/&lt;slug&gt;/</code>；有文章使用的分类不能直接删除。</p></div>' +
      '<div class="card"><div class="tax-card-head"><h3>标签</h3><button type="button" class="btn sm ghost" data-action="add-tag">＋ 添加标签</button></div>' +
      '<div class="tax-col-labels tags"><span>名称</span><span>slug</span><span></span></div>' +
      '<div id="tagRows">' + tagRows + '</div>' +
      '<p class="hint">标签 slug 用于地址 <code>/tag/&lt;slug&gt;/</code>；移除仍在使用的标签时，保存后会从相关文章中同步移除。</p></div>' +
      '</div>';
  }

  function collectTaxRows() {
    var cats = $all('#catRows .tax-row').map(function (row, i) {
      return {
        origName: row.getAttribute('data-orig-name') || '',
        name: $('.tx-name', row).value.trim(),
        slug: $('.tx-slug', row).value.trim().toLowerCase(),
        description: $('.tx-desc', row).value.trim(),
        order: Number($('.tx-order', row).value) || (i + 1)
      };
    });
    var tags = $all('#tagRows .tax-row').map(function (row) {
      return {
        origName: row.getAttribute('data-orig-name') || '',
        name: $('.tx-name', row).value.trim(),
        slug: $('.tx-slug', row).value.trim().toLowerCase()
      };
    });
    return { cats: cats, tags: tags };
  }

  function saveTaxonomies() {
    if (!requireWrite()) return;
    var rows = collectTaxRows();
    var errors = [];
    var cats = rows.cats.filter(function (c) { return c.name || c.slug || c.origName; });
    var tags = rows.tags.filter(function (t) { return t.name || t.slug || t.origName; });

    if (!cats.length) { toast('至少需要保留一个分类', 'error'); return; }
    var seenCatName = {}, seenCatSlug = {};
    cats.forEach(function (c) {
      if (!c.name) errors.push('分类名称不能为空');
      if (!/^[a-z0-9][a-z0-9-]*$/.test(c.slug)) {
        c.slug = slugify(c.slug || c.name);
        if (!/^[a-z0-9][a-z0-9-]*$/.test(c.slug)) errors.push('分类「' + (c.name || '?') + '」需要填写英文 slug');
      }
      if (c.name) {
        var key = c.name.toLowerCase();
        if (seenCatName[key]) errors.push('分类名称重复：「' + c.name + '」');
        seenCatName[key] = 1;
      }
      if (seenCatSlug[c.slug]) errors.push('分类 slug 重复：「' + c.slug + '」');
      seenCatSlug[c.slug] = 1;
    });
    var seenTagName = {}, seenTagSlug = {};
    tags.forEach(function (t) {
      if (!t.name) errors.push('标签名称不能为空');
      if (!/^[a-z0-9][a-z0-9-]*$/.test(t.slug)) {
        t.slug = slugify(t.slug || t.name) || ('tag-' + (Object.keys(seenTagSlug).length + 1));
      }
      if (t.slug) {
        if (seenTagSlug[t.slug]) errors.push('标签 slug 重复：「' + t.slug + '」');
        seenTagSlug[t.slug] = 1;
      }
      if (t.name) {
        if (seenTagName[t.name]) errors.push('标签名称重复：「' + t.name + '」');
        seenTagName[t.name] = 1;
      }
    });
    var errUnique = errors[0];
    if (errUnique) { toast(errUnique, 'error'); return; }

    // 被删 / 被改名的旧分类与标签（改名不算删除）
    var newCatNames = {}, newTagNames = {}, catRename = {}, tagRename = {};
    cats.forEach(function (c) { newCatNames[c.name] = 1; if (c.origName && c.origName !== c.name) catRename[c.origName] = c.name; });
    tags.forEach(function (t) { newTagNames[t.name] = 1; if (t.origName && t.origName !== t.name) tagRename[t.origName] = t.name; });
    var removedCats = state.meta.categories.filter(function (c) { return !newCatNames[c.name] && !catRename[c.name]; }).map(function (c) { return c.name; });
    var removedTags = state.meta.tags.filter(function (t) { return !newTagNames[t.name] && !tagRename[t.name]; }).map(function (t) { return t.name; });

    // 删除分类前检查占用
    for (var ri = 0; ri < removedCats.length; ri++) {
      var rc = removedCats[ri];
      var used = state.posts.filter(function (p) { return p.fm.category === rc; }).length;
      if (used) { toast('分类「' + rc + '」下还有 ' + used + ' 篇文章，请先调整这些文章的分类再删除', 'error'); return; }
    }

    // 同步文章
    var postChanges = [];
    state.posts.forEach(function (p) {
      var fm = deepClone(p.fm);
      var changed = false;
      if (catRename[fm.category]) { fm.category = catRename[fm.category]; changed = true; }
      if (Array.isArray(fm.tags)) {
        var next = [];
        fm.tags.forEach(function (t) {
          if (tagRename[t]) { t = tagRename[t]; changed = true; }
          if (removedTags.indexOf(t) >= 0) { changed = true; return; }
          if (next.indexOf(t) < 0) next.push(t);
        });
        fm.tags = next;
      }
      if (changed) {
        postChanges.push({ path: p.file, text: serializeContentFile(fm, p.body) });
      }
    });

    var catOut = cats.map(function (c, i) {
      return { name: c.name, slug: c.slug, description: c.description || '', order: c.order || i + 1 };
    });
    var tagOut = tags.map(function (t) { return { name: t.name, slug: t.slug }; });
    var meta = deepClone(state.meta);
    meta.categories = catOut;
    meta.tags = tagOut;
    var metaChanged = JSON.stringify(meta) !== JSON.stringify(state.meta);
    if (!metaChanged && !postChanges.length) { toast('没有需要保存的修改'); return; }

    var changes = postChanges.concat([{ path: 'content/meta.json', text: metaText(meta) }]);
    var btn = $('[data-action="save-tax"]');
    setBusy(btn, true);
    commitChanges(changes, '更新分类与标签').then(function () {
      return loadAll();
    }).then(function () {
      render();
      toast('分类与标签已保存' + (postChanges.length ? '，并同步更新了 ' + postChanges.length + ' 篇文章' : '') + '。Actions 正在重新部署', 'ok');
    }).catch(function (e) {
      handleError(e);
      setBusy(btn, false);
    });
  }

  /* ================= 站点设置 ================= */

  function colorOptionsHtml(sel) {
    return COLORS.map(function (c) {
      return '<option value="' + c[0] + '"' + (c[0] === sel ? ' selected' : '') + '>' + c[1] + '</option>';
    }).join('');
  }

  function viewSettings() {
    var s = state.meta.site || {};
    contentEl.innerHTML = bannerHtml() +
      '<div class="page-head"><div><h2>站点设置</h2><div class="sub">博客名称、描述、页脚与主题配色，保存后自动部署</div></div></div>' +
      '<div class="card settings-grid">' +
      '<label class="field"><span>站点标题</span><input id="sTitle" type="text" value="' + esc(s.title || '') + '"><p class="hint">显示在顶部导航、浏览器标题与搜索引擎结果。</p></label>' +
      '<label class="field"><span>站点昵称</span><input id="sNickname" type="text" value="' + esc(s.nickname || '') + '"><p class="hint">显示在侧边栏头像旁的昵称、页脚 <code>{name}</code> 以及 RSS 标题。</p></label>' +
      '<label class="field"><span>个人描述（侧边栏）</span><textarea id="sDescribe" rows="2">' + esc(s.describe || '') + '</textarea><p class="hint">显示在侧边栏头像下方；留空时主题会尝试显示随机一言。</p></label>' +
      '<label class="field"><span>SEO 描述</span><textarea id="sSeoDesc" rows="2">' + esc(s.seoDescription || '') + '</textarea><p class="hint">用于搜索引擎与分享卡片的站点描述。</p></label>' +
      '<label class="field"><span>SEO 关键词</span><input id="sKeywords" type="text" value="' + esc(s.keywords || '') + '"><p class="hint">用英文逗号分隔，例如：个人博客,拾光,读书笔记</p></label>' +
      '<label class="field"><span>页脚版权文案</span><input id="sCopy" type="text" value="' + esc(s.copy || '') + '"><p class="hint">支持占位符 <code>{year}</code> 当前年份、<code>{name}</code> 站点昵称、<code>{site}</code> 站点地址，可写 HTML 链接。</p></label>' +
      '<div class="row2">' +
      '<label class="field"><span>主题主色</span><select id="sPrimary">' + colorOptionsHtml(s.primaryColor || 'pink') + '</select></label>' +
      '<label class="field"><span>主题强调色</span><select id="sAccent">' + colorOptionsHtml(s.accentColor || 'pink') + '</select></label>' +
      '</div>' +
      '<p class="hint">主题色对应 mdui 调色板，默认「粉色」与初音未来主题最搭；修改后部分按钮、链接、标签云颜色会跟随变化。</p>' +
      '<div style="margin-top:16px"><button type="button" class="btn primary" data-action="save-settings">保存设置</button></div>' +
      '</div>';
  }

  function saveSettings() {
    if (!requireWrite()) return;
    var meta = deepClone(state.meta);
    meta.site = meta.site || {};
    meta.site.title = $('#sTitle').value.trim();
    meta.site.nickname = $('#sNickname').value.trim();
    meta.site.describe = $('#sDescribe').value.trim();
    meta.site.seoDescription = $('#sSeoDesc').value.trim();
    meta.site.keywords = $('#sKeywords').value.trim();
    meta.site.copy = $('#sCopy').value.trim();
    meta.site.primaryColor = $('#sPrimary').value;
    meta.site.accentColor = $('#sAccent').value;
    if (!meta.site.title) { toast('站点标题不能为空', 'error'); return; }
    if (JSON.stringify(meta) === JSON.stringify(state.meta)) { toast('没有需要保存的修改'); return; }
    var btn = $('[data-action="save-settings"]');
    setBusy(btn, true);
    commitChanges([{ path: 'content/meta.json', text: metaText(meta) }], '更新站点设置').then(function () {
      return loadAll();
    }).then(function () {
      render();
      toast('站点设置已保存，Actions 正在重新部署', 'ok');
    }).catch(function (e) {
      handleError(e);
      setBusy(btn, false);
    });
  }

  /* ================= 背景音乐 ================= */

  function ensureMusicDraft() {
    if (!state.musicDraft) {
      state.musicDraft = (state.meta.music || []).map(function (t) {
        return {
          uid: musicUid++, title: t.title || '', artist: t.artist || '', url: t.url || '', cover: t.cover || '',
          fileName: '', fileData: null, fileSize: 0
        };
      });
    }
    return state.musicDraft;
  }

  function musicRowHtml(item, idx) {
    var stateText, stateCls;
    if (item.fileData) {
      stateText = '待上传：' + item.fileName + '（' + fmtSize(item.fileSize) + '），保存后写入仓库 content/music/';
      stateCls = 'pending';
    } else if (item.fileName && !item.fileData) {
      stateText = '已取消上传，当前使用上方链接';
      stateCls = '';
    } else if (/^content\/music\//.test(item.url || '')) {
      stateText = '使用仓库内音频：' + item.url;
      stateCls = 'ok';
    } else if (/^https?:\/\//i.test(item.url || '')) {
      stateText = '使用外部音频链接';
      stateCls = '';
    } else {
      stateText = '支持填写音频链接，或选择本地音频文件（≤ 30MB，推荐 mp3 / m4a）';
      stateCls = '';
    }
    return '<div class="music-row" data-uid="' + item.uid + '">' +
      '<div class="music-num">' + (idx + 1) + '</div>' +
      '<div class="music-fields">' +
      '<div class="row2">' +
      '<input type="text" data-music-field="title" placeholder="歌曲名（必填）" value="' + esc(item.title) + '">' +
      '<input type="text" data-music-field="artist" placeholder="歌手（可选）" value="' + esc(item.artist) + '">' +
      '</div><div class="row2">' +
      '<input type="text" data-music-field="url" placeholder="音频链接：https://… 或 content/music/xxx.mp3" value="' + esc(item.url) + '">' +
      '<input type="text" data-music-field="cover" placeholder="封面图链接（可选）" value="' + esc(item.cover) + '">' +
      '</div>' +
      '<div class="music-upload">' +
      '<label class="btn sm ghost">选择本地音频<input type="file" accept="audio/*,.mp3,.m4a,.aac,.ogg,.wav,.flac" data-music-file hidden></label>' +
      (item.fileData ? '<button type="button" class="btn sm ghost" data-action="music-clear-file">取消上传</button>' : '') +
      '<span class="file-state ' + stateCls + '">' + esc(stateText) + '</span>' +
      '</div></div>' +
      '<div class="music-ops">' +
      '<button type="button" data-action="music-up" title="上移">↑</button>' +
      '<button type="button" data-action="music-down" title="下移">↓</button>' +
      '<button type="button" class="del" data-action="music-del" title="删除">×</button>' +
      '</div></div>';
  }

  function viewMusic() {
    var draft = ensureMusicDraft();
    contentEl.innerHTML = bannerHtml() +
      '<div class="page-head"><div><h2>背景音乐</h2><div class="sub">博客右下角的悬浮音乐播放器：访客可播放、切歌、拖动进度，跨页面继续播放</div></div>' +
      '<button type="button" class="btn primary" data-action="music-save">保存播放列表</button></div>' +
      '<div class="card" style="margin-bottom:14px"><p class="hint" style="margin:0">· 可直接填写音频直链（如 mp3 链接），或选择本地音频上传到仓库 <code>content/music/</code>（单文件建议 ≤ 30MB，GitHub 限制 100MB）。<br>· 保存后 Actions 重新部署生效；播放列表为空时，博客不显示播放按钮。请确保你拥有所添加音频的使用权。</p></div>' +
      '<div id="musicRows">' + (draft.length ? draft.map(musicRowHtml).join('') :
        '<div class="card"><div class="empty"><strong>还没有添加歌曲</strong>点击下方「＋ 添加歌曲」，保存后博客右下角就会出现背景音乐播放按钮。</div></div>') + '</div>' +
      '<div class="music-bar"><button type="button" class="btn ghost" data-action="music-add">＋ 添加歌曲</button>' +
      '<button type="button" class="btn primary" data-action="music-save">保存播放列表</button></div>';
  }

  function syncMusicInputsToDraft() {
    if (!state.musicDraft) return;
    $all('.music-row').forEach(function (row) {
      var item = state.musicDraft.filter(function (x) { return String(x.uid) === row.getAttribute('data-uid'); })[0];
      if (!item) return;
      $all('[data-music-field]', row).forEach(function (inp) {
        item[inp.getAttribute('data-music-field')] = inp.value;
      });
    });
  }

  function renderMusicRows() {
    var wrap = $('#musicRows');
    if (!wrap || !state.musicDraft) return;
    wrap.innerHTML = state.musicDraft.length ? state.musicDraft.map(musicRowHtml).join('') :
      '<div class="card"><div class="empty"><strong>还没有添加歌曲</strong>点击下方「＋ 添加歌曲」，保存后博客右下角就会出现背景音乐播放按钮。</div></div>';
  }

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var s = String(fr.result || '');
        resolve(s.slice(s.indexOf(',') + 1));
      };
      fr.onerror = function () { reject(new Error('读取文件失败')); };
      fr.readAsDataURL(file);
    });
  }

  function saveMusic() {
    if (!requireWrite()) return;
    syncMusicInputsToDraft();
    var rows = state.musicDraft || [];
    var meta = deepClone(state.meta);
    var changes = [];
    var tracks = [];
    var usedNames = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var url = String(r.url || '').trim();
      if (r.fileData) {
        var m = String(r.fileName || '').match(/\.[a-z0-9]+$/i);
        var ext = m ? m[0].toLowerCase() : '.mp3';
        var base = slugify(String(r.fileName || '').replace(/\.[^.]+$/, '')) || 'track';
        var stamp = Date.now().toString(36).slice(-5);
        var name = base + '-' + stamp + ext, n = 2;
        while (usedNames[name]) { name = base + '-' + stamp + '-' + n + ext; n++; }
        usedNames[name] = 1;
        var path = 'content/music/' + name;
        changes.push({ path: path, base64: r.fileData });
        url = path;
      }
      if (!url) { toast('第 ' + (i + 1) + ' 首歌曲缺少音频链接，请填写链接或选择本地音频', 'error'); return; }
      var title = String(r.title || '').trim();
      if (!title) { toast('第 ' + (i + 1) + ' 首歌曲缺少歌名', 'error'); return; }
      tracks.push({ title: title, artist: String(r.artist || '').trim(), url: url, cover: String(r.cover || '').trim() });
    }
    var oldMusic = state.meta.music || [];
    var newUrls = {};
    for (var j = 0; j < tracks.length; j++) newUrls[tracks[j].url] = 1;
    for (var k = 0; k < oldMusic.length; k++) {
      var oldUrl = String(oldMusic[k].url || '');
      // 从播放列表移除的仓库内音频（content/music/…）一并从仓库删除，避免遗留无用文件
      if (/^content\/music\//.test(oldUrl) && !newUrls[oldUrl]) changes.push({ path: oldUrl, 'delete': true });
    }
    var sameTracks = JSON.stringify(tracks) === JSON.stringify(state.meta.music || []);
    if (sameTracks && !changes.length) { toast('播放列表没有修改'); return; }
    meta.music = tracks;
    changes.push({ path: 'content/meta.json', text: metaText(meta) });
    var btn = $('[data-action="music-save"]');
    setBusy(btn, true);
    commitChanges(changes, '更新背景音乐').then(function () {
      state.musicDraft = null;
      return loadAll();
    }).then(function () {
      render();
      toast(tracks.length ? '背景音乐已保存（共 ' + tracks.length + ' 首），Actions 正在重新部署' : '已清空背景音乐播放列表，Actions 正在重新部署', 'ok');
    }).catch(function (e) {
      handleError(e);
      setBusy(btn, false);
    });
  }

  /* ================= 通用动作 ================= */

  function requireWrite() {
    if (state.canWrite && state.token) return true;
    promptTokenAndApply().then(function (ok) {
      if (ok) toast('令牌已验证，请再次点击保存', 'ok');
    });
    return false;
  }

  function lockBodyScroll() { document.body.style.overflow = 'hidden'; }
  function unlockBodyScroll() { document.body.style.overflow = ''; }

  function promptToken() {
    return new Promise(function (resolve) {
      var modal = $('#tokenModal'), input = $('#tokenModalInput'), err = $('#tokenModalError');
      var ok = $('#tokenModalOk'), cancel = $('#tokenModalCancel');
      input.value = '';
      err.hidden = true;
      err.textContent = '';
      modal.hidden = false;
      lockBodyScroll();
      setTimeout(function () { input.focus(); }, 60);
      function close(val) {
        modal.hidden = true;
        unlockBodyScroll();
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBg);
        input.removeEventListener('keydown', onKey);
        resolve(val);
      }
      function onOk() {
        var t = input.value.trim();
        if (!t) { err.textContent = '请先粘贴 GitHub 令牌'; err.hidden = false; return; }
        ok.disabled = true;
        ok.textContent = '验证中…';
        var prev = state.token;
        state.token = t;
        gh(repoPath('')).then(function (repo) {
          if (!repo) throw new Error('找不到仓库 ' + CFG.owner + '/' + CFG.repo);
          if (!(repo.permissions && repo.permissions.push)) {
            throw new Error('该令牌没有写入权限：请把 Contents 权限设为 Read and write');
          }
          state.canWrite = true;
          localStorage.setItem(LS_TOKEN, t);
          ok.disabled = false;
          ok.textContent = '验证并登录';
          close(true);
        }).catch(function (e) {
          state.token = prev;
          err.textContent = e.message || '验证失败，请检查令牌';
          err.hidden = false;
          ok.disabled = false;
          ok.textContent = '验证并登录';
        });
      }
      function onCancel() { close(false); }
      function onBg(e) { if (e.target === modal) close(false); }
      function onKey(e) { if (e.key === 'Enter') onOk(); if (e.key === 'Escape') close(false); }
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      modal.addEventListener('click', onBg);
      input.addEventListener('keydown', onKey);
    });
  }

  function removeBanners() {
    $all('.banner', contentEl).forEach(function (n) { n.remove(); });
  }

  function promptTokenAndApply() {
    if (state.canWrite && state.token) return Promise.resolve(true);
    return promptToken().then(function (ok) {
      if (ok) removeBanners();
      return ok;
    });
  }

  function handleError(e) {
    if (e && e.status === 401) {
      localStorage.removeItem(LS_TOKEN);
      state.token = '';
      state.canWrite = false;
      showLogin('令牌无效或已过期，请重新填写。');
      return;
    }
    toast((e && e.message) || '操作失败，请稍后重试', 'error');
  }

  function onContentClick(e) {
    var actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    var action = actionEl.getAttribute('data-action');

    if (action === 'reload') { refreshAll(true); return; }
    if (action === 'open-login') { promptTokenAndApply().then(function (ok) { if (ok) toast('令牌已验证，可以保存修改了', 'ok'); }); return; }

    if (action === 'new-post') { openPostEditor(null); return; }
    if (action === 'edit-post') {
      var file = actionEl.getAttribute('data-file');
      var post = state.posts.filter(function (p) { return p.file === file; })[0];
      if (post) openPostEditor(post);
      return;
    }
    if (action === 'delete-post') {
      if (!requireWrite()) return;
      var f2 = actionEl.getAttribute('data-file');
      var p2 = state.posts.filter(function (p) { return p.file === f2; })[0];
      if (!p2) return;
      confirmDialog('删除文章', '确定删除《' + p2.fm.title + '》吗？\n删除会提交到 GitHub 并在部署后从线上移除，此操作不可撤销（仍可在 GitHub 历史记录中找回）。', '删除', true).then(function (ok) {
        if (!ok) return;
        commitChanges([{ path: f2, 'delete': true }], '删除文章《' + p2.fm.title + '》').then(function () {
          return loadAll();
        }).then(function () {
          render();
          toast('已删除《' + p2.fm.title + '》，Actions 正在重新部署', 'ok');
        }).catch(handleError);
      });
      return;
    }
    if (action === 'back-posts') { state.editing = null; state.view = 'posts'; render(); return; }
    if (action === 'save-post') { savePostEditing(); return; }
    if (action === 'delete-editing') { deleteCurrentEditing(); return; }
    if (action === 'mode-write' || action === 'mode-preview') {
      var ta = $('#fBody'), pv = $('#fPreview');
      if (!ta || !pv) return;
      var toPreview = action === 'mode-preview';
      if (toPreview) pv.innerHTML = mdToHtml(ta.value);
      pv.hidden = !toPreview;
      ta.hidden = toPreview;
      var w = $('#tabWrite'), pr = $('#tabPreview');
      if (w) w.classList.toggle('active', !toPreview);
      if (pr) pr.classList.toggle('active', toPreview);
      return;
    }

    if (action === 'new-page') { openPageEditor(null); return; }
    if (action === 'edit-page') {
      var pf = actionEl.getAttribute('data-file');
      var page = state.pages.filter(function (p) { return p.file === pf; })[0];
      if (page) openPageEditor(page);
      return;
    }
    if (action === 'back-pages') { state.editing = null; state.view = 'pages'; render(); return; }
    if (action === 'save-page') { savePageEditing(); return; }
    if (action === 'delete-page') { deletePageByFile(actionEl.getAttribute('data-file')); return; }

    if (action === 'add-cat') {
      var catRows = $('#catRows');
      if (!catRows) return;
      var count = catRows.children.length;
      var div = document.createElement('div');
      div.innerHTML = catRowHtml({ name: '', slug: '', description: '', order: count + 1, _origName: '' }, count);
      var node = div.firstChild;
      catRows.appendChild(node);
      node.querySelector('.tx-name').focus();
      return;
    }
    if (action === 'add-tag') {
      var tagRows = $('#tagRows');
      if (!tagRows) return;
      var div2 = document.createElement('div');
      div2.innerHTML = tagRowHtml({ name: '', slug: '', _origName: '' });
      var node2 = div2.firstChild;
      tagRows.appendChild(node2);
      node2.querySelector('.tx-name').focus();
      return;
    }
    if (action === 'del-tax-row') {
      var row = actionEl.closest('.tax-row');
      if (!row) return;
      var isCat = !!row.closest('#catRows');
      var orig = row.getAttribute('data-orig-name') || '';
      var name = (row.querySelector('.tx-name').value || '').trim() || orig;
      if (!orig) { row.remove(); return; }
      if (isCat) {
        var usedC = state.posts.filter(function (p) { return p.fm.category === orig; }).length;
        if (usedC) { toast('分类「' + orig + '」下还有 ' + usedC + ' 篇文章，不能删除；请先到文章里调整分类', 'error'); return; }
        row.remove();
      } else {
        var usedT = state.posts.filter(function (p) { return Array.isArray(p.fm.tags) && p.fm.tags.indexOf(orig) >= 0; }).length;
        if (usedT) {
          confirmDialog('移除标签', '有 ' + usedT + ' 篇文章正在使用标签「' + orig + '」。\n移除并保存后，会从这些文章中同步移除该标签。', '移除', true).then(function (ok) {
            if (ok) row.remove();
          });
        } else {
          row.remove();
        }
      }
      return;
    }
    if (action === 'save-tax') { saveTaxonomies(); return; }
    if (action === 'save-settings') { saveSettings(); return; }

    if (action === 'music-add') {
      syncMusicInputsToDraft();
      ensureMusicDraft().push({ uid: musicUid++, title: '', artist: '', url: '', cover: '', fileName: '', fileData: null, fileSize: 0 });
      renderMusicRows();
      var inputs = $all('.music-row [data-music-field="title"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
      return;
    }
    if (action === 'music-up' || action === 'music-down' || action === 'music-del') {
      syncMusicInputsToDraft();
      var mrow = actionEl.closest('.music-row');
      if (!mrow) return;
      var uid = Number(mrow.getAttribute('data-uid'));
      var arr = state.musicDraft || [];
      var idx = -1;
      for (var i = 0; i < arr.length; i++) if (arr[i].uid === uid) { idx = i; break; }
      if (idx < 0) return;
      if (action === 'music-del') {
        arr.splice(idx, 1);
      } else if (action === 'music-up' && idx > 0) {
        var tmp = arr[idx - 1]; arr[idx - 1] = arr[idx]; arr[idx] = tmp;
      } else if (action === 'music-down' && idx < arr.length - 1) {
        var tmp2 = arr[idx + 1]; arr[idx + 1] = arr[idx]; arr[idx] = tmp2;
      }
      renderMusicRows();
      return;
    }
    if (action === 'music-clear-file') {
      syncMusicInputsToDraft();
      var row2 = actionEl.closest('.music-row');
      if (!row2) return;
      var uid2 = Number(row2.getAttribute('data-uid'));
      (state.musicDraft || []).forEach(function (x) { if (x.uid === uid2) { x.fileData = null; x.fileName = ''; x.fileSize = 0; } });
      renderMusicRows();
      return;
    }
    if (action === 'music-save') { saveMusic(); return; }
  }

  function onContentInput(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.id === 'postSearch') {
      state.postFilter.q = t.value;
      renderPostList();
      return;
    }
    if (t.id === 'fTitle' && state.editing && state.editing.isNew && !state.editing.slugTouched) {
      var slugEl = $('#fSlug');
      if (slugEl) slugEl.value = slugify(t.value);
      return;
    }
    if (t.id === 'fSlug' && state.editing) {
      state.editing.slugTouched = true;
      return;
    }
    if (t.id === 'fCover') {
      syncCoverPreview();
      return;
    }
    if (t.id === 'fBody' && !$('#fPreview').hidden) {
      $('#fPreview').innerHTML = mdToHtml(t.value);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-music-field')) {
      var mrow = t.closest('.music-row');
      if (!mrow || !state.musicDraft) return;
      var uid = String(mrow.getAttribute('data-uid'));
      var item = state.musicDraft.filter(function (x) { return String(x.uid) === uid; })[0];
      if (!item) return;
      var field = t.getAttribute('data-music-field');
      item[field] = t.value;
      if (field === 'url' && item.fileData) {
        item.fileData = null; item.fileName = ''; item.fileSize = 0;
        var st = mrow.querySelector('.file-state');
        if (st) { st.textContent = '已取消上传，当前使用上方链接'; st.className = 'file-state'; }
        var cf = mrow.querySelector('[data-action="music-clear-file"]');
        if (cf) cf.remove();
      }
      return;
    }
  }

  function onContentChange(e) {
    var t = e.target;
    if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-music-file')) {
      var file = t.files && t.files[0];
      if (!file) return;
      var mrow = t.closest('.music-row');
      if (!mrow || !state.musicDraft) return;
      var uid = Number(mrow.getAttribute('data-uid'));
      if (file.size > 30 * 1024 * 1024) {
        toast('音频文件「' + file.name + '」大小 ' + fmtSize(file.size) + '，超过 30MB 建议先压缩（GitHub 单文件上限 100MB）', 'error');
        t.value = '';
        return;
      }
      readFileAsBase64(file).then(function (b64) {
        state.musicDraft.forEach(function (x) {
          if (x.uid === uid) {
            x.fileData = b64;
            x.fileName = file.name;
            x.fileSize = file.size;
            x.url = '';
          }
        });
        renderMusicRows();
        toast('已选择「' + file.name + '」，保存播放列表时会上传到 content/music/', 'ok');
      }).catch(function (err) {
        toast(err.message || '读取音频文件失败', 'error');
      });
      return;
    }
  }

  function onContentClickTabs(e) {
    var tab = e.target.closest('.tab[data-status]');
    if (!tab) return;
    state.postFilter.status = tab.getAttribute('data-status');
    var tabs = $('#postTabs');
    if (tabs) {
      $all('.tab', tabs).forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-status') === state.postFilter.status);
      });
    }
    renderPostList();
  }

  /* ================= 启动 ================= */

  function boot() {
    loginView = $('#loginView');
    mainView = $('#mainView');
    contentEl = $('#content');
    toastEl = $('#toast');
    modalEl = $('#modal');
    tokenInput = $('#tokenInput');
    loginError = $('#loginError');

    // 登录
    $('#loginBtn').addEventListener('click', function () { verifyAndEnter(tokenInput.value, false); });
    tokenInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') verifyAndEnter(tokenInput.value, false); });
    $('#readonlyBtn').addEventListener('click', function () {
      localStorage.removeItem(LS_TOKEN);
      state.token = '';
      state.canWrite = false;
      state.meta = null;
      enterApp();
    });

    // 顶栏
    $('#refreshBtn').addEventListener('click', function () {
      state.editing = null;
      state.musicDraft = null;
      refreshAll(true);
    });
    $('#logoutBtn').addEventListener('click', logout);

    // 侧栏导航
    $('#nav').addEventListener('click', function (e) {
      var btn = e.target.closest('.nav-btn[data-view]');
      if (!btn) return;
      var v = btn.getAttribute('data-view');
      state.editing = null;
      if (v !== 'music') state.musicDraft = null;
      state.view = v;
      render();
    });

    // 内容区事件委托
    contentEl.addEventListener('click', function (e) {
      onContentClickTabs(e);
      onContentClick(e);
    });
    contentEl.addEventListener('input', onContentInput);
    contentEl.addEventListener('change', onContentChange);

    // Ctrl/Cmd + S 保存
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
      if (mainView.hidden) return;
      e.preventDefault();
      if (state.view === 'posts-editor') savePostEditing();
      else if (state.view === 'pages-editor') savePageEditing();
      else if (state.view === 'settings') saveSettings();
      else if (state.view === 'taxonomies') saveTaxonomies();
      else if (state.view === 'music') saveMusic();
    });

    // 自动恢复会话
    var saved = localStorage.getItem(LS_TOKEN);
    if (saved) {
      loginView.hidden = false;
      setBusy($('#loginBtn'), true, '正在验证已保存的令牌…');
      verifyAndEnter(saved, true);
    } else {
      showLogin('');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
