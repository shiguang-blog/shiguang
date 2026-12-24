# 拾光 · GitHub Pages 静态站（含在线后台）

线上地址：<https://shiguang-blog.github.io/shiguang/>  
在线后台：<https://shiguang-blog.github.io/shiguang/admin/>

## 这个仓库是什么

本仓库保存「拾光」博客，并通过 **GitHub Actions** 自动导出为纯静态页面，发布到 **GitHub Pages**。

博客模板仍是 [Typecho](https://typecho.org/) + [Cuckoo（MIKU-Cuckoo）主题](https://github.com/bhaoo/cuckoo)，外观、背景、随机封面与本地 `http://127.0.0.1:8080` 完全一致。因为 GitHub Pages 只能托管静态文件，仓库把「内容」和「模板」分开：

```
site/                        Typecho 站点源码与主题（只负责渲染模板；SQLite 记录仅用于评论/浏览数等）
content/                     ★ 内容层：线上唯一的文章、页面、分类、标签、站点设置、音乐列表
  posts/<slug>.md            文章（Markdown + front matter，支持草稿）
  pages/<slug>.md            独立页面（about / archive / 自定义页面）
  meta.json                  站点设置、分类、标签、背景音乐列表
  music/                     上传到仓库的音频文件（可选）
admin/                       在线管理后台（纯静态页面，浏览器直连 GitHub API 读写 content/）
tools/import-content.php     构建期：把 content/ 导入擦除后的 SQLite
tools/export-static.mjs      构建期：启动 PHP 渲染 Typecho → 抓取 HTML/CSS/JS → 输出 dist/
tools/export-content.php     把本地 Typecho 数据库导出为 content/（本地写作 → 线上内容层的迁移工具）
tools/optimize-site.mjs      构建期：图片压成 WebP、合并 CSS/JS、脚本 defer、图片懒加载（不改主题外观）
tools/preview.mjs            本地预览 dist/（模拟 Pages 子路径）
package.json                 构建依赖（sharp，用于图片压缩）
.github/workflows/deploy.yml Actions：导入 content/ → 静态导出 → 部署 Pages
```

每次推送 `main`（或手动运行 Actions），构建流程是：

1. `npm install` 安装 `sharp`（图片压缩用）；
2. `php tools/import-content.php --site=site --content=content` 把 `content/` 全量重建进 SQLite；
3. `node tools/export-static.mjs …` 用 PHP 真实渲染整站并抓取为 `dist/`，随后自动执行 `tools/optimize-site.mjs` 做体积优化；
4. 上传并部署到 GitHub Pages，约 1~2 分钟后生效。

### 性能优化（tools/optimize-site.mjs）

- 图片：背景、侧边栏、头像、随机封面等压缩为大尺寸 WebP（60MB+ 随机封面 → 约 2MB），并改写全部引用；
- CSS/JS：主题的 8 个 CSS 合并为 `site-bundle.css`，十余个 JS 合并为 `site-bundle.js`，并加 `defer`、页脚内联脚本延后到 `DOMContentLoaded`；
- 页面没有代码块时不打包 highlight.js、没有公式时不打包 KaTeX（自动检测，出现即重新启用），主题里对它们的调用已加空实现兜底；
- 所有 `<img>` 加 `loading="lazy" decoding="async"`（抽屉图、评论表情不再抢占首屏）；背景图预加载、favicon 换成 64px PNG。
- 若环境中未安装 `sharp`，导出仍可完成，只是跳过优化并打印警告。

## 如何更新内容

### 方式一：在线后台（推荐，不用装任何东西）

1. 打开 <https://shiguang-blog.github.io/shiguang/admin/>；
2. 输入 GitHub 细粒度令牌登录（只保存在当前浏览器的 `localStorage`，只发往 `api.github.com`）；
3. 在后台写文章 / 改页面 / 调设置 / 管理音乐，点保存即提交到本仓库，Actions 自动重新部署。

**创建令牌的步骤**（GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token）：

- Resource owner：你自己的账号
- Repository access：**Only select repositories** → 只勾选 `shiguang-blog/shiguang`
- Repository permissions → **Contents: Read and write**（Metadata 会自动带上 Read-only）
- 设置有效期后生成，把 `github_pat_…` 整串粘贴到后台登录框

后台功能：

- **文章**：新建、编辑、删除；草稿/发布切换；分类、标签、封面、摘要分隔 `<!--more-->`；Markdown 预览；保存后自动分配 `cid` 与链接
- **独立页面**：新建、编辑、删除，可选模板（默认页面 / 友链页 / 番剧页）
- **分类与标签**：改名、改 slug、排序、删除（同步更新所有文章；仍有文章的分类不可删）
- **站点设置**：站点标题、站点昵称（侧边栏/页脚显示的名字）、个人描述、SEO 描述/关键词、页脚版权、主题主色
- **背景音乐**：添加/删除/排序歌曲；可填音频直链，也可上传本地音频到 `content/music/`；从列表移除的仓库内音频会一并从仓库删除。列表为空时博客不显示播放按钮

> 没有令牌也可以在登录页点「只读浏览」，可以查看全部内容，但不能保存。

### 方式二：本地 Typecho 后台写作，再同步上来

如果仍想用本地 `http://127.0.0.1:8080/admin/`：

```bash
# 1) 把本地 Typecho 数据库导出为 content/（保留 meta.json 里已有音乐列表）
node tools/prepare-pages-repo.mjs                 # 同步 site/ 到 pages-repo/site 并脱敏
runtime/php/php.exe pages-repo/tools/export-content.php --db=site/usr/blog.db --out=pages-repo/content
# 或者直接用 pages-repo 里脱敏后的库：
# runtime/php/php.exe pages-repo/tools/export-content.php --db=pages-repo/site/usr/blog.db --out=pages-repo/content

# 2) 提交推送 pages-repo/main，Actions 重新部署
```

注意：**线上以 `content/` 为准**，本地 Typecho 里直接发的文章不会自动出现在线上，需要按上面步骤导出后再提交。

## 本地预览

```bash
# 在 pages-repo 目录下
npm install
../runtime/php/php.exe tools/import-content.php --site=site --content=content
node tools/export-static.mjs --php="../runtime/php/php.exe" --out=dist --public-url=http://127.0.0.1:8123/shiguang
node tools/preview.mjs --port=8123
# 打开 http://127.0.0.1:8123/shiguang/ 和 http://127.0.0.1:8123/shiguang/admin/
```

## 内容层格式

`content/posts/*.md`、`content/pages/*.md` 均为 Markdown 文件，头部是 YAML 风格 front matter（值写成 JSON 风格，便于程序解析）：

```markdown
---
title: "文章标题"
slug: "article-slug"
cid: 1
date: "2026-07-05T14:00:00+08:00"
updated: "2026-07-05T14:00:00+08:00"
status: "publish"          # publish 或 draft
category: "读书笔记"
tags: ["阅读","经济"]
cover: ""                  # 空 = 主题随机封面
template: "page.php"       # 仅页面：page.php / links.php / bangumi.php（关于、归档页沿用原数据库的 page-about.php / page-archive.php，主题无对应文件时自动按默认 page.php 渲染）
allowComment: true
articleType: "article"     # article / daily（无封面）/ normal
---

正文…
```

`content/meta.json` 保存 `site`（站点设置）、`categories`、`tags`、`music`（`[{title, artist, url, cover}]`）。

## 背景音乐播放器

- 静态增强脚本读取站内 `/music.json`，在右下角显示粉色音符按钮，点击展开面板（封面、进度条可点击跳转、上一首/播放/下一首、播放列表）；
- 播放状态存入 `sessionStorage`，切换页面或刷新后继续播放/续播；
- 音源失效会自动跳到下一首；移动端自适应；
- 播放列表为空时不渲染按钮。

## 说明

- 本仓库是 **公开仓库**：`site/usr/blog.db` 为脱敏后的展示数据，不包含真实登录凭据；后台凭据 token 不进入仓库，也不保存在任何服务器上。
- `admin/` 页面本身是公开的静态页，只有持有可写令牌的人才能提交改动。
- 站内评论仅展示导出时的已有评论；留言请到 GitHub 仓库提 Issue。
- 如需绑定自定义域名：在本仓库 Settings → Pages → Custom domain 填写域名，并在域名解析中添加 CNAME 记录；同时给站点配置 HTTPS（修改域名后需同步修改 `deploy.yml` 中 `--public-url`）。
