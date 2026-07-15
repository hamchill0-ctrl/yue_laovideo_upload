/**
 * 抖音模块 — 上传视频、填标题、填话题、设封面、自主声明、发布
 */

const path = require('path');
const config = require('./config');
const {
  log, navigateTo, isLoggedIn, waitForBodyText, waitForSelector, waitForAnySelector,
  retry, randomPick, fillReactInput, insertTextInContentEditable,
} = require('./utils');

// ═══════════════════════════════════════
// 步骤 2: 上传视频
// ═══════════════════════════════════════

/**
 * 上传视频到抖音创作者平台
 * @param {object} page
 * @param {string} videoPath — 本地视频文件路径
 */
async function douyinUpload(page, videoPath) {
  log('🌐 打开抖音创作者发布页...');
  await navigateTo(page, config.urls.douyinPost);

  // 检查登录
  if (!(await isLoggedIn(page))) {
    log('⚠️ 抖音未登录！请在浏览器中扫码登录，脚本等待 60 秒...', 'WARN');
    await new Promise(r => setTimeout(r, 60000));
    await navigateTo(page, config.urls.douyinPost);
  }

  // 上传视频
  log('📤 上传视频文件...');
  await uploadVideoFile(page, videoPath);

  // 等待上传完成
  log('⏳ 等待上传完成...');
  const uploadResult = await waitForBodyText(
    page,
    ['替换视频', '上传成功'],
    config.timeouts.douyinUpload,
    config.pollIntervals.uploadCheck
  );

  if (!uploadResult.found) {
    const hasVideo = await page.$('video');
    if (!hasVideo) {
      throw new Error('抖音视频上传超时，未检测到视频元素');
    }
  }

  log('✅ 视频上传成功！');
}

/**
 * 定位视频上传 input 并上传文件
 */
async function uploadVideoFile(page, videoPath) {
  log('⏳ 等待页面加载完成...');
  await new Promise(r => setTimeout(r, 3000));

  let fileInput = await page.$('input[accept*="video/mp4"]');
  if (fileInput) {
    await fileInput.setInputFiles(videoPath);
    log(`📁 视频已上传 (策略A: accept=video/mp4)`);
    return;
  }

  const allInputs = await page.$$('input[type="file"]');
  log(`🔍 页面找到 ${allInputs.length} 个 file input，逐个检查...`);

  for (let i = 0; i < allInputs.length; i++) {
    const input = allInputs[i];
    const accept = await input.getAttribute('accept') || '';
    if (accept.includes('video') || accept.includes('mp4')) {
      await input.setInputFiles(videoPath);
      log(`📁 视频已上传 (策略B: input[${i}])`);
      return;
    }
  }

  if (allInputs.length > 0) {
    log('⚠️ 兜底用第一个 file input...', 'WARN');
    await allInputs[0].setInputFiles(videoPath);
    log(`📁 视频已尝试上传 (策略C)`);
    return;
  }

  throw new Error(`找不到上传 input`);
}

// ═══════════════════════════════════════
// 步骤 3: 填写标题
// ═══════════════════════════════════════

/**
 * 从标题池中随机选一个标题并填入
 * @param {object} page
 * @returns {Promise<string>}
 */
async function douyinFillTitle(page) {
  const title = randomPick(config.titles, 1)[0];
  log(`🎲 随机选中标题: "${title}"`);

  const titleSelectors = [
    'input[placeholder*="标题"]',
    '[class*="title"] input[type="text"]',
    'input[placeholder*="作品"]',
  ];

  let titleInput = null;
  for (const sel of titleSelectors) {
    try {
      titleInput = await page.$(sel);
      if (titleInput) {
        log(`📍 找到标题输入框: ${sel}`);
        break;
      }
    } catch (_) { continue; }
  }

  if (!titleInput) {
    throw new Error('找不到标题输入框');
  }

  await fillReactInput(page, titleSelectors[0], title);
  return title;
}

// ═══════════════════════════════════════
// 步骤 4: 填写作品简介 + 话题
// ═══════════════════════════════════════

/**
 * 在作品简介中输入话题标签
 * @param {object} page
 * @returns {Promise<string[]>}
 */
async function douyinFillHashtags(page) {
  const hashtags = randomPick(
    config.hashtags,
    config.hashtagRules.count,
    config.hashtagRules.mustInclude
  );
  log(`🏷️  选中话题: ${hashtags.join(' ')}`);

  const descSelectors = [
    'div[contenteditable="true"]',
    '[class*="desc"] [contenteditable]',
    '[class*="introduction"] [contenteditable]',
  ];

  let descEl = null;
  for (const sel of descSelectors) {
    try {
      descEl = await page.$(sel);
      if (descEl) {
        log(`📍 找到简介区域: ${sel}`);
        break;
      }
    } catch (_) { continue; }
  }

  if (!descEl) {
    throw new Error('找不到作品简介输入区域');
  }

  await descEl.click({ force: true });
  await new Promise(r => setTimeout(r, 300));
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) {
      el.innerText = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, descSelectors[0]);
  log('🧹 简介区域已清空');

  for (let i = 0; i < hashtags.length; i++) {
    const tag = hashtags[i];
    log(`📌 输入话题 ${i + 1}/${hashtags.length}: ${tag}`);

    await insertTextInContentEditable(page, descSelectors[0], tag);

    const dropdownAppeared = await waitForDropdown(page);

    if (dropdownAppeared) {
      await page.keyboard.press('ArrowDown');
      await new Promise(r => setTimeout(r, 200));
      await page.keyboard.press('Enter');
      log(`  ✅ 已选择话题: ${tag}`);
    } else {
      log(`  ⚠️ 下拉栏未弹出，手动加空格继续`, 'WARN');
      await page.keyboard.press('Space');
    }

    if (i < hashtags.length - 1) {
      await new Promise(r => setTimeout(r, 300));
    }
  }

  log(`✅ 话题输入完成: ${hashtags.join(' ')}`);
  return hashtags;
}

/**
 * 等待话题下拉建议栏弹出
 */
async function waitForDropdown(page) {
  const dropdownSelectors = [
    '[class*="suggestions"]:visible',
    '[class*="drop"]:visible',
    '[class*="dropdown"]:visible',
    '[class*="popup"]:visible',
    '[class*="recommend"]:visible',
  ];
  return await waitForAnySelector(page, dropdownSelectors, config.timeouts.dropdownAppear);
}

// ═══════════════════════════════════════
// 步骤 5: 设置封面（钊哥 Inspector 精确 locator）
// ═══════════════════════════════════════

/**
 * 设置封面
 * 智能推荐 → 手动选择 → 竖封面60%帧 → 横封面60%帧 → 完成
 */
async function douyinSetCover(page, videoPath) {
  log('🖼️  设置视频封面...');

  // ── 直接进入手动选择封面（跳过智能推荐等待）──
  const coverClicked = await page.evaluate(() => {
    const all = document.querySelectorAll('div');
    for (const el of all) {
      const t = (el.innerText || '').trim();
      if (t === '编辑封面' || t === '选择封面') {
        el.click();
        return true;
      }
    }
    const el = document.querySelector('div.filter-k_CjvJ, [class*="cover-upload"], [class*="add-cover"]');
    if (el) { el.click(); return true; }
    return false;
  });
  if (coverClicked) {
    log('  📍 已点击封面编辑');
  } else {
    log('  ⚠️ 找不到封面编辑入口', 'WARN');
    return;
  }
  await new Promise(r => setTimeout(r, 2000));

  // ── 5c. 竖封面：在 .preview-frames-iSfSv0 上点 60% ──
  log('  📐 竖封面：选择第 60% 帧...');
  await clickFrames60(page);

  // ── 5d. 点击「设置横封面」──
  log('  🔄 设置横封面...');
  await page.getByRole('button', { name: '设置横封面' }).click();
  await new Promise(r => setTimeout(r, 1500));

  // ── 5e. 横封面：60% 帧 ──
  log('  📐 横封面：选择第 60% 帧...');
  await clickFrames60(page);

  // ── 5f. 完成 ──
  log('  🔘 完成...');
  await page.getByRole('button', { name: '完成' }).click();
  await new Promise(r => setTimeout(r, 1000));
  log('  ✅ 封面设置完成');
}

/** 在 .preview-frames-iSfSv0 容器上点击 60% 宽度位置 */
async function clickFrames60(page) {
  const frames = page.locator('.preview-frames-iSfSv0');
  const box = await frames.boundingBox();
  if (box) {
    const tx = box.x + box.width * 0.6;
    const ty = box.y + box.height / 2;
    log(`    🎯 帧容器 60%: (${tx.toFixed(0)}, ${ty.toFixed(0)})`);
    await page.mouse.click(tx, ty);
    await new Promise(r => setTimeout(r, 500));
  } else {
    log('    ⚠️ .preview-frames-iSfSv0 无 bounding box', 'WARN');
  }
}

// ═══════════════════════════════════════
// 步骤 6: 自主声明（钊哥 Inspector 精确 locator）
// ═══════════════════════════════════════

/**
 * 自主声明
 * 点击声明入口 img → 选择 AI 生成 → 确认
 */
async function douyinSelfDeclaration(page) {
  log('📢 设置自主声明...');

  // ── 6a. 点击自主声明入口 ──
  log('  🔍 点击自主声明...');
  const declareClicked = await page.evaluate(() => {
    // 找包含「自主声明」文字的元素内的 img
    const all = document.querySelectorAll('section, div, span, button');
    for (const el of all) {
      const t = (el.innerText || el.textContent || '').trim();
      if (t.includes('自主声明') && t.includes('内容由AI生成')) {
        const img = el.querySelector('img');
        if (img) { img.click(); return 'img'; }
        el.click(); return 'element';
      }
    }
    // 兜底：找任何含"自主声明"的可见元素
    for (const el of all) {
      const t = (el.innerText || el.textContent || '').trim();
      if (t === '自主声明' || (t.startsWith('自主声明') && t.length < 10)) {
        el.click(); return 'text';
      }
    }
    return null;
  });
  if (declareClicked) {
    log(`  ✅ 已点击自主声明 (${declareClicked})`);
  } else {
    log('  ⚠️ 找不到自主声明入口', 'WARN');
    return;
  }
  await new Promise(r => setTimeout(r, 1500));

  // ── 6b. 选择「内容由AI生成」──
  log('  🔍 选择「内容由AI生成」...');
  const aiClicked = await page.evaluate(() => {
    const labels = document.querySelectorAll('label');
    for (const label of labels) {
      const t = (label.innerText || label.textContent || '').trim();
      if (t.includes('内容由AI生成') || (t.includes('AI') && t.includes('生成'))) {
        label.click();
        return true;
      }
    }
    return false;
  });
  if (aiClicked) log('  ✅ 已选择「内容由AI生成」');
  else log('  ⚠️ 找不到AI选项', 'WARN');
  await new Promise(r => setTimeout(r, 500));

  // ── 6c. 再点一次确认 ──
  const aiConfirmed = await page.evaluate(() => {
    const labels = document.querySelectorAll('label');
    for (const label of labels) {
      const t = (label.innerText || label.textContent || '').trim();
      if (t.includes('内容由AI生成') || (t.includes('AI') && t.includes('生成'))) {
        label.click();
        return true;
      }
    }
    return false;
  });
  if (aiConfirmed) log('  ✅ 已选择AI');
  await new Promise(r => setTimeout(r, 500));

  // ── 6d. 点击窗口右下角的「确定」按钮 ──
  log('  🔘 点击确定...');
  const confirmed = await page.evaluate(() => {
    // 在弹窗内找「确定」按钮
    const btns = document.querySelectorAll('button, div, span');
    for (const btn of btns) {
      const t = (btn.innerText || btn.textContent || '').trim();
      if (t === '确定' || t === '确认') {
        const rect = btn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          btn.click();
          return true;
        }
      }
    }
    return false;
  });
  if (confirmed) log('  ✅ 已点击「确定」');
  else log('  ⚠️ 找不到确定按钮', 'WARN');
  await new Promise(r => setTimeout(r, 1000));

  log('✅ 自主声明设置完成');
}

// ═══════════════════════════════════════
// 步骤 7: 自动发布（钊哥 Inspector 精确 locator）
// ═══════════════════════════════════════

/**
 * 自动点击「发布」按钮
 */
async function douyinPublish(page) {
  log('🚀 准备自动发布...');

  // 先滚到页面最底部
  log('📜 滚动到页面底部...');
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    document.documentElement.scrollTop = document.documentElement.scrollHeight;
  });
  await new Promise(r => setTimeout(r, 1000));

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await new Promise(r => setTimeout(r, 500));

  log('🔍 查找「发布」按钮...');

  for (let i = 3; i > 0; i--) {
    log(`  ⏱️  ${i}...`);
    await new Promise(r => setTimeout(r, 1000));
  }

  // 精确 locator：仅匹配文本为"发布"的按钮（不是"高清发布"）
  await page.getByRole('button', { name: '发布', exact: true }).click();
  log('✅ 已点击「发布」按钮！');

  // 等待发布结果
  await new Promise(r => setTimeout(r, 3000));

  try {
    const bodyText = await page.evaluate(() => document.body.innerText);
    if (bodyText.includes('发布成功') || bodyText.includes('已发布')) {
      log('🎉 视频发布成功！');
    } else if (bodyText.includes('验证码') || bodyText.includes('短信')) {
      log('⚠️ 需要短信验证码！请手动完成验证', 'WARN');
    } else {
      log('📌 发布状态未知，请手动确认', 'WARN');
    }
  } catch (_) {}
}

// ═══════════════════════════════════════
// 完整抖音流程
// ═══════════════════════════════════════

/**
 * 执行完整抖音流程（步骤 2-7）
 * @param {object} page
 * @param {string} videoPath
 * @returns {Promise<object>}
 */
async function douyinFullFlow(page, videoPath) {
  const result = {
    videoPath,
    title: null,
    hashtags: [],
    coverSet: false,
    published: false,
  };

  log('\n' + '='.repeat(60));
  log('📤 开始抖音发布流程');
  log('='.repeat(60));

  await douyinUpload(page, videoPath);
  result.title = await douyinFillTitle(page);
  result.hashtags = await douyinFillHashtags(page);
  await douyinSetCover(page, videoPath);
  result.coverSet = true;
  await douyinSelfDeclaration(page);
  await douyinPublish(page);
  result.published = true;

  log('\n' + '='.repeat(60));
  log('🏁 抖音发布流程完成！');
  log(`   标题: ${result.title}`);
  log(`   话题: ${result.hashtags.join(' ')}`);
  log(`   封面: ${result.coverSet ? '✅' : '❌'}`);
  log(`   发布: ${result.published ? '✅' : '❌'}`);
  log('='.repeat(60) + '\n');

  return result;
}

module.exports = {
  douyinUpload,
  douyinFillTitle,
  douyinFillHashtags,
  douyinSetCover,
  douyinSelfDeclaration,
  douyinPublish,
  douyinFullFlow,
};
