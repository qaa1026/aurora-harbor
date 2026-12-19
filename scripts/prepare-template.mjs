/**
 * 上游模板本地缓存脚本（可选）
 * 将 cmliu/edgetunnel 官方仓库原版 _worker.js 提前缓存在 upstream/_worker.js，
 * 供本地 Node.js 离线开发快速读取（云端运行无需此文件，会在部署时按需实时拉取）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const LOCAL_UPSTREAM_FILE = path.join(projectRoot, 'upstream', '_worker.js');
const UPSTREAM_RAW_URL =
  'https://raw.githubusercontent.com/cmliu/edgetunnel/main/_worker.js';

async function main() {
  const forceRefresh = process.argv.includes('--refresh');

  if (!forceRefresh && fs.existsSync(LOCAL_UPSTREAM_FILE)) {
    const stat = fs.statSync(LOCAL_UPSTREAM_FILE);
    if (stat.size > 100 * 1024) {
      const mbSize = (stat.size / 1024 / 1024).toFixed(2);
      console.log(
        `[模板准备] 已存在本地缓存 ${LOCAL_UPSTREAM_FILE} (${mbSize} MB)，如需更新请运行 npm run prepare:template:refresh`
      );
      return;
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
    const raw = await resp.text();
    fs.mkdirSync(path.dirname(LOCAL_UPSTREAM_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_UPSTREAM_FILE, raw, 'utf8');
    const mbSize = (Buffer.byteLength(raw, 'utf8') / 1024 / 1024).toFixed(2);
    console.log(`[模板准备] 已缓存至 ${LOCAL_UPSTREAM_FILE}（体积: ${mbSize} MB）`);
  } finally {
    clearTimeout(timer);
  }
}

main().catch((err) => {
  const reason = err instanceof Error ? err.message : String(err);
  console.error(
    `[模板准备] 执行失败（${reason}）。你仍可正常启动服务，部署时会自动拉取，或手动下载 _worker.js 放到 upstream/_worker.js。`
  );
  process.exit(1);
});
