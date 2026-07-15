/**
 * 抖音视频全自动发布 — 全局配置
 * 技术配置（超时、路径、URL 等）
 *
 * ⚠️ 创意内容（标题、话题、Prompt）请修改 scripts/content.js
 */

const path = require('path');
const content = require('./content');

module.exports = {
  // ═══════════════════════════════════════
  // 标题池（从 content.js 读取）
  // ═══════════════════════════════════════
  titles: content.titles,

  // ═══════════════════════════════════════
  // 话题池（从 content.js 读取）
  // ═══════════════════════════════════════
  hashtags: content.hashtags,

  // ═══════════════════════════════════════
  // 话题选择规则（从 content.js 读取）
  // ═══════════════════════════════════════
  hashtagRules: content.hashtagRules,

  // ═══════════════════════════════════════
  // 路径配置
  // ═══════════════════════════════════════
  paths: {
    promptFile: path.join(__dirname, '..', 'prompts', 'video_prompt.txt'),
    videoOutputDir: 'E:\\桌面',
    videoFilename: (ts) => `douyin_video_${ts}.mp4`,
    coverFilename: (ts) => `douyin_cover_${ts}.jpg`,
  },

  // ═══════════════════════════════════════
  // 浏览器 CDP 配置
  // ═══════════════════════════════════════
  browser: {
    cdpPort: 9223,
    cdpHost: '127.0.0.1',
    edgePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    userDataDir: path.join(__dirname, '..', 'edge-profile'),
  },

  // ═══════════════════════════════════════
  // URL 配置
  // ═══════════════════════════════════════
  urls: {
    doubaoCreate: 'https://www.doubao.com/chat/create-video',
    douyinPost: 'https://creator.douyin.com/creator-micro/content/post/video',
    douyinManage: 'https://creator.douyin.com/creator-micro/content/manage',
  },

  // ═══════════════════════════════════════
  // 超时配置（毫秒）
  // ═══════════════════════════════════════
  timeouts: {
    cdpStart: 30000,
    doubaoGeneration: 300000,
    douyinUpload: 120000,
    elementVisible: 10000,
    dropdownAppear: 5000,
    popupAppear: 10000,
    navigation: 30000,
  },

  // ═══════════════════════════════════════
  // 轮询间隔（毫秒）
  // ═══════════════════════════════════════
  pollIntervals: {
    generationCheck: 3000,
    uploadCheck: 3000,
    screenshotCheck: 2000,
  },

  // ═══════════════════════════════════════
  // 重试配置
  // ═══════════════════════════════════════
  retry: {
    maxRetries: 3,
    doubaoViolationMax: 3,
    retryDelay: 2000,
  },

  // ═══════════════════════════════════════
  // 视频配置
  // ═══════════════════════════════════════
  video: {
    duration: 5,
    aspectRatio: '3:4',
    coverFrameSecond: 3,
  },

  // ═══════════════════════════════════════
  // 日志配置
  // ═══════════════════════════════════════
  logging: {
    logDir: path.join(__dirname, '..', 'logs'),
    enableConsole: true,
    enableFile: true,
  },
};
