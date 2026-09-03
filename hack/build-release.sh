#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="${1:-beta}"
output_root="${2:-${root}/dist}"
release_name="l4way-${version}"
stage="${output_root}/${release_name}"
archive="${output_root}/${release_name}.tar.gz"
checksum="${archive}.sha256"
signature="${checksum}.sig"
signing_public_key_file="${checksum}.pub"
require_signature="${L4WAY_REQUIRE_RELEASE_SIGNATURE:-0}"

if [[ ! "${version}" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "version may only contain letters, digits, dots, underscores and hyphens" >&2
  exit 2
fi
if [[ "${require_signature}" != "0" && "${require_signature}" != "1" ]]; then
  echo "L4WAY_REQUIRE_RELEASE_SIGNATURE must be 0 or 1" >&2
  exit 2
fi
if [[ "${require_signature}" == "1" && -z "${L4WAY_RELEASE_SIGNING_CONTROLLER_KEY:-}" ]]; then
  echo "a release signature is required; set L4WAY_RELEASE_SIGNING_CONTROLLER_KEY" >&2
  exit 2
fi
if [[ -n "${L4WAY_RELEASE_SIGNING_CONTROLLER_KEY:-}" && ! -f "${L4WAY_RELEASE_SIGNING_CONTROLLER_KEY}" ]]; then
  echo "L4WAY_RELEASE_SIGNING_CONTROLLER_KEY does not exist" >&2
  exit 2
fi
if [[ -e "${stage}" || -e "${archive}" || -e "${checksum}" || -e "${signature}" || -e "${signing_public_key_file}" ]]; then
  echo "release output already exists: ${release_name}" >&2
  exit 2
fi

command -v go >/dev/null
command -v node >/dev/null
command -v corepack >/dev/null
command -v sha256sum >/dev/null
command -v tar >/dev/null

node -e 'const major=Number(process.versions.node.split(".")[0]); if (major < 20) { throw new Error("Node.js 20 or newer is required") }'


cd "${root}"
bash -n install.sh
bash install.sh --help >/dev/null
bash hack/install-script-test.sh
go test ./...
for arch in amd64 arm64; do
  CGO_ENABLED=0 GOOS=linux GOARCH="${arch}" go build -trimpath \
    -ldflags="-s -w -X main.controllerVersion=${version} -X l4way.local/l4way/internal/control.AgentVersion=${version}" \
    -o "${stage}/bin/l4way-controller-linux-${arch}" ./cmd/l4way-controller
  CGO_ENABLED=0 GOOS=linux GOARCH="${arch}" go build -trimpath \
    -ldflags="-s -w -X l4way.local/l4way/internal/control.AgentVersion=${version}" \
    -o "${stage}/bin/l4way-agent-linux-${arch}" ./cmd/l4way-agent
done

cd "${root}/web"
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm build
if grep -R -I -l -E 'owner123|alice123|bob123|平台管理员|t-orbital|u-owner|mockFetch|mock/adapter' dist >/dev/null; then
  echo "production web bundle contains development Mock data" >&2
  exit 1
fi
cp -a dist/. "${stage}/web/"

cd "${root}"
cp -a deploy/. "${stage}/deploy/"
install -m 0755 install.sh "${stage}/install.sh"
install -m 0755 install.sh "${output_root}/install.sh"
# 发行包里带 README、更新记录和许可，不带内部决策记录：后者是维护者自己的流水账。
# LICENSE 必须随发行包分发——Apache 2.0 第 4 条要求的就是这个。
cp README.md "${stage}/README.md"
cp CHANGELOG.md "${stage}/CHANGELOG.md"
cp LICENSE "${stage}/LICENSE"
printf '%s\n' "${version}" >"${stage}/VERSION"

# 发行包里的文本文件一律不能带 CRLF。
#
# 它们最终都在 Linux 上被直接消费：install.sh 由 bash 执行，systemd 单元和
# env 由服务读取。带 CRLF 的话 set -Eeuo pipefail 后面跟一个回车符，bash 会
# 报 "invalid option name" 并在第二行退出——一键安装当场全挂。
#
# 这不是假想：2.1.0 第一次就是在 Windows 上构建的，core.autocrlf 把工作区
# 转成 CRLF，而这里是直接从工作区拷文件。.gitattributes 已经把源头钉死，
# 这道闸门是防止换台机器、换个配置又漏出去。
crlf_offenders="$(grep -Ilr --include='*.sh' --include='*.service' \
  --include='*.example' --include='*.conf' --include='*.md' \
  -e $'\r' "${stage}" || true)"
if grep -Iq -e $'\r' "${output_root}/install.sh"; then
  crlf_offenders="${crlf_offenders} ${output_root}/install.sh"
fi
if [[ -n "${crlf_offenders//[[:space:]]/}" ]]; then
  echo "release contains CRLF text files; Linux will not run them:" >&2
  printf '  %s\n' ${crlf_offenders} >&2
  exit 1
fi
(
  cd "${stage}"
  find bin -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
)
tar -C "${output_root}" -czf "${archive}" "${release_name}"
(
  cd "${output_root}"
  sha256sum "${release_name}.tar.gz" > "${release_name}.tar.gz.sha256"
)

# A Controller-ready release needs a detached signature for subsequent Agent
# upgrades. The key is domain-separated from the Controller Noise identity by
# `l4way-controller release-sign`; the matching public key is printed below and
# is the value passed to install.sh as --release-signing-public-key.
if [[ -n "${L4WAY_RELEASE_SIGNING_CONTROLLER_KEY:-}" ]]; then
  # Use go run instead of a Linux release binary so signing also works on the
  # build host before the archive is deployed.
  signature_result="$(go run ./cmd/l4way-controller release-sign \
    --controller-key "${L4WAY_RELEASE_SIGNING_CONTROLLER_KEY}" \
    --checksum-file "${checksum}")"
  signing_public_key="$(printf '%s\n' "${signature_result}" | sed -nE 's/^[[:space:]]*"public_key"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p')"
  [[ -n "${signing_public_key}" ]] || {
    echo "could not read the release signing public key" >&2
    exit 1
  }
  [[ -s "${signature}" ]] || {
    echo "release signature was not created" >&2
    exit 1
  }
  printf '%s\n' "${signing_public_key}" > "${signing_public_key_file}"
  chmod 0644 "${checksum}" "${signature}" "${signing_public_key_file}"
  echo "release signature: ${signature}"
  echo "release signing public key file: ${signing_public_key_file}"
  echo "release signing public key: ${signing_public_key}"
elif [[ "${require_signature}" == "1" ]]; then
  echo "release signature was required but not created" >&2
  exit 1
else
  echo "warning: archive is unsigned; set L4WAY_RELEASE_SIGNING_CONTROLLER_KEY to create ${signature}" >&2
fi

echo "release directory: ${stage}"
echo "release archive: ${archive}"
