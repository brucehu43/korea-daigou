// e2e 用假後端：用 fake-gas 載入 backend/Code.gs，加上 CORS 與測試專用的時鐘控制
//   POST /__clock {advanceMs}  → 讓 Code.gs 內的時間往前跳
//   POST /__reset              → 清空所有資料（管理碼仍為 test-code-2468）
'use strict';
const http = require('http');
const { loadGas } = require('./fake-gas');

const PORT = Number(process.env.MOCK_PORT || 8862);
const CODE = 'test-code-2468';
const clock = { offset: 0, now() { return Date.now() + this.offset; } };
let gas = null;

function reset() {
  clock.offset = 0;
  gas = loadGas({ clock, props: { ADMIN_CODE: CODE } });
}
reset();

function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, '');
  const url = new URL(req.url, 'http://127.0.0.1');
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    try {
      if (url.pathname === '/__ping') return send(res, 200, { ok: true });
      if (url.pathname === '/__reset') { reset(); return send(res, 200, { ok: true }); }
      if (url.pathname === '/__clock') {
        const { advanceMs } = JSON.parse(body || '{}');
        clock.offset += Number(advanceMs) || 0;
        return send(res, 200, { ok: true, now: clock.now() });
      }
      if (req.method === 'POST') {
        const out = gas.ctx.doPost({ postData: { contents: body, type: req.headers['content-type'] || '' } });
        return send(res, 200, out.getContent());
      }
      const out = gas.ctx.doGet({ parameter: Object.fromEntries(url.searchParams) });
      return send(res, 200, out.getContent());
    } catch (e) {
      return send(res, 500, { ok: false, error: String(e && e.message) });
    }
  });
}).listen(PORT, '127.0.0.1', () => console.log('mock backend on http://127.0.0.1:' + PORT));
