#!/usr/bin/env bash
#
# 发行包里的文本文件一律不能带 CRLF。
#
# 它们最终都在 Linux 上被直接消费：install.sh 由 bash 执行，systemd 单元和
# env 由服务读取。带 CRLF 的话，`set -Eeuo pipefail` 后面跟着的那个回车符会
# 让 bash 报 "invalid option name" 并在第二行退出——一键安装当场全挂。
#
# 这不是假想。2.1.0 第一次发布就是在 Windows 上构建的：core.autocrlf 把检出
# 的工作区转成了 CRLF，而 build-release.sh 是直接从工作区拷文件进包的，于是
# 一个跑不起来的 install.sh 就这么发了出去。
#
# .gitattributes 已经把源头钉成 eol=lf；这道闸门是防止换台机器、换个 git 配置
# 又漏出去。
#
# 用数 CR 字节判断，不用 grep：MSYS 上 grep 对纯 CR 模式的行为不稳定，
# 同一条命令会给出不同结果。tr -cd 是确定的。
set -Eeuo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: check-crlf.sh <path> [path...]" >&2
  exit 2
fi

carriage_return="$(printf '\r')"
found=0

while IFS= read -r candidate; do
  [[ -f "${candidate}" ]] || continue
  if [[ "$(tr -cd "${carriage_return}" <"${candidate}" | wc -c)" -ne 0 ]]; then
    echo "CRLF in release text file; Linux will not run it: ${candidate}" >&2
    found=1
  fi
done < <(find "$@" \
  \( -name node_modules -o -name .git -o -name dist -o -name .cache \) -prune -o \
  -type f \
  \( -name '*.sh' -o -name '*.service' -o -name '*.example' -o -name '*.conf' \
     -o -name '*.md' -o -name 'VERSION' -o -name 'SHA256SUMS' \) -print 2>/dev/null)

if [[ "${found}" -ne 0 ]]; then
  echo "refusing to publish a release that cannot run on Linux" >&2
  exit 1
fi
