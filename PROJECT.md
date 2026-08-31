# L4Way 项目决策、架构、进度与验收

状态：`2.0.0` 前后端源码已经完成合并并进入正式发行候选：Controller/Agent、SQLite migration 008、统一状态 API、Operation/Cleanup 管理链路和适配后的 Web 控制台会由同一发行脚本共同构建。v2.0 尚未部署到生产，真实 1.1 → 2.0 滚动升级、真实公网流量和长期运行没有在本轮重做；按 2026-08-25 的发布决定，这些不再阻止创建发行版，但必须作为生产切换时的显式观察项，不能表述为已经验证。

最后更新：2026-08-25

## 1. 产品定位

L4Way 是面向个人和小社区的 Linux 自托管四层转发平台。

它只处理 TCP/UDP 端口转发和跨节点路径。用户业务流量始终由 Linux 内核转发，不进入 Go 用户态复制。Go Controller 和 Agent 只负责身份、期望状态、规则、计量、限速、健康与调度。

首发运行边界：

- 始终只有一个 Controller，不做多 Controller、leader election 或分布式数据库。
- 采用本地 SQLite，目标规模是 1～10 个 Linux 节点和约 1000 条转发；这不是代码许可证或硬上限。
- 首发只有 Owner 与 Tenant 两种角色：唯一 Owner 管理机器、租户和授权；租户只能管理自己且仍在 Owner 分配范围内的转发。不引入企业组织、部门和自定义角色矩阵。
- 不做公开注册、支付、套餐商城、发票和代理商系统。
- 前端位于 `web/`，使用 React/TypeScript，可由 Controller 同源托管；权限裁决始终在 Controller 后端完成，前端隐藏按钮不构成安全边界。
- Linux Agent 支持 Ubuntu 20.04、22.04、24.04 等发行版；面板并不绑定 Ubuntu 24.04。真正的兼容边界是内核及 nft、tc、ip、conntrack、WireGuard 工具能力。

明确不做：

- Xray、GOST 或其他用户态代理作为核心数据面。
- 不提供 SOCKS/HTTP 代理服务，也不提供 TLS/WSS/gRPC/QUIC/KCP 伪装隧道。节点级协议拦截只是访问控制，不会代理这些协议。
- 不解析 SNI、HTTP Host 或正文，不做完整 DPI 和 L7 路由。
- 用户态 TCP/UDP 数据复制。
- Windows/macOS 节点。
- NAT 穿透和自动替业务流量加密。

## 2. 冻结架构

    Web Console（React / TypeScript，独立项目）
             |
             | 管理 API
             v
    单个 L4Way Controller
      - SQLite 唯一事实来源
      - Owner、租户、节点、转发、配额
      - Desired State / generation
      - 调度、审计、用量聚合
      - 单实例文件锁
             |
             | Noise + AES-256-GCM 长连接
             | Protobuf / gRPC 应用协议
             v
    Linux Node Agent
      - nftables：NAT、过滤、计数
      - tc / IFB：上下行整形
      - route / policy rule：跨节点路径
      - WireGuard / direct L3 / GRE：节点 Fabric
      - conntrack：连接保持与强制删除

Controller 停机或链路断开不会清空节点规则。Agent 保留 last-known-good 数据面，并在重连或重启后继续对账。

### 2.1 单 Controller 是硬约束

Controller 启动时获取数据库旁的独占锁。相同状态目录中的第二个实例会直接失败，避免两个进程同时消费 outbox 或发布 generation。

数据库层只使用一个打开连接，写操作在单 Controller 内串行化。代码中保留的 outbox lease 仅用于进程崩溃后的任务恢复，不表示高可用或多 Controller。

这项锁只能约束共享同一状态文件的进程。禁止把数据库复制到另一台机器后同时启动两个独立 Controller。

### 2.2 SQLite

SQLite 是 Controller 的唯一持久化数据库：

- WAL journal。
- foreign_keys 开启。
- busy_timeout 为 10 秒。
- synchronous=FULL。
- schema 迁移由 Controller 自行执行。
- 不需要 PostgreSQL、Redis、Kafka 或外部分布式锁。

SQLite 文件格式可跨机器迁移，但在线运行时不能只复制 l4way.db，因为尚未 checkpoint 的数据可能还在 WAL。项目提供单文件备份归档，在线和离线迁移都统一走 backup / restore。

归档包含：

- 一致性的 SQLite 快照。
- Controller Noise 静态身份密钥。
- manifest 和每个文件的 SHA-256 校验值。

Controller 密钥必须和数据库一起迁移，否则现有 Agent 会把新 Controller 视为未知身份并拒绝连接。

### 2.3 非 TLS 的 AES 安全通道

Controller-Agent 运行环境不允许 TLS，因此注册与控制通道不使用 TLS、mTLS、X.509 或证书续期。浏览器管理面与此约束分离：公网面板仍应在同机反向代理终止常规 HTTPS，再转发到 Controller 的 loopback HTTP 监听。

也不自行设计“一个 AES 密码直接加密 TCP”的协议。控制通道采用标准 Noise Protocol Framework：

- 正常控制连接：Noise_IK_25519_AESGCM_SHA256。
- 首次注册：Noise_NK_25519_AESGCM_SHA256。
- 密钥协商和身份：X25519 静态密钥。
- 记录加密与完整性：AES-256-GCM。
- 握手哈希：SHA-256。
- 加密记录按固定计数自动 rekey。

Controller 私钥只存于 Controller 本地。Agent 私钥在节点本地生成并保存。Controller 公钥通过一次性注册包带到 Agent 并固定；以后握手必须匹配该公钥。

首次注册时，Noise NK 先认证 Controller 并加密请求，一次性、短时、绑定 NodeID 的 token 再认证尚未被信任的新节点公钥。注册完成后，正常控制连接使用 Noise IK 双向认证静态密钥。

线上承载仍保留 Protobuf/gRPC 的流控和消息模型，但 HTTP/2/gRPC 字节位于 AES-GCM 加密记录内部，网络上没有 TLS ClientHello、证书或 TLS record。

这不是伪装协议：

- 不模仿 HTTPS、SSH、WebSocket 或任何其他协议。
- 不提供域前置、SNI 或流量形态伪装。
- 它只是一个长度分帧的认证密文通道。
- 如果网络策略禁止的是“所有未知 TCP 协议”而不只是 TLS，它仍可能被阻断；L4Way 不绕过这种白名单策略。

### 2.4 可配置周期

不同数据有不同实时性和开销，不能只用一个全局上报周期。

Agent 参数：

| 参数 | 默认值 | 含义 |
| --- | ---: | --- |
| --heartbeat-interval | 25s | Agent 状态心跳 |
| --usage-interval | 10s | 读取计数并写入本地 durable outbox |
| --health-interval | 1s | 调度已到期的健康探测 |
| --policy-interval | 1s | 本地到期、暂停、drain 策略检查 |
| --reconcile-interval | 15s | 内核漂移与 last-known-good 对账 |

Controller 参数：

| 参数 | 默认值 | 含义 |
| --- | ---: | --- |
| --snapshot-poll-interval | 5s | Desired State 兜底轮询 |
| --ping-interval | 30s | Controller 主动 ping |
| --auth-check-interval | 30s | 已连接节点密钥吊销复查 |
| --heartbeat-timeout | 95s | Agent 静默断线阈值 |

所有周期均可由部署者指定 time.Duration，例如 500ms、10s、2m。它们改变正常维护频率，不做随机延迟、流量整形或协议伪装。

约束建议：

- heartbeat-timeout 至少为 heartbeat-interval 的三倍并留出网络抖动余量。
- usage-interval 越短，计量越及时，但 SQLite、nft 读取和网络消息越多。
- auth-check-interval 决定已连接节点被吊销后的最长继续在线窗口。
- health-interval 只是调度 tick，具体目标的探测周期仍由 Desired State 决定。

### 2.5 网页按需诊断与节点维护

网页诊断只在用户点击“检查 TCP”时执行一次，不进入定时任务，也不保存为长期健康状态：

- 直连转发由入口节点连接目标 TCP 端口。
- 中转线路上的转发由出口节点连接目标 TCP 端口。
- 检查只完成一次 TCP 建连并立即关闭，显示是否可连接和建连耗时；不发送业务数据、不做带宽测速。
- UDP-only 转发不执行 TCP 检查。
- 原有 Agent 心跳和 Desired State 后端健康探测保持不变。

Owner 可在节点详情发起在线升级或卸载。新 Agent 在首次安装时把发行签名公钥固定在 root-only 状态目录；网页升级会先校验 `.sha256.sig` 的 Ed25519 签名，再校验归档 SHA-256 和归档内 Agent 二进制清单，安装后执行 `l4way-agent version`；验证失败会恢复旧二进制。没有“已签名升级”能力的旧 Agent 被网页明确拒绝，必须先使用新的安装命令手动升级一次。首次 `curl | bash` 仍要求管理员信任 HTTPS 安装地址；该保证从 Agent 固定公钥后的后续网页升级开始生效。

网页卸载仅允许在线、配置已同步且不再承载入口或出口转发的节点。Controller 先把节点移出转发配置并等待 Agent 确认内核状态已经清空，同时阻止新转发再次选中该节点；随后独立的 root 维护单元删除程序、systemd 单元以及包含身份、WireGuard 私钥、固定发行公钥和旧二进制的完整状态目录，成功后 Agent 才回报结果。Controller 收到成功结果后永久吊销节点身份，运行中的旧 Agent 在 ACK 后停止自身。即使命令 ACK 与吊销发生竞态，已报告成功的卸载也不会遗留身份密钥。最后一个节点同样可以安全卸载。诊断、升级和卸载都是内存中的一次性命令，Controller 重启后不会主动重放命令。

## 3. 数据面语义

### 3.1 直连

    Client
      -> Ingress public IP:Port
      -> nftables DNAT
      -> Target IP:Port
      -> nftables SNAT

### 3.2 跨节点

    Client
      -> Ingress nftables
      -> Service VIP
      -> WireGuard / direct L3 / GRE Fabric
      -> Exit nftables
      -> Target

业务线路与物理 Fabric 解耦。每个用户不会创建独立 WireGuard 接口。公网或不可信网络默认 WireGuard；GRE 只允许显式用于可信网络，不作为公网默认。

跨节点服务使用 Controller 管理的 Service VIP 和策略路由，确保回程仍经过原入口。service CIDR 必须由部署者显式配置并做冲突检查。

### 3.3 nftables

Agent 只管理：

    table inet l4way

禁止：

- flush ruleset。
- 修改 Docker、firewalld 或其他软件管理的 table。
- 每条转发执行一次 shell 命令。
- Controller 断线后清空规则。

TCP 与 UDP 使用独立 map：

    tcp_dnat: listen_ipv4 . listen_port -> target_ipv4 . target_port
    udp_dnat: listen_ipv4 . listen_port -> target_ipv4 . target_port

规则先预检查，再按 generation 整批提交。nft 单批次原子；nft、tc、route、WireGuard 之间不存在共同的内核事务，因此跨子系统使用 preflight、pending、依赖顺序 apply、verify、commit 和失败补偿。

Owner 可以给每个节点独立开启 HTTP、HTTPS、SOCKS 和 TLS 拦截。规则只作用于该节点承载的 L4Way TCP 转发，并在 nftables 内核链中检查连接开头：HTTP 匹配请求方法，SOCKS 匹配 4/5 握手，TLS 匹配 ClientHello，HTTPS 匹配 CONNECT 或 ClientHello 前 256 字节内的 HTTP ALPN。它不按 80/443 等端口或“高熵”特征封禁，因此随机 AES 数据不会仅因端口或密文形态被拦截。

这是轻量首包识别，不是不可绕过的完整 DPI：刻意拆包、修改握手或没有 ALPN 的 HTTPS 可能漏过；启用策略前已建立的加密会话也不会被追溯识别。该功能适合管理员减少常见代理/网页协议使用，不能宣传为合规审查或绝对协议封锁。

生命周期：

- active：接受新连接并维持已有连接。
- paused：立即阻断新旧流量，但不删除 conntrack；恢复后旧连接可能继续。
- draining：拒绝新连接，已有连接继续；UDP 必须有截止时间。
- force delete：立即从活动计划移除业务对象，同时持久化阻断/清理 tombstone；在线节点精确清理关联 conntrack，离线节点重连后补清理，全部 ACK 后释放端口和完成 Operation。

### 3.4 tc 限速

nft 写入 L4Way 所有的 mark，tc 按 mark 分类：

- 上传：公网接口 ingress 分类，重定向到 L4Way IFB，再做 HTB + fq_codel。
- 下载：公网接口 egress 使用 HTB + fq_codel。
- 默认平滑排队，不使用 nft limit 代替带宽整形。

只有同时提供 --public-interface 和 --allow-tc-root-replace 时，Agent 才启用 tc.rate-limit。这表示部署者明确允许 L4Way 管理该公网接口的 root qdisc 和 clsact。

用户级限速是 Controller 分配到节点的预算，不宣传为跨节点逐包强一致。

### 3.5 流量口径

计量值为节点转发钩子看到的 L3 bytes，包括 IP 头与重传，不等于应用 payload。

每条转发只在入口节点生成可计费用量计数，跨节点出口不会重复计费。`客户端 → 目标` 与 `目标 → 客户端` 分别记录，账号额度永远按两个方向之和计算；不提供方向选择、流量倍率或隐式换算。节点迁移不会重置历史。

Agent 使用 node_id、counter_epoch、sequence 作为幂等键，将增量先保存到本地 durable outbox，再发给 Controller。Agent 重启、计数器重建或 epoch 变化不会产生负增量。

账号额度有三种模式：不限只记录历史；累计总额读取全部历史入口增量，达到后需要管理员复核恢复；每自然月按 UTC 月初到下月月初的不可变 usage batch 计算，达到后只标记由月额度造成的暂停，并在新月自动恢复。单条转发的可选额度始终是独立的累计上限，不会随月度额度重置。

Controller 离线时优先维持数据面可用，因此当前配额是软配额，可能出现一个“采集间隔 + 重连 + generation 应用”的超额窗口。

面板的“账号历史累计”或“全平台历史累计”读取上述全部历史；月度账号会额外显示当前 UTC 自然月。7/30/90 天只影响趋势和按转发、线路、节点、租户查看的当期明细，不会重置累计值或月度额度。

## 4. 业务模型

面板只使用三个业务概念：

- **节点（Node）**：一台实际 Linux 服务器及其“是否接受新任务”的准入配置，仅 Owner 管理。Agent 自动上报本机可用 IPv4、接口和默认路由；Owner 选择允许线路使用的绑定地址，而不是手工猜测一个必须等于某块网卡的“内网 IP”。角色默认同时支持入口和出口，故障域默认 `default` 并从普通流程隐藏，默认容量为 1000 条转发。节点正在承载业务时仍可修改角色、允许绑定地址、容量和协议策略；这些修改只限制新 placement，已承载转发保持粘性，不因一次配置编辑被静默迁移。
- **线路（Line）**：Owner 创建并分配给租户的可复用入口资源和路径模板。它分别保存客户端真正使用的公开访问地址 `access_host`（公网 IP 或域名）和节点实际接包的绑定地址 `bind_address`（必须来自 Agent 已观测且 Owner 已允许的 IPv4），并拥有入口节点、可选出口节点、端口池和是否允许新建。直连只需要入口节点；中转还需要出口节点及已有 Fabric。线路被使用后仍可修改名称、公开访问地址、租户分配和“允许创建新转发”；会改变内核拓扑的入口/出口节点、绑定地址和端口池保持不可变。
- **转发（Forward）**：一条“线路公开访问地址:入口端口 → 目标地址:目标端口”的业务规则。用户只选择线路、协议和目标；系统从线路端口池分配入口端口。创建后入口端口仍可在同一线路端口池内修改，Controller 复用原 placement，并用一个新的完整 Desired State 原子下发；不存在先删旧规则、再补新规则的半完成窗口。Tenant 永远不接触节点 ID、绑定地址、Fabric、故障域、generation 或 plan revision。

中转线路创建时只接受已经具备可用 Fabric 的入口/出口组合。没有连接时，Owner 回到“节点”页建立双向节点连接并明确填写两端 endpoint、`/31` 链路地址和端口。当前默认承载是 WireGuard；direct L3/GRE 仍是高级显式配置，不由界面猜测网络参数。

移除租户的线路权限会暂停该租户在此线路上的既有转发；关闭新建只阻止后续创建。所有转发必须关联线路；预发布数据库升级时会通过正常 Desired State 清理无线路旧记录及其孤立目标池，不会留下不可管理的转发。

实现内部仍使用下列对象，业务界面不直接绑定 WireGuard、L3 或 GRE：

    ReceiveBinding
      - line_id / bind_address / access_host / port_pool

    ForwardIntent
      - id / user_id / protocols / line_id / listen_port
      - target_ip_or_hostname / target_port
      - rate / quota / expires_at / lifecycle / resource_version

    Placement / FabricLink / NodeDesiredState
      - 已提交且默认粘性的节点路径、底层承载、路由与节点期望配置

    Operation / CleanupTask
      - 用户操作状态和每节点持久化清理 tombstone

resource_version 用于业务对象乐观并发；generation 是单节点严格单调的期望状态版本。相同 generation 但 checksum 不同属于协议错误。Node、Line、Forward 和 Operation 对外共享同一状态母版：`desired_status` 表示用户意图，`sync_status` 表示 Agent 是否确认，`node_status` 表示承载节点在线性，`reachability` 只表示显式数据路径探测，`operation_status` 表示管理操作进度；`allowed_actions` 与 `blocked_reasons` 由后端权威计算。心跳不能伪装成业务可达，提交成功也不能伪装成已经应用。

“立即删除”和“平滑删除”是两条不同动线：立即删除会马上从活动计划和正常列表移除 Forward，同时按承载节点创建持久化 CleanupTask；在线节点立即清理 nft、conntrack、tc 与路由，离线节点恢复后继续收到同一 tombstone，全部 ACK 后释放端口。平滑删除保持 Forward 可见并拒绝新连接，到截止时间后转成同样的后台清理任务。删除请求按 Forward 和 CleanupTask 幂等；Owner 只有在明确接受离线节点可能暂留旧规则时才能 abandon 后台清理。

节点协议拦截是一个完整对象，一次编辑只产生一次 plan revision 和一次 Desired State。HTTP、HTTPS、SOCKS、TLS 开关可在本地连续修改，保存时整体提交；响应分别展示 desired 和 applied，上一项同步中不会覆盖下一项尚未保存的本地选择。

首发为 IPv4、具体监听 IP、IPv4 或域名目标和单目标。公网地址默认允许，RFC1918 私网需要逐租户显式授权；系统保护网段和管理员配置的禁止网段会拒绝。域名由 Controller 解析为一个稳定 IPv4 后再下发；每 60 秒刷新，解析失败保留上次可用 IP，新解析结果仍需通过同一策略检查。多个 DNS A 记录不用于负载均衡或健康故障切换。IPv6 与多目标负载均衡后置。未实现字段必须返回 unsupported，不允许静默忽略。

## 5. 当前代码进度

### Phase 1：本机数据面——完成

- TCP/UDP 单目标 DNAT/SNAT。
- 固定规则骨架和动态 map/set。
- active、pause、resume、基础删除。
- conntrack 行为与 nft counter。
- pending / last-known-good 和重启恢复。
- network namespace 验收脚本。

### Phase 2：Controller 与 Agent——完成并通过 VM 复验

- SQLite migration 和 Desired State 持久化。
- generation/checksum、完整 snapshot、ACK/NACK、重试。
- Agent 幂等 reconcile 和断线保留数据面。
- Noise/AES-256-GCM 注册及长期双向认证控制流。
- 节点密钥授权和定期吊销复查。
- 可配置心跳与 Controller 静默超时。

### Phase 3：策略——核心完成

- 用户额度的不限、累计总额、UTC 每自然月模型；两个方向分别展示并按合计计费。
- 月度额度只自动恢复本身造成的暂停；到期、线路撤销、手工暂停和策略违规不会被误恢复。
- 单条转发保留可选的独立累计上限。
- tc/IFB 上下行限速计划。
- 到期、pause、drain、force delete。
- durable usage outbox、幂等聚合与审计。
- 健康探测调度。

### Phase 4：跨节点——核心完成

- 共享 WireGuard Fabric。
- direct L3 和显式 GRE 计划。
- 入口 Service VIP、出口二次 DNAT/SNAT、策略回程。
- MTU、MSS clamp、rp_filter 预检查与回读验证。
- 节点本地 WireGuard 私钥。
- Owner 可在节点页建立或删除安全校验过的 WireGuard Fabric 对，线路表单只接受已连通的节点对。

### Phase 5：社区发布能力——首发范围完成，1.0.0 已通过双 VM 验收

已完成：

- 节点标签、调度、集群计划、分阶段 rollout 和 rollback 后端。
- 单 Controller 独占锁。
- SQLite 在线一致性备份、校验和安全恢复。
- Linux amd64/arm64 构建目标。
- 唯一 Owner、Tenant 账号、Argon2id 密码、会话 Cookie、CSRF、登录限流与管理审计。
- Owner 通过线路分配入口/出口节点、监听 IP/端口；通过租户策略分配协议、转发数、限速、配额、到期时间、内网目标权限和目标禁止 CIDR。租户转发写入及域名重解析时都由后端强制复核。
- Controller 安装默认只部署管理面；节点接入、节点配置、节点连接、线路创建和转发创建是可恢复的顺序流程，不要求安装时猜测第一台节点。
- Tenant 被禁用、到期或策略收紧后，Controller worker 会把既有不合规转发改成 paused；策略放宽不会自动恢复，必须人工复核后 Resume。
- 管理 API 的转发创建、查询、修改、Pause/Resume、Drain/Force 删除，并接入 cluster plan、Desired State、ACK 与最终清理。
- 节点列表和一次性安装命令 API；Agent 可原子安装自身、固定 Controller 公钥、注册并写入 systemd 服务。
- React/TypeScript 管理界面、真实 API 适配、Owner/Tenant 导航裁剪、用量页、系统状态和在线备份。
- 当前账号密码修改、Owner 重置 Tenant 密码，以及服务停止后的本地 Owner 密码恢复；密码变化会撤销该账号全部现有会话，离线恢复还会写入审计。
- 节点监听 IP 作为 cluster plan 清单管理，面板只允许从对应节点的清单内选择。
- Owner 先创建直连线路或中转线路，再将线路分配给租户。Tenant 创建转发只需选择线路、协议、目标地址（或域名）和目标端口；节点绑定 IP 由线路确定，入口端口从线路池自动分配且可在池内修改。
- 自动端口按“入口 IP + 端口”全局占用检查，TCP/UDP 共用同一自动端口；创建操作受串行计划变更锁保护，端口池耗尽会返回明确提示。
- Tenant 的线路 API 不返回节点 ID、节点名称、出口路径、绑定 IP、端口范围或底层承载信息；转发 API 只返回该租户自己的公开访问 endpoint 与目标，不返回节点拓扑。
- 新租户默认只能使用公网 IPv4 目标；RFC1918 私网必须由 Owner 为该租户显式开启，系统保护网段始终不可放行，管理员禁止 CIDR 在此基础上继续收紧。域名每次解析出的地址都重新执行同一策略。迁移会保留旧租户原有的私网访问行为，Owner 可逐户审查并关闭。
- 租户级总限速和累计额度会同步为 Desired State 用户策略；每月额度由 Controller 使用 UTC usage batch 执行，单条转发仍可选择更严格的独立累计限制。
- Owner 可永久吊销节点身份和未使用注册 token；节点永久离线且不再承载转发时，面板提供“只吊销身份”入口并明确说明不会清理远端 Agent、文件或内核规则。面板安装命令默认启用节点连接能力。
- Controller 受限 systemd 单元、同机 Nginx 反向代理样例、Linux amd64/arm64 签名打包脚本和 GitHub Releases 稳定资产别名；安装器默认使用正式 HTTPS 地址，并在改动发行文件前检查 8443、9443、8080 或现有自定义端口。
- 注册请求严格拒绝未知字段及尾随 JSON，并限制同时握手连接数；登录端同时限制 Argon2 计算并为来源窗口设置内存上限。节点吊销覆盖旧密钥、未使用 token 和已连接节点的定期重鉴权。
- Owner 可按节点独立拦截 HTTP、HTTPS、SOCKS 和 TLS；Tenant 看不到设置且后端拒绝其修改。规则不按端口封禁，随机 AES 流量已在 network namespace 中验证可正常通过。
- Owner/Tenant 可对自己有权查看的 TCP 转发手动执行一次“检查目标”，显示建连耗时；没有点击时 Agent 不产生诊断连接，也不会执行带宽测速。UDP 不显示检查入口。
- Owner 可从节点详情在线升级或安全卸载 Agent；网页升级只派发给具备已签名升级能力的 Agent，卸载会检查同步状态和转发占用，先完成空配置 ACK，再删除 Agent 并永久吊销节点身份。
- Controller 一键节点接入和网页升级都固定使用发布者提供的 Ed25519 公钥，不再以 Controller 身份派生一个无法验证独立发行包的公钥。
- Controller 默认忽略反向代理传入的 `X-Forwarded-For` 和 `X-Real-IP`，避免伪造审计来源或绕过按 IP 登录限流。只有在本机反向代理明确覆盖客户端头后，才可启用 `--management-trust-proxy-headers`。

后续项（不阻塞 1.0.0）：

- Webhook 告警和正式 OpenAPI 契约。
- IPv6、多目标 failover。
- 维护模式、网页恢复备份、审计哈希链和自动 Noise 静态身份轮换不进入 1.0.0：前两项已有安全的 systemd/离线 CLI 运维路径，后两项会明显增加恢复与兼容风险，当前规模下收益不足。以后只有出现明确运维需求或威胁模型变化时再单独设计。
- 公有云全新安装、Ubuntu 20.04/22.04 兼容矩阵及高吞吐、p99、长时间稳定性验收。

多 Controller 已从目标中删除，不属于任何后续阶段。

### 2026-08-24 2.0.0 后端候选与 UX 状态模型——实现完成，尚未发布

- 信息架构：公开业务模型固定为 Node → Line → Forward；ReceiveBinding、Placement、Operation 和 CleanupTask 只作为后端实现对象。Tenant 的线路和转发响应不再暴露节点拓扑、绑定地址、故障域、 generation 或 plan revision，只交付 `access_endpoint`。
- 地址模型：Agent 在 Hello 和 heartbeat 中上报 IPv4、接口、scope 与默认路由。Node 保存“允许用于线路的地址”，Line 分离 `bind_address` 与 `access_host`；Controller 校验绑定地址确实由对应 Agent 观测，NAT、上游 nftables 或反向代理场景不再要求用户把内网接包地址当成客户端连接地址。
- 调度与编辑：节点角色默认同时具备 ingress/exit，故障域默认 `default`，容量默认 1000。已提交 placement 在节点仍满足原 selector 时保持粘性；节点的准入配置可在承载业务时修改并只影响新任务。Forward 的入口端口可在原 Line 端口池内修改，复用 placement 并原子生成完整 Desired State。
- 删除状态机：force delete 直接从活动计划移除 Forward，并创建按节点持久化的 CleanupTask；发布清理不再经过普通 scheduler。离线节点不阻塞 UI 删除，重连后继续收到 tombstone；ACK 聚合完成后才释放端口。DELETE 幂等，`GET /api/v1/operations` 提供长期状态，Owner 可显式 abandon 并留下审计。drain 到期由 Controller worker 转入同一清理链路。
- 状态母版：Node、Line、Forward、Operation 和 `GET /api/v1/summary` 使用统一的 desired/sync/node/reachability/operation 五个状态轴，并返回后端权威的 allowed actions 与 blocked reasons。状态投影会完整分页读取节点；任何节点、placement 或线路读取错误都会明确失败，不再把空结果伪装为 `in_sync`。
- 策略原子性：节点 HTTP、HTTPS、SOCKS、TLS 拦截作为一个完整策略对象写入同一 plan revision；API 同时返回 desired 与 applied 策略及同步状态，供前端实现“本地连续编辑、一次保存、等待整组 ACK”。受支持的 Agent 暂时离线时也可保存期望策略，重连后自动应用；只有 Agent 版本不兼容时才明确拒绝。
- 协议与存储：Desired State 升级为 schema 6，新增 CleanupTask；SQLite migration 008 增加节点观测地址、支持 schema、线路 `access_host`、操作和清理表。新 Agent 兼容 schema 1～6；旧 Agent 收到 v6 清理任务时被明确标记 `upgrade_required`，不会返回模糊调度错误。因此生产升级顺序固定为 Agent-first，再升级 Controller。
- Linux 验证：Ubuntu 24.04 / Linux 6.8 / Go 1.25.14 上，最终 `go test ./... -count=1`、`go test -race ./... -count=1`、`go vet ./...`、Linux amd64/arm64 `go build ./cmd/...` 全部通过。`govulncheck ./...` 的代码可达和导入包漏洞均为 0。候选 Agent 的 nft/conntrack 生命周期、协议拦截及 tc 双向限速 namespace 测试通过；tc 实测约 1.83/2.88 Mbps，对应 2/3 Mbps 目标。
- 兼容验证：从正在运行的 1.1 Controller 创建一致性备份，在隔离临时目录使用候选二进制 restore，并连续执行两次 migrate 均成功；原 1.1 Controller 服务始终保持 active，未被候选版本替换。
- 交付边界：本节只证明后端源码、Linux 数据面和旧库迁移候选可用。该时点 v2.0 前端尚未适配新契约，候选 Controller/Agent 尚未做真实滚动升级、真实浏览器全链路和生产部署，因此不能据此创建或公开 v2.0 Release。

### 2026-08-25 2.0.0 前后端收口——代码候选完成

- 前端契约：Node、Line、Forward、Operation 和 Summary 已直接消费后端权威状态母版；客户端访问地址与节点接收地址分离，运行中转发可改入口端口，协议拦截使用本地草稿与一次原子提交，立即删除和平滑删除进入可追踪 Operation。
- 信息架构：Owner 维持“概览 → 节点 → 线路 → 转发 → 租户”，Tenant 以“我的转发”为首要入口；节点连接保留在节点模块，故障域、角色和容量进入高级设置，Operation 只作为后台任务记录。
- 结合方式：`hack/build-release.sh 2.0.0` 会在同一次发行构建中测试并编译 Go 后端、构建 `web/dist`，再把双架构 Controller/Agent、Web、安装器、部署样例、migration 和版本文件封装到同一签名归档；不存在需要人工拼接的第二套前端包。
- 收口修正：协议策略草稿固定开始编辑时的 `resource_version`，轮询得到新对象后不会借用新版本静默覆盖并发配置；旧 Agent 无法执行 Cleanup 时，Operation 直接投影为终态 `upgrade_required`，而不是长期显示为含糊的普通失败。
- 代码验证：前端 13 个测试文件共 47 项通过，TypeScript 与 Vite 生产构建通过；管理 API Go 包编译与单元测试通过。Vite 主 chunk 约 627 KB 的性能提示仍为非阻塞项。
- 生产前端：Mock 适配器只在本地开发构建中动态加载；生产构建强制使用真实 API，发行脚本会扫描并拒绝包含演示账号、地址或 Mock 数据的 Web 产物。
- Controller 外挂管理脚本：根目录 `install.sh` 可直接下载后交互运行，自动区分全新安装与安全升级；升级会拒绝可识别的版本降级，只应用用户明确传入的配置覆盖，先保存独立备份，再停服务、离线迁移、启动并健康检查，任一步失败都会恢复旧二进制、Web、数据库、配置和原服务状态。脚本也支持运行中或停机状态导出备份到指定目录，以及从指定文件恢复；备份包含 Controller 身份密钥，始终按私密文件处理。
- 发行校验：安装器除了外层 SHA-256，还使用内置固定 Ed25519 公钥验证 `.sha256.sig`，不再信任与归档同源下载但未签名的校验文件。
- 验证边界：本轮按发布者决定不再启动 VM，不做真实 Linux 服务、1.1 → 2.0 滚动升级、真实浏览器后端会话或公网转发复测。此决定只取消发布前演练门槛，不改变下文 Agent-first 的生产升级顺序，也不把未执行项记为通过。

### 2026-08-23 1.1.0 品牌统一与首发验收——通过

- 命名边界：Web 标题与文案、Go module、protobuf package、Controller/Agent 命令和文件、systemd 服务、用户与组、SQLite、配置/状态/运行目录、环境变量、nftables table/mark、发行归档与稳定别名全部统一为 L4Way。源码只保留两个不可变的历史密码学域分离标识，用于保证签名格式稳定；它们不是用户可见品牌、文件名、服务名或配置项。
- 自动验证：Ubuntu 24.04、Linux 6.8、Go 1.25.14 下 `go test ./... -count=1`、`go test -race ./... -count=1`、`go vet ./...` 全部通过；`govulncheck ./...` 的代码可达漏洞和导入包漏洞均为 0。前端 11 个文件 37 项测试、TypeScript 与 Vite 生产构建通过，`pnpm audit --prod --audit-level moderate` 为零已知漏洞。Vite 仅保留主 chunk 约 614 KB 的性能提示，不影响正确性。
- Linux 数据面：TCP/UDP 的创建、Pause、Resume、Drain、Force 与 Delete namespace 验收通过；HTTP、HTTPS、SOCKS、TLS 拦截与随机 AES 不误拦截通过；tc/IFB 的 TCP 上下行和 UDP 上传限速验收通过。Windows 只承担源码编辑、浏览器与私钥原地离线签名，没有运行项目测试、服务或数据面。
- 发行安全：`1.1.0` 使用的历史 Ed25519 公钥为 `45Kf45DQwrlSjL/RngyQBBG1aPHwFCoyoXozcME5PGQ`。在 `2.0.0` 全新部署前已明确轮换为 `vhD4NhiiZ8KFoiXlYLwvxKhGlliB70bUPCJ6UFDGX0U`；新的私有发行身份仅保存在维护者机器的固定密钥目录，不进入仓库、缓存或测试环境。`2.0.0` 的安装器、Controller 节点发行配置、GitHub Repository Variable 与签名资产必须统一使用新公钥。
- 安装逻辑：第二台 VM 的真实 Controller-only 干净安装发现并修复了“默认签名公钥导致空 URL 配置被误判为一键接入已启用”的启动失败。修复后纯 Controller 安装会让 installer URL、release URL 和 signing public key 同时为空；服务为 active/enabled，运行用户为 `l4way-controller`，数据库、身份、systemd、Web 与发行二进制均落在 L4Way 路径，安装文件与发行包逐字节一致，近期日志无 ERROR、FATAL 或 panic。
- 发布结论：当前首发范围内没有遗留 P0/P1 或已知安全阻塞，可以提交 `v1.1.0` 并准备 GitHub Release 草稿。Release 工作流只创建 draft，不自动公开；最终公开动作仍需人工确认并点击 `Publish release`。

### 2026-08-23 1.0.0 最终功能验收（品牌统一前）——通过

- 环境：`192.168.121.135` 运行 Controller 与 node-a，`192.168.121.136` 运行 node-b3 和目标服务，均为 Ubuntu 24.04。Windows 只用于源码编辑和浏览器显示，没有运行项目测试、服务或数据面。
- 构建与安全：Go 1.25.14 下 `go test ./... -count=1`、`go test -race ./... -count=1`、`go vet ./...`、namespace 数据面脚本、前端 11 个文件 37 项测试、TypeScript 与 Vite 生产构建均通过。`govulncheck ./...` 的代码可达漏洞和导入包漏洞均为 0；依赖模块中存在但代码未调用的报告项为 15 个。`pnpm audit --prod --audit-level moderate` 为零已知漏洞。Vite 仅提示主 chunk 约 614 KB，不影响正确性，后续可按真实加载性能再拆分。
- 签名发行：生成带版本名归档、`.sha256`、`.sha256.sig`、`.sha256.pub` 和稳定安装器；归档外层 SHA-256、签名、公钥和包内四个 Linux amd64/arm64 静态二进制清单均校验通过，第二台 VM 又经独立 HTTPS 下载复验。该轮使用的是内部候选签名身份；`1.0.0` 未公开发布，正式首发公钥在 `1.1.0` 验收中固定。
- 安装与升级：安装器在第二台 VM 的 `127.0.0.1:8080` 被临时占用时，在下载或改动发行文件之前明确失败，原 Controller 状态不受影响。既有 Controller 原位升级会强制收敛 Web 根目录，避免二进制已升级但仍加载旧 RC 页面。Controller、node-a、node-b3 均运行 `1.0.0`，安装后的 Controller/Agent 二进制和 Web 首页与发行包逐字节一致；node-a generation `17/17`、node-b3 generation `3/3`，systemd 服务在线且升级后日志无 ERROR、FATAL 或 panic。
- 生产数据库权限：旧 `e2e-tenant` 经迁移保留 `allow_private_targets=true`，新建测试租户默认值为 `false`。新租户访问 `192.168.121.136` 被后端以 403 拒绝，伪造非零监听端口被以 `forbidden_field` 和“监听端口由系统自动分配”拒绝；租户访问节点或租户管理 API 均为 403，线路响应中的节点、入口 IP、端口池和租户分配泄漏字段为 0。`limit=1` 的两个相邻租户页返回真实 `total=2` 且记录不同；旧 `/api/v1/tunnels` 为 404。临时租户最终禁用且没有转发，线路分配已恢复。
- 数据面：升级后直连 TCP、直连 UDP、中转 TCP、中转 UDP 各 20/20 精确往返。随后 Controller 完整停止 10 秒，从第二台 VM 连续发送的四条路径各 60/60、合计 240 次请求全部成功；Controller 恢复后服务在线、节点重新收敛。该结果证明 last-known-good 连续性，不等于公网吞吐上限。
- 恢复：升级前后均创建了单文件备份；最终备份 SHA-256 为 `000e1ff6f5c2f1c5905885f07d7a5207191d0a4b7277bb6d63ce5a02a3ba9a9b`。该备份在隔离目录恢复后数据库和 Controller 身份均完整，身份与在线实例一致；迁移、Owner 离线密码恢复、现有 Owner 会话撤销和恢复后再次备份全部成功。针对在线生产数据库执行 Owner 恢复会因 Controller 单实例锁而被明确拒绝。
- 浏览器与 UX：Owner 真实页面的导航顺序为“概览、线路、转发、节点、租户、流量、审计、设置”，账号入口只叫“账号”；线路、租户分页、节点版本/同步、旧租户内网权限开启、新租户默认关闭均与 API 一致。390×844 视口没有横向溢出，桌面与移动导航都可用。Tenant 真实登录后只显示“我的转发、流量、账号”，直接访问节点管理显示明确无权限页；新建转发只要求线路、协议、目标地址和目标端口，不出现监听端口、节点拓扑或 Owner 高级字段。Owner 与 Tenant 两个浏览器会话的控制台错误和警告均为空，一次性回环 Cookie 通道在验收后关闭。
- 结论：当前首发范围内没有遗留 P0/P1 或已知数据安全阻塞。由于随后执行完整品牌统一，`1.0.0` 只作为内部功能基线保留，没有作为正式公共版本发布；正式发行从 `1.1.0` 开始。真实公网域名与 HTTPS 反向代理首装、24 小时以上 soak、高 PPS/CPS/吞吐与 p99、Ubuntu 20.04/22.04 矩阵仍需由实际生产发布流程完成，本文不把这些外部边界声称为已验证。

### 2026-08-22 RC.12 两 VM 发布候选验收——Owner/Tenant、管理面与数据面通过

- 环境：`192.168.121.135`（Controller + node-a）和 `192.168.121.136`（node-b3），所有项目构建、竞态检测和数据面测试均在 Linux VM 执行；Windows 只承载源码编辑。
- 发行：Go 基线为 1.25.14；构建脚本完成 Go 全量测试、Linux amd64/arm64 Controller/Agent、前端 11 个文件 36 项测试和 Vite 生产构建。RC.12 的归档、SHA-256、Ed25519 签名和公钥均作为同名发布文件提供；公钥文件、外层哈希和包内四个二进制清单均从第二台 VM 经受信任 HTTPS 复验。RC 公钥只服务于内部候选验收，没有作为公共信任根发布。
- 版本：Controller、node-a、node-b3 均运行 `rc.20260822.12`；node-a generation `17/17`，node-b3 generation `3/3`。Controller 先在线备份，再保留旧二进制和环境配置后事务化切换；Agent 按 node-b3、node-a 顺序完成已签名滚动升级。
- 数据面：RC.12 升级后，从第二台 VM 作为外部客户端复验直连 TCP、直连 UDP、中转 TCP、中转 UDP，各 20/20 精确往返。此前最终直连和中转 TCP/UDP 各 100/100；并发压力轮次共 2,000 次 TCP 与 10,000 次 UDP 全部成功，直连/中转 TCP p95 分别约 25.05/25.93 ms，UDP p95 分别约 6.62/6.66 ms。该结果是虚拟机内的中等压力功能基线，不等于公网吞吐上限。
- 连续性：Controller 完整离线 6 秒时，直连和中转既有 TCP 各 80/80 次收发无失败；入口与出口 Agent 同时重启时，两条既有 TCP 各 120/120 次收发无失败，节点随后从 last-known-good 自动对账并重连。
- 生命周期：真实 plan revision 完成回滚与恢复；Force 删除后 nft/conntrack/VIP 路由无残留。在线备份下载后在隔离目录恢复，SQLite `integrity_check=ok`，恢复的 Controller 身份哈希与在线实例一致。
- 节点维护：错误签名升级被拒绝且旧二进制不变；被线路/Fabric 使用的节点卸载返回 `node_in_use`。解除依赖后，RC.6 首次真实验证已确认 Agent 二进制、systemd 单元、`/var/lib/l4way-agent`、WireGuard 接口和 `inet l4way` 表全部删除，身份永久吊销；随后使用新的短时命令以 node-b3 重新接入并恢复完整中转。RC.8 进一步消除了成功自重启/卸载产生的假 ERROR，幂等自升级日志复验无错误。
- 边界修正：中转 UDP 的目标若正是出口节点自身监听 IP，内核回程 tuple 无法可靠匹配入口 NAT；管理 API 现在以 `relay_udp_local_target` 明确拒绝。独立 network namespace 目标 `172.31.255.2:19080` 的 TCP/UDP 中转均通过。
- 浏览器：经用户明确授权，Owner 会话通过一次性 loopback SSH 通道交给本地测试浏览器，通道随后关闭。Owner 的 10 个主要路由在 390 px 视口下均无横向溢出，桌面转发表也无文字重叠；节点版本、节点连接审计文案和响应式表格均用真实数据验证。Tenant 使用独立测试登录验证了只显示已分配线路、空表单中文校验、Owner 专属路由拒绝访问，以及转发、流量、账号三个合法页面的移动布局。两个角色的浏览器错误日志均为空。
- UX 修正：节点、线路、转发、租户、流量和审计表格在窄屏转为同一语义表格的字段标签卡片，不维护重复 DOM；编号和地址可完整辨识，状态徽标不再逐字换行。审计把内部 action/resource 转为可读中文。真实 Tenant 空表单暴露的 `Expected number, received nan` 已修正为“请输入目标端口”，并补自动化回归断言。
- 安全：Go 1.25.14 下 `go test ./...`、`go test -race ./...`、`go vet ./...` 和最终 `govulncheck ./...` 通过，代码可达漏洞为 0；`pnpm audit --prod --audit-level moderate` 返回零已知漏洞。Owner/Tenant API 的对象级权限、拓扑脱敏、用量范围和越权 403 已用真实会话验证。
- 尚未声称通过：公有云正式 HTTPS 域名下的首次安装、24 小时以上 soak/高 PPS/CPS/吞吐与 p99，以及 Ubuntu 20.04/22.04 兼容矩阵。

### 2026-08-05 线路、权限与统计收口——通过自动验证

- 所有新转发必须选择线路；无线路旧记录在预发布升级中被安全清理，不再提供旧手动模式。
- 租户策略改为“公网默认允许、私网显式授权、禁止列表继续收紧”；系统保护网段始终拒绝。`max_forwards = 0` 表示不限数量。
- 租户不能经由手工 API 写入管理员专属的单转发限速、配额或到期时间；创建会拒绝，更新会保留管理员已有设置。
- 用量 API 明确返回账号或全平台范围；租户不接收节点或其他租户明细，Owner 可查看按租户、线路、节点和转发的细分。
- 后端全量 `go test ./...`、前端 Vitest 35 项测试、TypeScript 检查和 Vite 生产构建通过。

### 2026-08-08 使用动线与运维收口——通过自动验证

- Controller 安装默认不预置节点；面板总览按“安装 Controller → 接入节点 → 配置节点 → 建立节点连接 → 创建线路/转发”给出下一步，节点未配置前不会进入线路候选。
- Owner 可在节点页建立双向 WireGuard Fabric；中转线路和转发表单只显示实际已连接的入口/出口组合，不再允许“先填线路、后补连接”的无效状态。
- 租户额度支持不限、累计总额、UTC 每自然月；流量页、趋势提示和所有明细均同时返回 `客户端→目标`、`目标→客户端` 与合计。月度额度的自动恢复有持久 period marker 覆盖。
- 设置页会先显示备份是否已配置，避免管理员在未配置目录的部署上点击后才得知失败；一键接入和网页升级共用明确的发行签名公钥。

### 2026-08-05 上线前自动安全检查——通过

- 后端全量 `go test ./... -count=1`、`go vet ./...` 与官方 `govulncheck` 通过；后者未发现代码可达漏洞。
- 前端 Vitest 32 项测试、TypeScript 检查与 Vite 生产构建通过。
- 生产前端依赖已升级至 React 19.2.8 与 React Router 8.3.0；`pnpm audit --prod` 返回零已知漏洞。
- 新增覆盖：无效目标 CIDR 被前端拦截、旧 Agent 不具备已签名升级能力时网页升级被拒绝、固定发行签名公钥不能被隐式替换、错误签名发行包不会进入安装阶段。
- 此检查不替代 Linux 公网主机的首次安装、签名发行包和真实 nft/tc/WireGuard 数据面验收。

### 2026-07-23 两 VM Beta 验收——完成

- 环境：`192.168.121.135`（Controller + node-a）和 `192.168.121.136`（node-b），Ubuntu 24.04.3 LTS，Linux 6.8。
- 安装：Owner 登录后由管理 API 生成一次性 Agent 安装命令；两个节点均完成 Noise 注册、systemd enable/start、能力和独立 WireGuard 公钥上报。
- 数据面：namespace 自动验收通过；真实 VM 的直连和 WireGuard 跨节点 TCP/UDP 均通过。最终计划 revision 16、0 告警，node-a generation `17/17`、node-b `1/1`。
- 生命周期：Pause 同时阻断已有和新增连接；Resume 恢复；Drain 保留旧连接到截止时间并拒绝新连接；Force 重置旧连接、清理 conntrack，最终无残留规则或 tc class。
- 离线恢复：Controller 停止时四条既有 TCP/UDP 路径继续工作；两个 Agent 重启后分别从 generation 17 和 1 的 last-known-good 恢复并自动重连。
- 计量与限速：Controller 聚合 L3 TCP/UDP 用量；临时 veth 上的 1 Mbit 双向 HTB/IFB 实测 512 KiB 用时 4.752 秒，删除后 HTB class 清空。
- 安全：9443 抓包未发现 TLS ClientHello；一次性 token 复用失败，已吊销节点不能重新签发；8080 仅 loopback；Controller、Agent 和 WireGuard 私钥文件均为 0600。

### 2026-08-01 节点协议拦截验收——完成

- 管理面：Owner 节点详情提供 HTTP、HTTPS、SOCKS、TLS 四个开关；Tenant API 修改返回 403，节点列表也不向 Tenant 暴露策略。
- 数据面：Ubuntu 24.04、Linux 6.8、nftables 1.0.9 的隔离 network namespace 实测通过。HTTP、HTTPS CONNECT/ALPN、SOCKS4/5 和 TLS ClientHello 分别被拦截；相同节点策略下的随机 AES 样本全部正常转发。
- 工程验证：Go 全量测试通过；React 9 个测试文件共 29 项通过；TypeScript 与 Vite 生产构建通过。
- 管理面：真实 Owner/Tenant RBAC、授权内转发、越权 403、SQLite 在线备份与隔离恢复、单 Controller 独占锁、SPA 同源静态资源均通过。
- 构建：Linux VM 内全量 `go test ./...` 通过，Linux amd64/arm64 Controller 和 Agent 静态交叉构建通过，Web 生产构建通过。
- 本轮修复：Controller identity store 的 Go 编译错误；Ubuntu 24.04 `tc -force` 对幂等 qdisc 清理错误和 HTB warning 的兼容处理。修复后未出现新的 Agent ERROR。
- 节点维护：HTTPS 下载与双层 SHA-256、升级成功/回滚、卸载清理、systemd 单元校验和最后节点退出计划均有 Linux 自动化覆盖。

## 6. 仓库结构

    cmd/l4way-controller/          Controller CLI
    cmd/l4way-agent/               Linux Agent CLI
    proto/l4way/control/v1/        Protobuf 控制协议
    gen/control/v1/               生成的 Go gRPC 类型
    internal/securechannel/       Noise、X25519、AES-GCM 记录层
    internal/controller/store/    SQLite、migration、outbox、计划状态
    internal/controller/archive/  单文件一致性备份与恢复
    internal/controller/instance/ 单 Controller 独占锁
    internal/controller/iam/      Owner/Tenant、Argon2id、授权策略
    internal/controller/management/ 管理 HTTP API、Cookie/CSRF、审计
    internal/controller/enrollment/ 节点注册服务
    internal/controller/control/  gRPC 流、snapshot、ACK、用量
    internal/agent/enrollment/    节点密钥生成、注册和身份固定
    internal/agent/serviceinstall/ Agent 原子复制与 systemd 单元
    internal/agent/controlclient/ 出站控制流、重连和定期上报
    internal/agent/               reconcile、pending、LKG
    internal/dataplane/nft/       nft 编译、预检查、原子提交
    internal/dataplane/tc/        tc、HTB、fq_codel、IFB
    internal/dataplane/fabric/    WireGuard/L3/GRE 和策略路由
    internal/dataplane/conntrack/ force delete 清理
    internal/meter/               counter baseline 和增量
    internal/health/              健康探测引擎
    internal/cluster/             调度、rollout 和 rollback
    web/                          React、shadcn/ui、TypeScript 管理界面
    deploy/                       Controller systemd、环境变量和 Nginx 样例
    examples/                     Desired State 和 cluster plan 示例
    hack/netns-test.sh            Linux namespace 手动验收
    hack/build-release.sh         Linux 测试、双架构构建和 Beta 打包

### 6.1 管理 API（当前实现）

所有响应使用 `{"data": ...}` 或 `{"error":{"code":"...","message":"..."}}`。登录后使用 HttpOnly `l4way_session` Cookie；写操作还必须把可读的 `l4way_csrf` Cookie 值放进 `X-CSRF-Token` 请求头。Web Console 必须与 API 同源并为 fetch 开启 credentials。

- `POST /api/v1/auth/login`、`POST /api/v1/auth/logout`、`GET /api/v1/auth/me`
- `POST /api/v1/auth/password`
- `GET/POST /api/v1/tenants`
- `GET/PATCH /api/v1/tenants/{tenantID}`
- `POST /api/v1/tenants/{tenantID}/password-reset`（Owner only）
- `GET/PATCH /api/v1/tenants/{tenantID}/policy`
- `GET /api/v1/summary`（角色裁剪后的权威概览、精确计数、注意事项和可执行动作）
- `GET/POST /api/v1/lines`、`GET/PATCH/DELETE /api/v1/lines/{lineID}`（Owner 管理分离的 `bind_address`/`access_host`、端口容量和租户分配；Tenant 只读取已分配且允许新建的线路名称、公开访问地址和可用状态）
- `GET/POST /api/v1/forwards`
- `GET/PATCH/DELETE /api/v1/forwards/{forwardID}`（PATCH 可在原线路端口池内修改入口端口；DELETE 支持 drain/force 且重复请求幂等）
- `POST /api/v1/forwards/{forwardID}/tcp-check`（按需执行一次 TCP 连通检查）
- `GET /api/v1/operations`、`POST /api/v1/operations/{operationID}/abandon`（持久化删除/清理状态；abandon 仅 Owner）
- `GET /api/v1/nodes`
- `POST /api/v1/nodes/install-command`（Owner only）
- `DELETE /api/v1/nodes/{nodeID}`（Owner only，仅删除从未接入的待处理节点）
- `PATCH /api/v1/nodes/{nodeID}/configuration`（Owner only；角色、允许绑定 IPv4、故障域和容量；承载业务时也可修改准入配置）
- `PATCH /api/v1/nodes/{nodeID}/protocol-blocks`（Owner only；四项策略整体原子保存）
- `POST /api/v1/nodes/{nodeID}/revoke`（Owner only，不可逆吊销节点身份）
- `POST /api/v1/nodes/{nodeID}/upgrade`、`POST /api/v1/nodes/{nodeID}/uninstall`（Owner only）
- `GET/POST /api/v1/fabric-links`、`DELETE /api/v1/fabric-links/{id}`（Owner only；安全的 WireGuard 节点对）
- `GET /api/v1/usage`
- `GET /api/v1/audit`（Owner only）
- `GET /api/v1/system/status`、`POST /api/v1/system/backup`、`POST /api/v1/system/backup/download`（Owner only）

Tenant 看不到其他租户的转发，也不能读取节点列表或线路拓扑。创建或修改转发时，Controller 后端重新检查线路授权、目标与配额，随后创建不可变 plan revision；前端的路由守卫和按钮显隐只用于体验。

节点 revoke 会立即阻止新的注册/控制连接，并在下一次授权复查时断开已有控制连接；它不能远程擦除一台已经离线或被攻陷主机上的 last-known-good 内核规则。发生主机失陷时仍需同时从 plan 移除节点，并在云防火墙或交换网络层隔离该机器。

## 7. 首次部署与手动验证

下面的手动命令用于理解组件边界；正式部署优先使用一键安装。1.1 的历史端到端验收使用 `192.168.121.135` 和 `192.168.121.136` 两台 Ubuntu 24.04 VM。2.0 后端候选仍只在这两台 VM 的隔离临时目录中完成源码、namespace、race 和旧库副本验证，没有替换它们当前运行的服务；其他发行版必须完成对应兼容验证后再纳入生产矩阵。

### 一键安装（推荐）

发布版本时，把以下五个文件放在同一个 HTTPS 下载目录；正式发行默认在维护者机器使用本地私钥构建并手动上传 GitHub Release，同时上传带版本名资产和 `l4way-linux.tar.gz` 稳定别名：

- `install.sh`
- `l4way-版本号.tar.gz`
- `l4way-版本号.tar.gz.sha256`
- `l4way-版本号.tar.gz.sha256.sig`
- `l4way-版本号.tar.gz.sha256.pub`

`hack/build-release.sh 版本号` 会生成归档和 `.sha256`。要同时生成签名，发布者在构建环境提供固定保管、位于仓库和缓存之外的发行 Noise 私钥路径：

    L4WAY_RELEASE_SIGNING_CONTROLLER_KEY=/secure/l4way-release/controller-noise.key \
      L4WAY_REQUIRE_RELEASE_SIGNATURE=1 \
      bash hack/build-release.sh 2.0.0

脚本会额外输出 `.sha256.sig` 及匹配的 base64 Ed25519 公钥；发布时只公布公钥和签名，绝不上传私有身份文件。GitHub Actions 的 Draft Release 工作流保留为可选的手动流程，只有维护者以后明确决定把私有身份存入加密 Actions Secret 时才启用；推送标签不会再自动触发缺少私钥的失败任务。安装器只接受 HTTPS 下载地址，先验证发行包 SHA-256 与固定公钥的 Ed25519 签名，再安装程序；安装中途失败会恢复原有二进制、systemd 单元、Web、配置和数据库。SQLite 数据库、Controller 密钥和 Agent 身份不会被无备份覆盖或删除。

可以像常见面板管理脚本一样，先把独立脚本下载到本机再交互执行：

    curl -fsSL https://raw.githubusercontent.com/playgenshin78/L4Way/main/install.sh -o l4way.sh && \
      chmod +x l4way.sh && sudo ./l4way.sh

打开后可选择安装/安全升级 Controller、导出备份、恢复备份、安装 Agent、环境检查或卸载。正式 Release 发布后，更稳定的脚本来源是 `https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh`；无论脚本从哪里取得，发行归档都必须通过固定 Ed25519 公钥验签。

非交互安装 Controller-only（默认通过 SSH 隧道访问面板）仍可使用管道方式。安装器已经固定正式发行 URL 和发布公钥，因此不需要手工拼接资产名：

    curl -fsSL https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh \
      | sudo bash -s -- controller

安装器会自动判断是否已有 Controller：没有数据时执行全新安装；已有完整数据库和身份时执行安全升级/修复。升级先导出独立备份，再短暂停止控制面、替换程序与 Web、离线迁移数据库并执行健康检查；失败自动回滚。Agent 在 Controller 短暂停机期间继续使用 last-known-good 转发。全新安装会初始化 SQLite 和唯一管理员，未提供密码文件时生成高强度初始密码并只显示一次。管理页面仍只监听 `127.0.0.1:8080`。

准备接入 Agent 时，再以可被节点访问的地址运行（首次安装时也可直接带上）。默认发布公钥已经固定；只有经过明确密钥轮换流程时才传入新的 `--release-signing-public-key`：

    curl -fsSL https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh \
      | sudo bash -s -- controller --public-host controller.example.com

这一步会保存一键节点接入和网页升级共同使用的公钥；没有该公钥，安装器拒绝把 Controller 标记为 Agent-ready，避免生成必然无法验签的命令。

安装 Agent 有两种等价方式：

1. 推荐：在面板“节点 → 添加节点”中复制完整命令，粘贴到目标 Linux 主机。命令会自动识别 amd64/arm64、下载安装包、校验并完成一次性接入。
2. 单独启动安装器：运行下面命令，再粘贴面板里的“接入码”。

       curl -fsSL https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh \
         | sudo bash -s -- agent --enable-fabric

运行 `bash install.sh doctor` 可检查依赖和服务状态。卸载默认保留数据；只有同时使用 `--purge --yes` 才会清除 SQLite 或节点身份。卸载 Agent 前应先在面板移除其转发并等待同步；为保证 Controller 断线时继续转发，单纯停止 Agent 不会主动清空 last-known-good 内核规则。

Owner 密码遗忘时没有远程恢复接口。必须先停止 Controller，再以服务账号修改同一数据库；密码文件只允许所属用户读，恢复成功会吊销该 Owner 的全部会话并写入审计：

    sudo systemctl stop l4way-controller.service
    sudo install -m 0600 -o l4way-controller -g l4way-controller \
      /安全路径/new-owner-password /var/lib/l4way-controller/.owner-recovery-password
    sudo -u l4way-controller /usr/local/bin/l4way-controller owner-reset-password \
      --database /var/lib/l4way-controller/l4way.db \
      --password-file /var/lib/l4way-controller/.owner-recovery-password \
      --yes
    sudo rm -f /var/lib/l4way-controller/.owner-recovery-password
    sudo systemctl start l4way-controller.service

### 7.1 Linux 前置条件

- root 或等价的 CAP_NET_ADMIN。
- nftables、iproute2、conntrack、wireguard-tools。
- 已开启 IPv4 forwarding。
- 测试机防火墙允许 Controller TCP 8443 和 9443。
- 若测试跨节点 WireGuard，允许所选 UDP 端口。

Controller 不是 Linux 数据面时可以运行在其他受支持环境，但正式自托管建议仍放在专用 Linux 主机或其中一台节点上。

### 7.2 初始化 Controller

在 192.168.121.135：

    sudo mkdir -p /var/lib/l4way-controller
    sudo l4way-controller key-init --dir /var/lib/l4way-controller
    sudo l4way-controller migrate \
      --database /var/lib/l4way-controller/l4way.db

创建唯一 Owner。密码文件只放一行，完成后删除：

    sudo install -m 600 /dev/null /tmp/l4way-owner-password
    sudo nano /tmp/l4way-owner-password
    sudo l4way-controller owner-init \
      --database /var/lib/l4way-controller/l4way.db \
      --username owner \
      --display-name Owner \
      --password-file /tmp/l4way-owner-password
    sudo rm -f /tmp/l4way-owner-password

启动：

    sudo l4way-controller serve \
      --database /var/lib/l4way-controller/l4way.db \
      --controller-key /var/lib/l4way-controller/controller-noise.key \
      --enroll-address :8443 \
      --control-address :9443 \
      --public-enroll-address 192.168.121.135:8443 \
      --public-control-address 192.168.121.135:9443 \
      --management-address 127.0.0.1:8080 \
      --management-plan-id edge-prod \
      --management-backup-directory /var/lib/l4way-controller/backups \
      --web-root /opt/l4way/web \
      --snapshot-poll-interval 5s \
      --ping-interval 30s \
      --auth-check-interval 30s \
      --heartbeat-timeout 95s

先在 `web/` 执行 `corepack pnpm install --frozen-lockfile && pnpm build`，再把 `web/dist` 的内容放到上例 `/opt/l4way/web`。`--web-root` 会让 Controller 在同一个管理监听端口提供 SPA 和 `/api/v1`；也可以不传该参数，继续由同机可信反向代理单独托管静态文件。管理监听仍限定 loopback，且默认忽略 `X-Forwarded-For` 与 `X-Real-IP`。只有反向代理已经覆盖客户端伪造头时，才在 Controller 加上 `--management-trust-proxy-headers`。正式浏览器访问保留 Secure Cookie；只有本机纯 HTTP 开发时才使用 `--management-cookie-secure=false`。

`--management-plan-id` 必须与要由面板管理的 cluster plan ID 一致。示例 `examples/cluster-plan.json` 的 ID 是 `edge-prod`；首次使用转发 API 前先按 7.5 发布该 plan。

第二个使用相同数据库/锁文件的 Controller 必须启动失败。

正式常驻部署可直接使用：

- `deploy/systemd/l4way-controller.service`
- `deploy/l4way-controller.env.example`
- `deploy/nginx/l4way.conf.example`

先把环境样例复制为 `/etc/l4way-controller/l4way-controller.env` 并修改 Controller 可达地址和 plan ID，再安装 systemd 单元。Controller 服务账户只需要读写 `/var/lib/l4way-controller` 和 `/run/l4way-controller`；8443/9443 都是非特权端口，不需要 root。Nginx 只反代到 `127.0.0.1:8080`，并覆盖来源 IP 请求头。Nginx 的 HTTPS 只服务浏览器管理面，Agent 的 8443/9443 仍是 Noise/AES 密文而不是 TLS。

### 7.3 为节点生成一次性注册包

在 Controller 上分别执行：

    sudo l4way-controller token \
      --database /var/lib/l4way-controller/l4way.db \
      --controller-key /var/lib/l4way-controller/controller-noise.key \
      --node-id node-a \
      --enroll-address 192.168.121.135:8443 \
      --control-address 192.168.121.135:9443 \
      --out /tmp/node-a.enroll.json

    sudo l4way-controller token \
      --database /var/lib/l4way-controller/l4way.db \
      --controller-key /var/lib/l4way-controller/controller-noise.key \
      --node-id node-b \
      --enroll-address 192.168.121.135:8443 \
      --control-address 192.168.121.135:9443 \
      --out /tmp/node-b.enroll.json

注册包包含敏感的一次性 token，应通过可信方式分别复制到对应节点并在注册成功后删除。

正式面板流程更短：Owner 调用 `POST /api/v1/nodes/install-command`，Controller 返回一条短时、单次的完整安装命令。只需在 Linux 节点粘贴，脚本会下载并校验对应架构的 Agent，然后执行：

    l4way-agent install --bundle-base64 '面板返回的值' \
      --release-signing-public-key '发布者公钥' --enable-fabric

Controller 需要配置 `--node-installer-url`、`--node-release-url` 和 `--node-release-signing-public-key`（systemd 环境变量为 `L4WAY_NODE_INSTALLER_URL`、`L4WAY_NODE_RELEASE_URL`、`L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY`）才能生成完整的一键命令。安装器会原子复制二进制到 `/usr/local/bin/l4way-agent`，固定 Controller Noise 公钥和发行签名公钥，完成一次性注册，写入 `/etc/systemd/system/l4way-agent.service`，然后 enable/start。面板命令默认加入 `--enable-fabric`，允许 Agent 按 Controller 的 Desired State 管理 L4Way 自有的 WG/L3/GRE 接口和路由；它不会自动允许接管公网接口的 tc root qdisc。命令含有短时 token，可能进入 shell history；只在可信 root 终端粘贴，注册完成后 token 即失效。

### 7.4 注册并运行 Agent

node-a：

    sudo l4way-agent enroll \
      --token-file /tmp/node-a.enroll.json \
      --identity-dir /var/lib/l4way-agent/identity

    sudo l4way-agent run \
      --controller 192.168.121.135:9443 \
      --node-id node-a \
      --identity-dir /var/lib/l4way-agent/identity \
      --state-dir /var/lib/l4way-agent \
      --heartbeat-interval 25s \
      --usage-interval 10s \
      --reconcile-interval 15s

node-b 使用 node-b 注册包和 NodeID。需要跨节点时显式加 --enable-fabric；需要限速时再提供公网接口并显式允许 L4Way 接管 root qdisc：

    --public-interface ens33 --allow-tc-root-replace

不要在不了解现有 qdisc 所有权时开启该选项。

### 7.5 发布测试状态

面板管理 API 修改的是一个完整 cluster plan。先把示例中的节点、`listen_ips`、地址、Fabric 和目标改成实际值，再建立初始 plan：

    l4way-controller plan-validate --file examples/cluster-plan.json
    l4way-controller plan-apply \
      --database /var/lib/l4way-controller/l4way.db \
      --file examples/cluster-plan.json \
      --actor owner:bootstrap

Controller 的 `--management-plan-id` 必须与该文件的 `id` 相同。此后 Owner/Tenant 通过管理 API 创建的单目标转发会生成新 plan revision，并沿用现有 rollout/ACK/rollback 链路。

先在任意机器验证示例：

    l4way-agent validate --file examples/direct-desired.json
    l4way-agent render --file examples/direct-desired.json

发布时由 Controller 分配 generation：

    l4way-controller publish \
      --database /var/lib/l4way-controller/l4way.db \
      --file examples/direct-desired.json

示例中的 node_id、监听 IP、目标 IP 和接口必须先改成测试网络实际值。

### 7.6 Linux 验收点

- nft list table inet l4way 只看到 L4Way 自己的 table。
- TCP 和 UDP 都能通过监听地址访问目标。
- Pause 后新连接和已有连接都在目标时间内阻断。
- Resume 后新连接恢复。
- Drain 不再接受新连接，已有 TCP 连接能继续到截止时间。
- Force delete 后规则、conntrack、tc class 和路由无残留。
- 停止 Controller 后，已有数据面继续工作。
- 重启 Agent 后，从 last-known-good 自动恢复并重新连接。
- 篡改 Agent 固定的 Controller 公钥后，握手必须失败。
- 撤销节点密钥后，最迟在 auth-check-interval 后连接终止。
- 抓包不得出现 TLS ClientHello 或 X.509 证书；负载应是 L4Way Noise 握手和 AES-GCM 密文，但不把这一点当作伪装能力。
- 跨节点验证 WireGuard 路径、MTU/MSS、回程和节点掉线恢复。

自动 namespace 数据面验收：

    sudo bash hack/netns-test.sh

真实 VM 验收按上面步骤执行；当前收尾阶段遵循约束，Windows 只做源码编辑和静态检查，不在 Windows 执行构建、测试或数据面运行。

在 Linux 构建机生成 Beta 目录和归档：

    bash hack/build-release.sh beta.1

脚本会先运行 Go 与 Web 自动化测试，再构建 Linux amd64/arm64 Controller 和 Agent、打包已构建 Web、部署样例与本文档，并生成二进制及归档 SHA-256。输出已存在时脚本会拒绝覆盖。

## 8. 备份和无损迁移

网页在线备份继续保留。Controller 已经停机、面板无法访问或需要把文件直接保存到指定目录时，使用独立管理脚本：

    sudo ./l4way.sh controller-backup --backup-dir /backup/l4way

该命令在服务运行时使用 SQLite 一致性快照，不需要停机；服务已经停止时使用同一个命令导出，不会为了备份而执行 schema migration。输出文件权限为 `0600`，并同时包含数据库与 Controller 身份密钥。

从指定文件恢复时：

    sudo ./l4way.sh controller-restore \
      --backup-file /backup/l4way/l4way-controller-manual-时间.tar.gz \
      --backup-dir /backup/l4way

脚本会明确要求确认，先为当前状态再建一份安全备份，保留原服务启停状态，停止 Controller 后验证并恢复归档；启动或健康检查失败会自动恢复原数据库和身份。`--yes` 只用于已经审核过路径的非交互恢复。

底层 CLI 仍可在线或停机创建单文件备份：

    l4way-controller backup \
      --database /var/lib/l4way-controller/l4way.db \
      --controller-key /var/lib/l4way-controller/controller-noise.key \
      --out /backup/l4way-2026-07-22.tar.gz

将该 tar.gz 复制到新机器。为保证始终只有一个 Controller，先停止旧 Controller，再恢复：

    l4way-controller restore \
      --in /backup/l4way-2026-07-22.tar.gz \
      --database /var/lib/l4way-controller/l4way.db \
      --controller-key /var/lib/l4way-controller/controller-noise.key

restore 会：

- 拒绝覆盖已存在的数据库或密钥。
- 校验 manifest 和文件 SHA-256。
- 校验 Controller X25519 密钥对。
- 打开 SQLite 并验证/迁移 schema。
- 只有验证成功才安装目标文件。

恢复后用原 Controller key 启动新机器，因此 Agent 不需要重新注册。把 Controller 地址切到新机器后再关闭迁移窗口。

若 Controller 已完全停止且确认数据库已正常关闭，直接复制完整状态目录通常也可行；产品标准流程仍是 backup / restore，因为它能处理在线快照、密钥绑定和完整性检查。

### 8.1 从 1.1 升级到 2.0

v2.0 使用 Desired State schema 6，生产升级必须按以下顺序执行：

1. 用 1.1 Controller 创建并异机保存完整 backup，记录当前节点 generation、转发数量和关键业务探测结果。
2. 保持 1.1 Controller 运行，逐台把 Agent 升级到 2.0；新 Agent 仍支持 schema 1～5。每台升级后必须先从 Agent 本机版本和 1.1 面板确认它已重新在线、desired/applied generation 收敛，再继续下一台。1.1 不持久化 Agent 的 schema 清单，不能在这一步伪称已经从数据库确认 schema 6。
3. 任何承载业务的 Agent 仍离线或仍为旧版本时，不升级 Controller。否则 v2.0 的强制清理任务只能进入 `upgrade_required`，无法在该节点执行。v2.0 安装器会直接读取旧库中自首发即存在的 Agent 版本与最后心跳字段，自动阻止这种不安全升级；只有灾难修复才允许显式使用 `--skip-agent-check`。
4. 全部 Agent 就绪后，下载并运行独立 `install.sh`，选择“安装或安全升级 Controller”。脚本会自动完成升级前备份、停止旧 Controller、替换二进制与 Web、离线 migration、恢复服务及健康检查；失败时回滚。等待所有 Agent 重新连接，并在 2.0 节点状态中确认 `supported_schema_versions` 包含 6 后才允许新的管理变更。不要同时运行 1.1 和 2.0 Controller，也不要手工修改 SQLite。
5. 先验证 `GET /api/v1/summary`、节点观测地址、线路公开访问地址、所有节点 generation 和原有 TCP/UDP 转发；然后用非关键测试转发依次验证入口端口修改、协议策略整体保存、drain 和 force delete/operation ACK。
6. 观察期内保留升级前 backup。若必须回退，先停止 2.0 Controller，恢复完整 1.1 backup 和 1.1 Controller 二进制；不能只替换二进制而继续使用已经产生 schema 6 操作的数据库。2.0 Agent 可以继续接收旧 schema，因此通常不必先降级 Agent。

这套顺序只定义安全迁移方法，不代表当前仓库已经完成真实生产滚动升级。2026-08-25 决定不再把两 VM 演练作为 v2.0 Release 的前置门槛；因此首次生产切换必须严格按本节执行并保留回退备份，把实际运行中发现的问题作为后续补丁版本处理。

## 9. 安全与人工 Review

上线公网前建议进行一次独立安全 review，重点不是重新发明密码算法，而是检查实现边界：

- Noise 握手模式、方向密钥和 rekey 同步是否正确。
- Controller 公钥注册包的线下分发方式。
- 节点私钥、Controller 私钥和备份文件权限。
- token 生命周期、单次消费和重放。
- Argon2id 密码参数、登录限流、会话吊销、Cookie 属性和 CSRF 双提交校验。
- Owner/Tenant 对象级授权、目标 CIDR/端口/节点限制，以及策略变更后的既有转发处置。
- Agent 安装命令在 shell history 中的短时 token 暴露、二进制发行签名和升级回滚。
- 长度分帧、异常输入、资源耗尽和连接并发限制。
- 节点撤销、Controller 密钥轮换及灾难恢复流程。
- nft、tc、路由、conntrack 所有权边界。

当前采用标准 Noise + AES-GCM，而不是自定义裸 AES，这是必要的安全底线。它提供机密性、完整性和身份认证，但不代替主机安全、磁盘加密、密钥备份和防火墙。

## 10. 下一步

按当前产品定位，后续顺序为：

1. 由 `v2.0.0` 标签触发 GitHub Actions，使用固定发行身份完成全量测试、Linux amd64/arm64 构建、前端构建、SHA-256 和 Ed25519 签名，并只创建 Release draft。本轮只推送源码 commit，不创建该标签，也不创建 Release。
2. 检查 workflow 与资产集合后人工公开 Release；公开动作不自动执行。
3. 生产切换严格按 8.1 的 Agent-first 顺序执行，先做完整 backup，再逐台升级 Agent，最后迁移并替换 Controller；任何异常立即停止继续扩散并按完整 backup 回退。
4. 首次生产运行重点观察地址分离、入口端口修改、协议策略整组 ACK、force/drain Operation、离线节点补清理和 Owner/Tenant 脱敏；发现问题按 SemVer 发布 `2.0.x` 补丁。
5. 后续补公有云全新安装、Ubuntu 20.04/22.04 兼容矩阵、高 PPS/CPS、吞吐、p99 和至少 24 小时 soak。
6. 后续再补创建请求的持久化幂等键、正式 OpenAPI 契约和可选 Webhook 告警。

自定义 RBAC、多 Controller、企业告警矩阵、计费方向切换和流量倍率不是本产品当前方向。IPv6 和多目标 failover 属于明确的后续功能，不阻塞小范围开源发布。
