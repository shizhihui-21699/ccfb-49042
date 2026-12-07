import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSession } from '../src/service.ts';
import { formatReportText } from '../src/report.ts';
import type { SessionInput } from '../src/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const examplesDir = join(root, 'examples');
const cliPath = join(root, 'src', 'cli.ts');

function loadExample(name: string): SessionInput {
  return JSON.parse(readFileSync(join(examplesDir, name), 'utf8')) as SessionInput;
}

test('示例 session-sample.json：总体计数与关键目标判定符合预期', () => {
  const report = evaluateSession(loadExample('session-sample.json'));
  assert.deepEqual(report.summary, {
    targets: 13,
    mask: 3,
    noMask: 5,
    pending: 5,
    rampResolved: 2,
    rampPending: 1,
  });

  const byId = new Map(report.decisions.map((d) => [d.id, d]));

  const air1kR = byId.get('air:right:1000')!;
  assert.equal(air1kR.status, 'mask');
  assert.equal(air1kR.ramp?.status, 'plateau-confirmed');
  assert.equal(air1kR.ramp?.maskedThresholdDb, 65);

  const bone4kR = byId.get('bone:right:4000')!;
  assert.equal(bone4kR.status, 'mask');
  assert.equal(bone4kR.ramp?.maskedThresholdDb, 30);
  assert.ok(bone4kR.triggers.some((t) => t.rule === 'BC_AIR_BONE_GAP' && t.satisfied));

  // 双侧传导性 250 Hz：TDH 下四个定向目标全部困境/待定
  for (const id of ['air:right:250', 'air:left:250', 'bone:right:250', 'bone:left:250']) {
    assert.equal(byId.get(id)!.status, 'pending', `${id} 应待定`);
    assert.equal(byId.get(id)!.plan?.feasibility, 'dilemma');
  }
  const bone250R = byId.get('bone:right:250')!;
  assert.equal(bone250R.ramp?.status, 'pending-dilemma');

  // 缺对侧数据
  assert.equal(byId.get('air:right:2000')!.status, 'pending');

  // 无需掩蔽的方向
  for (const id of ['air:left:1000', 'bone:left:1000', 'air:right:4000', 'air:left:4000', 'bone:left:4000']) {
    assert.equal(byId.get(id)!.status, 'no-mask', `${id} 应无需掩蔽`);
  }

  // 报告可序列化为 JSON 且中文文本报告包含关键段落
  assert.ok(JSON.stringify(report).includes('masking-decision-service'));
  const text = formatReportText(report);
  assert.ok(text.includes('纯音测听掩蔽判定报告'));
  assert.ok(text.includes('掩蔽困境'));
  assert.ok(text.includes('标准平台'));
});

test('示例 session-insert.json：插入式化解双侧传导困境，短平台给出 10 dB', () => {
  const report = evaluateSession(loadExample('session-insert.json'));
  assert.equal(report.summary.pending, 0);
  assert.equal(report.summary.rampResolved, 2);

  const byId = new Map(report.decisions.map((d) => [d.id, d]));
  for (const id of ['bone:right:500', 'bone:left:500']) {
    const d = byId.get(id)!;
    assert.equal(d.status, 'mask');
    assert.equal(d.plan?.feasibility, 'tight');
    assert.equal(d.ramp?.status, 'plateau-provisional');
    assert.equal(d.ramp?.maskedThresholdDb, 10);
  }
  // 插入式 IA=70：65 vs 20 的气导差 45 不再触发气导掩蔽
  assert.equal(byId.get('air:right:1000')!.status, 'no-mask');
  assert.equal(report.transducers.ia.insert, 70);
});

test('示例 session-ramp-incomplete.json：阶梯不完整时保留 mask 并给出下一档', () => {
  const report = evaluateSession(loadExample('session-ramp-incomplete.json'));
  const d = report.decisions.find((x) => x.id === 'air:right:1000')!;
  assert.equal(d.status, 'mask');
  assert.equal(d.ramp?.status, 'incomplete');
  assert.equal(d.ramp?.nextMaskerDb, 40);
});

test('数据体检：非 5 dB 网格与超范围阈值产生告警但不阻断', () => {
  const report = evaluateSession({
    thresholds: { air: { right: { 1000: 37 }, left: { 1000: 10 } } },
  });
  assert.ok(report.validationWarnings.some((w) => w.includes('5 dB 网格')));
  assert.ok(report.decisions.some((d) => d.id === 'air:right:1000'));

  const outOfRange = evaluateSession({
    thresholds: { air: { right: { 1000: 200 }, left: { 1000: 10 } } },
  });
  assert.ok(outOfRange.validationWarnings.some((w) => w.includes('超出常见范围')));
});

test('非法输入：缺少 thresholds 抛错', () => {
  assert.throws(() => evaluateSession({} as SessionInput), /thresholds/);
});

test('CLI 冒烟：json 输出可解析且含 summary；text 输出含中文报告', () => {
  const jsonOut = execFileSync(process.execPath, [cliPath, join(examplesDir, 'session-sample.json'), '--format', 'json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(jsonOut) as SessionReportLike;
  assert.equal(parsed.summary.targets, 13);
  assert.equal(parsed.decisions.length, 13);

  const textOut = execFileSync(process.execPath, [cliPath, join(examplesDir, 'session-insert.json'), '--format', 'text'], {
    encoding: 'utf8',
  });
  assert.ok(textOut.includes('纯音测听掩蔽判定报告'));
  assert.ok(textOut.includes('短平台'));
});

interface SessionReportLike {
  summary: { targets: number };
  decisions: unknown[];
}
