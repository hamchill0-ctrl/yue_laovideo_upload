/**
 * 抖音视频半自动发布 — 主流程脚本
 *
 * 用法:
 *   node main.js --all             全自动（0→7 一键到底）
 *   node main.js --step=0          仅启动 CDP
 *   node main.js --step=1          仅豆包生成视频
 *   node main.js --step=2          仅抖音上传
 *   node main.js --step=3          仅填标题
 *   node main.js --step=4          仅填话题
 *   node main.js --step=5          仅设封面
 *   node main.js --step=6          仅自主声明
 *   node main.js --step=7          仅发布
 *   node main.js --step=2-7        从上传到发布（跳豆包）
 *   node main.js --step=1-3        豆包生成 → 上传 → 填标题
 *
 * Agent 分步执行时：
 *   每一步完成后输出 JSON 格式的状态，Agent 根据状态决定下一步
 */

const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const { log, startEdgeCDP, connectPlaywright } = require('./utils');
const { doubaoGenerate } = require('./doubao');
const { douyinFullFlow, douyinUpload, douyinFillTitle, douyinFillHashtags, douyinSetCover, douyinSelfDeclaration, douyinPublish } = require('./douyin');

// ═══════════════════════════════════════
// 全局状态（跨步骤共享）
// ═══════════════════════════════════════

const STATE_FILE = path.join(__dirname, '..', 'state.json');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (_) {}
  return { step: 0, videoPath: null, title: null, hashtags: [], coverSet: false, published: false };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ═══════════════════════════════════════
// 步骤定义
// ═══════════════════════════════════════

const STEPS = {
  0: { name: '启动 Edge CDP', run: step0_StartCDP },
  1: { name: '豆包生成视频', run: step1_DoubaoGenerate },
  2: { name: '抖音上传视频', run: step2_DouyinUpload },
  3: { name: '填写标题', run: step3_FillTitle },
  4: { name: '填写话题', run: step4_FillHashtags },
  5: { name: '设置封面', run: step5_SetCover },
  6: { name: '自主声明', run: step6_SelfDeclaration },
  7: { name: '发布', run: step7_Publish },
};

// ═══════════════════════════════════════
// 全局 browser/page 引用
// ═══════════════════════════════════════

let browser = null;
let context = null;
let page = null;

async function getPage() {
  if (!browser || !browser.isConnected()) {
    await step0_StartCDP();
  }
  return page;
}

// ═══════════════════════════════════════
// 步骤 0: 启动 Edge CDP
// ═══════════════════════════════════════

async function step0_StartCDP() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 0: 启动 Edge CDP');
  log('═'.repeat(60));

  await startEdgeCDP();

  // 尝试连接 Playwright
  try {
    const result = await connectPlaywright(chromium);
    browser = result.browser;
    context = result.context;
    page = result.page;
    log('✅ Playwright 已连接到 Edge CDP');
  } catch (e) {
    log(`❌ Playwright 连接失败: ${e.message}`, 'ERROR');
    log('💡 请确保已安装 Playwright: npm install playwright', 'HINT');
    log('💡 并安装 Chromium 浏览器: npx playwright install chromium', 'HINT');
    throw e;
  }

  return { status: 'ok', page: page.url() };
}

// ═══════════════════════════════════════
// 步骤 1: 豆包生成视频
// ═══════════════════════════════════════

async function step1_DoubaoGenerate() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 1: 豆包生成视频');
  log('═'.repeat(60));

  const p = await getPage();
  const videoPath = await doubaoGenerate(p);

  const state = loadState();
  state.videoPath = videoPath;
  state.step = 1;
  saveState(state);

  return { status: 'ok', videoPath };
}

// ═══════════════════════════════════════
// 步骤 2: 抖音上传
// ═══════════════════════════════════════

async function step2_DouyinUpload() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 2: 抖音上传视频');
  log('═'.repeat(60));

  const state = loadState();
  if (!state.videoPath || !fs.existsSync(state.videoPath)) {
    throw new Error(`视频文件不存在: ${state.videoPath}。请先执行步骤 1`);
  }

  const p = await getPage();
  await douyinUpload(p, state.videoPath);

  state.step = 2;
  saveState(state);

  return { status: 'ok', videoPath: state.videoPath };
}

// ═══════════════════════════════════════
// 步骤 3: 填写标题
// ═══════════════════════════════════════

async function step3_FillTitle() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 3: 填写标题');
  log('═'.repeat(60));

  const p = await getPage();
  const title = await douyinFillTitle(p);

  const state = loadState();
  state.title = title;
  state.step = 3;
  saveState(state);

  return { status: 'ok', title };
}

// ═══════════════════════════════════════
// 步骤 4: 填写话题
// ═══════════════════════════════════════

async function step4_FillHashtags() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 4: 填写话题');
  log('═'.repeat(60));

  const p = await getPage();
  const hashtags = await douyinFillHashtags(p);

  const state = loadState();
  state.hashtags = hashtags;
  state.step = 4;
  saveState(state);

  return { status: 'ok', hashtags };
}

// ═══════════════════════════════════════
// 步骤 5: 设置封面
// ═══════════════════════════════════════

async function step5_SetCover() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 5: 设置封面');
  log('═'.repeat(60));

  const state = loadState();
  const p = await getPage();
  await douyinSetCover(p, state.videoPath);

  state.coverSet = true;
  state.step = 5;
  saveState(state);

  return { status: 'ok', coverSet: true };
}

// ═══════════════════════════════════════
// 步骤 6: 自主声明
// ═══════════════════════════════════════

async function step6_SelfDeclaration() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 6: 自主声明');
  log('═'.repeat(60));

  const p = await getPage();
  await douyinSelfDeclaration(p);

  const state = loadState();
  state.step = 6;
  saveState(state);

  return { status: 'ok' };
}

// ═══════════════════════════════════════
// 步骤 7: 发布
// ═══════════════════════════════════════

async function step7_Publish() {
  log('\n' + '═'.repeat(60));
  log('📌 步骤 7: 发布');
  log('═'.repeat(60));

  const p = await getPage();
  await douyinPublish(p);

  const state = loadState();
  state.published = true;
  state.step = 7;
  saveState(state);

  return { status: 'ok', published: true };
}

// ═══════════════════════════════════════
// 运行指定步骤范围
// ═══════════════════════════════════════

async function runSteps(from, to) {
  const results = [];
  for (let i = from; i <= to; i++) {
    const step = STEPS[i];
    if (!step) {
      log(`⚠️ 步骤 ${i} 不存在，跳过`, 'WARN');
      continue;
    }

    try {
      const result = await step.run();
      results.push({ step: i, name: step.name, ...result });
      log(`✅ 步骤 ${i} (${step.name}) 完成`);
    } catch (e) {
      log(`❌ 步骤 ${i} (${step.name}) 失败: ${e.message}`, 'ERROR');
      results.push({ step: i, name: step.name, status: 'error', error: e.message });
      // 不自动回退，让 Agent 决定
      break;
    }
  }
  return results;
}

// ═══════════════════════════════════════
// 入口
// ═══════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);

  // 解析参数
  let from = 0, to = 7;
  let stepArg = null;
  let allMode = false;

  for (const arg of args) {
    if (arg === '--all') {
      allMode = true;
      from = 0; to = 7;
    } else if (arg.startsWith('--step=')) {
      stepArg = arg.replace('--step=', '');
    }
  }

  if (stepArg) {
    if (stepArg.includes('-')) {
      // 范围模式: --step=1-3
      const parts = stepArg.split('-');
      from = parseInt(parts[0], 10);
      to = parseInt(parts[1], 10);
    } else {
      // 单步模式: --step=3
      from = parseInt(stepArg, 10);
      to = from;
    }
  }

  log('\n' + '█'.repeat(60));
  log('🎬 抖音视频自动发布脚本');
  log('█'.repeat(60));
  log(`   运行范围: 步骤 ${from} → ${to}`);
  log(`   模式: ${allMode ? '全自动' : (from === to ? '单步' : '范围')}`);

  try {
    const results = await runSteps(from, to);

    // 输出 JSON 结果供 Agent 解析
    log('\n📊 执行结果:');
    console.log(JSON.stringify(results, null, 2));

    // 检查是否有错误
    const errors = results.filter(r => r.status === 'error');
    if (errors.length > 0) {
      log(`\n❌ ${errors.length} 个步骤失败，请检查上述错误`, 'ERROR');
      process.exit(1);
    }

    log('\n🏁 全部步骤完成！');
    process.exit(0);
  } catch (e) {
    log(`\n💥 未预期的错误: ${e.message}`, 'ERROR');
    console.error(e);
    process.exit(1);
  }
}

// 优雅退出
process.on('SIGINT', () => {
  log('\n⏹️  用户中断');
  process.exit(0);
});

main();
