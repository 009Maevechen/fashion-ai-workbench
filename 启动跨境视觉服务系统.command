#!/bin/zsh
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  print "未找到 Node.js，无法启动跨境视觉服务系统。"
  read -r "?按回车关闭窗口…"
  exit 1
fi
node scripts/launch.mjs
launch_status=$?
if (( launch_status != 0 )); then
  print "启动失败，请查看上方的具体错误。"
  read -r "?按回车关闭窗口…"
fi
exit "$launch_status"
