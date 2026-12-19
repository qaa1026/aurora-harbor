/**
 * 上游模板收集脚本（原汁原味保留，不做任何修改）
 * 从本地指定文件或 cmliu/edgetunnel 官方 GitHub 仓库拉取原版 _worker.js，
 * 一字节不改地封装为供 Cloudflare Pages Direct Upload 使用的字符串模块。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const LOCAL_PROJECT_UPSTREAM = path.join(projectRoot, 'upstream', '_worker.js');
const UPSTREAM_RAW_URL =
  'https://raw.githubusercontent.com/cmliu/edgetunnel/main/_worker.js';
const OUTPUT_FILE = path.join(projectRoot, 'src', 'server', 'templates', 'worker-base.ts');

/**
 * 加载原版 _worker.js 源码文本
 */
async function loadUpstreamSource() {
  const customPath = process.env.UPSTREAM_WORKER_PATH?.trim();
  const candidatePaths = [customPath, LOCAL_PROJECT_UPSTREAM].filter(Boolean);

  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      console.log(`[模板准备] 使用本地原版 edgetunnel 源码: ${p}`);
      return fs.readFileSync(p, 'utf8');
    }
  }

  console.log(`[模板准备] 正在从 GitHub 拉取原版 _worker.js: ${UPSTREAM_RAW_URL}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const resp = await fetch(UPSTREAM_RAW_URL, { signal: controller.signal });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `拉取上游源码失败（${reason}）。如网络无法直连 GitHub，可手动下载 _worker.js 放到 upstream/_worker.js 或设置环境变量 UPSTREAM_WORKER_PATH 后重试。`
    );
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const forceRefresh = process.argv.includes('--refresh');

  // 非强制刷新且未指定本地自定义源文件时，若已存在有效生成文件则直接复用，提升构建速度
  if (
    !forceRefresh &&
    !process.env.UPSTREAM_WORKER_PATH &&
    !fs.existsSync(LOCAL_PROJECT_UPSTREAM) &&
    fs.existsSync(OUTPUT_FILE)
  ) {
    const stat = fs.statSync(OUTPUT_FILE);
    if (stat.size > 100 * 1024) {
      const mbSize = (stat.size / 1024 / 1024).toFixed(2);
      console.log(
        `[模板准备] 检测到已生成的模板文件 (${mbSize} MB)，跳过重复拉取（如需更新请运行 npm run prepare:template:refresh）`
      );
      return;
    }
  }

  const raw = await loadUpstreamSource();
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });

  const tsModuleContent = `// 此文件由 scripts/prepare-template.mjs 自动生成，原样保留 cmliu/edgetunnel 官方 _worker.js\nexport const EDGETUNNEL_RAW_WORKER_JS: string = ${JSON.stringify(raw)};\n`;
  fs.writeFileSync(OUTPUT_FILE, tsModuleContent, 'utf8');

  const mbSize = (Buffer.byteLength(raw, 'utf8') / 1024 / 1024).toFixed(2);
  console.log(`[模板准备] 已生成原版模板 ${OUTPUT_FILE}（原始体积: ${mbSize} MB，Pages 上限 25 MB）`);
}

main().catch((err) => {
  console.error('[模板准备] 执行失败:', err);
  process.exit(1);
});
