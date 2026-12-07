/**
 * 可选的 HTTP 包装（零运行时依赖，node:http）：
 *   GET  /health  -> { ok, service }
 *   POST /mask    ->  body 为 SessionInput JSON，返回 SessionReport JSON
 *
 * 启动：npm run serve（默认端口 8787，可用 PORT=9000 npm run serve 覆盖）
 * 集成方也可直接 import { createMaskingServer } 挂到自己的 HTTP 框架。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { SERVICE_NAME, SERVICE_VERSION } from './constants.ts';
import { evaluateSession } from './service.ts';
import type { SessionInput } from './types.ts';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    // 简单防护：拒绝过大的请求体（阈值数据本身极小）
    if (body.length > 2_000_000) {
      throw new Error('请求体超过 2MB 限制');
    }
  }
  return body;
}

export function createMaskingServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true, service: `${SERVICE_NAME}@${SERVICE_VERSION}` });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/mask') {
        const raw = await readBody(req);
        let input: SessionInput;
        try {
          input = JSON.parse(raw) as SessionInput;
        } catch (err) {
          sendJson(res, 400, { error: `JSON 解析失败: ${(err as Error).message}` });
          return;
        }
        const report = evaluateSession(input);
        sendJson(res, 200, report);
        return;
      }
      sendJson(res, 404, { error: 'Not Found：可用端点 GET /health、POST /mask' });
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
  });
}

/** 仅在作为入口直接运行时启动监听（被测试 import 时不自动启动） */
const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  const port = Number(process.env.PORT ?? 8787);
  const server = createMaskingServer();
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`masking-decision-service listening on http://127.0.0.1:${port} (POST /mask)\n`);
  });
}
