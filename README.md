# Aurora Harbor（极光港湾）

一个简洁、**无状态、免登录**的 Cloudflare Pages 边缘应用可视化部署工作台。只需通过官方预填权限链接生成临时 API Token，即可通过三步可视化向导自动完成上游边缘应用（[cmliu/edgetunnel](https://github.com/cmliu/edgetunnel) 原版入口）的 Pages Direct Upload 部署、KV 存储绑定、自定义域名与 DNS 解析配置、默认开启 ECH 以及连通性诊断。

## 核心特性

1. **轻量架构，按需加载**
   - 控制台本身不内嵌上游大型脚本（构建产物 `_worker.js` 仅约 76 KB），在发起部署时按需从本地缓存或上游仓库拉取原版代码并通过 Cloudflare Pages Direct Upload API 上传。
2. **用完即弃，零服务端存储**
   - 无数据库、无账号系统，API Token 仅在单次请求内存中流转；部署结果（不含 Token）保存在浏览器本地 `localStorage`。
3. **三步极简可视化向导**
   - **第 1 步（获取授权码）**：内置 Cloudflare 官方 `permissionGroupKeys` 预填链接，自动勾选 `Pages / KV / Zone / DNS` 权限；支持「已有部署免授权恢复配置」。
   - **第 2 步（一键部署）**：自动创建/复用 KV 命名空间并注入环境变量；填写自有域名后，会自动等待新域名 SSL 证书签发激活再跳转下一步。
   - **第 3 步（配置与导入）**：提供桌面/移动端配置链接与二维码导出、实时状态诊断与网络连通性检测。
4. **全自动域名与 ECH 同步**
   - 自动匹配或新建 Cloudflare Zone、更新 CNAME 解析，兼容常见免费二级域名自动拼接 `node.` 子域；
   - 部署或绑定新域名后自动同步更新 KV `config.json` 中的 `HOST` / `HOSTS` 与默认 ECH 参数。

## 快速开始

> 运行环境要求：**Node.js >= 20**（推荐 Node.js 22+）

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/GaryHuaHua/aurora-harbor.git
cd aurora-harbor
npm install

# 2. 一键启动前后端开发服务
npm run dev
```

启动后访问前端开发地址：`http://127.0.0.1:5173`（后端 API 运行在 `http://127.0.0.1:8787`）。

### 网络无法直连 GitHub 时的离线缓存

构建产物本身**不内嵌**上游源码文件，部署实例时按需加载。Cloudflare 云端运行时会自动实时拉取；如果本地 Node.js 运行且无法直连 GitHub，可提前运行 `npm run prepare:template` 将官方 [`_worker.js`](https://raw.githubusercontent.com/cmliu/edgetunnel/main/_worker.js) 缓存到本地：

- 默认缓存路径：`upstream/_worker.js`
- 或通过环境变量指定路径：`UPSTREAM_WORKER_PATH=/path/to/_worker.js`

如需强制更新本地缓存，运行：

```bash
npm run prepare:template:refresh
```

## 生产构建与部署

### 方式一：Node.js / VPS / 容器运行（推荐，完整支持服务端连通性测速）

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

#### 可选：开启社交帖子引导门口（默认关闭）

如需在网站入口增加「关注 + 输入原帖链接」引导门槛，可在 Cloudflare Pages 的 **环境变量（生产环境）** 中按需配置（修改后重新构建生效；未配置时默认直接进入主界面）：

- `VITE_GATE_HANDLE`：作者 X 用户名（例如 `your_handle`）
- `VITE_GATE_POST_ID`：允许通过的帖子数字 ID，多个用英文逗号分隔（可选；留空则校验任意属于该作者的 `/status/ID` 帖子链接）

### 方式三：部署到 Cloudflare Workers (Static Assets)

```bash
npm run build
npx wrangler deploy
```

> 说明：项目已配置 [wrangler.jsonc](wrangler.jsonc) 与 [src/server/worker.ts](src/server/worker.ts)。在 Cloudflare Pages / Workers 边缘环境下运行本项目时，部署、绑域、KV 同步及配置导出均可正常使用；服务端原始 TCP/TLS 连通性测速仅在 Node.js / VPS 模式下可用。

## 项目结构

```text
├── scripts/
│   ├── dev.mjs                 # 开发期并发启动前后端
│   └── prepare-template.mjs    # 本地可选拉取并缓存上游 _worker.js
├── src/
│   ├── client/                 # React 19 + Tailwind CSS v4 前端向导
│   │   ├── components/         # 三步交互组件与离线二维码弹窗
│   │   └── lib/api.ts          # 前端 API 与预填授权 URL 构造
│   └── server/                 # Hono 全栈后端
│       ├── app.ts              # 无状态 REST API 路由
│       ├── cloudflare.ts       # Pages Direct Upload / KV / Zone / DNS 编排
│       ├── subscription.ts     # 端点列表与多格式配置生成
│       ├── tester.ts           # 分批并发连通性探测
│       ├── security.ts         # SSRF 防护、DNS 校验与基础限流模块
│       ├── dev.ts              # Node.js 启动与静态资源托管入口
│       └── worker.ts           # Cloudflare Workers / Pages 边缘入口
├── LICENSE
├── package.json
├── vite.config.ts
└── wrangler.jsonc
```

## 安全机制与免责声明

- **无状态与权限最小化**：本工具仅作为 Cloudflare 官方 API 的可视化自动化客户端，所有资源均部署在用户自己的 Cloudflare 账号下；服务端不持久化任何 API Token，操作完成后可在 Cloudflare 后台随时删除临时 Token。
- **公网部署防护**：后端内置公网 IP/端口白名单与 DNS Rebinding 拦截（防 SSRF）、接口速率限制以及默认同源 CORS 收敛（如需为指定独立前端域名开启跨域，可配置环境变量 `ALLOWED_ORIGINS=https://example.com`）。
- **开源协议**：本项目基于 [MIT License](LICENSE) 开源；兼容加载上游开源项目 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel)。
