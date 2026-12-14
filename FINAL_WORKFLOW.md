# 决算填报（独立功能开关）

1. 先在隔离环境合并决算导入、决算 PDF 和工作流三部分，按顺序运行迁移（030 为独立表）。已应用 030 的库不得再补插低序号迁移。升级前备份；有草稿或授权时禁止直接降级。
2. 设置服务端 `FINAL_ENABLED=true` 后重新启动，导航“决算填报”或 `/final`。未开启时不显示入口，原预算路径不切换。需能启动 LibreOffice、使用中文字体，且 `pdf-parse` 有对应平台依赖。原始 Excel、补录与已确认 PDF 在同一 PostgreSQL 库的专表保存，按敏感档案限制 DB/备份权限并预留容量。
3. 管理员、维护员可为获准主体填报。普通用户须是可创建决算的填报员；单位沿用已分配的单位，部门汇总另须管理员通过“部门决算授权”显式授权现有绑定部门。只授权汇总不增加单位权限，不使用预算授权。本级必须选择独立的本级单位。草稿与成品仅本人在仍授权时可操作或下载。角色重配、部门变更、取消决算权限后需重新核实授权。
4. 原件缺年度或金额单位时仅存待核草稿。由管理员在服务端配置绝对路径 `FINAL_EVIDENCE_PATH` 指向受信只读 JSON 清单，不允许客户提交或控制此路径。清单为原件 SHA-256 到证据数组的映射，每份仅一条独立、经核验的同期证据：`{source: "佐证标题及页码", sha256: "佐证文件64位小写哈希", year: 年度, unitName: "完整名称", scope: "unit、headquarters 或 department 之一", fields: {income: "万元两位小数", expense: "…", generalExpense: "…"}}`。至少三个不同正金额，原件反推倍率须唯一。不可复制示例或凭文件名确认。核实后重新打开原件；错误数据须更正后重传。
5. 保存补录后重新核对，空白不等于 0。预览时生成 PDF 并逐页复验，草稿预览不能确认；核实完整预览后，确认时冻结同一份 PDF。历史版本不因新补录改变。此功能不负责网站发布、送检或预算导入。

## 复验
- 隔离库运行 `node_modules/.bin/jest --runInBand --runTestsByPath tests/final.test.js tests/finalWorkflow.test.js tests/budgetWorkflow.test.js`：每套会重置测试 schema，只允许专用临时数据库。
- 四份原件浏览器演练：先迁移空白测试库并 `VITE_API_BASE_URL=/ npm run ui:build`。删除本进程的 DATABASE_URL 和 APP_DATABASE_URL，指定 `NODE_ENV=test`、`TEST_DATABASE_URL`（回环地址，库名以 _test 结束）、`FINAL_ENABLED=true`、`ISOLATED_FINAL_SMOKE=yes`、`X_FINAL_DIR`、`FINAL_EVIDENCE_PATH`、`CHROME_PATH`、可选 `FINAL_TEST_OUTPUT`（隔离绝对目录）和已验证的渲染环境，再运行 `node tests/finalWorkflow.smoke.js`。仅测试脚本使用模拟补录，生成测试水印，不代表客户补录已核实。
