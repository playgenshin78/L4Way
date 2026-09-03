#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

PROGRAM_NAME="L4Way 一键安装器"
TEMP_DIR=""
COMMITTED=0
ROLLBACK_PATHS=()
ROLLBACK_EXISTED=()
SERVICE_WAS_ACTIVE=""
SERVICE_WAS_ENABLED=""
SERVICE_NAME=""
IP_FORWARD_PREVIOUS=""
CONTROLLER_USER_CREATED=0

MODE=""
DEFAULT_RELEASE_URL="https://github.com/playgenshin78/L4Way/releases/latest/download/l4way-linux.tar.gz"
DEFAULT_RELEASE_SIGNING_PUBLIC_KEY="vhD4NhiiZ8KFoiXlYLwvxKhGlliB70bUPCJ6UFDGX0U"
RELEASE_URL="${L4WAY_RELEASE_URL:-${DEFAULT_RELEASE_URL}}"
CHECKSUM_URL="${L4WAY_CHECKSUM_URL:-}"
ARCHIVE_PATH=""
CHECKSUM_FILE=""
SIGNATURE_FILE=""
SKIP_PACKAGES=0
NON_INTERACTIVE=0
PURGE=0
ASSUME_YES=0
BACKUP_DIR=""
BACKUP_FILE=""
SKIP_AGENT_CHECK=0

BUNDLE_BASE64=""
ENABLE_FABRIC=0
PUBLIC_INTERFACE=""
ALLOW_TC_ROOT_REPLACE=0
# This key is deliberately shared by Controller one-click commands and Agent
# installation. The Controller must distribute the same public key that signed
# the published release; deriving a key from its own identity cannot verify an
# independently built release archive.
RELEASE_SIGNING_PUBLIC_KEY="${L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY:-${L4WAY_RELEASE_SIGNING_PUBLIC_KEY:-${DEFAULT_RELEASE_SIGNING_PUBLIC_KEY}}}"

PUBLIC_HOST=""
PUBLIC_HOST_SET=0
# 接入端口和控制端口都可自定义。8443/9443 只是默认值，不是协议要求：
# 装在已经占用这两个端口的机器上时，改一下就行。
PUBLIC_ENROLL_PORT="8443"
PUBLIC_CONTROL_PORT="9443"
PUBLIC_PORTS_SET=0
MANAGEMENT_ACCESS="ssh"
MANAGEMENT_ACCESS_SET=0
MANAGEMENT_URL=""
MANAGEMENT_URL_SET=0
OWNER_USERNAME="owner"
OWNER_USERNAME_SET=0
OWNER_DISPLAY_NAME="Owner"
OWNER_DISPLAY_NAME_SET=0
OWNER_PASSWORD_FILE=""
OWNER_PASSWORD_FILE_SET=0
PLAN_ID="default"
PLAN_ID_SET=0
INITIAL_NODE_ID=""
INITIAL_NODE_ID_SET=0
INITIAL_NODE_IP=""
INITIAL_NODE_IP_SET=0
COOKIE_SECURE="false"
COOKIE_SECURE_SET=0
NODE_INSTALLER_URL="${L4WAY_NODE_INSTALLER_URL:-}"
NODE_INSTALLER_URL_SET=0
NODE_RELEASE_URL="${L4WAY_NODE_RELEASE_URL:-}"
NODE_RELEASE_URL_SET=0
RELEASE_SIGNING_PUBLIC_KEY_SET=0
DOCTOR_COMPONENT=""

log() {
  printf '[l4way] %s\n' "$*"
}

warn() {
  printf '[l4way] 警告：%s\n' "$*" >&2
}

die() {
  printf '[l4way] 错误：%s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
L4Way 一键安装器

用法：
  sudo bash install.sh controller [选项]
  sudo bash install.sh controller-upgrade [选项]
  sudo bash install.sh controller-backup [--backup-dir PATH]
  sudo bash install.sh controller-restore --backup-file PATH [--backup-dir PATH]
  sudo bash install.sh agent [选项]
  bash install.sh verify [选项]
  bash install.sh doctor
  sudo bash install.sh uninstall --component controller|agent [--purge --yes]

通用选项：
  --release-url URL       发行包直链；默认使用 GitHub 最新正式版，同时下载 URL.sha256 校验
  --checksum-url URL      自定义发行包校验文件地址
  --archive PATH          使用本地发行包
  --checksum-file PATH    本地发行包的 SHA-256 校验文件
  --signature-file PATH   本地发行包校验文件的 Ed25519 签名
  --skip-packages         不自动安装系统依赖
  --non-interactive       禁止交互，缺少必填项时直接失败
  --yes                   对恢复、清除等高风险操作跳过交互确认

Controller 选项：
  --public-host IP        Agent 可访问的 Controller IPv4；可留空，装完在面板里填
  --enroll-port PORT      节点接入端口，默认 8443
  --control-port PORT     节点控制端口，默认 9443
  --management-access M   面板访问方式：ssh（默认）或 https
  --management-url URL    https 方式下用户访问面板的 HTTPS 地址
  --owner-username NAME   管理员账号，默认 owner
  --owner-display-name N  管理员显示名称，默认 Owner
  --owner-password-file P 初始密码文件；留空时安全生成并只显示一次
  --plan-id ID            配置名称，默认 default
  --initial-node-id ID    可选：同时填写 --initial-node-ip 时预置第一台节点
  --initial-node-ip IPv4  可选：预置第一台节点的监听地址
  --cookie-secure BOOL    兼容选项；由 --management-access 自动决定
  --node-installer-url U  接入 Agent 时，面板生成节点命令所用的 HTTPS 安装脚本地址
  --node-release-url U    接入 Agent 时，面板生成节点命令所用的 HTTPS 发行包地址
  --release-signing-public-key KEY
                          接入 Agent 时，发行包签名的 Ed25519 公钥；用于一键接入和网页升级
  --backup-dir PATH       升级前备份或手动导出备份的目标目录
  --backup-file PATH      controller-restore 要恢复的备份文件
  --skip-agent-check      紧急修复时跳过 Agent-first 检查；可能导致旧 Agent 无法应用新状态

说明：
  controller 会自动判断：没有现有数据时全新安装；已有 Controller 时执行安全升级/修复。
  升级会先生成可独立保存的备份，再停机迁移；失败时自动恢复原二进制、Web、数据库和服务状态。
  controller-backup 在 Controller 正常运行或已经停机时均可使用。

Agent 选项：
  --bundle-base64 VALUE   面板生成的一次性接入码；留空时交互粘贴
  --enable-fabric         允许管理 L4Way 自有隧道、路由和策略规则
  --public-interface IF   用于带宽整形的公网网卡
  --allow-tc-root-replace 与 --public-interface 同时使用，授权接管 root qdisc
EOF
}

cleanup() {
  if [[ -n "${TEMP_DIR}" && -d "${TEMP_DIR}" ]]; then
    rm -rf -- "${TEMP_DIR}"
  fi
}

restore_changes() {
  local index path backup
  set +e
  for ((index=${#ROLLBACK_PATHS[@]}-1; index>=0; index--)); do
    path="${ROLLBACK_PATHS[index]}"
    backup="${TEMP_DIR}/rollback/${index}"
    rm -rf -- "${path}"
    if [[ "${ROLLBACK_EXISTED[index]}" == "1" ]]; then
      mkdir -p -- "$(dirname "${path}")"
      cp -a -- "${backup}" "${path}"
    fi
  done
  if command -v systemctl >/dev/null 2>&1; then
    if [[ -n "${SERVICE_NAME}" ]]; then
      systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true
    fi
    systemctl daemon-reload >/dev/null 2>&1 || true
    if [[ -n "${SERVICE_NAME}" ]]; then
      if [[ "${SERVICE_WAS_ENABLED}" == "enabled" ]]; then
        systemctl enable "${SERVICE_NAME}" >/dev/null 2>&1 || true
      else
        systemctl disable "${SERVICE_NAME}" >/dev/null 2>&1 || true
      fi
    fi
    if [[ -n "${SERVICE_NAME}" && "${SERVICE_WAS_ACTIVE}" == "active" ]]; then
      systemctl restart "${SERVICE_NAME}" >/dev/null 2>&1 || true
    fi
  fi
  if [[ -n "${IP_FORWARD_PREVIOUS}" && -w /proc/sys/net/ipv4/ip_forward ]]; then
    sysctl -q -w "net.ipv4.ip_forward=${IP_FORWARD_PREVIOUS}" >/dev/null 2>&1 || true
  fi
  if [[ ${CONTROLLER_USER_CREATED} -eq 1 ]]; then
    userdel l4way-controller >/dev/null 2>&1 || warn "未能移除本次创建的 l4way-controller 系统用户"
  fi
}

on_exit() {
  local status=$?
  if [[ ${status} -ne 0 && ${COMMITTED} -eq 0 && ${#ROLLBACK_PATHS[@]} -gt 0 ]]; then
    warn "安装未完成，正在恢复原有程序和配置"
    restore_changes
  fi
  cleanup
  exit "${status}"
}
trap on_exit EXIT

backup_path() {
  local path="$1"
  local index="${#ROLLBACK_PATHS[@]}"
  ROLLBACK_PATHS+=("${path}")
  mkdir -p "${TEMP_DIR}/rollback"
  if [[ -e "${path}" || -L "${path}" ]]; then
    cp -a -- "${path}" "${TEMP_DIR}/rollback/${index}"
    ROLLBACK_EXISTED+=("1")
  else
    ROLLBACK_EXISTED+=("0")
  fi
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || die "此操作需要 root，请在命令前加 sudo"
}

require_linux_systemd() {
  [[ "$(uname -s)" == "Linux" ]] || die "仅支持 Linux"
  command -v systemctl >/dev/null 2>&1 || die "需要使用 systemd 的 Linux 系统"
}

read_tty() {
  local prompt="$1"
  local default_value="${2:-}"
  local value=""
  [[ -r /dev/tty ]] || die "当前没有可交互终端，请补齐参数并使用 --non-interactive"
  if [[ -n "${default_value}" ]]; then
    printf '%s [%s]：' "${prompt}" "${default_value}" >/dev/tty
  else
    printf '%s：' "${prompt}" >/dev/tty
  fi
  IFS= read -r value </dev/tty
  printf '%s' "${value:-${default_value}}"
}

select_mode() {
  if [[ $# -gt 0 ]]; then
    MODE="$1"
    shift
    REMAINING_ARGS=("$@")
    return
  fi
  # 没有可交互终端才退回用法说明。管道执行（curl | sudo bash）时 stdin 是脚本
  # 本身，但 /dev/tty 仍然是那个终端——菜单在这种最常见的用法下必须能出来。
  [[ -r /dev/tty ]] || {
    usage
    exit 2
  }
  cat >/dev/tty <<'EOF'

L4Way 一键安装

  1) 安装或安全升级 Controller（面板）
  2) 安装 Agent（转发节点）
  3) 检查运行环境
  4) 导出 Controller 备份
  5) 恢复 Controller 备份
  6) 卸载

EOF
  local choice
  printf '输入序号：' >/dev/tty
  IFS= read -r choice </dev/tty
  case "${choice}" in
    1) MODE="controller" ;;
    2) MODE="agent" ;;
    3) MODE="doctor" ;;
    4) MODE="controller-backup" ;;
    5) MODE="controller-restore" ;;
    6) MODE="uninstall" ;;
    *) die "无效选项" ;;
  esac
  REMAINING_ARGS=()
}

need_value() {
  [[ $# -ge 2 ]] || die "$1 缺少参数"
  [[ -n "${2:-}" ]] || die "$1 缺少参数"
}

parse_args() {
  local component=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --release-url) need_value "$@"; RELEASE_URL="$2"; shift 2 ;;
      --checksum-url) need_value "$@"; CHECKSUM_URL="$2"; shift 2 ;;
      --archive) need_value "$@"; ARCHIVE_PATH="$2"; shift 2 ;;
      --checksum-file) need_value "$@"; CHECKSUM_FILE="$2"; shift 2 ;;
      --signature-file) need_value "$@"; SIGNATURE_FILE="$2"; shift 2 ;;
      --skip-packages) SKIP_PACKAGES=1; shift ;;
      --non-interactive) NON_INTERACTIVE=1; shift ;;
      --bundle-base64) need_value "$@"; BUNDLE_BASE64="$2"; shift 2 ;;
      --release-signing-public-key) need_value "$@"; RELEASE_SIGNING_PUBLIC_KEY="$2"; RELEASE_SIGNING_PUBLIC_KEY_SET=1; shift 2 ;;
      --enable-fabric) ENABLE_FABRIC=1; shift ;;
      --public-interface) need_value "$@"; PUBLIC_INTERFACE="$2"; shift 2 ;;
      --allow-tc-root-replace) ALLOW_TC_ROOT_REPLACE=1; shift ;;
      --public-host) need_value "$@"; PUBLIC_HOST="$2"; PUBLIC_HOST_SET=1; shift 2 ;;
      --enroll-port) need_value "$@"; PUBLIC_ENROLL_PORT="$2"; PUBLIC_PORTS_SET=1; shift 2 ;;
      --control-port) need_value "$@"; PUBLIC_CONTROL_PORT="$2"; PUBLIC_PORTS_SET=1; shift 2 ;;
      --management-access) need_value "$@"; MANAGEMENT_ACCESS="$2"; MANAGEMENT_ACCESS_SET=1; shift 2 ;;
      --management-url) need_value "$@"; MANAGEMENT_URL="$2"; MANAGEMENT_URL_SET=1; shift 2 ;;
      --owner-username) need_value "$@"; OWNER_USERNAME="$2"; OWNER_USERNAME_SET=1; shift 2 ;;
      --owner-display-name) need_value "$@"; OWNER_DISPLAY_NAME="$2"; OWNER_DISPLAY_NAME_SET=1; shift 2 ;;
      --owner-password-file) need_value "$@"; OWNER_PASSWORD_FILE="$2"; OWNER_PASSWORD_FILE_SET=1; shift 2 ;;
      --plan-id) need_value "$@"; PLAN_ID="$2"; PLAN_ID_SET=1; shift 2 ;;
      --initial-node-id) need_value "$@"; INITIAL_NODE_ID="$2"; INITIAL_NODE_ID_SET=1; shift 2 ;;
      --initial-node-ip) need_value "$@"; INITIAL_NODE_IP="$2"; INITIAL_NODE_IP_SET=1; shift 2 ;;
      --cookie-secure) need_value "$@"; COOKIE_SECURE="$2"; COOKIE_SECURE_SET=1; shift 2 ;;
      --node-installer-url) need_value "$@"; NODE_INSTALLER_URL="$2"; NODE_INSTALLER_URL_SET=1; shift 2 ;;
      --node-release-url) need_value "$@"; NODE_RELEASE_URL="$2"; NODE_RELEASE_URL_SET=1; shift 2 ;;
      --backup-dir) need_value "$@"; BACKUP_DIR="$2"; shift 2 ;;
      --backup-file) need_value "$@"; BACKUP_FILE="$2"; shift 2 ;;
      --skip-agent-check) SKIP_AGENT_CHECK=1; shift ;;
      --component) need_value "$@"; component="$2"; shift 2 ;;
      --purge) PURGE=1; shift ;;
      --yes) ASSUME_YES=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "不支持的参数：$1" ;;
    esac
  done
  UNINSTALL_COMPONENT="${component}"
  DOCTOR_COMPONENT="${component}"
}

validate_https_url() {
  local value="$1"
  [[ "${value}" == https://* ]] || return 1
  [[ "${value}" != *"'"* && "${value}" != *'"'* ]] || return 1
  [[ "${value}" != *"\\"* ]] || return 1
  [[ "${value}" != *"@"* && "${value}" != *"#"* ]] || return 1
  [[ "${value}" != *$'\r'* && "${value}" != *$'\n'* && "${value}" != *$'\t'* && "${value}" != *" "* ]] || return 1
  [[ "${value#https://}" == */* ]] || return 1
  [[ -n "${value#https://}" ]]
}

validate_identifier() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{0,119}$ ]]
}

validate_hostname() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$ ]] && [[ "$1" != *".."* ]]
}

validate_ipv4() {
  local value="$1"
  local part
  local -a parts
  IFS='.' read -r -a parts <<<"${value}"
  [[ ${#parts[@]} -eq 4 ]] || return 1
  for part in "${parts[@]}"; do
    [[ "${part}" =~ ^[0-9]{1,3}$ ]] || return 1
    ((10#${part} >= 0 && 10#${part} <= 255)) || return 1
  done
  [[ "${value}" != "0.0.0.0" && "${value}" != "255.255.255.255" ]]
}

validate_port() {
  [[ "$1" =~ ^[0-9]{1,5}$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

release_version_at_least() {
  local current="${1#v}"
  local required="${2#v}"
  local index
  local -a current_parts required_parts
  if [[ ! "${current}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! "${required}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    [[ "${current}" == "${required}" ]]
    return
  fi
  IFS='.' read -r -a current_parts <<<"${current}"
  IFS='.' read -r -a required_parts <<<"${required}"
  for index in 0 1 2; do
    if ((10#${current_parts[index]} > 10#${required_parts[index]})); then
      return 0
    fi
    if ((10#${current_parts[index]} < 10#${required_parts[index]})); then
      return 1
    fi
  done
  return 0
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    *) die "不支持的 CPU 架构：$(uname -m)" ;;
  esac
}

install_packages() {
  local role="$1"
  [[ ${SKIP_PACKAGES} -eq 0 ]] || return 0
  if command -v apt-get >/dev/null 2>&1; then
    local -a packages=(ca-certificates curl tar iproute2 openssl util-linux coreutils)
    if [[ "${role}" == "agent" ]]; then
      packages+=(nftables conntrack wireguard-tools)
    fi
    log "安装系统依赖"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends "${packages[@]}"
  elif command -v dnf >/dev/null 2>&1; then
    local -a packages=(ca-certificates curl tar iproute openssl util-linux coreutils)
    if [[ "${role}" == "agent" ]]; then
      packages+=(nftables conntrack-tools wireguard-tools)
    fi
    log "安装系统依赖"
    dnf install -y "${packages[@]}"
  elif command -v yum >/dev/null 2>&1; then
    local -a packages=(ca-certificates curl tar iproute openssl util-linux coreutils)
    if [[ "${role}" == "agent" ]]; then
      packages+=(nftables conntrack-tools wireguard-tools)
    fi
    log "安装系统依赖"
    yum install -y "${packages[@]}"
  else
    warn "未识别包管理器，将只检查现有依赖"
  fi
}

controller_env_value() {
  local key="$1"
  local fallback="$2"
  local file="/etc/l4way-controller/l4way-controller.env"
  local value=""
  if [[ -f "${file}" ]]; then
    value="$(awk -F= -v key="${key}" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "${file}")"
  fi
  printf '%s' "${value:-${fallback}}"
}

check_controller_ports() {
  command -v ss >/dev/null 2>&1 || die "缺少 ss，无法执行 Controller 端口预检"
  local service_pid="" address port output
  if systemctl is-active --quiet l4way-controller.service; then
    service_pid="$(systemctl show --property MainPID --value l4way-controller.service 2>/dev/null || true)"
  fi
  local -a addresses=(
    "$(controller_env_value L4WAY_ENROLL_ADDRESS ":${PUBLIC_ENROLL_PORT}")"
    "$(controller_env_value L4WAY_CONTROL_ADDRESS ":${PUBLIC_CONTROL_PORT}")"
    "127.0.0.1:8080"
  )
  for address in "${addresses[@]}"; do
    port="${address##*:}"
    [[ "${port}" =~ ^[1-9][0-9]{0,4}$ && ${port} -le 65535 ]] || die "Controller 监听地址格式错误：${address}"
    output="$(ss -H -ltnp "sport = :${port}" 2>/dev/null || true)"
    [[ -n "${output}" ]] || continue
    if [[ "${service_pid}" =~ ^[1-9][0-9]*$ && "${output}" == *"pid=${service_pid},"* ]]; then
      continue
    fi
    die "Controller 端口 ${port} 已被其他进程占用；请先释放端口后重试"
  done
  log "Controller 端口预检通过（${PUBLIC_ENROLL_PORT}/${PUBLIC_CONTROL_PORT}/8080 或现有自定义端口）"
}

require_release_tools() {
  local command
  for command in sha256sum tar awk find openssl base64; do
    command -v "${command}" >/dev/null 2>&1 || die "缺少命令：${command}"
  done
}

download_file() {
  local url="$1"
  local destination="$2"
  validate_https_url "${url}" || die "下载地址必须是无空格、无凭据的 HTTPS URL：${url}"
  if command -v curl >/dev/null 2>&1; then
    curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "${url}" -o "${destination}"
  elif command -v wget >/dev/null 2>&1; then
    wget --https-only --secure-protocol=TLSv1_2 -qO "${destination}" "${url}"
  else
    die "需要 curl 或 wget"
  fi
}

decode_base64_file() {
  local value="$1"
  local destination="$2"
  case $((${#value} % 4)) in
    0) ;;
    2) value="${value}==" ;;
    3) value="${value}=" ;;
    *) die "发行签名包含非法 Base64" ;;
  esac
  printf '%s' "${value}" | base64 --decode >"${destination}" 2>/dev/null || die "发行签名 Base64 解码失败"
}

verify_release_signature() {
  local checksum="$1"
  local signature_file="$2"
  local signature key_file signature_binary message
  signature="$(tr -d '\r\n' <"${signature_file}")"
  [[ "${signature}" =~ ^[A-Za-z0-9+/]{86}={0,2}$ ]] || die "发行包 Ed25519 签名格式错误"
  [[ "${RELEASE_SIGNING_PUBLIC_KEY}" =~ ^[A-Za-z0-9+/]{43}={0,1}$ ]] || die "发行签名公钥格式错误"
  key_file="${TEMP_DIR}/release-signing-public.der"
  signature_binary="${TEMP_DIR}/release-signature.bin"
  message="${TEMP_DIR}/release-signature-message"
  # Ed25519 SubjectPublicKeyInfo DER prefix followed by the pinned raw key.
  printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00' >"${key_file}"
  decode_base64_file "${RELEASE_SIGNING_PUBLIC_KEY}" "${TEMP_DIR}/release-public.raw"
  cat "${TEMP_DIR}/release-public.raw" >>"${key_file}"
  decode_base64_file "${signature}" "${signature_binary}"
  printf 'flux-agent-release/v1\n%s\n' "${checksum,,}" >"${message}"
  openssl pkeyutl -verify -pubin -inkey "${key_file}" -keyform DER -rawin \
    -in "${message}" -sigfile "${signature_binary}" >/dev/null 2>&1 ||
    die "发行包 Ed25519 签名验证失败"
}

verify_archive() {
  local archive="$1"
  local checksum="$2"
  local signature="$3"
  local expected actual entry clean
  expected="$(awk 'NR == 1 {print $1}' "${checksum}")"
  [[ "${expected}" =~ ^[0-9A-Fa-f]{64}$ ]] || die "SHA-256 校验文件格式错误"
  actual="$(sha256sum "${archive}" | awk '{print $1}')"
  [[ "${actual,,}" == "${expected,,}" ]] || die "发行包 SHA-256 不匹配，已拒绝安装"
  verify_release_signature "${expected}" "${signature}"
  while IFS= read -r entry; do
    clean="${entry#./}"
    [[ "${clean}" != /* && "${clean}" != ../* && "${clean}" != *"/../"* ]] ||
      die "发行包包含不安全路径"
  done < <(tar -tzf "${archive}")
}

prepare_release() {
  local role="$1"
  local arch="$2"
  local archive checksum signature binary_name binary release_root expected actual checksum_url
  TEMP_DIR="${TEMP_DIR:-$(mktemp -d -t l4way-install.XXXXXXXX)}"
  archive="${ARCHIVE_PATH}"
  checksum="${CHECKSUM_FILE}"
  if [[ -n "${archive}" ]]; then
    [[ -f "${archive}" ]] || die "找不到本地发行包：${archive}"
    if [[ -z "${checksum}" ]]; then
      checksum="${archive}.sha256"
    fi
    [[ -f "${checksum}" ]] || die "找不到校验文件：${checksum}"
    signature="${SIGNATURE_FILE:-${checksum}.sig}"
    [[ -f "${signature}" ]] || die "找不到签名文件：${signature}"
  else
    [[ -n "${RELEASE_URL}" ]] || die "请提供 --release-url 或 --archive"
    validate_https_url "${RELEASE_URL}" || die "--release-url 必须是 HTTPS 直链"
    archive="${TEMP_DIR}/l4way-release.tar.gz"
    checksum="${TEMP_DIR}/l4way-release.tar.gz.sha256"
    signature="${TEMP_DIR}/l4way-release.tar.gz.sha256.sig"
    log "下载 L4Way 发行包"
    download_file "${RELEASE_URL}" "${archive}"
    checksum_url="${CHECKSUM_URL:-${RELEASE_URL}.sha256}"
    download_file "${checksum_url}" "${checksum}"
    download_file "${checksum_url}.sig" "${signature}"
  fi
  require_release_tools
  verify_archive "${archive}" "${checksum}" "${signature}"
  mkdir -p "${TEMP_DIR}/release"
  tar --extract --gzip --file "${archive}" --directory "${TEMP_DIR}/release" --no-same-owner --no-same-permissions
  binary_name="l4way-${role}-linux-${arch}"
  binary="$(find "${TEMP_DIR}/release" -type f -path "*/bin/${binary_name}" -print -quit)"
  [[ -n "${binary}" && -f "${binary}" ]] || die "发行包中缺少 ${binary_name}"
  release_root="$(dirname "$(dirname "${binary}")")"
  [[ -f "${release_root}/SHA256SUMS" ]] || die "发行包缺少内部校验清单"
  expected="$(awk -v name="bin/${binary_name}" '$2 == name || $2 == "*" name {print $1; exit}' "${release_root}/SHA256SUMS")"
  [[ "${expected}" =~ ^[0-9A-Fa-f]{64}$ ]] || die "内部校验清单缺少 ${binary_name}"
  actual="$(sha256sum "${binary}" | awk '{print $1}')"
  [[ "${actual,,}" == "${expected,,}" ]] || die "${binary_name} 内部校验失败"
  RELEASE_ROOT="${release_root}"
  RELEASE_BINARY="${binary}"
}

enable_ipv4_forwarding() {
  printf '%s\n' 'net.ipv4.ip_forward=1' >"${TEMP_DIR}/90-l4way-forwarding.conf"
  install -m 0644 "${TEMP_DIR}/90-l4way-forwarding.conf" /etc/sysctl.d/90-l4way-forwarding.conf
  sysctl -q -w net.ipv4.ip_forward=1
}

set_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"
  awk -v key="${key}" -v value="${value}" '
    BEGIN { found = 0 }
    index($0, key "=") == 1 {
      if (!found) print key "=" value
      found = 1
      next
    }
    { print }
    END { if (!found) print key "=" value }
  ' "${file}" >"${TEMP_DIR}/env-updated"
  install -m 0600 "${TEMP_DIR}/env-updated" "${file}"
}

run_as_controller() {
  runuser -u l4way-controller -- "$@"
}

require_controller_state() {
  [[ -f /var/lib/l4way-controller/l4way.db ]] || die "找不到 Controller 数据库"
  [[ -f /var/lib/l4way-controller/controller-noise.key ]] || die "找不到 Controller 身份密钥；请从备份恢复"
  getent passwd l4way-controller >/dev/null 2>&1 || die "找不到 l4way-controller 系统用户"
  command -v runuser >/dev/null 2>&1 || die "缺少 runuser"
}

resolve_backup_directory() {
  local requested="${BACKUP_DIR:-/var/lib/l4way-controller/backups}"
  if [[ -z "${BACKUP_DIR}" && ${NON_INTERACTIVE} -eq 0 ]]; then
    requested="$(read_tty "备份保存目录" "${requested}")"
  fi
  [[ -n "${requested}" && "${requested}" == /* ]] || die "备份目录必须是绝对路径"
  [[ "${requested}" != *$'\r'* && "${requested}" != *$'\n'* ]] || die "备份目录包含非法字符"
  mkdir -p -- "${requested}"
  (cd -- "${requested}" && pwd -P)
}

next_backup_path() {
  local directory="$1"
  local purpose="${2:-manual}"
  local timestamp candidate sequence=0
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  candidate="${directory}/l4way-controller-${purpose}-${timestamp}.tar.gz"
  while [[ -e "${candidate}" || -L "${candidate}" ]]; do
    sequence=$((sequence + 1))
    candidate="${directory}/l4way-controller-${purpose}-${timestamp}-${sequence}.tar.gz"
  done
  printf '%s' "${candidate}"
}

export_controller_backup() {
  local binary="$1"
  local destination="$2"
  local executable="${binary}" staging staged_tool="" status=0
  [[ -f "${binary}" ]] || die "找不到可执行的 Controller：${binary}"
  [[ ! -e "${destination}" && ! -L "${destination}" ]] || die "备份文件已存在：${destination}"
  install -d -m 0750 -o l4way-controller -g l4way-controller /var/lib/l4way-controller/backups
  mkdir -p -- "$(dirname -- "${destination}")"
  staging="/var/lib/l4way-controller/backups/.export-$(date -u +%Y%m%dT%H%M%SZ)-$$-${RANDOM}.tar.gz"
  if ! run_as_controller test -x "${binary}" >/dev/null 2>&1; then
    staged_tool="/var/lib/l4way-controller/backups/.backup-tool-$$-${RANDOM}"
    install -m 0755 -o l4way-controller -g l4way-controller "${binary}" "${staged_tool}"
    executable="${staged_tool}"
  fi
  run_as_controller "${executable}" backup \
    --database /var/lib/l4way-controller/l4way.db \
    --controller-key /var/lib/l4way-controller/controller-noise.key \
    --out "${staging}" >/dev/null || status=$?
  if [[ ${status} -ne 0 ]]; then
    rm -f -- "${staging}" "${staged_tool}"
    return "${status}"
  fi
  install -m 0600 "${staging}" "${destination}"
  rm -f -- "${staging}" "${staged_tool}"
}

controller_backup() {
  require_root
  [[ "$(uname -s)" == "Linux" ]] || die "仅支持 Linux"
  require_controller_state
  [[ -x /usr/local/bin/l4way-controller ]] || die "找不到已安装的 Controller 程序"
  local directory destination service_state
  directory="$(resolve_backup_directory)"
  destination="$(next_backup_path "${directory}" manual)"
  service_state="$(systemctl is-active l4way-controller.service 2>/dev/null || true)"
  if [[ "${service_state}" == "active" ]]; then
    log "Controller 正在运行；将创建 SQLite 一致性快照，不中断服务"
  else
    log "Controller 当前已停机；开始导出离线备份"
  fi
  export_controller_backup /usr/local/bin/l4way-controller "${destination}" || die "Controller 备份失败"
  COMMITTED=1
  log "备份完成：${destination}"
  warn "备份包含 Controller 身份密钥，请按 0600 私密文件保存"
}

controller_health_check() {
  local attempts=20
  while ((attempts > 0)); do
    if systemctl is-active --quiet l4way-controller.service; then
      if ! command -v curl >/dev/null 2>&1 || curl --fail --silent --show-error --max-time 2 http://127.0.0.1:8080/ >/dev/null 2>&1; then
        return 0
      fi
    fi
    attempts=$((attempts - 1))
    sleep 1
  done
  systemctl status l4way-controller.service --no-pager >&2 || true
  return 1
}

install_controller_release_files() {
  install -m 0755 "${RELEASE_BINARY}" /usr/local/bin/l4way-controller
  rm -rf -- "${TEMP_DIR}/web-new"
  install -d -m 0755 "${TEMP_DIR}/web-new"
  cp -a "${RELEASE_ROOT}/web/." "${TEMP_DIR}/web-new/"
  find "${TEMP_DIR}/web-new" -type d -exec chmod 0755 {} +
  find "${TEMP_DIR}/web-new" -type f -exec chmod 0644 {} +
  rm -rf -- /opt/l4way/web
  mv "${TEMP_DIR}/web-new" /opt/l4way/web
  install -m 0644 "${RELEASE_ROOT}/deploy/systemd/l4way-controller.service" /etc/systemd/system/l4way-controller.service
}

configure_controller_inputs() {
  if [[ -z "${PUBLIC_HOST}" && ${NON_INTERACTIVE} -eq 0 ]]; then
    PUBLIC_HOST="$(read_tty "Agent 可访问的 Controller IPv4（可留空，装完在面板里填）")"
  fi
  if [[ -n "${PUBLIC_HOST}" ]]; then
    # 只收 IPv4 字面量。Agent 通道是 Noise/AES 的裸 TCP，不是 HTTP：
    # 域名只是多一个能在最坏时刻失效的依赖，而经过 CDN 或反代之后这条连接
    # 根本建不起来，那时候的报错还会指向完全无关的地方。
    validate_ipv4 "${PUBLIC_HOST}" || die "--public-host 只接受 IPv4 地址，不支持域名或 URL"
    if [[ ${PUBLIC_PORTS_SET} -eq 0 && ${NON_INTERACTIVE} -eq 0 ]]; then
      PUBLIC_ENROLL_PORT="$(read_tty "节点接入端口" "${PUBLIC_ENROLL_PORT}")"
      PUBLIC_CONTROL_PORT="$(read_tty "节点控制端口" "${PUBLIC_CONTROL_PORT}")"
    fi
  fi
  validate_port "${PUBLIC_ENROLL_PORT}" || die "--enroll-port 必须是 1–65535 的端口号"
  validate_port "${PUBLIC_CONTROL_PORT}" || die "--control-port 必须是 1–65535 的端口号"
  [[ "${PUBLIC_ENROLL_PORT}" != "${PUBLIC_CONTROL_PORT}" ]] || die "接入端口和控制端口不能相同"

  validate_identifier "${PLAN_ID}" || die "--plan-id 格式错误"
  validate_identifier "${OWNER_USERNAME}" || die "--owner-username 格式错误"
  if [[ -n "${OWNER_PASSWORD_FILE}" && ! -f "${OWNER_PASSWORD_FILE}" ]]; then
    die "找不到管理员密码文件：${OWNER_PASSWORD_FILE}"
  fi

  if [[ -n "${INITIAL_NODE_ID}" || -n "${INITIAL_NODE_IP}" ]]; then
    [[ -n "${INITIAL_NODE_ID}" && -n "${INITIAL_NODE_IP}" ]] ||
      die "预置第一台节点时必须同时提供 --initial-node-id 和 --initial-node-ip"
    [[ -n "${PUBLIC_HOST}" ]] || die "预置第一台节点时还需要 --public-host 供 Agent 接入"
    validate_identifier "${INITIAL_NODE_ID}" || die "--initial-node-id 格式错误"
    validate_ipv4 "${INITIAL_NODE_IP}" || die "--initial-node-ip 不是可用 IPv4 地址"
  fi

  case "${MANAGEMENT_ACCESS}" in
    ssh)
      [[ -z "${MANAGEMENT_URL}" ]] || die "SSH 隧道访问不需要 --management-url"
      if [[ ${COOKIE_SECURE_SET} -eq 1 && "${COOKIE_SECURE}" != "false" ]]; then
        die "SSH 隧道访问必须使用 --cookie-secure false"
      fi
      COOKIE_SECURE="false"
      ;;
    https)
      validate_https_url "${MANAGEMENT_URL}" || die "HTTPS 访问需要有效的 --management-url HTTPS 地址"
      if [[ ${COOKIE_SECURE_SET} -eq 1 && "${COOKIE_SECURE}" != "true" ]]; then
        die "HTTPS 访问必须使用 --cookie-secure true"
      fi
      COOKIE_SECURE="true"
      ;;
    *) die "--management-access 只能是 ssh 或 https" ;;
  esac

  # 下载地址和接入地址是两件事：前者只是"去哪里取程序"，任何时候都能定下来。
  # 原来把它绑在 PUBLIC_HOST 上，于是"先装 Controller、之后再在面板里填接入地址"
  # 这条路走完之后，面板给出的是"请先自己把程序拷到机器上并 chmod"的命令。
  if [[ -z "${NODE_RELEASE_URL}" ]]; then
    NODE_RELEASE_URL="${RELEASE_URL}"
  fi
  if [[ -z "${NODE_INSTALLER_URL}" && -n "${NODE_RELEASE_URL}" ]]; then
    NODE_INSTALLER_URL="${NODE_RELEASE_URL%/*}/install.sh"
  fi
  validate_https_url "${NODE_INSTALLER_URL}" ||
    die "节点下载地址必须是 HTTPS：--node-installer-url"
  validate_https_url "${NODE_RELEASE_URL}" ||
    die "节点下载地址必须是 HTTPS：--node-release-url"
  [[ -n "${RELEASE_SIGNING_PUBLIC_KEY}" ]] ||
    die "缺少发行包签名公钥 --release-signing-public-key"
  [[ "${RELEASE_SIGNING_PUBLIC_KEY}" =~ ^[A-Za-z0-9+/]{43}={0,1}$ ]] ||
    die "--release-signing-public-key 格式错误"
}

write_controller_env() {
  local destination="/etc/l4way-controller/l4way-controller.env"
  # 验签公钥必须一直写进去：它和接入地址无关，而缺了它 Controller 会拒绝
  # 生成一键安装命令——那正是"装完之后才在面板里填地址"这条路会踩的坑。
  local node_release_signing_public_key="${RELEASE_SIGNING_PUBLIC_KEY}"
  mkdir -p /etc/l4way-controller
  if [[ ! -f "${destination}" ]]; then
    cat >"${TEMP_DIR}/l4way-controller.env" <<EOF
L4WAY_ENROLL_ADDRESS=:${PUBLIC_ENROLL_PORT}
L4WAY_CONTROL_ADDRESS=:${PUBLIC_CONTROL_PORT}
L4WAY_PUBLIC_ENROLL_ADDRESS=${PUBLIC_HOST:+${PUBLIC_HOST}:${PUBLIC_ENROLL_PORT}}
L4WAY_PUBLIC_CONTROL_ADDRESS=${PUBLIC_HOST:+${PUBLIC_HOST}:${PUBLIC_CONTROL_PORT}}
L4WAY_NODE_INSTALLER_URL=${NODE_INSTALLER_URL}
L4WAY_NODE_RELEASE_URL=${NODE_RELEASE_URL}
L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY=${node_release_signing_public_key}
L4WAY_MANAGEMENT_COOKIE_SECURE=${COOKIE_SECURE}
L4WAY_MANAGEMENT_SESSION_TTL=24h
L4WAY_MANAGEMENT_PLAN_ID=${PLAN_ID}
L4WAY_WEB_ROOT=/opt/l4way/web
L4WAY_SNAPSHOT_POLL_INTERVAL=5s
L4WAY_PING_INTERVAL=30s
L4WAY_AUTH_CHECK_INTERVAL=30s
L4WAY_HEARTBEAT_TIMEOUT=95s
EOF
    install -m 0600 "${TEMP_DIR}/l4way-controller.env" "${destination}"
  else
    set_env_value "${destination}" L4WAY_PUBLIC_ENROLL_ADDRESS "${PUBLIC_HOST:+${PUBLIC_HOST}:${PUBLIC_ENROLL_PORT}}"
    set_env_value "${destination}" L4WAY_PUBLIC_CONTROL_ADDRESS "${PUBLIC_HOST:+${PUBLIC_HOST}:${PUBLIC_CONTROL_PORT}}"
    set_env_value "${destination}" L4WAY_NODE_INSTALLER_URL "${NODE_INSTALLER_URL}"
    set_env_value "${destination}" L4WAY_NODE_RELEASE_URL "${NODE_RELEASE_URL}"
    set_env_value "${destination}" L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY "${node_release_signing_public_key}"
    set_env_value "${destination}" L4WAY_MANAGEMENT_COOKIE_SECURE "${COOKIE_SECURE}"
    set_env_value "${destination}" L4WAY_MANAGEMENT_PLAN_ID "${PLAN_ID}"
    set_env_value "${destination}" L4WAY_WEB_ROOT /opt/l4way/web
  fi
}

apply_upgrade_env_overrides() {
  local destination="/etc/l4way-controller/l4way-controller.env"
  local existing_public_enroll existing_public_control
  local existing_installer_url existing_release_url existing_signing_key
  local selected_installer_url selected_release_url selected_signing_key
  local configure_node_distribution=0

  if [[ ${OWNER_USERNAME_SET} -eq 1 || ${OWNER_DISPLAY_NAME_SET} -eq 1 ||
    ${OWNER_PASSWORD_FILE_SET} -eq 1 || ${INITIAL_NODE_ID_SET} -eq 1 || ${INITIAL_NODE_IP_SET} -eq 1 ]]; then
    die "管理员初始化和预置节点参数只适用于首次安装；已有 Controller 请在面板中管理账号和节点"
  fi

  if [[ ${PLAN_ID_SET} -eq 1 ]]; then
    validate_identifier "${PLAN_ID}" || die "--plan-id 格式错误"
    set_env_value "${destination}" L4WAY_MANAGEMENT_PLAN_ID "${PLAN_ID}"
  fi

  if [[ ${MANAGEMENT_URL_SET} -eq 1 && ${MANAGEMENT_ACCESS_SET} -eq 0 ]]; then
    die "升级时使用 --management-url 还必须明确提供 --management-access https"
  fi
  if [[ ${MANAGEMENT_ACCESS_SET} -eq 1 ]]; then
    case "${MANAGEMENT_ACCESS}" in
      ssh)
        [[ ${MANAGEMENT_URL_SET} -eq 0 ]] || die "SSH 隧道访问不需要 --management-url"
        if [[ ${COOKIE_SECURE_SET} -eq 1 && "${COOKIE_SECURE}" != "false" ]]; then
          die "SSH 隧道访问必须使用 --cookie-secure false"
        fi
        COOKIE_SECURE="false"
        ;;
      https)
        validate_https_url "${MANAGEMENT_URL}" || die "HTTPS 访问需要有效的 --management-url HTTPS 地址"
        if [[ ${COOKIE_SECURE_SET} -eq 1 && "${COOKIE_SECURE}" != "true" ]]; then
          die "HTTPS 访问必须使用 --cookie-secure true"
        fi
        COOKIE_SECURE="true"
        ;;
      *) die "--management-access 只能是 ssh 或 https" ;;
    esac
    set_env_value "${destination}" L4WAY_MANAGEMENT_COOKIE_SECURE "${COOKIE_SECURE}"
  elif [[ ${COOKIE_SECURE_SET} -eq 1 ]]; then
    [[ "${COOKIE_SECURE}" == "true" || "${COOKIE_SECURE}" == "false" ]] ||
      die "--cookie-secure 只能是 true 或 false"
    set_env_value "${destination}" L4WAY_MANAGEMENT_COOKIE_SECURE "${COOKIE_SECURE}"
  fi

  existing_public_enroll="$(controller_env_value L4WAY_PUBLIC_ENROLL_ADDRESS '')"
  existing_public_control="$(controller_env_value L4WAY_PUBLIC_CONTROL_ADDRESS '')"
  if [[ ${PUBLIC_HOST_SET} -eq 1 ]]; then
    validate_ipv4 "${PUBLIC_HOST}" || die "--public-host 只接受 IPv4 地址，不支持域名或 URL"
    set_env_value "${destination}" L4WAY_PUBLIC_ENROLL_ADDRESS "${PUBLIC_HOST}:${PUBLIC_ENROLL_PORT}"
    set_env_value "${destination}" L4WAY_PUBLIC_CONTROL_ADDRESS "${PUBLIC_HOST}:${PUBLIC_CONTROL_PORT}"
    existing_public_enroll="${PUBLIC_HOST}:${PUBLIC_ENROLL_PORT}"
    existing_public_control="${PUBLIC_HOST}:${PUBLIC_CONTROL_PORT}"
  fi

  # 节点分发（下载地址 + 验签公钥）和接入地址解耦：升级时无条件补齐。
  # 老部署如果是 Controller-only 装的，这一步会把它缺的那几项补上，
  # 用户在面板里填完接入地址之后立刻就能拿到一键安装命令。
  configure_node_distribution=1

  existing_release_url="$(controller_env_value L4WAY_NODE_RELEASE_URL '')"
  selected_release_url="${existing_release_url}"
  if [[ ${NODE_RELEASE_URL_SET} -eq 1 ]]; then
    selected_release_url="${NODE_RELEASE_URL}"
  elif [[ ${configure_node_distribution} -eq 1 && -z "${selected_release_url}" ]]; then
    selected_release_url="${RELEASE_URL}"
  fi
  if [[ ${configure_node_distribution} -eq 1 &&
    ( ${NODE_RELEASE_URL_SET} -eq 1 || -z "${existing_release_url}" ) ]]; then
    validate_https_url "${selected_release_url}" || die "--node-release-url 必须是有效 HTTPS 地址"
    set_env_value "${destination}" L4WAY_NODE_RELEASE_URL "${selected_release_url}"
  fi

  existing_installer_url="$(controller_env_value L4WAY_NODE_INSTALLER_URL '')"
  selected_installer_url="${existing_installer_url}"
  if [[ ${NODE_INSTALLER_URL_SET} -eq 1 ]]; then
    selected_installer_url="${NODE_INSTALLER_URL}"
  elif [[ ${configure_node_distribution} -eq 1 && -z "${selected_installer_url}" ]]; then
    selected_installer_url="${selected_release_url%/*}/install.sh"
  fi
  if [[ ${configure_node_distribution} -eq 1 &&
    ( ${NODE_INSTALLER_URL_SET} -eq 1 || -z "${existing_installer_url}" ) ]]; then
    validate_https_url "${selected_installer_url}" || die "--node-installer-url 必须是有效 HTTPS 地址"
    set_env_value "${destination}" L4WAY_NODE_INSTALLER_URL "${selected_installer_url}"
  fi

  existing_signing_key="$(controller_env_value L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY '')"
  selected_signing_key="${existing_signing_key}"
  if [[ ${RELEASE_SIGNING_PUBLIC_KEY_SET} -eq 1 ]]; then
    selected_signing_key="${RELEASE_SIGNING_PUBLIC_KEY}"
  elif [[ ${configure_node_distribution} -eq 1 && -z "${selected_signing_key}" ]]; then
    selected_signing_key="${RELEASE_SIGNING_PUBLIC_KEY}"
  fi
  # 和下载地址同理：验签公钥跟"接入地址配没配"没有关系。
  # 原来绑在一起，于是 Controller-only 装出来的部署即便之后在面板里填了地址，
  # 也仍然缺公钥——面板照样给不出一键安装命令。
  if [[ ${RELEASE_SIGNING_PUBLIC_KEY_SET} -eq 1 || -z "${existing_signing_key}" ]]; then
    [[ "${selected_signing_key}" =~ ^[A-Za-z0-9+/]{43}={0,1}$ ]] ||
      die "--release-signing-public-key 格式错误"
    set_env_value "${destination}" L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY "${selected_signing_key}"
  fi
}

create_initial_plan() {
  local plan_file="/var/lib/l4way-controller/.initial-plan.tmp"
  cat >"${TEMP_DIR}/initial-plan.json" <<EOF
{
  "schema_version": 1,
  "id": "${PLAN_ID}",
  "revision": 1,
  "node_offline_after_seconds": 90,
  "nodes": [
    {
      "id": "${INITIAL_NODE_ID}",
      "enabled": true,
      "roles": ["ingress", "exit"],
      "listen_ips": ["${INITIAL_NODE_IP}"],
      "failure_domain": "default",
      "capacity": {"max_forwards": 10000}
    }
  ],
  "backend_pools": [],
  "forwards": []
}
EOF
  /usr/local/bin/l4way-controller plan-validate --file "${TEMP_DIR}/initial-plan.json" >/dev/null
  install -m 0600 -o l4way-controller -g l4way-controller "${TEMP_DIR}/initial-plan.json" "${plan_file}"
  run_as_controller /usr/local/bin/l4way-controller plan-apply \
    --database /var/lib/l4way-controller/l4way.db \
    --file "${plan_file}" \
    --actor installer >/dev/null
  rm -f "${plan_file}"
}

upgrade_controller() {
  require_root
  require_linux_systemd
  require_controller_state
  [[ -f /etc/l4way-controller/l4way-controller.env ]] || die "找不到 Controller 环境配置；请先从备份恢复，避免升级时猜测配置"
  install_packages controller

  SERVICE_NAME="l4way-controller.service"
  SERVICE_WAS_ACTIVE="$(systemctl is-active "${SERVICE_NAME}" 2>/dev/null || true)"
  SERVICE_WAS_ENABLED="$(systemctl is-enabled "${SERVICE_NAME}" 2>/dev/null || true)"
  check_controller_ports

  local arch target_version current_version="" directory durable_backup preflight_tool="" version_output=""
  arch="$(detect_arch)"
  prepare_release controller "${arch}"
  [[ -f "${RELEASE_ROOT}/deploy/systemd/l4way-controller.service" ]] || die "发行包缺少 Controller systemd 单元"
  [[ -f "${RELEASE_ROOT}/web/index.html" ]] || die "发行包缺少 Web 控制台"
  [[ -f "${RELEASE_ROOT}/VERSION" ]] || die "发行包缺少 VERSION"
  target_version="$(tr -d '\r\n' <"${RELEASE_ROOT}/VERSION")"
  [[ "${target_version}" =~ ^[A-Za-z0-9._-]+$ ]] || die "发行包版本格式错误"

  if [[ -x /usr/local/bin/l4way-controller ]]; then
    version_output="$(/usr/local/bin/l4way-controller version 2>/dev/null || true)"
    current_version="$(printf '%s\n' "${version_output}" | sed -nE 's/^[[:space:]]*"controller_version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1)"
  fi
  if [[ -n "${current_version}" && "${current_version}" != "dev" ]] &&
    ! release_version_at_least "${target_version}" "${current_version}"; then
    die "拒绝把 Controller 从 ${current_version} 降级到 ${target_version}；需要回退时请使用完整备份恢复"
  fi

  if [[ ${SKIP_AGENT_CHECK} -eq 0 ]]; then
    preflight_tool="/var/lib/l4way-controller/backups/.upgrade-check-$$-${RANDOM}"
    install -d -m 0750 -o l4way-controller -g l4way-controller /var/lib/l4way-controller/backups
    install -m 0755 -o l4way-controller -g l4way-controller "${RELEASE_BINARY}" "${preflight_tool}"
    if ! run_as_controller "${preflight_tool}" upgrade-check \
      --database /var/lib/l4way-controller/l4way.db \
      --required-agent-version "${target_version}" \
      --offline-after 3m; then
      rm -f -- "${preflight_tool}"
      die "Agent-first 预检未通过；请先升级并确认所有已接入 Agent 在线。仅灾难修复时才使用 --skip-agent-check"
    fi
    rm -f -- "${preflight_tool}"
  else
    warn "已跳过 Agent-first 兼容性检查；这是紧急修复选项"
  fi

  directory="$(resolve_backup_directory)"
  durable_backup="$(next_backup_path "${directory}" pre-upgrade-${target_version})"
  log "升级前创建独立备份"
  export_controller_backup "${RELEASE_BINARY}" "${durable_backup}" || die "升级前备份失败；现有 Controller 未改动"

  [[ -z "${version_output}" ]] || log "当前 Controller：${version_output//$'\n'/ }"
  log "目标 Controller：${target_version}"

  # 程序、配置和 Web 可在服务运行时复制进临时回滚区；数据库必须在
  # Controller 完全停止、WAL 回写完成后再捕获。
  backup_path /usr/local/bin/l4way-controller
  backup_path /etc/systemd/system/l4way-controller.service
  backup_path /etc/l4way-controller/l4way-controller.env
  backup_path /opt/l4way/web

  # Existing installations preserve every setting by default. Only explicit
  # command-line overrides are validated and persisted for the next restart.
  apply_upgrade_env_overrides

  log "停止 Controller 控制面并开始离线升级（Agent 会继续保留 last-known-good 转发）"
  systemctl stop "${SERVICE_NAME}"
  systemctl is-active --quiet "${SERVICE_NAME}" && die "Controller 未能停止，已取消升级"
  backup_path /var/lib/l4way-controller/l4way.db
  backup_path /var/lib/l4way-controller/l4way.db-wal
  backup_path /var/lib/l4way-controller/l4way.db-shm
  backup_path /var/lib/l4way-controller/controller-noise.key

  install_controller_release_files
  chown -R l4way-controller:l4way-controller /var/lib/l4way-controller
  run_as_controller /usr/local/bin/l4way-controller migrate \
    --database /var/lib/l4way-controller/l4way.db >/dev/null
  /usr/local/bin/l4way-controller version >/dev/null

  systemctl daemon-reload
  if [[ "${SERVICE_WAS_ENABLED}" == "enabled" ]]; then
    systemctl enable "${SERVICE_NAME}" >/dev/null
  else
    systemctl disable "${SERVICE_NAME}" >/dev/null 2>&1 || true
  fi
  if [[ "${SERVICE_WAS_ACTIVE}" == "active" ]]; then
    systemctl start "${SERVICE_NAME}"
    controller_health_check || die "新版 Controller 健康检查失败"
  fi

  COMMITTED=1
  log "Controller 已安全升级到 ${target_version}"
  log "升级前备份：${durable_backup}"
  if [[ "${SERVICE_WAS_ACTIVE}" != "active" ]]; then
    log "升级前 Controller 处于停机状态，现已保持停机；需要运行时请手动启动服务"
  fi
}

install_controller() {
  require_root
  require_linux_systemd
  if [[ -f /var/lib/l4way-controller/l4way.db || -f /var/lib/l4way-controller/controller-noise.key ]]; then
    if [[ ! -f /var/lib/l4way-controller/l4way.db || ! -f /var/lib/l4way-controller/controller-noise.key ]]; then
      die "检测到不完整的 Controller 状态；请使用 controller-restore 从备份恢复"
    fi
    upgrade_controller
    return
  fi
  configure_controller_inputs
  install_packages controller
  SERVICE_NAME="l4way-controller.service"
  SERVICE_WAS_ACTIVE="$(systemctl is-active "${SERVICE_NAME}" 2>/dev/null || true)"
  SERVICE_WAS_ENABLED="$(systemctl is-enabled "${SERVICE_NAME}" 2>/dev/null || true)"
  check_controller_ports
  local arch fresh_database=0 generated_password="" password_source="" owner_result=""
  arch="$(detect_arch)"
  prepare_release controller "${arch}"
  [[ -f "${RELEASE_ROOT}/deploy/systemd/l4way-controller.service" ]] ||
    die "发行包缺少 Controller systemd 单元"
  [[ -f "${RELEASE_ROOT}/web/index.html" ]] || die "发行包缺少 Web 控制台"
  command -v runuser >/dev/null 2>&1 || die "缺少 runuser"

  if [[ ! -f /var/lib/l4way-controller/l4way.db ]]; then
    fresh_database=1
  fi
  TEMP_DIR="${TEMP_DIR:-$(mktemp -d -t l4way-install.XXXXXXXX)}"
  backup_path /usr/local/bin/l4way-controller
  backup_path /etc/systemd/system/l4way-controller.service
  backup_path /etc/l4way-controller/l4way-controller.env
  backup_path /opt/l4way/web
  backup_path /var/lib/l4way-controller

  log "安装 Controller 和 Web 控制台"
  if ! getent passwd l4way-controller >/dev/null 2>&1; then
    useradd --system --home-dir /var/lib/l4way-controller --shell /usr/sbin/nologin l4way-controller
    CONTROLLER_USER_CREATED=1
  fi
  install -d -m 0750 -o l4way-controller -g l4way-controller /var/lib/l4way-controller
  install -d -m 0750 -o l4way-controller -g l4way-controller /var/lib/l4way-controller/backups
  chown -R l4way-controller:l4way-controller /var/lib/l4way-controller
  if [[ ${fresh_database} -eq 1 ]]; then
    install -m 0600 -o l4way-controller -g l4way-controller /dev/null /var/lib/l4way-controller/.needs-owner-init
  fi
  install -d -m 0755 /opt/l4way
  install_controller_release_files
  write_controller_env

  if [[ ! -f /var/lib/l4way-controller/controller-noise.key ]]; then
    run_as_controller /usr/local/bin/l4way-controller key-init --dir /var/lib/l4way-controller >/dev/null
  fi
  run_as_controller /usr/local/bin/l4way-controller migrate --database /var/lib/l4way-controller/l4way.db >/dev/null

  if [[ -f /var/lib/l4way-controller/.needs-owner-init ]]; then
    if [[ -n "${OWNER_PASSWORD_FILE}" ]]; then
      [[ -f "${OWNER_PASSWORD_FILE}" ]] || die "找不到管理员密码文件"
      password_source="${OWNER_PASSWORD_FILE}"
    else
      generated_password="$(od -An -N18 -tx1 /dev/urandom | tr -d ' \n')"
      password_source="${TEMP_DIR}/owner-password"
      printf '%s\n' "${generated_password}" >"${password_source}"
    fi
    install -m 0600 -o l4way-controller -g l4way-controller "${password_source}" /var/lib/l4way-controller/.owner-password.tmp
    if ! owner_result="$(run_as_controller /usr/local/bin/l4way-controller owner-init \
      --database /var/lib/l4way-controller/l4way.db \
      --username "${OWNER_USERNAME}" \
      --display-name "${OWNER_DISPLAY_NAME}" \
      --password-file /var/lib/l4way-controller/.owner-password.tmp \
      --if-missing)"; then
      rm -f /var/lib/l4way-controller/.owner-password.tmp
      die "管理员账号初始化失败"
    fi
    rm -f /var/lib/l4way-controller/.owner-password.tmp
    rm -f /var/lib/l4way-controller/.needs-owner-init
    if [[ -n "${generated_password}" && "${owner_result}" == *'"created": true'* ]]; then
      printf '\n管理员账号：%s\n管理员初始密码：%s\n' "${OWNER_USERNAME}" "${generated_password}"
      printf '此密码只显示一次，请立即保存并在首次登录后修改。\n\n'
    elif [[ "${owner_result}" == *'"created": false'* ]]; then
      warn "管理员账号已存在，保留原密码"
    fi
  fi
  if [[ -n "${INITIAL_NODE_ID}" ]]; then
    if ! run_as_controller /usr/local/bin/l4way-controller plan-status \
      --database /var/lib/l4way-controller/l4way.db \
      --plan-id "${PLAN_ID}" >/dev/null 2>&1; then
      run_as_controller /usr/local/bin/l4way-controller ensure-node \
        --database /var/lib/l4way-controller/l4way.db \
        --node-id "${INITIAL_NODE_ID}" >/dev/null
      create_initial_plan
    fi
  fi

  systemctl daemon-reload
  systemctl enable "${SERVICE_NAME}"
  systemctl restart "${SERVICE_NAME}"
  systemctl is-active --quiet "${SERVICE_NAME}" || {
    systemctl status "${SERVICE_NAME}" --no-pager >&2 || true
    die "Controller 启动失败"
  }
  COMMITTED=1
  log "Controller 安装完成"
  if [[ "${MANAGEMENT_ACCESS}" == "ssh" ]]; then
    printf '\n面板仅监听本机。请在电脑上建立 SSH 隧道：\n'
    printf '  ssh -L 18080:127.0.0.1:8080 <服务器用户>@<Controller 主机>\n'
    printf '然后打开：http://127.0.0.1:18080\n'
  else
    printf '\n面板仍仅监听本机；请让同机 HTTPS 反向代理转发到 127.0.0.1:8080，并剥离客户端伪造的转发头。\n'
    printf '面板地址：%s\n' "${MANAGEMENT_URL}"
  fi
  if [[ -n "${PUBLIC_HOST}" ]]; then
    printf 'Agent 接入地址已配置。需要在云防火墙放行：TCP %s、%s；使用跨节点连接时再放行 WireGuard UDP 端口。
' "${PUBLIC_ENROLL_PORT}" "${PUBLIC_CONTROL_PORT}"
  else
    printf '当前是 Controller-only 安装。需要接入 Agent 时，在面板的「系统设置 → 节点接入」里填 IP 和端口即可，不必重跑安装器。
'
  fi
  if [[ -n "${INITIAL_NODE_ID}" ]]; then
    printf '已预置第一台节点：%s\n' "${INITIAL_NODE_ID}"
  else
    printf '下一步：在面板“节点”页生成一次性安装命令，节点上线后完成节点配置，再创建线路。\n'
  fi
  printf '\n忘记 Owner 密码时，按以下离线流程恢复（会吊销该 Owner 的全部登录会话）：\n'
  printf '  sudo systemctl stop l4way-controller.service\n'
  printf '  sudo install -m 0600 -o l4way-controller -g l4way-controller <新密码文件> /var/lib/l4way-controller/.owner-recovery-password\n'
  printf '  sudo -u l4way-controller /usr/local/bin/l4way-controller owner-reset-password --database /var/lib/l4way-controller/l4way.db --password-file /var/lib/l4way-controller/.owner-recovery-password --yes\n'
  printf '  sudo rm -f /var/lib/l4way-controller/.owner-recovery-password && sudo systemctl start l4way-controller.service\n'
}

confirm_restore() {
  [[ ${ASSUME_YES} -eq 1 ]] && return 0
  local answer
  answer="$(read_tty "恢复会替换当前数据库和 Controller 身份；输入 RESTORE 确认")"
  [[ "${answer}" == "RESTORE" ]] || die "已取消恢复"
}

restore_controller() {
  require_root
  require_linux_systemd
  getent passwd l4way-controller >/dev/null 2>&1 || die "找不到 l4way-controller 系统用户；请先安装 Controller"
  command -v runuser >/dev/null 2>&1 || die "缺少 runuser"
  [[ -x /usr/local/bin/l4way-controller ]] || die "找不到已安装的 Controller 程序；请先安装或修复 Controller"
  if [[ -z "${BACKUP_FILE}" ]]; then
    [[ ${NON_INTERACTIVE} -eq 0 ]] || die "请提供 --backup-file"
    BACKUP_FILE="$(read_tty "要恢复的备份文件")"
  fi
  [[ -f "${BACKUP_FILE}" ]] || die "找不到备份文件：${BACKUP_FILE}"
  local source_directory source backup_directory safety_backup=""
  source_directory="$(cd -- "$(dirname -- "${BACKUP_FILE}")" && pwd -P)"
  source="${source_directory}/$(basename -- "${BACKUP_FILE}")"
  [[ -f "${source}" ]] || die "备份文件不是普通文件"
  confirm_restore

  SERVICE_NAME="l4way-controller.service"
  SERVICE_WAS_ACTIVE="$(systemctl is-active "${SERVICE_NAME}" 2>/dev/null || true)"
  SERVICE_WAS_ENABLED="$(systemctl is-enabled "${SERVICE_NAME}" 2>/dev/null || true)"
  if [[ -f /var/lib/l4way-controller/l4way.db && -f /var/lib/l4way-controller/controller-noise.key ]]; then
    backup_directory="$(resolve_backup_directory)"
    safety_backup="$(next_backup_path "${backup_directory}" pre-restore)"
    log "恢复前先保存当前 Controller 的安全备份"
    export_controller_backup /usr/local/bin/l4way-controller "${safety_backup}" || die "恢复前安全备份失败；当前数据未改动"
  else
    warn "当前 Controller 状态不完整，无法生成恢复前安全备份"
  fi

  TEMP_DIR="${TEMP_DIR:-$(mktemp -d -t l4way-restore.XXXXXXXX)}"
  # 先保护一个不会被修改的小文件，用于在停止服务失败时也触发服务状态恢复。
  backup_path /etc/l4way-controller/l4way-controller.env
  systemctl stop "${SERVICE_NAME}" 2>/dev/null || true
  systemctl is-active --quiet "${SERVICE_NAME}" && die "Controller 未能停止，已取消恢复"
  backup_path /var/lib/l4way-controller/l4way.db
  backup_path /var/lib/l4way-controller/l4way.db-wal
  backup_path /var/lib/l4way-controller/l4way.db-shm
  backup_path /var/lib/l4way-controller/controller-noise.key

  rm -f -- \
    /var/lib/l4way-controller/l4way.db \
    /var/lib/l4way-controller/l4way.db-wal \
    /var/lib/l4way-controller/l4way.db-shm \
    /var/lib/l4way-controller/controller-noise.key
  run_as_controller /usr/local/bin/l4way-controller restore \
    --in "${source}" \
    --database /var/lib/l4way-controller/l4way.db \
    --controller-key /var/lib/l4way-controller/controller-noise.key >/dev/null
  chown l4way-controller:l4way-controller \
    /var/lib/l4way-controller/l4way.db \
    /var/lib/l4way-controller/controller-noise.key

  if [[ "${SERVICE_WAS_ACTIVE}" == "active" ]]; then
    systemctl start "${SERVICE_NAME}"
    controller_health_check || die "恢复后的 Controller 健康检查失败"
  fi
  COMMITTED=1
  log "Controller 备份恢复完成：${source}"
  [[ -z "${safety_backup}" ]] || log "恢复前安全备份：${safety_backup}"
  if [[ "${SERVICE_WAS_ACTIVE}" != "active" ]]; then
    log "恢复前 Controller 处于停机状态，现已保持停机"
  fi
}

install_agent() {
  require_root
  require_linux_systemd
  local arch
  arch="$(detect_arch)"
  if [[ -z "${BUNDLE_BASE64}" ]]; then
    [[ ${NON_INTERACTIVE} -eq 0 ]] || die "请提供 --bundle-base64"
    BUNDLE_BASE64="$(read_tty "粘贴面板生成的一次性接入码")"
  fi
  [[ "${BUNDLE_BASE64}" =~ ^[A-Za-z0-9_-]+={0,2}$ ]] || die "一次性接入码格式错误"
  if [[ -n "${RELEASE_SIGNING_PUBLIC_KEY}" ]]; then
    [[ "${RELEASE_SIGNING_PUBLIC_KEY}" =~ ^[A-Za-z0-9+/]{43}={0,1}$ ]] || die "发行签名公钥格式错误"
  fi
  if [[ -n "${PUBLIC_INTERFACE}" || ${ALLOW_TC_ROOT_REPLACE} -eq 1 ]]; then
    [[ -n "${PUBLIC_INTERFACE}" && ${ALLOW_TC_ROOT_REPLACE} -eq 1 ]] ||
      die "--public-interface 与 --allow-tc-root-replace 必须同时使用"
    [[ "${PUBLIC_INTERFACE}" =~ ^[A-Za-z0-9_.:-]{1,15}$ ]] || die "公网网卡名称格式错误"
  fi
  install_packages agent
  prepare_release agent "${arch}"
  backup_path /etc/sysctl.d/90-l4way-forwarding.conf
  if [[ -r /proc/sys/net/ipv4/ip_forward ]]; then
    IP_FORWARD_PREVIOUS="$(< /proc/sys/net/ipv4/ip_forward)"
  fi
  enable_ipv4_forwarding

  SERVICE_NAME="l4way-agent.service"
  SERVICE_WAS_ACTIVE="$(systemctl is-active "${SERVICE_NAME}" 2>/dev/null || true)"
  SERVICE_WAS_ENABLED="$(systemctl is-enabled "${SERVICE_NAME}" 2>/dev/null || true)"
  backup_path /usr/local/bin/l4way-agent
  backup_path /etc/systemd/system/l4way-agent.service
  backup_path /etc/systemd/system/l4way-agent-maintenance.service
  # `l4way-agent install` creates its durable state before contacting the
  # Controller. Keep that directory in the rollback set so a failed initial
  # enrollment leaves no incomplete local identity or state behind.
  backup_path /var/lib/l4way-agent
  local -a arguments=(install --bundle-base64 "${BUNDLE_BASE64}")
  if [[ -n "${RELEASE_SIGNING_PUBLIC_KEY}" ]]; then
    arguments+=(--release-signing-public-key "${RELEASE_SIGNING_PUBLIC_KEY}")
  fi
  if [[ ${ENABLE_FABRIC} -eq 1 ]]; then
    arguments+=(--enable-fabric)
  fi
  if [[ -n "${PUBLIC_INTERFACE}" ]]; then
    arguments+=(--public-interface "${PUBLIC_INTERFACE}" --allow-tc-root-replace)
  fi
  chmod 0755 "${RELEASE_BINARY}"
  log "安装并接入 Agent"
  if ! "${RELEASE_BINARY}" "${arguments[@]}"; then
    if [[ -s /var/lib/l4way-agent/identity/identity.json ]]; then
      COMMITTED=1
      die "节点身份已接入，但 systemd 启动失败；已保留程序和身份，请查看 systemctl status l4way-agent"
    fi
    die "Agent 安装或接入失败"
  fi
  systemctl is-active --quiet "${SERVICE_NAME}" || {
    systemctl status "${SERVICE_NAME}" --no-pager >&2 || true
    die "Agent 启动失败"
  }
  COMMITTED=1
  log "Agent 安装完成"
  systemctl status "${SERVICE_NAME}" --no-pager --lines=5 || true
}

doctor() {
  [[ "$(uname -s)" == "Linux" ]] || die "仅支持 Linux"
  local failures=0 command service component="${DOCTOR_COMPONENT}"
  [[ -z "${component}" || "${component}" == "controller" || "${component}" == "agent" ]] ||
    die "doctor 的 --component 只能是 controller 或 agent"
  printf 'L4Way 环境检查\n'
  printf '  系统：%s %s\n' "$(uname -s)" "$(uname -r)"
  printf '  架构：%s\n' "$(uname -m)"
  local -a commands services
  if [[ "${component}" == "controller" ]]; then
    commands=(systemctl sha256sum tar)
    services=(l4way-controller.service)
  elif [[ "${component}" == "agent" ]]; then
    commands=(systemctl ip nft tc conntrack sha256sum tar)
    services=(l4way-agent.service)
  else
    commands=(systemctl ip nft tc conntrack sha256sum tar)
    services=(l4way-controller.service l4way-agent.service)
  fi
  for command in "${commands[@]}"; do
    if command -v "${command}" >/dev/null 2>&1; then
      printf '  [正常] %s\n' "${command}"
    else
      printf '  [缺少] %s\n' "${command}"
      failures=$((failures + 1))
    fi
  done
  if [[ "${component}" != "controller" ]]; then
    if [[ -r /proc/sys/net/ipv4/ip_forward && "$(< /proc/sys/net/ipv4/ip_forward)" == "1" ]]; then
      printf '  [正常] IPv4 转发已开启\n'
    else
      printf '  [提醒] IPv4 转发未开启\n'
    fi
  fi
  for service in "${services[@]}"; do
    if systemctl list-unit-files "${service}" --no-legend 2>/dev/null | grep -q "${service}"; then
      printf '  [%s] %s\n' "$(systemctl is-active "${service}" 2>/dev/null || true)" "${service}"
    fi
  done
  if [[ ${failures} -gt 0 ]]; then
    die "发现 ${failures} 个缺失依赖"
  fi
  log "基础环境正常"
}

verify_release() {
  [[ "$(uname -s)" == "Linux" ]] || die "仅支持 Linux"
  local arch
  arch="$(detect_arch)"
  prepare_release controller "${arch}"
  [[ -f "${RELEASE_ROOT}/deploy/systemd/l4way-controller.service" ]] ||
    die "发行包缺少 Controller systemd 单元"
  [[ -f "${RELEASE_ROOT}/web/index.html" ]] || die "发行包缺少 Web 控制台"
  prepare_release agent "${arch}"
  log "发行包外层校验、内部二进制校验和安装文件检查均通过"
  COMMITTED=1
}

confirm_purge() {
  [[ ${PURGE} -eq 1 ]] || return 0
  if [[ ${ASSUME_YES} -eq 1 ]]; then
    return 0
  fi
  local answer
  answer="$(read_tty "将永久删除数据库或节点身份，输入 DELETE 确认")"
  [[ "${answer}" == "DELETE" ]] || die "已取消"
}

purge_managed_l4way_nft_table() {
  if ! command -v nft >/dev/null 2>&1; then
    warn "未找到 nft；无法验证内核表归属"
    return 1
  fi
  local table
  if ! table="$(nft list table inet l4way 2>/dev/null)"; then
    return 0
  fi
  if ! grep -Eq 'counter[[:space:]]+l4way_generation_[1-9][0-9]*' <<<"${table}" ||
    ! grep -Eq 'counter[[:space:]]+l4way_desired_[0-9a-f]{64}' <<<"${table}" ||
    ! grep -Eq 'counter[[:space:]]+l4way_program_[0-9a-f]{64}' <<<"${table}"; then
    warn "检测到未标记为 L4Way 管理的 inet l4way 表，已拒绝删除"
    return 1
  fi
  if ! nft delete table inet l4way; then
    warn "删除 L4Way nftables 表失败"
    return 1
  fi
}

uninstall_l4way() {
  require_root
  require_linux_systemd
  local component="${UNINSTALL_COMPONENT}"
  if [[ -z "${component}" && ${NON_INTERACTIVE} -eq 0 ]]; then
    component="$(read_tty "卸载 controller 还是 agent")"
  fi
  [[ "${component}" == "controller" || "${component}" == "agent" ]] ||
    die "请使用 --component controller 或 --component agent"
  confirm_purge
  if [[ "${component}" == "controller" ]]; then
    systemctl disable --now l4way-controller.service 2>/dev/null || true
    rm -f /etc/systemd/system/l4way-controller.service /usr/local/bin/l4way-controller
    if [[ ${PURGE} -eq 1 ]]; then
      rm -rf -- /var/lib/l4way-controller /etc/l4way-controller /opt/l4way/web
    fi
  else
    warn "停止 Agent 不会主动清空 last-known-good 转发；请先在面板移除转发并等待节点同步"
    local agent_was_active
    agent_was_active="$(systemctl is-active l4way-agent.service 2>/dev/null || true)"
    if [[ ${PURGE} -eq 1 ]]; then
      systemctl stop l4way-agent.service 2>/dev/null || true
      if ! purge_managed_l4way_nft_table; then
        if [[ "${agent_was_active}" == "active" ]]; then
          systemctl start l4way-agent.service 2>/dev/null || true
        fi
        die "未能安全清理 L4Way nftables 表，已取消卸载"
      fi
    fi
    systemctl disable --now l4way-agent.service 2>/dev/null || true
    rm -f /etc/systemd/system/l4way-agent.service /etc/systemd/system/l4way-agent-maintenance.service /usr/local/bin/l4way-agent
    if [[ ${PURGE} -eq 1 ]]; then
      rm -rf -- /var/lib/l4way-agent
      rm -f /etc/sysctl.d/90-l4way-forwarding.conf
    fi
  fi
  systemctl daemon-reload
  COMMITTED=1
  if [[ ${PURGE} -eq 1 ]]; then
    log "${component} 已卸载，数据已清除"
  else
    log "${component} 已卸载，数据与身份仍保留"
  fi
}

main() {
  select_mode "$@"
  parse_args "${REMAINING_ARGS[@]}"
  case "${MODE}" in
    controller) install_controller ;;
    controller-upgrade) upgrade_controller ;;
    controller-backup) controller_backup ;;
    controller-restore) restore_controller ;;
    agent) install_agent ;;
    verify) verify_release ;;
    doctor) doctor ;;
    uninstall) uninstall_l4way ;;
    help|-h|--help) usage ;;
    *) usage; die "不支持的操作：${MODE}" ;;
  esac
}

if [[ "${BASH_SOURCE[0]:-$0}" == "$0" ]]; then
  main "$@"
fi
