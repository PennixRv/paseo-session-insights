# Paseo 会话指标

在桌面，输入框上方的只读胶囊显示七日额度环、首 token 耗时和输出速率。左侧边栏底部显示账号、当前 Codex 会话与 Trellis 指标。当前会话已关联 Codex 会话 ID 时，点工作区名右侧的复制图标可复制该 ID。左栏条目可在 Paseo 的「设置 → 侧边栏」中管理。

在手机上，点输入框上方的额度胶囊，可在同一弹层查看账号额度、订阅、当前会话和 Trellis。尚无读数时仍可打开；有读数后，圆环表示七日额度已用比例，旁边可显示 `42%·3.4s·37.3tok/s`。重新打开会话优先显示该对象最近读数；切换到没有历史的新会话时，可用旧屏数字作上次读数过渡，不把它写入新对象的数据缓存。确认解除关联或失去访问权限后，旧值不作为当前读数。旧客户端也可通过「指标」打开汇总。手机侧边栏不重复显示指标。

启用 Sub2API 后，账号区显示七日额度、重置时间和订阅到期。只有剩余重置次数大于零时才显示重置可用行；有已知到期日时同一行显示最早到期。额度条分为七等份，每格代表七日总额度的七分之一，颜色与输入框上方的额度环一致。日期和时间使用北京时间；今日、七日和 30 日的 Token 消耗、请求数和输入 Token 缓存命中率按上海自然日统计。累计缓存输入包含在累计输入中。指标可见且当前会话运行时，插件每 15 秒刷新会话指标；轮次结束后至少等 5 秒补读一次，再暂停轮询。

刷新、断线或暂时缺少数据时，同一账号、会话和统计窗口保留上次有效值。TTFT 和 TPS 必须属于同一成功请求，成组更新；新请求进行中、失败或测量未齐时，整组保留上次完整读数，不拼接新旧值。费用等其他指标独立更新。没有可用读数时保留原位置并留空。逐项状态可由屏幕阅读器读取；长文字超过可用宽度时直接裁切。会话缓存区分主机、工作区、Agent、物理来源目录和 Codex 线程；显示过渡不扩大缓存身份或复制权限。当前任务暂未核实时，旧目录标为“上次任务”。账号的跨日统计、已到期额度周期与确认失权按各自有效范围处理。

会话查询的共享上限为八项，包含首次定位及末次身份复核；完整查询沿原生 Session RPC 的 60 秒截止。到期或卸载后中止支持取消的来源读取，拒绝迟到发布并回收查询名额。SDK 身份读取本身没有逐请求取消入口，仍受其原生截止约束；插件不宣称已终止该底层调用，也不因收到旧结果恢复已失效的查询。

## 本地验证

使用 Node.js 24 和 Paseo 0.21.3 或更高版本运行验证。

```bash
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

## 从 Git 安装

将目标 GitHub Release 对应的完整提交写入 Pennix Lifecycle 的 Paseo 插件声明。在测试 daemon 上先运行 `pennix paseo-plugins plan`，核对提交与目标主机后按工具提示运行 `apply`。插件 ID 为 `paseo-session-insights`，受管 `settings` 为 `{}`。

在测试 daemon 的启动环境里设置 `PASEO_SESSION_INSIGHTS_FIXTURE=1` 可显示合成快照；会话标题的无障碍标签会标明“演示数据”。启用真实来源前移除该项。

## 配置数据来源

由 Pennix Lifecycle 管理的 Paseo daemon 会使用 `workflow.config` 指定的 Codex 数据根，并从当前会话所属工作区读取 Trellis 和 Teamwork 状态。独立安装或需要覆盖默认值时，使用以下变量。

| 变量 | 用途 |
| --- | --- |
| `PASEO_SESSION_INSIGHTS_CODEX_HOME` | 目标 Codex 数据根的绝对路径。按线程 ID 读取 `state_5.sqlite` 中的会话路径，再投影 `sessions` 目录内对应记录中的结构化用量和压缩元数据。 |
| `PASEO_SESSION_INSIGHTS_WORKFLOW` | 设为 `1` 启用本地 Trellis 读取，设为 `0` 关闭。 |
| `PASEO_SESSION_INSIGHTS_LIFECYCLE_CONFIG` | Lifecycle 使用非默认 `workflow.config` 时，设为该配置的绝对路径。 |

CCHP 读取需要包含本插件接入的 Pennix Lifecycle 版本。使用 `pennix config edit` 在 Paseo 配置中启用会话指标 CCHP 取数，填写控制面 HTTPS 地址及该 Codex 推理密钥的 ID。运行 `pennix secrets edit`，在 `[cchp]` 下写入组织范围内具有 `usage:read` 的 `usage_token`。默认秘密文件为 `~/.config/pennix/secrets.toml`。运行 `pennix secrets check` 核对字段完整性。插件服务端通过 Lifecycle 私有管道读取配置和令牌，同一 daemon 的客户端共享指标结果。

Sub2API 账号区需要支持 `--source sub2api` 的 Pennix Lifecycle。在 `pennix config edit` 中开启 Sub2API，填写 HTTPS 源地址和固定 OpenAI OAuth 账号 ID。在源端创建限定该账号所属分组、OpenAI、OAuth 的资源级只读管理 Key，仅授予 `accounts.read`、`accounts.identity.read`、`accounts.stats.read`、`openai.quota.read`，再通过 `pennix secrets edit` 私有保存到 `[sub2api] account_read_key`。不要使用推理 Key 或全权管理员 Key。用量只覆盖 Sub2API 已记录的数据，不合并其他网关历史。旧 CPA 接入和累计快照不再读取。

启用 Copilot 后，GitHub Copilot 区块显示在 ChatGPT 上方。两个账号区都用“额度状态”显示已用百分比，例如 `26.36% 已用`。Copilot 标题右侧仍显示已用／总额度；单条进度条下是额度重置日和本周期的输入消耗、输出消耗、请求计数、缓存命中。额度来自 GitHub Copilot 本身，四项用量只覆盖 NAS 网关已记录的 Copilot 请求，不包含绕过网关的使用。

先确认网关完整保留当前周期的记录，且 Viewer Key 未启用按密钥隔离。然后在支持 `--source copilot` 的 Pennix Lifecycle 中启用 Copilot 取数，填写 Viewer HTTPS 源地址，并通过 `pennix secrets edit` 将现有 Viewer Key 填入 `[copilot]` 的 `viewer_key`。不要填 GitHub 上游 Token 或管理员密钥。若周期无法对齐或历史未能完整读取，四项用量不会显示为零。未配置 Copilot 时不显示该区块。

Codex 本地适配以 `threads` 索引和活动 JSONL 会话为基线。压缩历史分批读取，读取进度保存在 daemon 内存中。长日志在首次打开或 daemon 重启后可能需要多次刷新才能核对完整。Teamwork 按当前 Codex 会话的精确 owner 查询各项目及全局频道，Trellis 任务计数仍以当前工作区为准。

「Paseo 协作」和「Trellis 小队」各有一个活动胶囊。读到活动后，断线或覆盖不完整时保留入口，不显示旧计数、不播放活动动画。打开面板可查看同一绑定最近核对的时间和读数。确认没有未结事项后，胶囊收起；两类记录仍可从当前会话的命令中心打开。进行中列表末尾的「查看已结束」打开历史，历史列表顶部的「查看进行中」返回当前活动并清除历史筛选和分页。点击绑定已核实的 Paseo 协作者可打开原生会话，不会停止或归档 Agent；Trellis 队员条目只提供已核实的 Codex 会话 ID。Trellis 小队的完整活动与历史覆盖需要 Trellis `0.7.2-beta.61` 或兼容更新版及同版本 Paseo adapter，旧版只提供未完整核对的状态。

「报告待验收」表示执行结果已提交，仍需主代理处理；「报告已接受」只表示这份报告已通过审查。任务是否完成以 Trellis 任务状态为准。批次已占用容量但尚未确认派发时，面板显示「批次待核对」。历史按页读取，每页最多 128 条。只有完整覆盖时才显示总数；遇到无法识别的记录时，保留已核实的条目并标明核对未完成。

两类面板用图标表示状态，右侧用一项显示执行起始时间（北京时间）和已执行时长，例如 `14:35:08·12m 34s`。跨日显示日期，满一小时按小时和分钟显示。时长随活动核对更新，不计排队或等待验收。Trellis 小队按本次尝试或当前交互轮次计时；Paseo 协作按本工作包已接收的当前执行轮次计时。缺少可靠时间时显示 `—`，不把会话创建时间当成执行起点。

会话指标胶囊按 `42%·3.4s·37.3tok/s` 显示有效读数。七日额度环低于 75% 为绿，75% 至不足 90% 为琥珀，90% 起为红。协作状态的待审、需处理和失败提示只让外圈内的符号渐闪；系统设置减少动态时使用静态图标。

[CCHP 请求记录](https://cch-plus.com/en/docs/guide/request-logs#isolation)以美元计价，面板以 `$` 显示已结算的调用费用，不代表实际充值付款金额。插件接口保留账本单位 `CRED`，按请求去重，优先取校正后的净金额。长会话的费用扫描跨刷新续页，结果可复用 60 秒。网关暂时不可用时，下一次读取可从已核对的分页进度继续。权限拒绝或会话归属冲突会清除关联的费用读数。

TTFT／TPS 只选当前会话、当前 API Key 下 `status=succeeded` 且已完成的流式请求，按完成时间选最新的完整测量组。TTFT 直接使用 CCHP 的 `ttftMs`，TPS 使用 `tpsMilli / 1000`，保留上游计时依据。接口按开始时间排序，因此性能扫描须核对固定时间上界内的全部分页；长会话可能需要多次刷新。覆盖未齐时不将首页样本称为全会话最新，而是保留已核实的旧组。性能扫描不受费用记录上限限制；历史费用读取失败不抹除已核实的性能结果。
