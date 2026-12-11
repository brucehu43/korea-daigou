#!/usr/bin/env bash
# 開發指令：./dev.sh build | test | e2e | all
set -euo pipefail
cd "$(dirname "$0")"

build() { node scripts/build.js; }

unit() {
  node tests/test-core.js
  node tests/test-auth.js
  node tests/test-gas.js
}

e2e() {
  mkdir -p tests/out
  python3 -m http.server 8861 --bind 127.0.0.1 >tests/out/http.log 2>&1 &
  local web=$!
  node tests/mock-server.js >tests/out/mock.log 2>&1 &
  local mock=$!
  trap "kill $web $mock 2>/dev/null || true" EXIT
  # 等兩個伺服器就緒
  for _ in $(seq 1 50); do
    if node -e "Promise.all([fetch('http://127.0.0.1:8861/index.html'),fetch('http://127.0.0.1:8862/__ping')]).then(()=>process.exit(0),()=>process.exit(1))" 2>/dev/null; then break; fi
    sleep 0.2
  done
  node tests/e2e.js
}

case "${1:-all}" in
  build) build ;;
  test) unit ;;
  e2e) e2e ;;
  all) build; unit; e2e; echo "ALL GREEN" ;;
  *) echo "usage: ./dev.sh build|test|e2e|all"; exit 1 ;;
esac
