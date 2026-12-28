#!/bin/zsh
set -eu
cd "${0:A:h}/frontend"
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# 复用当前预览，避免重启时清空已有的临时行程。
preview="http://localhost:5190"
check_preview() {
  curl -q -s --noproxy '*' --max-time 3 "$preview/$1"
}
if check_preview '' | grep -q '<title>赫安行囊</title>' &&
   check_preview 'v1/trips' | grep -q '"SESSION_EXPIRED"'; then
  address=$(node --input-type=module -e 'import {getSharedURL} from "./preview-server.mjs";console.log(await getSharedURL()||"http://localhost:5190/")')
  echo "正在打开赫安行囊，手机可扫描电脑首页的二维码。"
  exec open "$address"
fi

echo "正在启动电脑和手机共用的预览。请保留这个窗口，按 Control+C 可停止服务并清理临时行程。"
exec node demo.mjs --live --open
