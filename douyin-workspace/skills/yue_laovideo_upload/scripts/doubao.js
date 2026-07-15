/**
 * 豆包模块 — 输入 Prompt、检测生成、获取视频链接、下载视频
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const config = require('./config');
const { log, waitForBodyText, navigateTo, isLoggedIn } = require('./utils');

/**
 * 读取 Prompt 模板文件
 * @returns {string}
 */
function readPrompt() {
  const promptPath = config.paths.promptFile;
  if (!fs.existsSync(promptPath)) {
    throw new Error(`Prompt 文件不存在: ${promptPath}`);
  }
  return fs.readFileSync(promptPath, 'utf8').trim();
}

/**
 * 步骤 1: 豆包生成视频完整流程
 * @param {object} page — Playwright page
 * @returns {Promise<string>} — 视频下载后的本地路径
 */
async function doubaoGenerate(page) {
  // ── 1a. 读取 Prompt ──
  const prompt = readPrompt();
  log(`📖 Prompt 已加载 (${prompt.length} 字)`);

  // ── 1b. 打开豆包页面 ──
  log('🌐 打开豆包视频生成页面...');
  await navigateTo(page, config.urls.doubaoCreate);

  // 检查登录
  if (!(await isLoggedIn(page))) {
    log('⚠️ 豆包未登录！请在浏览器中扫码登录，然后按 Enter 继续...', 'WARN');
    log('   （脚本将等待 60 秒让你完成登录）');
    await new Promise(r => setTimeout(r, 60000));
    await navigateTo(page, config.urls.doubaoCreate);
  }

  // ── 1c. 输入 Prompt 并发送 ──
  log('⌨️  输入 Prompt 到豆包...');
  await inputPromptToDoubao(page, prompt);
  log('📤 Prompt 已发送，等待生成...');

  // ── 1d. 等待生成完成 ──
  let genSuccess = false;
  let attempts = 0;

  while (attempts < config.retry.doubaoViolationMax) {
    attempts++;
    log(`🎬 等待生成完成...（第 ${attempts}/${config.retry.doubaoViolationMax} 轮）`);

    // 并行检测：文字 "生成好啦" + 页面出现 video 元素
    const result = await waitForGenerationDone(page);

    if (result.success) {
      genSuccess = true;
      log('🎉 豆包视频生成成功！');
      break;
    }

    if (result.violation) {
      log(`⚠️ 豆包返回违规提示，等待 10 秒后用原 Prompt 重试...`, 'WARN');
      // 重新发送（复用原 Prompt，绝不修改）
      await navigateTo(page, config.urls.doubaoCreate);
      await new Promise(r => setTimeout(r, 3000));
      await inputPromptToDoubao(page, prompt);
      continue;
    }

    if (result.timeout) {
      log(`❌ 等待超时（${config.timeouts.doubaoGeneration / 1000}s），检查免费额度...`, 'ERROR');
      const hasQuota = await checkDoubaoQuota(page);
      if (!hasQuota) {
        throw new Error('豆包免费额度已用完，请第二天再试');
      }
      // 还有额度 → 重新发送
      log('🔄 还有额度，重新发送 Prompt...');
      await navigateTo(page, config.urls.doubaoCreate);
      await new Promise(r => setTimeout(r, 3000));
      await inputPromptToDoubao(page, prompt);
      continue;
    }
  }

  if (!genSuccess) {
    throw new Error(`豆包连续 ${config.retry.doubaoViolationMax} 次生成失败，请手动检查`);
  }

  // ── 1e. 获取视频链接 ──
  log('🔍 获取视频下载链接...');
  const videoUrl = await getDoubaoVideoUrl(page);

  // ── 1f. 下载视频 ──
  log('📥 下载视频到本地...');
  const localPath = await downloadVideo(videoUrl);
  log(`✅ 视频已保存到: ${localPath}`);

  return localPath;
}

/**
 * 等待豆包生成完成
 * 多重检测：文字匹配 + video 元素 + 违规检测
 * @returns {Promise<{success: boolean, violation: boolean, timeout: boolean}>}
 */
async function waitForGenerationDone(page) {
  const startTime = Date.now();
  const timeout = config.timeouts.doubaoGeneration;
  const interval = config.pollIntervals.generationCheck;

  // 豆包至少需要 3 分钟生成，等 180 秒后再开始检测
  const initialDelay = 180000;
  log('⏳ 等待豆包开始生成（10s 初始延迟）...');
  await new Promise(r => setTimeout(r, initialDelay));

  while (Date.now() - startTime < timeout) {
    try {
      const bodyText = await page.evaluate(() => document.body.innerText || '');

      // 检测 1: 生成成功信号
      if (bodyText.includes('你的视频生成好了') || bodyText.includes('生成好啦') || bodyText.includes('生成成功')) {
        log(`✅ 检测到生成完成信号（${((Date.now() - startTime) / 1000).toFixed(0)}s）`);
        return { success: true, violation: false, timeout: false };
      }

      // 检测 2: 辅助 — 页面出现携带真实视频源的 video 元素
      // ⚠️ 不检测 "doubao"（页面 URL 本身含 doubao.com 会误判）
      const hasVideo = await page.evaluate(() => {
        const videos = document.querySelectorAll('video');
        for (const v of videos) {
          if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc'))) {
            return true;
          }
        }
        return false;
      });
      if (hasVideo) {
        log(`✅ 检测到真实的视频源已渲染（${((Date.now() - startTime) / 1000).toFixed(0)}s）`);
        return { success: true, violation: false, timeout: false };
      }

      // 检测 3: 违规
      if (bodyText.includes('疑似违规') || bodyText.includes('违规内容') || bodyText.includes('不适宜')) {
        return { success: false, violation: true, timeout: false };
      }

      // 检测 4: 额度用完
      if (bodyText.includes('额度已用完') || bodyText.includes('今日次数已用完')) {
        throw new Error('豆包免费额度已用完');
      }
    } catch (e) {
      if (e.message.includes('额度')) throw e;
      // 页面可能在刷新/跳转中，忽略
    }

    // 输出进度
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    if (elapsed % 15 === 0) {
      log(`⏳ 等待中... ${elapsed}s / ${timeout / 1000}s`);
    }

    await new Promise(r => setTimeout(r, interval));
  }

  return { success: false, violation: false, timeout: true };
}

/**
 * 在豆包输入框中输入 Prompt 并发送
 */
async function inputPromptToDoubao(page, prompt) {
  // 找到输入框（contenteditable div — 豆包不是 textarea！）
  const inputSelectors = [
    'div[contenteditable="true"]',
    '[placeholder*="输入"]',
    '[class*="chat-input"]',
    'textarea',
  ];

  let inputEl = null;
  for (const sel of inputSelectors) {
    try {
      inputEl = await page.waitForSelector(sel, { timeout: 5000 });
      if (inputEl) break;
    } catch (_) { continue; }
  }

  if (!inputEl) {
    throw new Error('找不到豆包输入框');
  }

  // 多策略输入 Prompt
  let inputDone = false;
  try {
    await inputEl.fill(prompt);
    inputDone = true;
  } catch (_) {
    // fill 失败，尝试 evaluate 方式
  }

  if (!inputDone) {
    try {
      await page.evaluate(([sel, text]) => {
        const el = document.querySelector(sel);
        if (el) {
          el.innerText = text;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, [inputSelectors[0], prompt]);
      inputDone = true;
    } catch (_) {
      // evaluate 也失败
    }
  }

  if (!inputDone) {
    // 最后兜底：逐字输入
    await page.keyboard.type(prompt, { delay: 10 });
  }

  log('📝 Prompt 已填入，寻找发送按钮...');

  // 等发送按钮激活
  await new Promise(r => setTimeout(r, 1500));

  // 找到发送按钮并点击
  const sendSelectors = [
    'div.send-btn-wrapper > button.semi-button:not(.semi-button-disabled)',
    'button:has-text("发送"):not([disabled])',
    '[class*="send-btn"] button:not([disabled])',
    '[class*="send"]:not([disabled])',
  ];

  let sendClicked = false;
  for (const sel of sendSelectors) {
    try {
      const btn = await page.$(sel);
      if (btn) {
        await btn.click();
        sendClicked = true;
        break;
      }
    } catch (_) { continue; }
  }

  if (!sendClicked) {
    // 兜底：按 Enter
    log('⚠️ 未找到可点击的发送按钮，尝试按 Enter...');
    await page.keyboard.press('Enter');
  }

  log('✅ Prompt 已发送');
}

/**
 * 获取豆包生成的视频 URL
 */
async function getDoubaoVideoUrl(page) {
  log('📜 滚动页面加载视频元素...');

  // 先确保页面已滚动到底部，video 元素被渲染
  await page.evaluate(() => {
    const containers = document.querySelectorAll('[class*="chat"], [class*="message"], [class*="content"]');
    for (const c of containers) {
      c.scrollTop = c.scrollHeight;
    }
    window.scrollTo(0, document.body.scrollHeight);
    document.body.scrollTop = document.body.scrollHeight;
  });
  await new Promise(r => setTimeout(r, 2000));

  // 查找已有的 video 元素（可能已经渲染好了）
  let src = await page.evaluate(() => {
    const videos = document.querySelectorAll('video');
    for (const v of videos) {
      if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc'))) return v.src;
      // 也检查 source 子元素
      const sources = v.querySelectorAll('source');
      for (const s of sources) {
        if (s.src && (s.src.includes('douyinvod.com') || s.src.includes('volc'))) return s.src;
      }
    }
    return null;
  });

  if (src) {
    log(`🎬 直接获取到视频链接: ${src.substring(0, 80)}...`);
    return src;
  }

  // 没找到 → 尝试点击播放按钮
  log('📌 未找到 video 元素，尝试点击播放按钮...');
  const playSelectors = [
    'video + button',
    '[class*="play-btn"]',
    '[class*="play"] button',
    '[class*="play"]',
    '[aria-label*="播放"]',
  ];

  for (const sel of playSelectors) {
    try {
      const btn = await page.$(sel);
      if (btn) {
        await btn.click();
        log('▶️  已点击播放按钮');
        await new Promise(r => setTimeout(r, 3000));
        break;
      }
    } catch (_) { continue; }
  }

  // 轮询等待 video.src
  const startTime = Date.now();
  const timeout = 30000;

  while (Date.now() - startTime < timeout) {
    src = await page.evaluate(() => {
      const videos = document.querySelectorAll('video');
      for (const v of videos) {
        if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc'))) return v.src;
        const sources = v.querySelectorAll('source');
        for (const s of sources) {
          if (s.src && (s.src.includes('douyinvod.com') || s.src.includes('volc'))) return s.src;
        }
      }
      return null;
    });

    if (src) {
      log(`🎬 获取到视频链接: ${src.substring(0, 80)}...`);
      return src;
    }

    // 没找到 → 继续滚动+重试
    await page.evaluate(() => {
      const containers = document.querySelectorAll('[class*="chat"], [class*="message"]');
      for (const c of containers) {
        c.scrollTop = c.scrollHeight;
      }
    });
    await new Promise(r => setTimeout(r, 2000));
  }

  throw new Error('无法获取豆包视频链接（30s 超时）');
}

/**
 * 检查豆包免费额度
 */
async function checkDoubaoQuota(page) {
  try {
    const bodyText = await page.evaluate(() => document.body.innerText);
    if (bodyText.includes('额度已用完') || bodyText.includes('今日次数已用完')) {
      return false;
    }
    return true;
  } catch (_) {
    return true;
  }
}

/**
 * 下载视频到本地
 * @param {string} url — 视频 URL
 * @returns {Promise<string>} — 本地文件路径
 */
function downloadVideo(url) {
  return new Promise((resolve, reject) => {
    const ts = Date.now();
    const filename = config.paths.videoFilename(ts);
    const outputDir = config.paths.videoOutputDir;
    const outputPath = path.join(outputDir, filename);

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    log(`📥 下载中: ${url.substring(0, 60)}... → ${outputPath}`);

    const protocol = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(outputPath);

    protocol.get(url, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        file.close();
        try { fs.unlinkSync(outputPath); } catch (_) {}
        downloadVideo(response.headers.location).then(resolve).catch(reject);
        return;
      }

      const totalSize = parseInt(response.headers['content-length'] || '0', 10);
      let downloadedSize = 0;

      response.on('data', (chunk) => {
        downloadedSize += chunk.length;
        if (totalSize > 0 && downloadedSize % (1024 * 100) < chunk.length) {
          process.stdout.write(`\r📥 下载进度: ${((downloadedSize / totalSize) * 100).toFixed(1)}%`);
        }
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        if (totalSize > 0) process.stdout.write('\n');
        log(`✅ 下载完成 (${(downloadedSize / 1024 / 1024).toFixed(2)} MB)`);
        resolve(outputPath);
      });

      file.on('error', (err) => {
        try { fs.unlinkSync(outputPath); } catch (_) {}
        reject(err);
      });
    }).on('error', reject);
  });
}

module.exports = {
  doubaoGenerate,
  readPrompt,
  getDoubaoVideoUrl,
  downloadVideo,
};
