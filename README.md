# Paseo 会话指标

在桌面，输入框上方的只读胶囊显示七日额度环、首 token 耗时和输出速率。左侧边栏底部随当前 Codex 会话显示 16 项指标。工作区名右侧的列表图标打开会话详情，可查看 Codex 会话 ID、指标来源、采样时间和覆盖状态；「本会话」右侧的圆形箭头手动刷新。左栏条目可在 Paseo 的「设置 → 侧边栏」中管理。

在手机上重新打开 Codex 会话时，输入框上方的统计胶囊先使用本次 App 运行中该会话和已核验账号的最近一次读数，再在后台更新。首次没有读数时不显示占位胶囊。圆环表示七日额度已用比例；首 token 耗时和流式输出速率例如 `2.3s | 40.5tps`。点开可在同一弹层查看账号额度、订阅、当前会话、Trellis 和 Teamwork 汇总。旧客户端没有实时胶囊时，仍可点“指标”查看汇总。手机侧边栏不重复显示指标，弹层不另设会话详情。

启用 CPA 后，账号区显示七日额度、重置时间、重置卡、订阅到期，并按上海自然日展示今日、七日和 30 日的 Token 消耗、请求数和“缓存额度”（输入 Token 缓存命中率）。来源未提供可核实的时段时显示 `—`。界面可见时会在后台补读账号；短时读取失败会标记旧值，过期后显示不可用。累计缓存输入包含在累计输入中。会话指标可见且当前会话运行时，插件每 15 秒自动刷新；轮次结束后至少等 5 秒补读一次，再暂停轮询。

刷新失败或限流时显示本次错误状态，不继续把旧结果标为可用。会话解除关联或切换时清除旧结果，迟到响应不会覆盖新一代读数；恢复关联后重新读取当前会话。

## 本地验证

使用 Node.js 24 和 Paseo 0.17.2 或更高版本运行验证。

```bash
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

## 从 Git 安装

将目标 GitHub Release 对应的完整提交写入 Pennix Lifecycle 的 Paseo 插件声明。在测试 daemon 上先运行 `pennix paseo-plugins plan`，核对提交与目标主机后按工具提示运行 `apply`。插件 ID 为 `paseo-session-insights`，受管 `settings` 为 `{}`。

在测试 daemon 的启动环境里设置 `PASEO_SESSION_INSIGHTS_FIXTURE=1` 可显示明确标记的合成快照。启用真实来源前移除该项。

## 配置数据来源

由 Pennix Lifecycle 管理的 Paseo daemon 会使用 `workflow.config` 指定的 Codex 数据根，并从当前会话所属工作区读取 Trellis 和 Teamwork 状态。独立安装或需要覆盖默认值时，使用以下变量。

| 变量 | 用途 |
| --- | --- |
| `PASEO_SESSION_INSIGHTS_CODEX_HOME` | 目标 Codex 数据根的绝对路径。按线程 ID 读取 `state_5.sqlite` 中的会话路径，再投影 `sessions` 目录内对应记录中的结构化用量和压缩元数据。 |
| `PASEO_SESSION_INSIGHTS_WORKFLOW` | 设为 `1` 启用本地 Trellis 读取，设为 `0` 关闭。 |
| `PASEO_SESSION_INSIGHTS_LIFECYCLE_CONFIG` | Lifecycle 使用非默认 `workflow.config` 时，设为该配置的绝对路径。 |

CCHP 读取需要包含本插件接入的 Pennix Lifecycle 版本。使用 `pennix config edit` 在 Paseo 配置中启用会话指标 CCHP 取数，填写控制面 HTTPS 地址及该 Codex 推理密钥的 ID。运行 `pennix secrets edit`，在 `[cchp]` 下写入组织范围内具有 `usage:read` 的 `usage_token`。默认秘密文件为 `~/.config/pennix/secrets.toml`。运行 `pennix secrets check` 核对字段完整性。插件服务端通过 Lifecycle 私有管道读取配置和令牌，同一 daemon 的客户端共享指标结果。

CPA 账号区通过支持 `--source cpa` 的 Pennix Lifecycle，读取 NAS 限定为单一 OAuth 账号的只读投影。远端 CPAMP 管理凭据不分发到 Paseo。账号用量按 `Asia/Shanghai` 自然日统计，只覆盖 CPA 已收集的数据，不合并其他网关的历史。

Codex 本地适配以 `threads` 索引和活动 JSONL 会话为基线。压缩历史分批读取，读取进度保存在 daemon 内存中。长日志在首次打开或 daemon 重启后可能需要多次刷新才能核对完整。Teamwork 按当前 Codex 会话的精确 owner 查询各项目及全局频道，Trellis 任务计数仍以当前工作区为准。

在支持输入框胶囊的客户端，当前 Trellis 主控有正式 Paseo 委派时，输入框上方会显示「委派」。
点开可查看工作包进展、候选提交和验收证据摘要，并跳到匹配的 Paseo 会话。对已集成并核销的工作包，可在
对应行请求归档会话；历史与工作区保留。有待处理输入、会话已被复用或绑定变化时不能归档。
该功能需要支持 `trellis task delegation` 的 Trellis CLI 和同组 Paseo adapter。

CCHP 已结算费用以账本额度 `CRED` 显示，按请求去重，优先取校正后的净金额。长会话的费用扫描跨刷新续页，结果可复用 60 秒。网关暂时不可用时，下一次读取可从已核对的分页进度继续。权限拒绝或会话归属冲突会清除关联的费用读数。

TTFT／TPS 的样本范围只计去重的流式请求，不使用费用账本的记录数。近期性能读取成功后，历史费用分页失败只影响费用状态；已成功的 TTFT／TPS 保留各自的来源与采样时间，不一并标错。
