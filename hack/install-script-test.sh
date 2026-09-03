#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
workspace="$(mktemp -d -t l4way-installer-test.XXXXXXXX)"
trap 'rm -rf -- "${workspace}"' EXIT

# shellcheck source=../install.sh
source "${root}/install.sh"
TEMP_DIR="${workspace}"

# curl | bash -s -- … runs from standard input, where BASH_SOURCE can be
# empty under nounset. The installer must still enter main normally.
cat "${root}/install.sh" | bash -s -- --help >/dev/null

openssl genpkey -algorithm Ed25519 -out "${workspace}/private.pem" >/dev/null 2>&1
openssl pkey -in "${workspace}/private.pem" -pubout -outform DER -out "${workspace}/public.der" >/dev/null 2>&1
RELEASE_SIGNING_PUBLIC_KEY="$(tail -c 32 "${workspace}/public.der" | base64 | tr -d '\r\n')"
checksum="$(printf 'a%.0s' {1..64})"
printf 'flux-agent-release/v1\n%s\n' "${checksum}" >"${workspace}/message"
openssl pkeyutl -sign -inkey "${workspace}/private.pem" -rawin \
  -in "${workspace}/message" -out "${workspace}/signature.bin" >/dev/null 2>&1
base64 <"${workspace}/signature.bin" | tr -d '\r\n' >"${workspace}/signature"

verify_release_signature "${checksum}" "${workspace}/signature"
if (verify_release_signature "${checksum/a/b}" "${workspace}/signature" >/dev/null 2>&1); then
  printf 'tampered release signature unexpectedly verified\n' >&2
  exit 1
fi

release_version_at_least 2.0.0 2.0.0
release_version_at_least 2.1.0 2.0.9
if release_version_at_least 1.9.9 2.0.0; then
  printf 'release downgrade comparison unexpectedly succeeded\n' >&2
  exit 1
fi
if release_version_at_least 2.0.0-rc.1 2.0.0-rc.2; then
  printf 'ambiguous prerelease downgrade comparison unexpectedly succeeded\n' >&2
  exit 1
fi

# Upgrade mode must preserve existing settings and only apply explicit
# overrides. Stub the fixed system path so this contract is testable without
# root or systemd.
declare -A controller_env=(
  [L4WAY_PUBLIC_ENROLL_ADDRESS]=""
  [L4WAY_PUBLIC_CONTROL_ADDRESS]=""
  [L4WAY_NODE_INSTALLER_URL]=""
  [L4WAY_NODE_RELEASE_URL]=""
  [L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY]=""
)
controller_env_value() {
  local key="$1"
  local fallback="$2"
  printf '%s' "${controller_env[${key}]:-${fallback}}"
}
set_env_value() {
  controller_env["$2"]="$3"
}

PUBLIC_HOST="203.0.113.10"
PUBLIC_HOST_SET=1
PUBLIC_ENROLL_PORT="8443"
PUBLIC_CONTROL_PORT="9443"
RELEASE_URL="https://downloads.example/l4way/l4way-linux.tar.gz"
RELEASE_SIGNING_PUBLIC_KEY_SET=0
NODE_INSTALLER_URL_SET=0
NODE_RELEASE_URL_SET=0
MANAGEMENT_ACCESS_SET=0
MANAGEMENT_URL_SET=0
COOKIE_SECURE_SET=0
PLAN_ID_SET=0
OWNER_USERNAME_SET=0
OWNER_DISPLAY_NAME_SET=0
OWNER_PASSWORD_FILE_SET=0
INITIAL_NODE_ID_SET=0
INITIAL_NODE_IP_SET=0
apply_upgrade_env_overrides

[[ "${controller_env[L4WAY_PUBLIC_ENROLL_ADDRESS]}" == "203.0.113.10:8443" ]]
[[ "${controller_env[L4WAY_PUBLIC_CONTROL_ADDRESS]}" == "203.0.113.10:9443" ]]
[[ "${controller_env[L4WAY_NODE_RELEASE_URL]}" == "${RELEASE_URL}" ]]
[[ "${controller_env[L4WAY_NODE_INSTALLER_URL]}" == "https://downloads.example/l4way/install.sh" ]]
[[ "${controller_env[L4WAY_NODE_RELEASE_SIGNING_PUBLIC_KEY]}" == "${RELEASE_SIGNING_PUBLIC_KEY}" ]]

controller_env[L4WAY_NODE_RELEASE_URL]="https://stable.example/l4way.tar.gz"
controller_env[L4WAY_NODE_INSTALLER_URL]="https://stable.example/install.sh"
PUBLIC_HOST="198.51.100.7"
apply_upgrade_env_overrides
[[ "${controller_env[L4WAY_NODE_RELEASE_URL]}" == "https://stable.example/l4way.tar.gz" ]]
[[ "${controller_env[L4WAY_NODE_INSTALLER_URL]}" == "https://stable.example/install.sh" ]]

# 端口可自定义：8443/9443 只是默认值
PUBLIC_ENROLL_PORT="18443"
PUBLIC_CONTROL_PORT="19443"
PUBLIC_HOST="203.0.113.10"
apply_upgrade_env_overrides
[[ "${controller_env[L4WAY_PUBLIC_ENROLL_ADDRESS]}" == "203.0.113.10:18443" ]]
[[ "${controller_env[L4WAY_PUBLIC_CONTROL_ADDRESS]}" == "203.0.113.10:19443" ]]

for mode in controller-upgrade controller-backup controller-restore; do
  grep -q "${mode})" "${root}/install.sh"
done

printf 'install.sh tests passed\n'
