# 给接手这个仓库的人和 Agent

这份文档是**契约，不是笔记**。

它规定了这个项目不可动摇的部分、日常维护怎么做、以及你自己该把东西写到哪里。
读完再动手。

---

## 零、先读这一条：不要改写这份文档

**这份文档保持纯净。** 你做的任何改动、发现、踩过的坑、临时方案，都写进你自己的文件，
不要往这里塞，也不要重写它。

- 有新的工程约定要沉淀 → 写 `docs/notes/<日期>-<主题>.md`
- 有变更要记录 → 写 `CHANGELOG.md`
- 有内部决策和验收流水 → 写 `docs/internal/PROJECT.md`（该目录已 gitignore，不进仓库）

只有一种情况可以改这份文档：**第一节里某条约束被人明确推翻了**。那时改的是那一条，
并在 commit message 里写清楚是谁、为什么推翻的。除此之外，把它当只读的。

理由很直接：这份文档存在的意义是「下一个人不必重新推导一遍」。
一旦谁都能往里加自己的想法，它就退化成又一份没人读的杂记。

---

## 一、不可动摇的部分

这些不是偏好，是这个产品的定义。改动它们等于做另一个产品，不要顺手就动。

### 1. 一个部署只有一个 Controller

数据在一个 SQLite 文件里。不做多控制面、不做分布式共识。

这是有意的：它让「谁说了算」永远只有一个答案。代价是控制面单点，
换来的是整个系统没有脑裂状态需要推理。

### 2. Agent 通道不是 HTTP，也不伪装成任何东西

Controller 与 Agent 之间是 Noise Protocol（IK/NK + X25519 + AES-256-GCM + SHA-256）
承载的加密 TCP。**没有 TLS，没有证书，没有 SNI，不模仿 HTTPS。**

由此推出两条硬约束，任何时候都不要试图绕过：

- **接入地址只接受 IPv4 字面量。** 不收域名、不收 URL。域名意味着多一个能在最坏时刻
  失效的依赖，而且一旦挂在 CDN 或反向代理后面这条连接根本建不起来——报错还会指向
  完全无关的地方。
- **浏览器面板的 HTTPS 和这条通道无关。** 面板走 Nginx 反代终止 HTTPS 是另一回事，
  不要把两者混为一谈，更不要因为「都叫 443」就想复用。

这不是伪装协议。防火墙如果拦的是「所有不认识的 TCP」，它一样过不去，这是接受的代价。

### 3. 说真话的状态模型

每个资源在 API 层带五根轴：设定状态、配置同步、节点状态、目标可达性、后台任务，
外加 `allowed_actions` 和 `blocked_reasons`。

**界面不猜，后端说了算。** 由此推出：

- 一切写操作的语义是「已提交请求」，不是「已经生效」。生效与否由机器确认。
- 机器离线时，已生效的规则继续跑，界面照实说联系不上它——**不许假装一切正常**。
- 后端算出的具体拒绝原因必须一路传到用户眼前。前端的错误码映射表只是兜底，
  不许盖住后端的说明。（这条踩过：所有 `forbidden` 都被显示成一句笼统的
  「当前账号没有执行此操作的权限」，管理员看到只会更糊涂。）

### 4. 数据面只碰自己的东西

- nftables 只操作 `table inet l4way`，**从不 flush 全局 ruleset**
- conntrack 按「本条转发的目标 IP + 端口 + 协议」精确删除，不整表清空
- tc 会替换公网网卡的 root qdisc，因此**必须由 `--public-interface` +
  `--allow-tc-root-replace` 两个参数显式授权**，默认绝不启用

这几条保证 L4Way 可以和别的转发方案共存于同一台机器。不要为了省事去动全局状态。

### 5. 发行包必须验签

安装和网页升级都先校验 SHA-256，再用 **install.sh 里固定的那份 Ed25519 公钥**
验证签名。公钥硬编码在脚本里、不从网络取——这是整条信任链的锚点。

私钥只存在维护者机器上，**永远不进仓库、不进缓存、不进 CI 变量**（除非维护者
明确决定改用 Actions Secret）。

### 6. 破坏性的事，先说清楚再做

卸载默认保留数据。删库和删身份要 `--purge --yes`。停 Agent 不主动清内核规则
（那是为了 Controller 断线时转发还能继续，不是 bug）。

---

## 二、维护怎么做

### 分支与提交

- **一条真主线：`origin/main`。** 干完必须推，哪怕只推分支。**不推 = 没发生。**
  （踩过：本地 main 比远端新 12 小时且从未推送，GitHub 上挂着的一键安装是坏的，
  谁都不知道。）
- **谁都不直接推 main，一律走 PR。** 不是为了流程好看，是为了人类有个地方看 diff。
- **分支名带 agent 前缀**：`claude/xxx`、`codex/xxx`。出问题知道找谁复盘。
- 用了 git worktree 的，**收尾时必须把主检出也同步好**。
  （踩过：在 worktree 里干完活报告「推完了」，用户打开主目录什么都没变。）

### CI（`.github/workflows/ci.yml`）

每次 push 和 PR 自动跑，四个 job。**里面每一条都对应一个真出过的事故**，
不是为了绿勾：

| Job | 拦什么 |
| --- | --- |
| `Go` | gofmt / vet / 全量测试 / **竞态检测** |
| `Web` | tsc / 测试 / 生产构建 / **mock 数据不得进产物** |
| `安装器` | 语法、单元测试、**管道执行**、**CRLF** |
| `发行包试打` | 完整打一次包并校验内容清单 |

两条值得单独说明，因为它们都造成过「发出去装不上」：

- **管道执行**：本地 `bash install.sh` 永远发现不了 `${BASH_SOURCE[0]}` 在
  `curl | bash` 下是未绑定变量。CI 里必须真的从 stdin 喂进去。
- **CRLF**：Windows 上 `core.autocrlf` 会把工作区转成 CRLF，而发行脚本直接从工作区
  拷文件，于是 `set -Eeuo pipefail\r` 让 bash 在第二行就死。`.gitattributes` 钉死了
  源头，`hack/check-crlf.sh` 是兜底闸门。

**CI 红了就不要合。** 如果你认为某条检查本身错了，改检查并在 PR 里说明理由，
不要绕过它。

### 发版

```bash
CI=true \
L4WAY_RELEASE_SIGNING_CONTROLLER_KEY=/你的路径/controller-noise.key \
L4WAY_REQUIRE_RELEASE_SIGNATURE=1 \
  bash hack/build-release.sh <版本号>
```

产物在 `dist/`，七个文件全部上传到 GitHub Release：

```
l4way-<版本>.tar.gz[.sha256|.sha256.sig]
l4way-linux.tar.gz[.sha256|.sha256.sig]      # 稳定别名，升级走它
install.sh                                    # 文件名不能改
```

`install.sh` 的资产名必须叫 `install.sh`：README 和面板的一键命令都指向
`releases/latest/download/install.sh`。

版本号按语义化：新功能进 minor，纯修 bug 进 patch。

`.github/workflows/release.yml` 是另一条路（手动触发、在 Actions 里构建并建 draft），
但它要求把签名私钥放进 repo secret。用不用是维护者的决定，不要替他决定。

### 升级顺序

**先 Controller，发 Release，再逐台升 Agent。** 反过来不行——Agent 升级是从
`releases/latest/download/` 拉的。

**不能用安装脚本升级已装的 Agent**：那条路要一次性接入码，而面板拒绝给已接入的
节点再发一个。走面板的「节点 → 维护 → 升级 Agent」。

### 往 DesiredState 加字段：先加能力门

期望状态用 `DisallowUnknownFields` 解码。**旧版本 Agent 见到不认识的字段会把整份
快照判成无效，然后再也应用不了任何配置**——升级 Controller 之后全场节点一起同步失败。

所以新字段必须：

1. `omitempty`，不设置时不出现在线上字节里
2. 只发给声明了对应能力的 Agent（见 `store.applyControllerContact` 的写法）
3. 在 `internal/spec/compatibility_test.go` 里补一条

### 本地仓库：留着，别删

`git clone` 拿不回被 gitignore 的东西——`docs/internal/PROJECT.md` 是内部决策记录，
`dist/` 是发行产物。删本地等于把它们弄丢。依赖重装也要几分钟。

隔几个月回来时，先跑这四条：

```bash
git fetch origin
git status                            # 有没有忘了提交的
git log --oneline origin/main..HEAD   # 本地比远端多什么 ← 最容易出事的一条
git worktree list                     # 有没有忘了删的 worktree
```

四条都干净就 `git pull` 开工。

**`docs/internal/` 只存在于本机且被 gitignore，硬盘挂了就没了——自己做备份。**

---

## 三、你该把东西写到哪里

| 你想写的 | 写到 |
| --- | --- |
| 这次改了什么，用户看得见的 | `CHANGELOG.md` |
| 为什么这么改、权衡了什么、验收结果 | `docs/internal/PROJECT.md` |
| 新的工程约定、排查方法、踩坑记录 | `docs/notes/<日期>-<主题>.md` |
| 用户怎么用 | `README.md` |
| 上面这些规则本身 | **哪儿也别写。见第零节** |

### 代码注释怎么写

看一眼现有代码就知道风格：**注释解释「为什么」，不解释「是什么」**。

尤其是那些看起来可以简化、但简化了就会出事的地方——把踩过的坑写进去。
比如 `internal/spec/compatibility_test.go` 顶部那段，或者 `web/src/lib/utils.ts`
里关于 tailwind-merge 的那段。那些注释每一条都对应一次真实事故，删掉它们，
下一个人会原样再踩一遍。

### 最后一条，也是最重要的一条

**写完的东西要验证它真的被调用了。**

这个仓库出过一次这样的事：建了表、写了读取、做了界面，唯独写入路径从来没接上，
于是「未确认新地址」的清单永远清不掉。单元测试证明了函数能工作，没有任何东西
证明它会被调用。

**每个新的写入路径，都要有一个测试真的触发它。**
