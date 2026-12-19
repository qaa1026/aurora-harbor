// 本地一键并发启动后端 API 与 Vite 前端开发服务器
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';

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
