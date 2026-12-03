# mimotion-mjs

基于 **Cloudflare Workers Free + D1** 的纯 JavaScript（ES Modules）定时步数同步项目，零第三方运行时依赖，无需服务器、无需域名、无需绑卡、不依赖 GitHub Actions。

> 本项目基于上游项目 [TonyJiangWJ/mimotion](https://github.com/TonyJiangWJ/mimotion) 移植为纯 JavaScript（ES Modules）并适配 Cloudflare Workers Free + D1 运行环境，不包含原 Python 代码与 GitHub Actions 工作流。

## 特性与设计

- **纯免费运行**：仅使用 Cloudflare Workers Free（1 个 Worker、1 个 Cron Trigger、1 个 D1 数据库、Worker Secrets），无需升级付费计划。
- **自定义时间与随机分钟（对齐上游）**：
  - Cloudflare Cron 每分钟唤醒一次（`* * * * *`，每天 1,440 次，占免费额度 1.44%），用于按自定义小时与随机分钟精确触发。
  - **自定义小时 `CRON_HOURS`**：与上游规则一致，填写逗号分隔的 **UTC 小时**（北京时间减 8），例如 `0,2,4,6,8,14` 对应北京时间 `8,10,12,14,16,22` 点。
  - **随机分钟**：与上游 `cron_convert.sh`（`RANDOM % 59`）一致，在 D1 `cron_state` 表维护当前触发分钟（`0`–`58`）；首次运行时随机初始化，此后每次所有账号执行成功都会自动重新随机下一轮的分钟数，避免固定时间点规律请求。
  - **抗延迟与防重**：以 UTC 日期 + 小时（`slot_hour_ms`）作为 D1 主键原子去重，即使下一轮随机分钟大于本轮也不会在同一小时内重复提交；过点 3 小时内仍可补执行；历史记录保留 30 天自动清理。
  - 步数按当前北京时间占全天（截至 22:00）的比例在 `MIN_STEP` ~ `MAX_STEP` 间随机递增。
- **默认无公网入口**：
  - 代码仅导出 `scheduled` 处理器，不暴露 HTTP `fetch` 接口。
  - `wrangler.jsonc` 默认关闭 `workers_dev` 与 `preview_urls`，外部网络无法直接访问或触发。
- **密钥隔离**：账号密码仅保存在 Cloudflare Worker Secrets（`CONFIG`），登录令牌经 `AES_KEY`（AES-128-CBC + 随机 IV）加密后缓存在 D1，日志与 `runs` 表仅保留脱敏用户名。

## 目录结构

```text
mimotion-mjs/
├── src/
│   ├── entry.mjs           # Worker 入口
│   ├── worker.mjs          # 定时调度、自定义小时/随机分钟、D1 去重与主流程
│   ├── zepp.mjs            # 登录鉴权、绑定设备查询、北京时间与模板替换
│   ├── crypto.mjs          # Web Crypto AES-CBC 加解密与表单编码
│   └── band-template.mjs   # 步数上报模板常量
├── test/
│   └── worker.test.mjs     # 本地单元测试（纯 Node.js，无需安装依赖）
├── probe/                  # （可选）纯计时探针，用于单独观察 CF Cron 稳定性
├── schema.sql              # D1 建表语句（runs、cron_state、token_store）
├── wrangler.jsonc          # Wrangler 部署配置模板（含 CRON_HOURS）
└── package.json
```

## 前置准备

1. 一个 **Cloudflare 免费账号**（注册后在控制台选择 **Workers Free** 计划即可，不需要绑定信用卡）。
2. 本地已安装 **Node.js 22.5+**（内置 `node:test`、`node:sqlite` 与 `npx`）。
3. **首次使用请先测试账号**：新注册或首次使用 Zepp Life（原小米运动）账号前，建议先按上游 README 的说明使用测试网站验证账号及虚拟设备绑定是否正常，确认能正常同步步数后再继续部署，详见上游文档：[小米运动自动刷步数（支持邮箱登录）](https://github.com/TonyJiangWJ/mimotion#小米运动自动刷步数支持邮箱登录) 与 [新注册账号使用方法](https://github.com/TonyJiangWJ/mimotion#新注册账号使用方法)。

可先在本地运行单元测试验证代码环境：

```bash
npm test
```

## Cloudflare 部署教程（推荐：Wrangler CLI）

以下命令均在项目根目录 `mimotion-mjs/` 下执行。

### 1. 登录 Cloudflare

```bash
npx wrangler login
```

浏览器会打开授权页面，确认授权即可。

### 2. 创建 D1 数据库并填写 `database_id`

```bash
npx wrangler d1 create mimotion-run
```

命令会输出类似下面的配置片段：

```json
{
  "binding": "DB",
  "database_name": "mimotion-run",
  "database_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
}
```

打开 [wrangler.jsonc](./wrangler.jsonc)：
- 将 `REPLACE_WITH_YOUR_D1_DATABASE_ID` 替换成上一步生成的真实 `database_id`。
- 按需修改 `vars.CRON_HOURS` 自定义每日执行小时（逗号分隔的 **UTC 小时**，即北京时间减 8）：
  - 默认 `"0,2,4,6,8,14"` → 北京时间 `8, 10, 12, 14, 16, 22` 点
  - 例如 `"1,3,5,6,8,14"` → 北京时间 `9, 11, 13, 14, 16, 22` 点
  - 每次执行的具体分钟数（`0`–`58`）由程序在每次成功后自动随机生成，无需手动填写分钟。

### 3. 初始化远程 D1 表结构

```bash
npx wrangler d1 execute mimotion-run --remote --file=./schema.sql
```

### 4. 部署 Worker

```bash
npx wrangler deploy
```

部署完成后，`wrangler.jsonc` 中的配置会自动生效：
- 绑定 D1 数据库为 `DB`
- 写入自定义执行小时变量 `CRON_HOURS`
- 注册 Cron Trigger `* * * * *`
- 关闭 `workers.dev` 与 Preview URLs

### 5. 配置 Worker Secrets

本项目需要配置 2 个 Secret（均加密存储于 Cloudflare，不会写入代码仓库或 D1 明文）：

#### 5.1 必填：`CONFIG`

```bash
npx wrangler secret put CONFIG
```

在交互提示中输入**单行 JSON**：

```json
{"USER":"your_email_or_phone","PWD":"your_password","MIN_STEP":"18000","MAX_STEP":"25000"}
```

字段说明：
- `USER`：Zepp Life 账号（邮箱或手机号；中国大陆手机号可写 11 位数字或 `+86...`）。多账号用 `#` 分隔，例如 `"13800138000#a@example.com"`。
- `PWD`：对应密码，多账号同样用 `#` 分隔，数量必须与 `USER` 一致。
- `MIN_STEP` / `MAX_STEP`：可选，全天目标步数下限与上限，默认 `18000` 和 `25000`。

#### 5.2 推荐：`AES_KEY`（严格 16 个 ASCII 字符）

用于加密缓存登录态到 D1 `token_store`，避免每次执行都重新走账号密码登录（也能降低单次 CPU 消耗）。如果不配置或长度不是 16 字节，程序仍可运行，但每次都会重新登录。

生成随机 16 字符密钥：

- **PowerShell**：
  ```powershell
  -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 16 | ForEach-Object { [char]$_ })
  ```
- **macOS / Linux**：
  ```bash
  openssl rand -hex 8
  ```

写入 Secret：

```bash
npx wrangler secret put AES_KEY
```

### 6. 验证运行结果

新创建的 Cron Trigger 最多可能需要约 **15 分钟** 才会在 Cloudflare 边缘生效。

#### 查看 D1 执行记录与当前随机分钟

```bash
npx wrangler d1 execute mimotion-run --remote --command "SELECT datetime(slot_hour_ms/1000,'unixepoch','+8 hours') AS hour_bj, datetime(planned_ms/1000,'unixepoch','+8 hours') AS planned_bj, datetime(claimed_ms/1000,'unixepoch','+8 hours') AS run_bj, finished_ms - claimed_ms AS wall_ms, status, detail FROM runs ORDER BY slot_hour_ms DESC LIMIT 10;"
```

看到 `status` 为 `ok` 且 `detail` 中包含 `[success]` 即表示提交成功，`detail` 中同时会记录本轮 `minute` 与为下一轮随机生成的 `next_minute`。也可以直接查看当前生效的随机分钟：

```bash
npx wrangler d1 execute mimotion-run --remote --command "SELECT minute, datetime(updated_ms/1000,'unixepoch','+8 hours') AS updated_bj FROM cron_state;"
```

#### 本地模拟定时触发（可选，不写入远程 D1）

如需在本地用真实或测试配置模拟一次 Cron 触发：

1. 在项目根目录新建 `.dev.vars`（已被 `.gitignore` 忽略，切勿提交）：
   ```dotenv
   CONFIG={"USER":"your_account","PWD":"your_password","MIN_STEP":"18000","MAX_STEP":"25000"}
   AES_KEY=0123456789abcdef
   CRON_HOURS=0,2,4,6,8,14
   ```
2. 初始化本地模拟 D1：
   ```bash
   npx wrangler d1 execute mimotion-run --local --file=./schema.sql
   ```
3. 启动本地调试并手动触发一次 `scheduled`：
   ```bash
   npx wrangler dev --test-scheduled
   ```
   另开一个终端请求：
   ```bash
   curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"
   ```
   注意：仅在当前时间落入 `CRON_HOURS` 对应小时 + 随机分钟之后的 3 小时窗口内时才会领取执行。

## 纯控制台手动部署（不使用 Wrangler）

如果不想在本机运行 CLI，也可全部在 Cloudflare Dashboard 完成：

1. 进入 **Storage & Databases → D1**，新建数据库 `mimotion-run`，在 Console 中执行 [schema.sql](./schema.sql) 建表。
2. 进入 **Workers & Pages → Create → Worker**，创建名为 `mimotion-run` 的 Worker。
3. 将 `src/` 目录下的 5 个 `.mjs` 文件上传至该 Worker，入口模块设为 `entry.mjs`。
4. 在 Worker 的 **Settings → Bindings**（或 **Variables and Secrets**）中：
   - 添加 D1 Binding：变量名 `DB`，指向 `mimotion-run`。
   - 添加普通文本变量（Text）：`CRON_HOURS`，值为逗号分隔的 UTC 小时（例如 `0,2,4,6,8,14`；如不设置则默认 `0,2,4,6,8,14`，也支持在 `CONFIG` JSON 中写入 `CRON_HOURS`）。
   - 添加两个 **Secret**（类型选 Secret，不是纯文本环境变量）：`CONFIG` 和 `AES_KEY`。
5. 在 **Settings → Domains & Routes** 中关闭 `workers.dev` 与 Preview URLs。
6. 在 **Settings → Trigger Events → Cron Triggers** 中添加 `* * * * *`。

## 日常运维

- **自定义 / 修改执行小时**：修改 `wrangler.jsonc` 中的 `vars.CRON_HOURS` 后重新 `npx wrangler deploy`，或直接在 Cloudflare Dashboard 修改 `CRON_HOURS` 文本变量立即生效（优先级：`CRON_HOURS` 环境变量 > `CONFIG.CRON_HOURS` > 默认 `0,2,4,6,8,14`）。
- **修改步数或账号**：重新执行 `npx wrangler secret put CONFIG` 覆盖即可，无需重部署代码。
- **重置登录态缓存**（如更换 `AES_KEY` 或排查登录异常）：
  ```bash
  npx wrangler d1 execute mimotion-run --remote --command "DELETE FROM token_store;"
  ```
- **停用定时任务**：在 Cloudflare Dashboard 删除该 Worker 的 Cron Trigger，或清空 `wrangler.jsonc` 的 `crons` 后重新 `npx wrangler deploy`。
- **查看实时日志 / CPU 耗时**：在 Cloudflare Dashboard → Workers → `mimotion-run` → **Observability** 查看每次 Cron 的 `cpuTimeMs` 与 `outcome`。

## 可选：Cron 计时探针

如果想在写入任何账号密钥前先空跑观察 Cloudflare Cron 在自己账号上的触发准点率，可部署 [probe/](./probe) 目录下的独立探针，详见 [probe/README.md](./probe/README.md)。

## 注意事项与额度说明

- **Workers Free 限制**：每日 100,000 次请求（`* * * * *` 每天 1,440 次，占 1.44%）、D1 免费版每日 500 万行读与 10 万行写（本项目约 1,500–2,000 行读/天、约 30 行写/天）、每账号最多 5 个 Cron Triggers、单次调用 **10 ms CPU 上限**（等待网络 I/O 不计入 CPU）。
- **账号数量建议**：实测单账号带首次登录约消耗 6–8 ms CPU，命中令牌缓存时更低。因免费版 CPU 上限为 10 ms，建议单个 Worker 仅配置 1–2 个账号；账号较多时可拆分多个 Worker。
- **不要开启公网路由**：本 Worker 不需要对外提供 HTTP 服务，请保持 `workers_dev: false` 和 `preview_urls: false`。
- **切勿提交敏感信息**：不要将真实的 `CONFIG`、`AES_KEY`、`.dev.vars` 或个人 `database_id` 提交到公开仓库。
