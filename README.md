# 预决算报告智能生成系统

本项目从部门或单位的 Excel 导出表生成报告。版本合并与部署相互独立：代码入库不执行生产数据库迁移，也不会自动为账号开通权限。

## 操作与边界

- **预算**：选择年度和编制口径，导入九表工作簿，检查自动取数和来源，补齐原因、缺失金额及说明，保存校验。处理阻断项后提交、预览、确认，下载 PDF 和 Excel。当前已核实的公开版式为普陀区 2024–2026 年度；缺乏对应版式时不能强制公开导出。
- **决算**：服务端默认关闭。完成独立授权并设置 `FINAL_ENABLED=true` 后重启服务，由工作台进入“决算填报”。原件缺少年度或单位依据时必须核实，不能凭文件名推定。补录、复核、预览并确认后下载 PDF；详见[决算填报说明](FINAL_WORKFLOW.md)。
- 这两条流程均不生成 Word，不负责向网站发布或向外部检查系统送检。试验补录、测试水印文件不能发布。

## 环境与本地测试

使用 Node.js 22（建议最新补丁）、PostgreSQL 16、LibreOffice 和中文字体。先在隔离环境建立空库，按 `.env.example` 配置 `DATABASE_URL` 与随机强密钥 `JWT_SECRET`，不要提交凭据。已有数据库先备份，核对迁移记录和顺序，不要在空库之外盲目回滚或补插较早的迁移。

```bash
npm ci
npm run db:status
npm run db:migrate
npm run dev
```

另开一个终端运行 `npm run ui:dev`（默认前端 5173、后端 3000）。使用已授权的测试账号登录。PDF 转换默认查找 `soffice`，也可使用 `SOFFICE_PATH` 指向可执行文件。合并不等于已启动这些服务。

## 回归验证

**仅可在专用空测试库运行**：设置 `TEST_DATABASE_URL` 指向与业务库不同、名称以 `_test` 结尾的临时数据库。测试会重建其 public schema。

```bash
npm run ui:build
node_modules/.bin/playwright install chromium --only-shell
NODE_OPTIONS=--experimental-vm-modules npm test -- --ci --testTimeout=45000
```

向 main 提交 PR 时由只读 CI 编译前端，并在临时 PostgreSQL 上迁移和运行测试。截图只检查前端渲染，不等于实际报告版式验收。CI 不上传报告，不读取客户工作簿、佐证或生产连接。真实材料回放仅限本地隔离环境：

- 决算回归：配套设置 `FINAL_SAMPLE_DIR`、`FINAL_EVIDENCE_PATH` 和 `FINAL_EXPECTATIONS_PATH`。独立验收清单包含 `fixtures`（按单位、同部门上年与当年、本级的顺序列出 SHA-256、口径、年份、单位、收支和叶节点数），以及 `headquarters`、`previousFen`、`current`、`exactFen` 的原表断言。缺少私有材料时仅跳过这些原件用例，不凭空生成预期值。
- 预算离线回放：`BUDGET_EXPECTATIONS_PATH` 指向另存的私有清单。用 `departments` 指定目录前缀与部门的对应，`cases` 按文件 SHA-256 记录预期错误或差额（`error`、`gapYuan`），`previewSources` 指定预览样本的哈希前缀。样本和私有清单必须放在仓库之外。

### 黄金样回归

```bash
npm run golden:update
npm run golden:check
```

黄金样输出目录：`artifacts/golden/`。

解析相关测试：

```bash
npm run test:parser
npm run test:parser:full
```

前端截图 E2E：

```bash
npm run test:e2e
```

## API 概览

- `GET /api/health`：公开健康检查
- `POST /api/auth/login`：登录（返回 JWT）
- `GET /api/auth/me`：需要登录
- `GET /api/admin/_demo/departments`：需 `admin`/`maintainer`
- `GET /api/admin/_demo/units`：需 `admin`/`maintainer`
- `GET /api/admin/departments?year=`：管理端部门树与聚合统计
- `GET /api/admin/units?department_id=&q=&filter=&page=&pageSize=&year=`：管理端单位列表
- `GET /api/admin/units/:unitId?year=`：管理端单位详情
- `GET /api/admin/units/:unitId/badges?year=`：管理端单位徽标聚合
- `POST /api/drafts/:id/generate`：生成报告版本（Fatal 禁止生成）
- `GET /api/report_versions/:id/download/pdf`：下载 PDF
- `GET /api/report_versions/:id/download/excel`：下载 Excel
- `GET /api/final/status`：返回决算开关状态；`GET /api/final/health` 启用时返回 200，未启用返回 501。

## 年度决算填报（独立候选，尚未上线）

- 服务端默认关闭。完成迁移、权限和 PDF 渲染环境检查后，在隔离环境显式设置 `FINAL_ENABLED=true` 并重启，可从工作台「决算填报」进入 `/final`。业务接口在 `/api/final` 下，使用独立决算表，不切换预算流程。
- 适用于已支持的普陀区年度决算完整 Excel 导出格式；已演练的原件为 2023、2024 年部门汇总，2023 年单位和 2022 年本级。不能据此认定其他年度、地区或表样均可直接使用。原表自动取数 → 补缺项与原因 → 保存核对 → 预览 PDF → 确认后下载；不含网站发布、送检。
- 客户须为可创建决算的填报员。单位沿用明确分配的单位范围；部门汇总必须由管理员在决算页另行授予，预算授权不能代替。本级作为单位处理，不等同于部门汇总。
- 年度、金额单位不明时先存待核草稿。服务器可通过 `FINAL_EVIDENCE_PATH` 读取管理员核实的同期佐证清单，根据原件 SHA-256、主体和多项金额交叉核对；文件名、用户输入或勾选不能作为佐证。测试补录不是真实披露内容，样稿禁止发布。
- 迁移、受信清单格式、操作步骤与隔离演练见 [决算填报说明](FINAL_WORKFLOW.md)。

## 管理端 UI（PR-05）

- `/admin`：管理端部门树 + 单位列表 + 详情三栏布局
- `/demo/ui`：工作台演示页（客户输入界面）

开发模式启动 UI：

```bash
npm run ui:dev
```

生成管理端截图：

```bash
npm run ui:screenshot
```

## Dashboard / 驾驶舱

- 新增页面路由：`/dashboard`、`/dashboard/department/:departmentId`、`/dashboard/unit/:unitId`
- 首页与详情接口默认走服务层短时缓存，缓存时长通过 `DASHBOARD_CACHE_TTL_MS` 控制
- 趋势接口对显式年份区间做窗口限制，默认最大 `10` 年，可通过 `DASHBOARD_MAX_TREND_WINDOW_YEARS` 调整
- 数据层新增 `db/migrations/021_add_dashboard_performance_indexes.js`，为驾驶舱聚合视图补充组合索引
- 当前实现保留 `dashboard_*` 普通视图，保证数据入库后可立即读取；若后续数据量继续增长，可优先将 `dashboard_budget_summary_v`、`dashboard_subject_breakdown_v` 演进为物化视图，并在归档提交后与夜间批任务中执行刷新

## 错误处理约定

所有错误返回 JSON：

```json
{
  "code": "ERROR_CODE",
  "message": "Human readable message"
}
```

- 未登录：`401 UNAUTHORIZED`
- 权限不足：`403 FORBIDDEN`
- 参数错误：`400 VALIDATION_ERROR`

## 安全与查询约束

- 所有 SQL 通过参数化执行。
- 排序字段通过服务端白名单映射（见 `src/repositories/orgRepository.js`）。
- 禁止动态拼接表名/字段名/where 片段。
