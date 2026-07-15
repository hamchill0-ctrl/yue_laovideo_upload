/**
 * 工具模块 — CDP 连接管理、等待、重试、日志、随机选取
 */

const { execSync, spawn, exec } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');

// ═══════════════════════════════════════
// 日志
// ═══════════════════════════════════════

function timestamp() {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function log(message, level = 'INFO') {
  const line = `[${timestamp()}] [${level}] ${message}`;
  if (config.logging.enableConsole) {
    console.log(line);
  }
  if (config.logging.enableFile) {
    try {
      if (!fs.existsSync(config.logging.logDir)) {
        fs.mkdirSync(config.logging.logDir, { recursive: true });
      }
      const logFile = path.join(config.logging.logDir, `run_${timestamp().replace(/[: ]/g, '-').substring(0, 10)}.log`);
      fs.appendFileSync(logFile, line + '\n');
    } catch (_) { /* 文件日志失败不影响主流程 */ }
  }
}

// ═══════════════════════════════════════
// CDP 连接管理
// ═══════════════════════════════════════

/**
 * 获取 Edge 用户数据目录（默认 Profile 路径）
 */
function getEdgeUserDataDir() {
  const home = process.env.USERPROFILE || process.env.HOME;
  // Edge 默认 Profile 路径
  return path.join(home, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data');
}

/**
 * 强制关闭使用指定 CDP 端口的 Edge 进程（不动主 Edge）
 */
function killEdge() {
  const port = config.browser.cdpPort;
  log(`🔪 检查端口 ${port} 占用...`);
  // 只杀占用 CDP 端口的进程，不动用户的主 Edge
  if (isPortInUse(port)) {
    log(`⚠️ 端口 ${port} 已被占用，释放中...`);
    killPortProcess(port);
  } else {
    log('✅ 端口空闲，无需清理');
  }
}

/**
 * 检查端口是否被占用
 */
function isPortInUse(port) {
  try {
    const result = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8' });
    return result.includes(`:${port}`);
  } catch (_) {
    return false;
  }
}

/**
 * 杀掉占用指定端口的进程
 */
function killPortProcess(port) {
  try {
    const result = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8' });
    const lines = result.trim().split('\n');
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      const pid = parts[parts.length - 1];
      if (pid && pid !== '0') {
        execSync(`taskkill /F /PID ${pid} 2>nul`, { stdio: 'ignore' });
      }
    }
  } catch (_) { /* 忽略 */ }
}

/**
 * 启动 Edge CDP
 * @returns {Promise<void>}
 */
async function startEdgeCDP() {
  const port = config.browser.cdpPort;
  const userDataDir = config.browser.userDataDir || getEdgeUserDataDir();
  const edgePath = config.browser.edgePath;

  log(`📍 Edge 路径: ${edgePath}`);
  log(`📂 用户数据目录: ${userDataDir}`);
  log(`🔌 CDP 端口: ${port}`);

  // 1. 先杀旧进程
  await killEdge();

  // 2. 检查端口
  if (isPortInUse(port)) {
    log('⚠️ 端口已被占用，尝试释放...', 'WARN');
    killPortProcess(port);
    await new Promise(r => setTimeout(r, 1000));
  }

  // 3. 启动 Edge（spawn 不加引号包路径 — 见踩坑 #6）
  return new Promise((resolve, reject) => {
    const child = spawn(edgePath, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ], {
      detached: true,
      stdio: 'ignore',
    });

    child.unref();

    log('🚀 Edge 已启动，等待 CDP 就绪...');

    // 4. 轮询等待 CDP HTTP 端点就绪
    const startTime = Date.now();
    const maxWait = config.timeouts.cdpStart;

    const checkInterval = setInterval(() => {
      const req = http.get(`http://${config.browser.cdpHost}:${port}/json/version`, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.webSocketDebuggerUrl) {
              clearInterval(checkInterval);
              log(`✅ CDP 就绪！WebSocket: ${json.webSocketDebuggerUrl}`);
              resolve(json.webSocketDebuggerUrl);
            }
          } catch (_) {}
        });
      });
      req.on('error', () => {
        if (Date.now() - startTime > maxWait) {
          clearInterval(checkInterval);
          reject(new Error('CDP 启动超时'));
        }
      });
      req.end();
    }, 500);
  });
}

/**
 * 连接到 Playwright（由调用方传入 chromium 实例）
 * @param {object} chromium — Playwright chromium 模块
 * @returns {Promise<{browser: object, context: object, page: object}>}
 */
async function connectPlaywright(chromium) {
  const wsEndpoint = `http://${config.browser.cdpHost}:${config.browser.cdpPort}`;
  log(`🔗 连接 Playwright 到 ${wsEndpoint}...`);

  const browser = await chromium.connectOverCDP(wsEndpoint);
  const context = browser.contexts()[0];

  // 复用已有标签页（不创建新标签页 — 见踩坑 #12）
  let page = null;
  const pages = context.pages();
  for (const p of pages) {
    const url = p.url();
    if (url.includes('creator.douyin.com')) {
      page = p;
      log(`♻️  复用抖音标签页: ${url}`);
      break;
    }
    if (url.includes('doubao.com')) {
      page = p;
      log(`♻️  复用豆包标签页: ${url}`);
      break;
    }
  }
  if (!page) {
    page = pages[0] || await context.newPage();
    log(`🆕 使用标签页: ${page.url()}`);
  }

  return { browser, context, page };
}

// ═══════════════════════════════════════
// 等待工具
// ═══════════════════════════════════════

/**
 * 等待页面 body 文本包含指定字符串（全文搜索）
 * @param {object} page — Playwright page
 * @param {string|string[]} texts — 要搜索的文本或文本数组
 * @param {number} timeout — 超时 ms
 * @param {number} pollInterval — 轮询间隔 ms
 * @returns {Promise<{found: boolean, text: string|null, elapsed: number}>}
 */
async function waitForBodyText(page, texts, timeout, pollInterval = 3000) {
  const searchTexts = Array.isArray(texts) ? texts : [texts];
  const startTime = Date.now();
  log(`⏳ 等待页面出现: [${searchTexts.join(', ')}]（最长 ${timeout / 1000}s）...`);

  while (Date.now() - startTime < timeout) {
    try {
      const bodyText = await page.evaluate(() => document.body.innerText);
      for (const text of searchTexts) {
        if (bodyText.includes(text)) {
          const elapsed = Date.now() - startTime;
          log(`✅ 检测到 "${text}"，耗时 ${(elapsed / 1000).toFixed(1)}s`);
          return { found: true, text, elapsed };
        }
      }
    } catch (_) {
      // 页面可能正在刷新
    }
    await new Promise(r => setTimeout(r, pollInterval));
  }

  log(`❌ 超时：未检测到 [${searchTexts.join(', ')}]`, 'ERROR');
  return { found: false, text: null, elapsed: Date.now() - startTime };
}

/**
 * 等待元素可见
 */
async function waitForSelector(page, selector, timeout = config.timeouts.elementVisible) {
  try {
    log(`⏳ 等待元素: ${selector}`);
    const el = await page.waitForSelector(selector, { timeout, state: 'visible' });
    log(`✅ 找到元素: ${selector}`);
    return el;
  } catch (e) {
    log(`❌ 未找到元素: ${selector}`, 'ERROR');
    throw e;
  }
}

/**
 * 等待多个选择器中的任意一个出现
 */
async function waitForAnySelector(page, selectors, timeout = config.timeouts.elementVisible) {
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    for (const sel of selectors) {
      try {
        const el = await page.$(sel);
        if (el) {
          log(`✅ 找到元素: ${sel}`);
          return el;
        }
      } catch (_) {}
    }
    await new Promise(r => setTimeout(r, 500));
  }
  log(`❌ 所有选择器均未找到: [${selectors.join(', ')}]`, 'ERROR');
  return null;
}

// ═══════════════════════════════════════
// 重试逻辑
// ═══════════════════════════════════════

/**
 * 带重试的异步函数执行
 * @param {Function} fn — 异步函数
 * @param {number} maxRetries — 最大重试次数
 * @param {string} label — 操作标签（用于日志）
 * @returns {Promise<any>}
 */
async function retry(fn, maxRetries = config.retry.maxRetries, label = '操作') {
  let lastError;
  for (let i = 0; i < maxRetries; i++) {
    try {
      log(`🔄 ${label} — 第 ${i + 1}/${maxRetries} 次尝试...`);
      const result = await fn();
      return result;
    } catch (e) {
      lastError = e;
      log(`⚠️ ${label} — 第 ${i + 1} 次失败: ${e.message}`, 'WARN');
      if (i < maxRetries - 1) {
        const delay = config.retry.retryDelay * (i + 1); // 递增延迟
        log(`⏸️  等待 ${delay}ms 后重试...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

// ═══════════════════════════════════════
// 随机选取
// ═══════════════════════════════════════

/**
 * Fisher-Yates 随机选取（不重复）
 * @param {Array} arr — 数组
 * @param {number} count — 选取数量
 * @param {string|null} mustInclude — 必须包含的元素
 * @returns {string[]}
 */
function randomPick(arr, count, mustInclude = null) {
  const pool = [...arr];
  const result = [];

  // 先确保 mustInclude 在结果中
  if (mustInclude) {
    // 如果 mustInclude 在池中，移除它（防止重复）
    const idx = pool.indexOf(mustInclude);
    if (idx !== -1) {
      pool.splice(idx, 1);
    }
    result.push(mustInclude);
  }

  // Fisher-Yates shuffle → 取前 N 个
  const needed = count - result.length;
  for (let i = pool.length - 1; i > 0 && result.length < count; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  for (let i = 0; i < needed && i < pool.length; i++) {
    result.push(pool[i]);
  }

  return result;
}

// ═══════════════════════════════════════
// 辅助工具
// ═══════════════════════════════════════

/**
 * React 输入框三步法填充（兼容 React 受控组件）
 * @param {object} page
 * @param {string} selector — input 选择器
 * @param {string} text — 要填入的文本
 */
async function fillReactInput(page, selector, text) {
  log(`📝 React 三步法填充: "${text.substring(0, 30)}..."`);

  // ① 聚焦 + 清空 + keyboard.type
  const input = await page.waitForSelector(selector, { timeout: 10000 });
  await input.click({ force: true });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await new Promise(r => setTimeout(r, 300));
  await page.keyboard.type(text, { delay: 30 });

  // ② native value setter 兜底
  await page.evaluate(([sel, val]) => {
    const el = document.querySelector(sel);
    if (el) {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      nativeSetter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, [selector, text]);

  // ③ 空格+退格触发 React 刷新
  await page.keyboard.press('Space');
  await new Promise(r => setTimeout(r, 100));
  await page.keyboard.press('Backspace');

  // 验证
  const actualValue = await input.inputValue();
  if (actualValue === text) {
    log('✅ 标题填充成功');
  } else {
    log(`⚠️ 标题可能未完全填充，目标: "${text}"，实际: "${actualValue}"`, 'WARN');
  }
}

/**
 * 在 contenteditable 区域插入文本（模拟真实输入）
 */
async function insertTextInContentEditable(page, selector, text) {
  await page.evaluate(([sel, val]) => {
    const el = document.querySelector(sel);
    if (el) {
      el.focus();
      document.execCommand('insertText', false, val);
    }
  }, [selector, text]);
}

/**
 * 导航到 URL（如果在已有页面则直接导航，否则复用）
 */
async function navigateTo(page, url, waitUntil = 'domcontentloaded') {
  log(`🧭 导航到: ${url}`);
  await page.goto(url, { waitUntil, timeout: config.timeouts.navigation });
  // 额外等待 React 渲染
  await new Promise(r => setTimeout(r, 2000));
}

/**
 * 检测页面是否包含登录元素
 */
async function isLoggedIn(page) {
  try {
    const loginBtn = await page.$('button:has-text("登录"), [class*="login"]:visible');
    return !loginBtn;
  } catch (_) {
    return true; // 检测失败视为已登录（乐观）
  }
}

// ═══════════════════════════════════════
// 导出
// ═══════════════════════════════════════

module.exports = {
  log,
  timestamp,

  // CDP
  killEdge,
  startEdgeCDP,
  connectPlaywright,
  getEdgeUserDataDir,
  isPortInUse,
  killPortProcess,

  // 等待
  waitForBodyText,
  waitForSelector,
  waitForAnySelector,

  // 重试
  retry,

  // 随机
  randomPick,

  // 输入
  fillReactInput,
  insertTextInContentEditable,

  // 导航
  navigateTo,
  isLoggedIn,
};
