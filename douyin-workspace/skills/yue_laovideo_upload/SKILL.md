---
name: yue_laovideo_upload
description: 豆包生成视频 → 抖音自动上传发布完整流程（v2.0 — 已验证稳定运行）
---

# 🎬 月老牵线 · 抖音视频全自动发布 Skill

## 核心分工

| 角色 | 负责 |
|------|------|
| **Node.js / Python 脚本** | 豆包生成视频 → 下载 → 抖音上传 → 填标题 → 填话题 → 设封面(竖/横60%帧) → 自主声明(AI) → 自动发布 |
| **Agent** | 调用脚本、异常决策、手动干预（如验证码） |
| **用户（钊哥）** | 首次在独立 Edge Profile 中登录豆包+抖音 |

## 已验证运行记录

| 日期 | 结果 |
|------|------|
| 2026-07-15 | ✅ 完整 1-7 全流程通过，豆包 173s 生成，上传 3s，发布成功 |

---

## 完整流程（7 步）

```
0. 启动 Edge CDP（独立 Profile，不影响主 Edge）
       │
1. 豆包生成视频 ── 输入 Prompt → 等 180s → 轮询检测"你的视频生成好了"
       │              └── 超时 300s 检查额度重试，违规用原 Prompt 重试
       │
2. 抖音上传 ── input[accept*="video/mp4"].setInputFiles → 等"替换视频"
       │
3. 填写标题 ── 30 池随机选 1 → React 三步法填充
       │
4. 填写话题 ── #月老牵线 必含 + 随机 3 个 → 逐条输入 → ↓+Enter 选下拉
       │
5. 设置封面 ── 点编辑封面 → 竖封 60% 帧 → 点"设置横封面" → 横封 60% 帧 → 完成
       │
6. 自主声明 ── 点声明入口 → 选"内容由AI生成" → 再点确认 → 点"确定"
       │
7. 自动发布 ── 滚到底部 → getByRole('button', { name: '发布', exact: true })
```

---

## 运行方式

### Node.js 版本（推荐）

```bash
cd skills/yue_laovideo_upload

# 全自动一键
node scripts/main.js --all

# 分步执行
node scripts/main.js --step=1     # 仅豆包生成
node scripts/main.js --step=7     # 仅发布
node scripts/main.js --step=2-6   # 上传→封面→声明
```

### Python 版本

```bash
cd skills/yue_laovideo_upload
python scripts/douyin_auto.py
```

### 定时任务（每天 6:00）

Node.js 版已注册为 Windows 计划任务 `DouyinAutoPublish`，每天早上 6:00 自动执行。

---

## 最终选择器汇总（Playwright Inspector 验证）

| 操作 | 选择器 |
|------|--------|
| 封面编辑入口 | `div.filter({ hasText: /^编辑封面$|^选择封面$/ })` |
| 帧容器点击 60% | `.preview-frames-iSfSv0` → `page.mouse.click(60%)` |
| 设置横封面 | `getByRole('button', { name: '设置横封面' })` |
| 完成按钮 | `getByRole('button', { name: '完成' })` |
| 自主声明入口 | `section` 含文本"自主声明内容由AI生成" → `img` |
| AI 选项 | `label` 含文本"内容由AI生成"（点两次确认） |
| 确定按钮 | 文本"确定" |
| 发布按钮 | `getByRole('button', { name: '发布', exact: true })` |

---

## 配置

### 创意内容（标题、话题、Prompt）

| 文件 | 作用 | git 状态 |
|------|------|---------|
| `scripts/content.js` | 标题池 + 话题池 | ❌ 被 .gitignore 忽略，不公开 |
| `prompts/video_prompt.txt` | 豆包 Prompt 文案 | ❌ 被 .gitignore 忽略，不公开 |
| `scripts/content.example.js` | 标题/话题示例（供参考） | ✅ 会上传 |
| `prompts/video_prompt.example.txt` | Prompt 示例（供参考） | ✅ 会上传 |

修改 `scripts/content.js` 和 `prompts/video_prompt.txt` 即可自定义你的内容，
这两个文件不会出现在 git 历史中。

### 技术配置

编辑 `scripts/config.js` 可修改：

| 配置 | 说明 |
|------|------|
| `titles` | 标题池（30 个） |
| `hashtags` | 话题池（10 个，基于抖音真实热度） |
| `timeouts.doubaoGeneration` | 豆包生成超时（默认 300s） |
| `timeouts.douyinUpload` | 上传超时（默认 120s） |
| `video.coverFrameSecond` | 封面截帧秒数（默认 3） |

---

## 环境要求

- **操作系统**: Windows
- **Node.js**: >= 18（Node 版）
- **Python**: >= 3.8 + `playwright`（Python 版）
- **浏览器**: Edge（CDP 端口 9223）
- **独立 Profile**: `edge-profile/`（与主 Edge 隔离）

### 依赖

```bash
# Node 版
npm install playwright
npx playwright install chromium

# Python 版
pip install playwright
playwright install chromium
```
