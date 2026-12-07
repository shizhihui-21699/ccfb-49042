import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMaskingServer } from '../src/server.ts';
import type { SessionInput } from '../src/types.ts';

const sample: SessionInput = {
  transducer: 'supraAural',
  thresholds: {
    air: { right: { 1000: 65 }, left: { 1000: 20 } },
    bone: { right: { 1000: 15 }, left: { 1000: 15 } },
  },
};

test('HTTP 服务：GET /health 与 POST /mask 端到端', async (t) => {
  const server = createMaskingServer();
  // 兜底清理：即使断言中途失败也关闭监听与 keep-alive 连接，避免进程挂住
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  const health = (await fetch(`${base}/health`).then((r) => r.json())) as { ok: boolean };
  assert.equal(health.ok, true);

  const resp = await fetch(`${base}/mask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sample),
  });
  assert.equal(resp.status, 200);
  const report = (await resp.json()) as {
    summary: { targets: number; mask: number; noMask: number; pending: number };
  };
  assert.equal(report.summary.targets, 4);
  assert.equal(report.summary.mask, 2);
  assert.equal(report.summary.noMask, 2);
  assert.equal(report.summary.pending, 0);

  // 非法输入 → 400
  const bad = await fetch(`${base}/mask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(bad.status, 400);
  await bad.body?.cancel();

  // 坏 JSON → 400
  const malformed = await fetch(`${base}/mask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(malformed.status, 400);
  await malformed.body?.cancel();

  // 未知路径 → 404
  const notFound = await fetch(`${base}/nope`);
  assert.equal(notFound.status, 404);
  await notFound.body?.cancel();

  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});
