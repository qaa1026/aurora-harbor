/**
 * 本地 Node.js 与传统服务器启动入口
 * 开发期仅提供 API 服务（由 Vite 代理），生产期同时托管 dist/client 静态前端资源
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { apiApp } from './app.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 同时兼容 dist/server.mjs（位于 dist/client 同级）与 src/server/dev.ts（位于 ../../dist/client）
const candidateClientDirs = [
  path.resolve(__dirname, 'client'),
  path.resolve(__dirname, '..', 'dist', 'client'),
  path.resolve(__dirname, '..', '..', 'dist', 'client'),
  path.resolve(process.cwd(), 'dist', 'client'),
];
const resolvedClientDir = candidateClientDirs.find((dir) =>
  fs.existsSync(path.join(dir, 'index.html'))
) || null;

const app = new Hono();
app.route('/', apiApp);

if (resolvedClientDir) {
  app.use(
    '/*',
    serveStatic({
      root: path.relative(process.cwd(), resolvedClientDir) || '.',
    })
  );
  app.get('*', (c) => {
    const indexHtml = path.join(resolvedClientDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      return c.html(fs.readFileSync(indexHtml, 'utf8'));
    }
    return c.text('Not Found', 404);
  });
}

const port = Number(process.env.PORT || 8787);
const hostname = process.env.HOST?.trim() || undefined;
const displayHost = hostname || '127.0.0.1';
console.log(`[CF Edge Wizard] 服务已启动: http://${displayHost}:${port}`);

serve({
  fetch: app.fetch,
  port,
  ...(hostname ? { hostname } : {}),
});
