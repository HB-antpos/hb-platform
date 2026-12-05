#!/usr/bin/env bash
# 出正式包之后、放到服务器之前跑一次：核对安装包确实是用正式证书签的，
# 再打印要抄进服务器 .env 的四个值。任何一项不对就失败，不打印那四个值。
#
# 用法：scripts/release-apk-info.sh <apk 路径>
# 需要 Android SDK 的 build-tools（apksigner、aapt2）：按 ANDROID_HOME / ANDROID_SDK_ROOT /
# 工程根目录 local.properties 的 sdk.dir 依次找。
set -euo pipefail

# 正式签名证书的 SHA-256（公开信息）。这张证书随第一台平板发出去之后永远不能换；
# 这里写死是为了让「拿错密钥库签出来的包」在上服务器之前就被拦住。
EXPECTED_CERT_SHA256="7658bb33e263bcb86e67b1b6caa095aca1deaca303a0e9a14f4df407b6bcc664"
EXPECTED_PACKAGE="com.hbweb.deviceagent"

APK="${1:-}"
[ -n "$APK" ] && [ -f "$APK" ] || { echo "用法：$0 <apk 路径>" >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK" ] && [ -f "$ROOT/local.properties" ]; then
  SDK="$(sed -n 's/^sdk\.dir=//p' "$ROOT/local.properties" | head -1)"
fi
[ -n "$SDK" ] && [ -d "$SDK/build-tools" ] || { echo "找不到 Android SDK 的 build-tools（设 ANDROID_HOME）" >&2; exit 2; }
# 取版本号最大的那套 build-tools。
TOOLS="$(ls -d "$SDK"/build-tools/*/ | sort -V | tail -1)"
APKSIGNER="${TOOLS}apksigner"
AAPT2="${TOOLS}aapt2"
[ -x "$APKSIGNER" ] && [ -x "$AAPT2" ] || { echo "build-tools 里缺 apksigner 或 aapt2：$TOOLS" >&2; exit 2; }

# 1. 签名：必须验签通过、只有一个签名者、证书是正式证书。
if ! CERTS="$("$APKSIGNER" verify --print-certs "$APK" 2>&1)"; then
  echo "验签失败（未签名的包？）：" >&2
  echo "$CERTS" | head -5 >&2
  exit 1
fi
# 不同版本的 apksigner 行首写法不一样（「Signer #1 …」或「V2 Signer: …」），而且每种签名方案各打一行，
# 所以只取「certificate SHA-256 digest:」后面的值并去重：去重后必须恰好一张证书，且就是正式证书。
ACTUAL_CERTS="$(echo "$CERTS" | sed -n 's/^.*certificate SHA-256 digest: *\([0-9a-fA-F]\{64\}\).*$/\1/p' | tr 'A-F' 'a-f' | sort -u)"
if [ "$ACTUAL_CERTS" != "$EXPECTED_CERT_SHA256" ]; then
  echo "签名证书不是正式证书（应当恰好一张）：" >&2
  echo "  实际 ${ACTUAL_CERTS:-无}" | tr '\n' ' ' >&2
  echo >&2
  echo "  应为 $EXPECTED_CERT_SHA256" >&2
  exit 1
fi

# 2. 清单：包名对、不是调试包（调试包带 testOnly / debuggable，扫码开通装不上，也不该放到服务器上）。
BADGING="$("$AAPT2" dump badging "$APK")"
PACKAGE="$(echo "$BADGING" | sed -n "s/^package: name='\([^']*\)'.*/\1/p")"
VERSION_CODE="$(echo "$BADGING" | sed -n "s/^package:.* versionCode='\([^']*\)'.*/\1/p")"
VERSION_NAME="$(echo "$BADGING" | sed -n "s/^package:.* versionName='\([^']*\)'.*/\1/p")"
[ "$PACKAGE" = "$EXPECTED_PACKAGE" ] || { echo "包名不对：$PACKAGE" >&2; exit 1; }
[[ "$VERSION_CODE" =~ ^[1-9][0-9]*$ ]] || { echo "读不到版本号" >&2; exit 1; }
if echo "$BADGING" | grep -qE '^(testOnly=|application-debuggable)'; then
  echo "这是调试包（testOnly / debuggable），不能当正式包用" >&2
  exit 1
fi

# 3. 文件名里带版本号，服务器上新旧包可以并存；大小与 SHA-256 取自这个文件本身。
if SIZE="$(stat -f %z "$APK" 2>/dev/null)"; then :; else SIZE="$(stat -c %s "$APK")"; fi
if command -v sha256sum >/dev/null 2>&1; then
  SHA256="$(sha256sum "$APK" | cut -d' ' -f1)"
else
  SHA256="$(shasum -a 256 "$APK" | cut -d' ' -f1)"
fi
FILE_NAME="hb-device-agent-${VERSION_NAME}-${VERSION_CODE}.apk"

echo "包名 $PACKAGE，版本 $VERSION_NAME ($VERSION_CODE)，正式证书签名：通过"
echo
echo "把安装包以这个文件名放到服务器的 /www/HBWeb/remote-maintenance/artifacts/，再把下面四行写进主后台的 .env："
echo
echo "DEVICE_AGENT_APK_VERSION_CODE=$VERSION_CODE"
echo "DEVICE_AGENT_APK_FILE=$FILE_NAME"
echo "DEVICE_AGENT_APK_SHA256=$SHA256"
echo "DEVICE_AGENT_APK_SIZE=$SIZE"
