/**
 * 仅启动 Edge CDP 并打开豆包+抖音页面，供钊哥手动登录
 * 不做任何自动化操作！
 */

const { chromium } = require('playwright');
const { startEdgeCDP, log } = require('./utils');
const config = require('./config');

async function main() {
  log('\n' + '='.repeat(60));
  log('🔧 启动独立 Edge 窗口（专用 Profile）');
  log('   此窗口与你的主 Edge 完全隔离');
  log('='.repeat(60));

  // 1. 启动 CDP
  await startEdgeCDP();

  // 2. 连接 Playwright
  const wsEndpoint = `http://${config.browser.cdpHost}:${config.browser.cdpPort}`;
  const browser = await chromium.connectOverCDP(wsEndpoint);
  const context = browser.contexts()[0];

  // 3. 关闭已有的 edge:// 内部页面（sync-confirmation 等）
  const existingPages = context.pages();
  for (const p of existingPages) {
    const url = p.url();
    if (url.startsWith('edge://')) {
      log(`🧹 关闭内部页: ${url}`);
      await p.close();
    }
  }

  // 4. 打开豆包
  const douyinPage = await context.newPage();
  log('🌐 打开抖音创作者发布页...');
  await douyinPage.goto(config.urls.douyinPost, { waitUntil: 'domcontentloaded', timeout: 15000 });

  // 5. 打开抖音
  const doubaoPage = await context.newPage();
  log('🌐 打开豆包视频生成页...');
  await doubaoPage.goto(config.urls.doubaoCreate, { waitUntil: 'domcontentloaded', timeout: 15000 });

  log('\n' + '='.repeat(60));
  log('✅ 两个页面已打开！');
  log('   📌 豆包: ' + config.urls.doubaoCreate);
  log('   📌 抖音: ' + config.urls.douyinPost);
  log('');
  log('🔑 请在浏览器窗口中登录两个平台');
  log('   登录完成后，告诉我"登录好了"');
  log('='.repeat(60));
}

main().catch(e => {
  log(`❌ 启动失败: ${e.message}`, 'ERROR');
  console.error(e);
});
