# PaperForge

> 论文 → 可用产品 的自动化转化

PaperForge 是一个**论文产品化助手**。用户上传论文 PDF，系统通过多 agent 协作，生成可运行的 Next.js full-stack app，并在 Docker 沙箱中提供 live preview。

## 本地安装

PaperForge 当前面向个人自托管。工作台使用 Next.js，API 使用 FastAPI，SQLite 保存会话、任务和版本索引。生成应用的构建和预览使用 Docker。准备 Python 3.11+、Node.js 22.13+、npm 和支持 Linux 容器的 Docker Engine 或 Docker Desktop。

在仓库根目录执行以下命令。Windows PowerShell 可用 `Copy-Item .env.example .env` 创建配置，macOS 与 Linux 使用 `cp .env.example .env`。已有配置可以继续使用。

```bash
python -m venv .venv
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
# macOS / Linux
# source .venv/bin/activate
python -m pip install -e ".[dev]"
python -m playwright install chromium
npm --prefix web ci
docker pull node:22-alpine
```

示例配置使用 `LLM_PROVIDER=local_test`，可以离线验证上传、会话和工作区流程。生成真实产品时，在 `.env` 中设置 `LLM_PROVIDER`、`LLM_MODEL` 及供应商密钥。OpenAI 和兼容服务使用 `LLM_API_KEY`，兼容服务可指定 `LLM_BASE_URL`，Anthropic 使用 `ANTHROPIC_API_KEY`。切换配置后重启 API。

## 运行工作台

在仓库根目录打开两个终端，均激活虚拟环境。

```bash
# 终端一
python -m uvicorn api.main:app --host 127.0.0.1 --port 8000

# 终端二
npm --prefix web run build
npm --prefix web start
```

打开 [本地工作台](http://127.0.0.1:3000)。开发时前端可使用 `npm --prefix web run dev`。前端通过同源 `/api` 访问后端。如果调整 API 地址，在前端构建前配置 `NEXT_API_PROXY_TARGET`。更换浏览器访问地址时，在后端 `CORS_ORIGINS` 中登记对应来源。

## 部署与数据

- API 使用单进程运行，以保证工作区修改锁与会话事件按顺序生效。当前版本没有多用户认证。远程个人使用可通过 SSH 转发工作台端口，直连预览还需要转发对应的预览端口。
- 将 `DATA_DIR` 和 `DB_PATH` 指向持久化目录。备份时先停止服务，同时保存 SQLite 数据库、论文、生成工作区、报告及版本快照。恢复到原绝对路径，已有记录通过该路径定位文件。
- 生成应用的依赖安装需要联网。构建和验证在受资源限制的 Docker 容器中运行。Docker 不可用时，工作台会显示降级状态。工作区编辑与 ZIP 下载仍可使用。
- 从 Python wheel 安装时，API 和生成模板已随包提供。前端仍从对应版本的 `web/` 构建。将 `PAPERFORGE_WEB_DIR` 指向安装好 npm 依赖的前端目录，供保存后的 TypeScript 检查使用。

## 验证

```bash
python -m pytest -q
npm --prefix web run lint
npm --prefix web test
npm --prefix web run test:e2e:lifecycle
cd web
npx playwright install chromium
npm run test:e2e
```

浏览器测试会启动独立的生产构建、本地 API 和临时数据库。Docker 模板构建与预览可在镜像就绪后设置 `PAPERFORGE_TEST_DOCKER=1` 并运行 `python -m pytest tests/test_docker_template.py`。详细发现与复核记录见[发布审查](docs/reviews/2026-12/release-readiness.md)。

## Documentation

- `docs/00-overview.md` - Project overview
- `docs/01-project-structure.md` - Directory structure & design decisions
- `docs/02-orchestrator.md` - Orchestrator design (main loop, tools, SSE)
- `docs/03-sub-agents.md` - 5 sub-agents detailed design
- `docs/04-sandbox-preview.md` - Docker sandbox & live preview
- `docs/05-frontend-ui.md` - Next.js IDE-style UI
- `docs/06-backend-api.md` - FastAPI backend
- `docs/07-data-model.md` - SQLite schema & Storage class
- `docs/08-development.md` - Development conventions

## License

MIT
