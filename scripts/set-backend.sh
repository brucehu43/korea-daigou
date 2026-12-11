#!/usr/bin/env bash
# 用法：scripts/set-backend.sh <APPS_SCRIPT_EXEC_URL>
# 驗證網址 → 寫入 config.js 的 BACKEND_URL → 跑單元測試 → git commit（不會 push）
set -euo pipefail
cd "$(dirname "$0")/.."

url="${1:-}"
if [[ -z "$url" ]]; then
  echo "用法：scripts/set-backend.sh https://script.google.com/macros/s/XXXX/exec" >&2
  exit 1
fi
if [[ ! "$url" =~ ^https://[A-Za-z0-9./_-]+/exec$ ]]; then
  echo "網址格式不正確：需為 https:// 開頭、以 /exec 結尾的 Apps Script 網頁應用程式網址" >&2
  exit 1
fi

node -e '
  const fs = require("fs");
  const url = process.argv[1];
  const src = fs.readFileSync("config.js", "utf8");
  const out = src.replace(/BACKEND_URL:\s*(["\x27])[^"\x27]*\1/, "BACKEND_URL: " + JSON.stringify(url).replace(/"/g, "\x27"));
  if (out === src && !src.includes(url)) { console.error("找不到 config.js 裡的 BACKEND_URL"); process.exit(1); }
  fs.writeFileSync("config.js", out);
' "$url"

echo "已寫入 config.js：$url"
./dev.sh test
git add config.js
if git diff --cached --quiet; then
  echo "config.js 沒有變更，不需要 commit"
else
  git commit -m "config: backend url"
fi
echo
echo "完成！確認無誤後請執行：git push"
