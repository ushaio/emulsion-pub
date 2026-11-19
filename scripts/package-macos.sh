#!/usr/bin/env bash
#
# Emulsion macOS 打包脚本 —— 本地与 CI 共用的唯一 macOS 打包入口。
#
# 与 wails3 版本的 build/package-macos.sh 不同：本项目外壳已换成 Electron，打包交给
# electron-builder（而不是 wails3 task build 出 .app）。本脚本只做 Electron 侧需要的事：
#   1. 安装依赖（workspace）
#   2. 构建 React 前端（renderer/dist）
#   3. 交叉/本机构建 Go sidecar（darwin，产物 backend/emulsion-backend，无扩展名）
#   4. 按需导入 Apple 签名证书（Developer ID Application）并公证
#   5. 调 electron-builder 出 DMG + ZIP（默认未签名；--require-signing 时缺凭据直接失败）
#   6. 校验产物并打印 SHA-256
#
# 只能在 macOS 上运行（electron-builder 的 dmg / codesign / notarytool 都依赖 macOS 工具链）。
#
# 用法：
#   bash scripts/package-macos.sh [options]
#
#   --arch <arm64|x64>     目标架构，缺省本机架构
#   --output-dir <dir>     产物目录，缺省 release-assets/
#   --skip-install         不跑 pnpm install（依赖已就位）
#   --require-signing      缺少 Apple 签名/公证凭据时直接失败
#   --skip-notarize        即使有凭据也不提交公证
#   -h | --help            打印本帮助
#
# 识别这些环境变量（存在时生效）：
#   MACOS_CERTIFICATE_P12_BASE64 / MACOS_CERTIFICATE_PASSWORD / MACOS_SIGNING_IDENTITY
#   APPLE_ID / APPLE_TEAM_ID / APPLE_APP_SPECIFIC_PASSWORD   # notarytool 用
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

target_arch=''
OUTPUT_DIR="$REPO_ROOT/release-assets"
SKIP_INSTALL='false'
REQUIRE_SIGNING='false'
SKIP_NOTARIZE='false'

log()  { printf '\n==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Emulsion macOS 打包脚本（Electron + electron-builder）。

用法：bash scripts/package-macos.sh [options]

  --arch <arm64|x64>     目标架构，缺省本机架构
  --output-dir <dir>     产物目录，缺省 release-assets/
  --skip-install         不跑 pnpm install
  --require-signing      缺少 Apple 签名/公证凭据时直接失败
  --skip-notarize        即使有凭据也不提交公证
  -h | --help            打印本帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --arch)            target_arch="${2:-}"; shift 2 ;;
    --output-dir)      OUTPUT_DIR="${2:-}"; shift 2 ;;
    --skip-install)    SKIP_INSTALL='true'; shift ;;
    --require-signing) REQUIRE_SIGNING='true'; shift ;;
    --skip-notarize)   SKIP_NOTARIZE='true'; shift ;;
    -h|--help)         usage; exit 0 ;;
    *) die "未知参数：$1（用 --help 查看用法）" ;;
  esac
done

[ "$(uname -s)" = 'Darwin' ] || die "macOS 打包只能在 macOS 上执行（electron-builder 的 dmg/codesign/notarytool 都依赖 macOS 工具链）。"

if [ -z "$target_arch" ]; then
  target_arch="$(uname -m)"
fi
# 使用 electron-builder 的架构名。build-backend.mjs 会把 x64 映射为 amd64。
case "$target_arch" in
  arm64|aarch64)     target_arch='arm64' ;;
  x64|amd64|x86_64)  target_arch='x64' ;;
  *) die "--arch 只支持 arm64 / x64（收到：$target_arch）" ;;
esac
readonly target_arch
log "目标架构：$target_arch"

# ---------------------------------------------------------------------------
# 签名 / 公证凭据
# ---------------------------------------------------------------------------
SIGN_ENABLED='false'
NOTARIZE_ENABLED='false'

if [ -n "${MACOS_CERTIFICATE_P12_BASE64:-}" ] && [ -n "${MACOS_CERTIFICATE_PASSWORD:-}" ] && [ -n "${MACOS_SIGNING_IDENTITY:-}" ]; then
  SIGN_ENABLED='true'
elif [ "$REQUIRE_SIGNING" = 'true' ]; then
  die '缺少签名凭据（MACOS_CERTIFICATE_P12_BASE64 / MACOS_CERTIFICATE_PASSWORD / MACOS_SIGNING_IDENTITY）：未签名 DMG 会被 Gatekeeper 拦下，不能发布。'
else
  warn '未提供 Apple 签名凭据：本次产出未签名 DMG，只能本地验证，不要拿去发布。'
fi

if [ "$SIGN_ENABLED" = 'true' ] && [ "$SKIP_NOTARIZE" != 'true' ]; then
  if [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ] && [ -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]; then
    NOTARIZE_ENABLED='true'
  elif [ "$REQUIRE_SIGNING" = 'true' ]; then
    die '缺少公证凭据（APPLE_ID / APPLE_TEAM_ID / APPLE_APP_SPECIFIC_PASSWORD）：发布包必须公证。'
  else
    warn '已签名但缺少公证凭据：跳过公证。'
  fi
fi

KEYCHAIN_PATH=''
WORK_TEMP="$(mktemp -d)"
package_complete='false'
cleanup() {
  local status=$?
  if [ -n "$KEYCHAIN_PATH" ]; then
    security delete-keychain "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_TEMP" || warn '无法删除打包临时目录。'
  # 旧版 Bash 遇到未绑定变量时，EXIT trap 可能收到上一个命令留下的 0。
  if [ "$status" -eq 0 ] && [ "$package_complete" != 'true' ]; then
    die '打包在完成产物校验前中断。'
  fi
  exit "$status"
}
trap cleanup EXIT

if [ "$SIGN_ENABLED" = 'true' ]; then
  log '导入签名证书到临时 keychain'
  KEYCHAIN_PATH="$WORK_TEMP/emulsion-macos.keychain-db"
  CERT_PATH="$WORK_TEMP/emulsion-signing.p12"
  MACOS_CERTIFICATE_P12_BASE64="$MACOS_CERTIFICATE_P12_BASE64" node -e '
    const { writeFileSync } = require("node:fs")
    writeFileSync(process.argv[1], Buffer.from(process.env.MACOS_CERTIFICATE_P12_BASE64, "base64"))
  ' "$CERT_PATH"
  security create-keychain -p "$MACOS_CERTIFICATE_PASSWORD" "$KEYCHAIN_PATH"
  security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"
  security unlock-keychain -p "$MACOS_CERTIFICATE_PASSWORD" "$KEYCHAIN_PATH"
  security import "$CERT_PATH" -P "$MACOS_CERTIFICATE_PASSWORD" -A -t cert -f pkcs12 -k "$KEYCHAIN_PATH"
  security list-keychains -d user -s "$KEYCHAIN_PATH"
  security default-keychain -s "$KEYCHAIN_PATH"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$MACOS_CERTIFICATE_PASSWORD" "$KEYCHAIN_PATH" >/dev/null
  rm -f "$CERT_PATH"
  # 证书已进临时 keychain；electron-builder 用 CSC_NAME 在钥匙串里找身份。
  # 不设 CSC_LINK，避免它再次读取已被删除的 p12。
  export CSC_NAME="$MACOS_SIGNING_IDENTITY"
  echo "  已导入：$MACOS_SIGNING_IDENTITY"
else
  # 没有证书时明确关掉自动发现，避免 electron-builder 在钥匙串里乱找身份而报错。
  export CSC_IDENTITY_AUTO_DISCOVERY='false'
fi

# ---------------------------------------------------------------------------
# 构建
# ---------------------------------------------------------------------------
if [ "$SKIP_INSTALL" != 'true' ]; then
  log '安装依赖（pnpm install --frozen-lockfile）'
  pnpm install --frozen-lockfile
fi

log '构建前端（renderer/dist）'
# 如果 pnpm 由 CI 的 Shell 函数提供，把它对 Shell 变量的修改也隔离在子进程中。
(pnpm build:renderer) || exit "$?"

log "构建 Go sidecar（darwin/$target_arch）"
node scripts/build-backend.mjs --platform darwin --arch "$target_arch"
chmod +x backend/emulsion-backend

log "electron-builder 打包 macOS（$target_arch）"
# 不在这里用 --config.directories.output 覆盖：与 --config <file> 同时出现时 CLI 解析容易
# 互相覆盖，产物先落到 electron-builder.yml 里的 release/，再复制到 OUTPUT_DIR。
pnpm exec electron-builder --mac "--$target_arch" --publish never --config electron-builder.yml

# ---------------------------------------------------------------------------
# 收集产物 + 按需公证
# ---------------------------------------------------------------------------
VERSION="$(node -p "require('./package.json').version")"
mkdir -p "$OUTPUT_DIR"
# 文件名以 electron-builder 实际产物为准（productName / arch 宏的拼法不必在这里复刻），
# 按「版本 + 扩展名」收集，避免硬编码大小写或分隔符导致找不到文件。
shopt -s nullglob
release_dmgs=("$REPO_ROOT"/release/*"$VERSION"*.dmg)
release_zips=("$REPO_ROOT"/release/*"$VERSION"*.zip)
shopt -u nullglob
[ -s "${release_dmgs[0]:-}" ] || die "release/ 里没有非空的 ${VERSION} DMG。"
cp -f "${release_dmgs[@]}" "$OUTPUT_DIR/"
if [ -n "${release_zips[0]:-}" ]; then
  cp -f "${release_zips[@]}" "$OUTPUT_DIR/"
fi
DMG="$OUTPUT_DIR/$(basename "${release_dmgs[0]}")"

if [ "$NOTARIZE_ENABLED" = 'true' ]; then
  log '提交 Apple 公证（notarytool）并 stapling'
  xcrun notarytool submit "$DMG" \
    --apple-id "$APPLE_ID" \
    --team-id "$APPLE_TEAM_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --wait
  xcrun stapler staple "$DMG"
fi

# ---------------------------------------------------------------------------
# 校验产物
# ---------------------------------------------------------------------------
log '产物校验'
ls -la "$OUTPUT_DIR"
[[ -f "$DMG" && -s "$DMG" ]] || die "DMG 缺失或为空：$DMG"
shopt -s nullglob
out_dmgs=("$OUTPUT_DIR"/*.dmg)
out_zips=("$OUTPUT_DIR"/*.zip)
shopt -u nullglob
if [ -n "${out_zips[0]:-}" ]; then
  shasum -a 256 "${out_dmgs[@]}" "${out_zips[@]}"
else
  shasum -a 256 "${out_dmgs[@]}"
fi
echo
if [ "$SIGN_ENABLED" = 'true' ] && [ "$NOTARIZE_ENABLED" = 'true' ]; then
  echo "完成：已签名并公证的 macOS $target_arch 包。"
elif [ "$SIGN_ENABLED" = 'true' ]; then
  echo "完成：已签名（未公证）的 macOS $target_arch 包。"
else
  echo "完成：未签名的 macOS $target_arch 包（仅本地验证，勿发布）。"
fi
package_complete='true'
