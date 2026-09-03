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
if [[ -e "${stage}" || -e "${archive}" || -e "${checksum}" || -e "${signature}" ]]; then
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

# 发行包里的文本文件不能带 CRLF，否则 Linux 上跑不起来。原因和背景见脚本内注释。
bash "${root}/hack/check-crlf.sh" "${stage}" "${output_root}/install.sh"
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
  # 不再产出 .pub 文件：安装器验签用的是 install.sh 里固定的那份公钥，从来不下载它；
  # Release 页面本身也会显示每个资产的 SHA-256。这里只打印出来供人工核对。
  chmod 0644 "${checksum}" "${signature}"
  echo "release signature: ${signature}"
  echo "release signing public key: ${signing_public_key}"

  # 签名公钥必须和 install.sh 里固定的那份一致。不一致时装出来的节点会全部
  # 验签失败，而那要等到第一台节点接入才暴露——在这里当场拦住。
  pinned_key="$(sed -nE 's/^DEFAULT_RELEASE_SIGNING_PUBLIC_KEY="([^"]+)"$/\1/p' "${root}/install.sh")"
  if [[ "${pinned_key}" != "${signing_public_key}" ]]; then
    echo "signing key does not match DEFAULT_RELEASE_SIGNING_PUBLIC_KEY in install.sh" >&2
    echo "  installer pins: ${pinned_key}" >&2
    echo "  signed with:    ${signing_public_key}" >&2
    exit 1
  fi
elif [[ "${require_signature}" == "1" ]]; then
  echo "release signature was required but not created" >&2
  exit 1
else
  echo "warning: archive is unsigned; set L4WAY_RELEASE_SIGNING_CONTROLLER_KEY to create ${signature}" >&2
fi

echo "release directory: ${stage}"
echo "release archive: ${archive}"
