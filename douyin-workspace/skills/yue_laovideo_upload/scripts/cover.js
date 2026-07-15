/**
 * 封面模块 — 从视频第 N 秒提取帧作为封面
 * 首选方案: ffmpeg
 * 兜底方案: Playwright 播放 + 截图
 */

const { execSync, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { log } = require('./utils');

/**
 * 检查 ffmpeg 是否可用
 */
function isFfmpegAvailable() {
  try {
    execSync('ffmpeg -version', { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 方式 A: 用 ffmpeg 提取第 N 秒帧
 * @param {string} videoPath — 视频文件路径
 * @param {number} second — 秒数
 * @returns {Promise<string>} — 封面图片路径
 */
function extractWithFfmpeg(videoPath, second) {
  return new Promise((resolve, reject) => {
    const ts = Date.now();
    const outputPath = path.join(
      config.paths.videoOutputDir,
      config.paths.coverFilename(ts)
    );

    const cmd = `ffmpeg -ss ${second} -i "${videoPath}" -vframes 1 -q:v 2 "${outputPath}" -y`;
    log(`🎬 ffmpeg: ${cmd}`);

    exec(cmd, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`ffmpeg 提取失败: ${stderr}`));
        return;
      }
      if (!fs.existsSync(outputPath)) {
        reject(new Error(`ffmpeg 完成但封面文件不存在: ${outputPath}`));
        return;
      }
      log(`✅ 封面已生成: ${outputPath}`);
      resolve(outputPath);
    });
  });
}

/**
 * 方式 B: 用 Playwright 播放视频并截图（兜底）
 * @param {object} page — Playwright page
 * @param {string} videoPath — 视频文件路径
 * @param {number} second — 秒数
 * @returns {Promise<string>}
 */
async function extractWithPlaywright(page, videoPath, second) {
  log('🔄 使用 Playwright 兜底方案提取封面...');

  const html = `
    <html>
    <body style="margin:0;background:#000;">
      <video id="v" src="file://${videoPath.replace(/\\/g, '/')}"
             style="width:100%;" crossorigin="anonymous"></video>
      <script>
        const v = document.getElementById('v');
        v.addEventListener('loadedmetadata', () => {
          v.currentTime = ${second};
        });
        v.addEventListener('seeked', () => {
          window.__frameReady = true;
        });
      </script>
    </body>
    </html>
  `;

  // 在新页面中加载
  const framePage = await page.context().newPage();
  await framePage.setContent(html);

  // 等待跳转到指定时间
  await framePage.waitForFunction(() => window.__frameReady === true, { timeout: 10000 });
  await new Promise(r => setTimeout(r, 500));

  // 截图
  const ts = Date.now();
  const outputPath = path.join(
    config.paths.videoOutputDir,
    config.paths.coverFilename(ts)
  );

  const videoElement = await framePage.$('#v');
  await videoElement.screenshot({ path: outputPath, type: 'jpeg', quality: 90 });

  // 关闭临时页面
  await framePage.close();

  log(`✅ 封面已生成 (Playwright): ${outputPath}`);
  return outputPath;
}

/**
 * 提取封面帧（自动选择方式 A 或 B）
 * @param {string} videoPath
 * @param {number} second — 第 N 秒
 * @param {object} page — Playwright page（兜底时需要）
 * @returns {Promise<string>}
 */
async function extractCoverFrame(videoPath, second = 3, page = null) {
  if (!fs.existsSync(videoPath)) {
    throw new Error(`视频文件不存在: ${videoPath}`);
  }

  log(`🖼️  提取封面帧: ${videoPath} @ ${second}s`);

  // 方式 A: ffmpeg（首选）
  if (isFfmpegAvailable()) {
    try {
      return await extractWithFfmpeg(videoPath, second);
    } catch (e) {
      log(`⚠️ ffmpeg 失败: ${e.message}，尝试兜底方案...`, 'WARN');
    }
  } else {
    log('⚠️ ffmpeg 不可用，使用 Playwright 兜底方案', 'WARN');
  }

  // 方式 B: Playwright（兜底）
  if (page) {
    return await extractWithPlaywright(page, videoPath, second);
  }

  throw new Error('封面提取失败: ffmpeg 不可用且未提供 Playwright page');
}

module.exports = {
  extractCoverFrame,
  isFfmpegAvailable,
};
