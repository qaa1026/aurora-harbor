# cf-pages-wizard — Cloudflare Pages 节点一键可视化部署助手

面向新手用户的**无状态、免注册、全自动** Cloudflare Pages 节点搭建工具。用户只需通过预填权限链接生成临时 Cloudflare API Token，即可在三步可视化界面中自动完成基于原版 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel) 的 Pages 节点部署、KV 创建绑定、可选域名托管与 CNAME 配置、ECH 默认开启，以及开箱即用的 16 条优选节点测速与多客户端订阅输出。

## 核心特性

1. **原版 `edgetunnel` + Pages Direct Upload，一字节不改**
   - 直接拉取并保留官方 `cmliu/edgetunnel` 原版 `_worker.js`，通过 Cloudflare Pages Direct Upload API（含 `@noble/hashes` BLAKE3 资产哈希校验）上传部署，原生支持 `/admin` 管理面板、优选订阅及内置路由。
2. **用完即弃，零服务端存储**
   - 无数据库、无账号系统，API Token 仅在单次请求内存中流转，绝不落盘；部署结果（不含 Token）缓存在用户浏览器 `localStorage` 方便刷新查看。
3. **三步极简新手向导**
   - **第 1 步（获取授权码）**：内置 Cloudflare 官方 `permissionGroupKeys` 预填链接，自动勾选 `Pages / KV / Zone / DNS` 权限；同时提供「已有节点免 Token 快速恢复订阅」入口。
   - **第 2 步（一键部署）**：自动创建/复用 KV 命名空间并写入 `ADMIN`、`UUID`、`KEY` 等变量；若填写了自有域名，部署后会自动停留在当前页等待新域名 SSL 证书签发激活后再进入扫码页。
   - **第 3 步（扫码使用）**：直接提供 `Clash` / `Shadowrocket` / `v2rayNG` 一键导入、手机二维码、通用订阅与 16 条优选节点列表。
4. **全自动域名与 ECH 同步**
   - 支持 `.ccwu.cc`、`.cc.cd`、`.us.kg`、`.dpdns.org`、`.de5.net` 等常见免费二级域名自动拼接 `node.` 子域，自动创建 Zone 并引导改 NS，或自动添加/更新 CNAME。
   - 部署或绑定新域名时自动同步更新 KV `config.json` 中的 `HOST` / `HOSTS`，并默认开启及保存 **ECH（Encrypted Client Hello）**（`https://dns.alidns.com/dns-query` + `cloudflare-ech.com`）。
5. **智能域名诊断与分批测速**
   - 自动检测新域名 SSL 证书签发状态及当前网络是否拦截明文 SNI；
   - 网页内一键测速采用分批并发（并发数 4）并排除冷启动握手耗时，直接计测真实代理往返 RTT；当检测到目标域名后缀被明文 SNI 阻断时，自动切换探测 ECH 外层通道可用延迟。

## 快速开始

> 运行环境要求：**Node.js >= 20**（推荐 Node.js 22+）

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/GaryHuaHua/cf-pages-wizard.git
cd cf-pages-wizard
npm install

# 2. 一键启动前后端开发服务（若首次运行缺少上游模板，会自动拉取 cmliu/edgetunnel/_worker.js）
npm run dev
```

启动后访问前端开发地址：`http://127.0.0.1:5173`（后端 API 运行在 `http://127.0.0.1:8787`）。

### 网络无法直连 GitHub 时的模板准备

默认情况下 `npm run prepare:template`（`npm run dev` 或 `npm run build` 会自动触发）会从官方 GitHub 拉取 `_worker.js` 并缓存到 `src/server/templates/worker-base.ts`。如果网络无法直连 GitHub，可以手动下载官方 [`_worker.js`](https://raw.githubusercontent.com/cmliu/edgetunnel/main/_worker.js) 放到以下任意位置后再运行：

- 项目根目录下的 `upstream/_worker.js`
- 或通过环境变量指定路径：`UPSTREAM_WORKER_PATH=/path/to/_worker.js npm run prepare:template`

如需强制拉取最新上游源码，运行：

```bash
npm run prepare:template:refresh
```

## 生产构建与部署

### 方式一：Node.js / VPS / 容器运行（推荐，完整支持网页内节点测速）

```bash
npm run build
npm start
```

支持通过环境变量自定义监听地址与端口：

```bash
PORT=8787 HOST=0.0.0.0 npm start
```

### 方式二：连接 GitHub 直接部署到 Cloudflare Pages

在 Cloudflare Pages 控制台关联本仓库，构建设置按如下填写：

- **框架预设**：`无`
- **构建命令**：`npm run build:pages`
- **构建输出目录**：`dist/client`

### 方式三：部署到 Cloudflare Workers (Static Assets)

```bash
npm run build
npx wrangler deploy
```

> 说明：项目已配置 [wrangler.jsonc](wrangler.jsonc)（启用 `nodejs_compat`）与 [src/server/worker.ts](src/server/worker.ts)。部署到 Cloudflare Pages / Workers 时，一键部署、绑域、KV 同步 ECH 与订阅生成全部正常运行；仅网页内原始 TCP/TLS 测速在边缘沙盒环境下会降级提示由客户端直接测速（Node.js / VPS 部署模式支持完整网页内测速）。

## 项目结构

```text
├── scripts/
│   ├── dev.mjs                 # 开发期并发启动前后端与自动模板检查
│   └── prepare-template.mjs    # 拉取并封装原版 cmliu/edgetunnel/_worker.js
├── src/
│   ├── client/                 # React 19 + Tailwind CSS v4 前端向导
│   │   ├── components/         # 三步交互组件与离线二维码弹窗
│   │   └── lib/api.ts          # 前端 API 与预填授权 URL 构造
│   └── server/                 # Hono 全栈后端
│       ├── app.ts              # 无状态 REST API 路由
│       ├── cloudflare.ts       # Pages Direct Upload / KV / Zone / DNS 编排
│       ├── subscription.ts     # 节点解析、16 条兜底 IP 与多客户端订阅生成
│       ├── tester.ts           # VLESS + WS (+ TLS) / ECH 分批并发测速器
│       ├── security.ts         # SSRF 防护、DNS 校验与基础限流模块
│       ├── dev.ts              # Node.js 启动与静态资源托管入口
│       └── worker.ts           # Cloudflare Workers 部署入口
├── LICENSE
├── package.json
├── vite.config.ts
└── wrangler.jsonc
```

## 安全机制与免责声明

- **无状态与权限最小化**：本工具仅作为 Cloudflare 官方 API 的可视化自动化客户端辅助脚本使用，节点完全部署在用户自己的 Cloudflare 账号下；服务端不持久化任何 API Token，完成部署和域名绑定后用户可在 Cloudflare 后台随时删除临时 Token。
- **公网部署防护**：后端已内置公网 IP/端口白名单与 DNS Rebinding 拦截（防止 SSRF 内网探测）、接口速率限制以及默认同源 CORS 收敛（如需为指定独立前端域名开启跨域，可配置环境变量 `ALLOWED_ORIGINS=https://example.com`）。
- **开源协议**：本项目基于 [MIT License](LICENSE) 开源；底层节点脚本原样拉取自上游开源项目 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel)。
