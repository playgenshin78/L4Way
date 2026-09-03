# L4Way

一个自托管的四层（TCP/UDP）端口转发面板，基于 nftables

一台机器跑 Controller（控制面），其他机器装 Agent（转发节点），所有转发规则在 Web 页面上统一管理

## 它能做什么

- **TCP / UDP 转发**：支持单节点直连转发，也支持跨节点双跳中转
- **精细限流与计费**：支持单条转发限速，支持按租户设定月度或累计流量配额
- **多租户隔离**：把线路分给租户，租户只能看到属于自己的转发，而无需关心底层拓扑与节点分布
- **应用层协议阻断**：HTTP、HTTPS、SOCKS 或 TLS 流量特征识别，可选主动阻断
- **审计与监控**：内置完整的操作审计与实时 / 历史流量统计，数据保留周期随心可调

## 基本概念

- **节点（Node）**：装了 Agent 的 Linux 机器。你在面板上管理它监听哪块网卡、是否接纳新连接、以及要拦截哪些协议
- **线路（Line）**：入口资源的定义。它规范了三件事：用户连哪个入口地址、流量落到节点哪张网卡、开放哪段端口范围。线路还能分配给特定租户使用
- **转发（Forward）**：实际运行的转发规则。选好线路、协议、端口与最终目标，底层全自动完成编排下发
- **租户（Tenant）**：普通账号。分配额度与线路后，他们只能折腾自己的转发，接触不到任何主机信息与他人规则

## 快速上手

### 1. 安装 Controller

一键运行安装脚本：

```bash
curl -fsSL https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh | sudo bash
```

安装完成后，终端会打印管理员账号与初始密码

> **注意**：该随机密码仅显示一次，请立刻妥善保存

Controller 出于安全考虑，默认只监听本地 `127.0.0.1:8080`，可使用 SSH 隧道访问：

```bash
ssh -N -L 8080:127.0.0.1:8080 你的用户名@controller-ip
```

浏览器打开 `http://127.0.0.1:8080` 即可登录，或自行配置 HTTPS 访问

### 2. 接入节点（Agent）

1. **设置接入端点**：打开面板的「系统设置 → 节点接入」，填入 Agent 连接 Controller 所需的 IPv4 地址和两个端口（默认 8443 / 9443）

   > **重要：只能填 IPv4，不能填域名**
   >
   > Agent 与 Controller 之间走的是原生加密 TCP，因此不需要 HTTP / HTTPS，故不支持域名

2. **在目标机上执行安装**：进入面板「节点 → 接入节点」，复制专属接入命令到目标机器上执行。命令内置一次性 Token，会自动识别系统架构、下载可执行文件、校验签名、注册服务并拉起

3. **开始使用**：回到面板为该节点指定监听网卡 IP，随后即可自由分配线路与创建转发

> **防火墙排查**：请务必在公有云安全组放行第一步设置的两个端口，及后续转发端口

## 运维与管理

### 升级

脚本选择升级即可：

```bash
curl -fsSL https://github.com/playgenshin78/L4Way/releases/latest/download/install.sh | sudo bash
```

脚本会自动检测环境：发现已有数据库时将自动进入安全升级模式——先自动创建独立快照，然后极短暂停机替换二进制、离线迁移数据表结构，并通过健康检查。如果迁移失败，会自动无损回滚

在 Controller 升级停机时，Agent 本地内核的转发不受影响，业务 0 中断

### 修改 Controller 接入地址

如果控制端迁移了 IP，无需去每台机器上重装：

1. 直接在面板「系统设置」里修改接入 IP
2. 在线 Agent 收到推送确认后会自动切到新地址，如有未确认的机器会在设置页列出

> **注意：旧 IP 对应的监听先别急着下线**
>
> 改地址期间处于断线状态的 Agent 醒来后仍会去连旧地址，以旧地址作为回退保障。请等到确认列表中所有节点都已切换完毕

### 数据备份与恢复

- **导出备份**：在「系统设置 → 数据备份」点击直接下载。包含所有服务配置、账号和身份密钥，但不包含运行时的内存数据
- **恢复数据**：先停止 Controller 服务，然后执行一键安装脚本，在菜单中选择「恢复 Controller 备份」即可

### 忘记管理员密码

出于安全性，不支持面板远程找回，必须登录控制面服务器直接操作：

```bash
sudo systemctl stop l4way-controller.service
sudo install -m 0600 -o l4way-controller -g l4way-controller \
  /你的路径/new-password /var/lib/l4way-controller/.owner-recovery-password

sudo -u l4way-controller /usr/local/bin/l4way-controller owner-reset-password \
  --database /var/lib/l4way-controller/l4way.db \
  --password-file /var/lib/l4way-controller/.owner-recovery-password \
  --yes

sudo rm -f /var/lib/l4way-controller/.owner-recovery-password
sudo systemctl start l4way-controller.service
```

执行后会强制吊销该管理员的全部活跃登录会话，并在后台留下审计日志

### 卸载

```bash
sudo bash install.sh uninstall --component controller   # 或 agent
```

- 默认保留用户数据。如需彻底拔除数据库和身份密钥，可追加 `--purge --yes`
- 卸载 Agent 前，最好先在面板中删掉该节点承载的转发规则并等待同步完毕。单纯停止或卸载 Agent 服务不会主动清理内核里的已有转发

## 源码编译

环境：Go 1.25+、Node.js 20+ 与 pnpm 10

```bash
# 1. 编译前端静态资源
cd web && pnpm install && pnpm build && cd ..

# 2. 编译服务端组件
go build ./cmd/...
```

构建完整发布包：

```bash
bash hack/build-release.sh <版本号>
```

> 如需生成二进制签名，请提供发布私钥路径，详情见 `hack/build-release.sh` 顶部注释

## 故障反馈

遇到问题请提 Issue，提单时请一并附上：

1. Controller 版本号
2. Agent 版本号
3. 面板「系统设置 → 平台状态」里展示的整行状态信息

## 参与维护

接手这个仓库前先读 [AGENTS.md](AGENTS.md)：那里写着不可动摇的设计约束、
日常维护流程，以及你该把东西写到哪里

## 开源协议

本项目采用 [Apache License 2.0](LICENSE) 开源

你可以自由商用、修改与闭源分发；唯一要求是保留原作者版权声明与 License 原文，并明确说明对哪些文件进行了修改
