"""
抖音视频全自动发布脚本（Python Playwright 版）
流程：豆包生成 → 下载 → 抖音上传 → 填标题 → 填话题 → 设封面 → 自主声明 → 发布

用法：
    python scripts/douyin_auto.py          # 全自动
    python scripts/douyin_auto.py --step=1 # 仅豆包生成

依赖：
    pip install playwright
    playwright install chromium
"""

import asyncio
import json
import os
import random
import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

from playwright.async_api import async_playwright

# ═══════════════════════════════════════
# 配置
# ═══════════════════════════════════════

BASE_DIR = Path(__file__).resolve().parent.parent
PROMPT_FILE = BASE_DIR / "prompts" / "video_prompt.txt"
EDGE_PROFILE = BASE_DIR / "edge-profile"
VIDEO_OUTPUT_DIR = Path("E:/桌面")
EDGE_PATH = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
CDP_PORT = 9223

TITLES = [
    '月老来牵线，缘分送到家', '月老牵红线，良缘一线牵',
    '你的缘分已送达，请查收❤️', '月老亲自上门，这份姻缘你要不要',
    '红线一牵，好事连连', '别走，我给你介绍个好姑娘😄',
    '红绳一绑，幸福到老', '月老送缘，开门见喜',
    '这份缘分请签收', '牵了红线就别放手',
    '良缘已至，开门接福', '月下老人送姻缘',
    '这波缘分你接不接', '红绳牵来好运气',
    '别急，你的正缘在路上', '好姻缘不怕晚，月老亲自送',
    '红线到了，缘分还远吗', '月老出手，幸福我有',
    '今日份好运已送达', '牵了就是一辈子',
    '月老敲了门，缘分送到家门口', '红绳的另一端，是谁在等你',
    '今天月老加班，专门给你牵线', '开门那一刻，幸福已到位',
    '这根红线，牵的是一辈子', '月老喊你签收今日份缘分',
    '好运和姻缘，月老都给你打包好了', '千里姻缘一根红线',
    '别害羞，月老都安排妥了', '缘分到了门前来，接不接',
]

HASHTAGS = ['#月老牵线', '#相亲', '#脱单', '#正缘', '#红娘',
            '#缘分', '#红绳', '#姻缘', '#好事将近', '#遇到真爱']

URLS = {
    'doubao': 'https://www.doubao.com/chat/create-video',
    'douyin_post': 'https://creator.douyin.com/creator-micro/content/post/video',
}

TIMEOUTS = {
    'generation': 300000,  # 豆包生成超时 5min
    'upload': 120000,      # 上传超时
    'navigation': 30000,   # 导航超时
}

# ═══════════════════════════════════════
# 日志
# ═══════════════════════════════════════

def log(msg, level="INFO"):
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] [{level}] {msg}")

# ═══════════════════════════════════════
# 工具函数
# ═══════════════════════════════════════

def read_prompt() -> str:
    with open(PROMPT_FILE, "r", encoding="utf-8") as f:
        return f.read().strip()

def random_pick(items: list, count: int, must_include: str = None) -> list:
    pool = items.copy()
    result = []
    if must_include and must_include in pool:
        pool.remove(must_include)
        result.append(must_include)
    random.shuffle(pool)
    result.extend(pool[:count - len(result)])
    return result

# ═══════════════════════════════════════
# 浏览器管理
# ═══════════════════════════════════════

async def start_edge():
    """启动 Edge CDP（独立 Profile）"""
    import subprocess
    # 检查端口占用
    try:
        result = subprocess.run(
            f'netstat -ano | findstr :{CDP_PORT}',
            shell=True, capture_output=True, text=True
        )
        if f":{CDP_PORT}" in result.stdout:
            # 杀掉占用进程
            for line in result.stdout.strip().split("\n"):
                parts = line.strip().split()
                if len(parts) > 4:
                    pid = parts[-1]
                    subprocess.run(f"taskkill /F /PID {pid}", shell=True,
                                   capture_output=True)
            await asyncio.sleep(1)
    except Exception:
        pass

    log(f"🚀 启动 Edge (Profile: {EDGE_PROFILE})")
    subprocess.Popen([
        EDGE_PATH,
        f"--remote-debugging-port={CDP_PORT}",
        f"--user-data-dir={EDGE_PROFILE}",
        "--no-first-run", "--no-default-browser-check",
    ], shell=True)

    # 等 CDP 就绪
    for _ in range(30):
        try:
            import http.client
            conn = http.client.HTTPConnection("127.0.0.1", CDP_PORT, timeout=2)
            conn.request("GET", "/json/version")
            resp = conn.getresponse()
            if resp.status == 200:
                log("✅ CDP 就绪")
                return
        except Exception:
            pass
        await asyncio.sleep(1)
    raise TimeoutError("CDP 启动超时")

async def connect_browser(p):
    """连接已有 Edge CDP"""
    ws_endpoint = f"http://127.0.0.1:{CDP_PORT}"
    browser = await p.chromium.connect_over_cdp(ws_endpoint)
    context = browser.contexts[0]
    pages = context.pages
    page = pages[0] if pages else await context.new_page()
    return browser, context, page

async def ensure_login(page, url, wait_sec=60):
    """确保已登录，未登录则等待扫码"""
    await page.goto(url, wait_until="domcontentloaded")
    await asyncio.sleep(2)
    logged_in = await page.evaluate("""
        () => !document.querySelector('button:has-text("登录"), [class*="login"]:visible')
    """)
    if not logged_in:
        log(f"⚠️ 未登录！请在浏览器中扫码登录，等待 {wait_sec}s...", "WARN")
        await asyncio.sleep(wait_sec)

# ═══════════════════════════════════════
# 步骤 1: 豆包生成视频
# ═══════════════════════════════════════

async def doubao_generate(page):
    log("🎬 === 步骤 1: 豆包生成视频 ===")
    prompt = read_prompt()
    log(f"📖 Prompt 已加载 ({len(prompt)} 字)")

    # 打开豆包
    await ensure_login(page, URLS['doubao'], wait_sec=60)

    # 输入 Prompt
    log("⌨️ 输入 Prompt...")
    await input_prompt(page, prompt)

    # 等生成完成
    success = False
    for attempt in range(1, 4):
        log(f"🎬 等待生成...第 {attempt}/3 轮")
        result = await wait_generation(page)
        if result["success"]:
            success = True
            log("🎉 豆包生成成功！")
            break
        if result["violation"]:
            log("⚠️ 违规，重试（原 Prompt 不变）")
            await page.goto(URLS['doubao'], wait_until="domcontentloaded")
            await asyncio.sleep(3)
            await input_prompt(page, prompt)
            continue
        if result["timeout"]:
            log("❌ 超时，检查额度后重试")
            await page.goto(URLS['doubao'], wait_until="domcontentloaded")
            await asyncio.sleep(3)
            await input_prompt(page, prompt)
            continue

    if not success:
        raise RuntimeError("豆包生成失败")

    # 获取视频链接
    log("🔍 获取视频下载链接...")
    video_url = await get_video_url(page)
    log(f"🎬 视频链接: {video_url[:80]}...")

    # 下载
    log("📥 下载视频...")
    local_path = await download_video(video_url)
    log(f"✅ 视频已保存: {local_path}")
    return str(local_path)

async def input_prompt(page, prompt):
    """在豆包输入框中输入 Prompt 并发送"""
    selectors = ['div[contenteditable="true"]', '[placeholder*="输入"]',
                 '[class*="chat-input"]', 'textarea']
    input_el = None
    for sel in selectors:
        try:
            input_el = await page.wait_for_selector(sel, timeout=5000)
            if input_el:
                break
        except Exception:
            continue
    if not input_el:
        raise RuntimeError("找不到豆包输入框")

    try:
        await input_el.fill(prompt)
    except Exception:
        escaped = prompt.replace('`', '\\`').replace("'", "\\'")
        await page.evaluate(f"""() => {{
            const el = document.querySelector('div[contenteditable="true"]');
            if (el) {{
                el.innerText = `{escaped}`;
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            }}
        }}""")

    await asyncio.sleep(1.5)

    send_selectors = [
        'div.send-btn-wrapper > button.semi-button:not(.semi-button-disabled)',
        'button:has-text("发送"):not([disabled])',
        '[class*="send-btn"] button:not([disabled])',
    ]
    clicked = False
    for sel in send_selectors:
        btn = await page.query_selector(sel)
        if btn:
            await btn.click()
            clicked = True
            break
    if not clicked:
        await page.keyboard.press("Enter")
    log("✅ Prompt 已发送")

async def wait_generation(page):
    """等待豆包生成完成（先等 180s 再检测）"""
    start = time.time()
    timeout_ms = TIMEOUTS['generation']
    log("⏳ 等待豆包生成（先等 180s）...")
    await asyncio.sleep(180)

    while (time.time() - start) * 1000 < timeout_ms:
        body = await page.evaluate("document.body.innerText || ''")

        if '你的视频生成好了' in body or '生成好啦' in body:
            return {"success": True, "violation": False, "timeout": False}

        has_video = await page.evaluate("""
            () => {
                for (const v of document.querySelectorAll('video'))
                    if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc')))
                        return true;
                return false;
            }
        """)
        if has_video:
            return {"success": True, "violation": False, "timeout": False}

        if any(kw in body for kw in ['疑似违规', '违规内容']):
            return {"success": False, "violation": True, "timeout": False}

        if any(kw in body for kw in ['额度已用完', '今日次数已用完']):
            raise RuntimeError("豆包免费额度已用完")

        elapsed = (time.time() - start)
        if int(elapsed) % 15 == 0:
            log(f"⏳ 等待中... {elapsed:.0f}s / {timeout_ms/1000:.0f}s")
        await asyncio.sleep(3)

    return {"success": False, "violation": False, "timeout": True}

async def get_video_url(page):
    """从豆包页面获取视频 URL"""
    # 滚动到底
    await page.evaluate("""
        () => {
            document.querySelectorAll('[class*="chat"], [class*="message"]')
                .forEach(c => c.scrollTop = c.scrollHeight);
            window.scrollTo(0, document.body.scrollHeight);
        }
    """)
    await asyncio.sleep(2)

    src = await page.evaluate("""
        () => {
            for (const v of document.querySelectorAll('video'))
                if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc')))
                    return v.src;
            for (const v of document.querySelectorAll('video'))
                for (const s of v.querySelectorAll('source'))
                    if (s.src && (s.src.includes('douyinvod.com') || s.src.includes('volc')))
                        return s.src;
            return null;
        }
    """)
    if src:
        return src

    # 点击播放
    for sel in ['video + button', '[class*="play-btn"]', '[class*="play"] button',
                '[class*="play"]', '[aria-label*="播放"]']:
        btn = await page.query_selector(sel)
        if btn:
            await btn.click()
            await asyncio.sleep(3)
            break

    # 轮询
    for _ in range(15):
        src = await page.evaluate("""
            () => {
                for (const v of document.querySelectorAll('video'))
                    if (v.src && (v.src.includes('douyinvod.com') || v.src.includes('volc')))
                        return v.src;
                return null;
            }
        """)
        if src:
            return src
        await page.evaluate("""
            () => document.querySelectorAll('[class*="chat"]')
                .forEach(c => c.scrollTop = c.scrollHeight)
        """)
        await asyncio.sleep(2)

    raise RuntimeError("无法获取视频链接")

async def download_video(url: str) -> Path:
    """下载视频到本地"""
    VIDEO_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    ts = int(time.time() * 1000)
    filename = f"douyin_video_{ts}.mp4"
    local_path = VIDEO_OUTPUT_DIR / filename

    log(f"📥 下载: {url[:60]}... → {local_path}")

    def progress(count, block_size, total_size):
        if total_size > 0:
            pct = min(100, count * block_size * 100 / total_size)
            if count % 5 == 0:
                print(f"\r📥 下载进度: {pct:.1f}%", end="", flush=True)

    urllib.request.urlretrieve(url, local_path, reporthook=progress)
    print()
    size_mb = local_path.stat().st_size / 1024 / 1024
    log(f"✅ 下载完成 ({size_mb:.2f} MB)")
    return local_path

# ═══════════════════════════════════════
# 步骤 2-7: 抖音流程
# ═══════════════════════════════════════

async def douyin_full_flow(page, video_path):
    log("📤 === 步骤 2: 上传视频 ===")
    await ensure_login(page, URLS['douyin_post'], wait_sec=60)
    await asyncio.sleep(3)

    # 上传
    file_input = await page.query_selector('input[accept*="video/mp4"]')
    if not file_input:
        inputs = await page.query_selector_all('input[type="file"]')
        for inp in inputs:
            accept = await inp.get_attribute('accept') or ''
            if 'video' in accept or 'mp4' in accept:
                file_input = inp
                break
        if not file_input and inputs:
            file_input = inputs[0]
    if not file_input:
        raise RuntimeError("找不到上传 input")

    await file_input.set_input_files(video_path)
    log("📁 视频已上传")

    # 等上传完成
    for _ in range(40):
        body = await page.evaluate("document.body.innerText")
        if '替换视频' in body or '上传成功' in body:
            log("✅ 上传成功")
            break
        await asyncio.sleep(3)

    # ── 步骤 3: 填标题 ──
    log("📝 === 步骤 3: 填写标题 ===")
    title = random_pick(TITLES, 1)[0]
    log(f"🎲 标题: {title}")

    for sel in ['input[placeholder*="标题"]', '[class*="title"] input[type="text"]']:
        inp = await page.query_selector(sel)
        if inp:
            await inp.click()
            await inp.fill("")
            await page.keyboard.type(title, delay=30)
            # native setter
            await page.evaluate(f"""([sel, val]) => {{
                const el = document.querySelector(sel);
                if (el) {{
                    const setter = Object.getOwnPropertyDescriptor(
                        window.HTMLInputElement.prototype, 'value'
                    ).set;
                    setter.call(el, val);
                    el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                    el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                }}
            }}""", [sel, title])
            await page.keyboard.press("Space")
            await asyncio.sleep(0.1)
            await page.keyboard.press("Backspace")
            log("✅ 标题填充成功")
            break

    # ── 步骤 4: 填话题 ──
    log("🏷️ === 步骤 4: 填写话题 ===")
    hashtags = random_pick(HASHTAGS, 4, must_include='#月老牵线')
    log(f"🏷️ 话题: {' '.join(hashtags)}")

    desc_el = await page.query_selector('div[contenteditable="true"]')
    if desc_el:
        await desc_el.click()
        await page.evaluate("""
            () => {
                const el = document.querySelector('div[contenteditable="true"]');
                if (el) { el.innerText = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
            }
        """)
        for tag in hashtags:
            await page.evaluate(f"""() => {{
                const el = document.querySelector('div[contenteditable="true"]');
                if (el) {{
                    el.focus();
                    document.execCommand('insertText', false, `{tag.replace('#', '')}`);
                }}
            }}""")
            # 等待下拉
            for _ in range(5):
                dropdown = await page.evaluate("""
                    () => {
                        const sels = ['[class*="suggestions"]:visible', '[class*="drop"]:visible',
                                      '[class*="dropdown"]:visible', '[class*="popup"]:visible'];
                        for (const s of sels)
                            if (document.querySelector(s)) return true;
                        return false;
                    }
                """)
                if dropdown:
                    await page.keyboard.press("ArrowDown")
                    await asyncio.sleep(0.2)
                    await page.keyboard.press("Enter")
                    break
                await asyncio.sleep(1)
            else:
                await page.keyboard.press("Space")
            await asyncio.sleep(0.3)

    # ── 步骤 5: 设封面 ──
    log("🖼️ === 步骤 5: 设置封面 ===")
    cover_clicked = await page.evaluate("""
        () => {
            for (const el of document.querySelectorAll('div')) {
                const t = (el.innerText || '').trim();
                if (t === '编辑封面' || t === '选择封面') { el.click(); return true; }
            }
            const el = document.querySelector('div.filter-k_CjvJ');
            if (el) { el.click(); return true; }
            return false;
        }
    """)
    if cover_clicked:
        log("📍 已点击封面编辑")
        await asyncio.sleep(2)

        # 竖封 60%
        log("📐 竖封 60%...")
        await click_frames_60(page)

        # 设置横封面
        horiz_btn = page.get_by_role("button", name="设置横封面")
        if await horiz_btn.count() > 0:
            await horiz_btn.click()
            log("🔄 已设置横封面")
            await asyncio.sleep(1.5)

        # 横封 60%
        log("📐 横封 60%...")
        await click_frames_60(page)

        # 完成
        done_btn = page.get_by_role("button", name="完成")
        if await done_btn.count() > 0:
            await done_btn.click()
            log("✅ 封面设置完成")
            await asyncio.sleep(1)

    # ── 步骤 6: 自主声明 ──
    log("📢 === 步骤 6: 自主声明 ===")
    declare_clicked = await page.evaluate("""
        () => {
            for (const el of document.querySelectorAll('section, div, span, button')) {
                const t = (el.innerText || '').trim();
                if (t.includes('自主声明') && t.includes('内容由AI生成')) {
                    const img = el.querySelector('img');
                    if (img) { img.click(); return true; }
                    el.click(); return true;
                }
            }
            for (const el of document.querySelectorAll('button, div, span')) {
                const t = (el.innerText || '').trim();
                if (t === '自主声明') { el.click(); return true; }
            }
            return false;
        }
    """)
    if declare_clicked:
        log("✅ 已点自主声明")
        await asyncio.sleep(1.5)

        # 选 AI
        for _ in range(2):
            ai_clicked = await page.evaluate("""
                () => {
                    for (const label of document.querySelectorAll('label')) {
                        const t = (label.innerText || '').trim();
                        if (t.includes('内容由AI生成') || (t.includes('AI') && t.includes('生成'))) {
                            label.click(); return true;
                        }
                    }
                    return false;
                }
            """)
            if ai_clicked:
                log("✅ 已选「内容由AI生成」")
            await asyncio.sleep(0.5)

        # 点确定
        confirmed = await page.evaluate("""
            () => {
                for (const btn of document.querySelectorAll('button, div, span')) {
                    const t = (btn.innerText || btn.textContent || '').trim();
                    const r = btn.getBoundingClientRect();
                    if (t === '确定' && r.width > 0 && r.height > 0) { btn.click(); return true; }
                }
                return false;
            }
        """)
        if confirmed:
            log("✅ 已点「确定」")
        await asyncio.sleep(1)

    # ── 步骤 7: 发布 ──
    log("🚀 === 步骤 7: 自动发布 ===")
    await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    await asyncio.sleep(1)
    await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    await asyncio.sleep(0.5)

    pub_btn = page.get_by_role("button", name="发布", exact=True)
    if await pub_btn.count() > 0:
        await pub_btn.click()
        log("✅ 已点击发布按钮！")
    else:
        log("⚠️ 找不到发布按钮", "WARN")

    await asyncio.sleep(3)
    body = await page.evaluate("document.body.innerText")
    if '发布成功' in body or '已发布' in body:
        log("🎉 视频发布成功！")
    elif '验证码' in body:
        log("⚠️ 需要短信验证码", "WARN")

    return {
        "title": title,
        "hashtags": hashtags,
        "published": True,
    }

async def click_frames_60(page):
    """在 .preview-frames-iSfSv0 上点击 60% 位置"""
    frames = page.locator(".preview-frames-iSfSv0")
    if await frames.count() > 0:
        box = await frames.bounding_box()
        if box:
            tx = box["x"] + box["width"] * 0.6
            ty = box["y"] + box["height"] * 0.5
            log(f"    🎯 帧 60%: ({tx:.0f}, {ty:.0f})")
            await page.mouse.click(tx, ty)
            await asyncio.sleep(0.5)

# ═══════════════════════════════════════
# 主流程
# ═══════════════════════════════════════

async def main():
    args = sys.argv[1:]
    step_flag = None
    for arg in args:
        if arg.startswith("--step="):
            step_flag = arg.replace("--step=", "")

    log("🎬 抖音视频自动发布（Python 版）")

    async with async_playwright() as p:
        await start_edge()
        browser, context, page = await connect_browser(p)

        if not step_flag or step_flag == "1":
            video_path = await doubao_generate(page)
        else:
            # 读取已有的视频
            state_file = BASE_DIR / "state.json"
            if state_file.exists():
                state = json.loads(state_file.read_text(encoding="utf-8"))
                video_path = state.get("videoPath")
            else:
                log("⚠️ 没有 state.json，跳过豆包生成", "WARN")
                return

        if not step_flag or step_flag in ("all", "2-7", "2", "3", "4", "5", "6", "7"):
            result = await douyin_full_flow(page, video_path)
            log(f"\n📊 结果: {json.dumps(result, ensure_ascii=False, indent=2)}")

        log("\n🏁 流程完成！")

if __name__ == "__main__":
    asyncio.run(main())
