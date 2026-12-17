# cf-dev-computer

基于 Cloudflare Containers（durable_object 调度）+ Durable Object 快照与自动休眠的远程开发机 MCP 服务，供 Gemini 用于 GitHub 提交/PR、Wrangler 部署与联调调试。

## 最小化验证与上线步骤

1. 配置 GitHub 仓库 Secrets / Variables（isuyee88/keitaro-benchmark-cf -> Settings -> Secrets and variables）：
   - CLOUDFLARE_API_TOKEN（Secret）：具备 Workers Scripts、Durable Objects 与 Containers 权限的 Cloudflare API Token
   - CLOUDFLARE_ACCOUNT_ID（Secret）：d1215a30b84b673ef0367010b0e78c10
   - MCP_AUTH_TOKEN（Secret，部署 Worker 时写入）：调用 /mcp 的 Bearer 密钥
   - GH_TOKEN（Secret，部署 Worker 时写入）：具备 repo（及修改 workflow 时的 workflow）权限的 GitHub Token
   - 可选联调 Secrets/Variables：CI_ORIGIN_ROUTER_URL、CI_ORIGIN_ROUTER_TOKEN、CF_DEV_COMPUTER_URL、CF_DEV_COMPUTER_TOKEN
2. 合并 PR 后自动触发 Deploy cf-dev-computer：构建 Node 22 + git + gh + wrangler 容器镜像并部署 Worker。
3. 接入 Cloudflare MCP Portal：将 https://<worker-url>/mcp 添加至 Portal 上游服务并携带 Bearer <MCP_AUTH_TOKEN>。
