# Cloudflare Cron 计时探针（可选）

这是一个独立于主业务的空跑探针，用来验证自己 Cloudflare Workers Free 账号上的 Cron Trigger 调度稳定性。它不会发起外部请求，不需要任何账号密钥。

## 部署步骤

在 `probe/` 目录下执行：

```bash
# 1. 创建探针专用 D1 数据库，并将返回的 database_id 填入 probe/wrangler.jsonc
npx wrangler d1 create mimotion-clock-probe

# 2. 初始化表结构
npx wrangler d1 execute mimotion-clock-probe --remote --file=./schema.sql

# 3. 部署探针（已关闭 workers.dev 与预览地址）
npx wrangler deploy
```

新 Cron 通常需要最多约 15 分钟生效。生效后可查询最近的触发延迟：

```bash
npx wrangler d1 execute mimotion-clock-probe --remote --command "SELECT datetime(scheduled_ms/1000,'unixepoch','+8 hours') AS scheduled_bj, datetime(first_seen_ms/1000,'unixepoch','+8 hours') AS seen_bj, first_seen_ms - scheduled_ms AS delay_ms, deliveries FROM probe_ticks ORDER BY scheduled_ms DESC LIMIT 10;"
```

`report.sql` 用于汇总部署后前两个完整北京自然日（12 个业务档位）的命中率与延迟。

## 本地测试

```bash
node --test probe.test.mjs
```
