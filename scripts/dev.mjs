// 本地一键并发启动后端 API 与 Vite 前端开发服务器（若首次运行缺少模板会自动准备）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';

const templateFile = path.join(root, 'src', 'server', 'templates', 'worker-base.ts');
if (!fs.existsSync(templateFile)) {
  const prep = spawnSync(
    process.execPath,
    [path.join(root, 'scripts', 'prepare-template.mjs')],
    { cwd: root, stdio: 'inherit' }
  );
  if (prep.status !== 0) {
    process.exit(prep.status || 1);
  }
}

const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteCli = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

const server = spawn(process.execPath, [tsxCli, 'watch', 'src/server/dev.ts'], {
  cwd: root,
  stdio: 'inherit',
});

const client = spawn(process.execPath, [viteCli, '--host', '127.0.0.1'], {
  cwd: root,
  stdio: 'inherit',
});

function shutdown() {
  if (!server.killed) server.kill(isWin ? undefined : 'SIGTERM');
  if (!client.killed) client.kill(isWin ? undefined : 'SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
