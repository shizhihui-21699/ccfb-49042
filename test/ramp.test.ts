import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRamp, createRampRun, recordObservation } from '../src/ramp.ts';
import { evaluateSession } from '../src/service.ts';
import type { MaskingPlan, SessionInput } from '../src/types.ts';
import { syntheticCurve } from './helpers/curve.ts';

function planFor(s: SessionInput, id: string): MaskingPlan {
  const d = evaluateSession(s).decisions.find((x) => x.id === id);
  assert.ok(d && d.plan, `目标 ${id} 应有方案`);
  return d.plan;
}

const plateauSession: SessionInput = {
  transducer: 'supraAural',
  thresholds: {
    air: { right: { 1000: 65 }, left: { 1000: 20 } },
    bone: { right: { 1000: 15 }, left: { 1000: 15 } },
  },
};

test('标准平台：4 点跨 15 dB 阈值不变 → plateau-confirmed，阈值 65', () => {
  const plan = planFor(plateauSession, 'air:right:1000');
  const result = classifyRamp(plan, [
    { maskerDb: 30, thresholdDb: 65 },
    { maskerDb: 35, thresholdDb: 65 },
    { maskerDb: 40, thresholdDb: 65 },
    { maskerDb: 45, thresholdDb: 65 },
  ]);
  assert.equal(result.status, 'plateau-confirmed');
  assert.equal(result.maskedThresholdDb, 65);
  assert.equal(result.confirmation, 'standard');
  assert.equal(result.plateau?.widthDb, 15);
  assert.equal(result.plateau?.points, 4);
});

test('合成三阶段曲线：上升段后出现平台，判读器恢复真实阈值 80', () => {
  const s: SessionInput = {
    transducer: 'supraAural',
    thresholds: {
      // 初测 50 是被好耳交叉“代答”的影子阈值；真实 TE 气导阈值 80（重度感音）
      air: { right: { 1000: 50 }, left: { 1000: 10 } },
      bone: { right: { 1000: 80 }, left: { 1000: 10 } },
    },
  };
  const plan = planFor(s, 'air:right:1000');
  assert.equal(plan.initialMaskerDb, 20);
  const curve = syntheticCurve({
    firstMasker: 20,
    step: 5,
    lastMasker: 120,
    thresholdAtFirst: 60, // 未掩蔽不足段：阈值随噪声 1:1 上抬
    plateauThreshold: 80,
    plateauStartMasker: 40,
  });
  const result = classifyRamp(plan, curve);
  assert.equal(result.status, 'plateau-confirmed');
  assert.equal(result.maskedThresholdDb, 80);

  // 经服务端挂接 ramp 后，决策保持 mask 并带上平台结果
  const withRamp: SessionInput = { ...s, ramps: [{ mode: 'air', testEar: 'right', frequencyHz: 1000, observations: curve }] };
  const d = evaluateSession(withRamp).decisions.find((x) => x.id === 'air:right:1000')!;
  assert.equal(d.status, 'mask');
  assert.equal(d.ramp?.maskedThresholdDb, 80);
});

test('平台后继续加档导致阈值 1:1 上抬 → pending-overmask', () => {
  const s: SessionInput = {
    transducer: 'insert',
    thresholds: {
      air: { right: { 500: 60 }, left: { 500: 60 } },
      bone: { right: { 500: 10 }, left: { 500: 10 } },
    },
  };
  const plan = planFor(s, 'bone:right:500');
  assert.equal(plan.feasibility, 'tight');
  const result = classifyRamp(plan, [
    { maskerDb: 70, thresholdDb: 10 },
    { maskerDb: 75, thresholdDb: 10 },
    { maskerDb: 80, thresholdDb: 10 },
    { maskerDb: 85, thresholdDb: 20 },
    { maskerDb: 90, thresholdDb: 30 },
  ]);
  assert.equal(result.status, 'pending-overmask');
  assert.match(result.reason ?? '', /过掩蔽/);
});

test('TDH 双侧传导困境阶梯：阈值逐档 +10 无稳定段 → pending-dilemma', () => {
  const s: SessionInput = {
    transducer: 'supraAural',
    thresholds: {
      air: { right: { 250: 60 }, left: { 250: 60 } },
      bone: { right: { 250: 10 }, left: { 250: 10 } },
    },
  };
  const plan = planFor(s, 'bone:right:250');
  const result = classifyRamp(plan, [
    { maskerDb: 70, thresholdDb: 20 },
    { maskerDb: 75, thresholdDb: 30 },
    { maskerDb: 80, thresholdDb: 40 },
    { maskerDb: 85, thresholdDb: 50 },
    { maskerDb: 90, thresholdDb: 60 },
  ]);
  assert.equal(result.status, 'pending-dilemma');
});

test('插入式窄窗口只拿到 3 点 10 dB 稳定段 → plateau-provisional（低置信）', () => {
  const s: SessionInput = {
    transducer: 'insert',
    thresholds: {
      air: { right: { 500: 60 }, left: { 500: 60 } },
      bone: { right: { 500: 10 }, left: { 500: 10 } },
    },
  };
  const plan = planFor(s, 'bone:right:500');
  const result = classifyRamp(plan, [
    { maskerDb: 70, thresholdDb: 10 },
    { maskerDb: 75, thresholdDb: 10 },
    { maskerDb: 80, thresholdDb: 10 },
  ]);
  assert.equal(result.status, 'plateau-provisional');
  assert.equal(result.maskedThresholdDb, 10);
  assert.equal(result.confirmation, 'short-window');
  assert.ok(result.warnings.some((w) => w.includes('未达标准平台')));
});

test('记录停在上升段、未到平台也未到上限 → incomplete 并给下一档', () => {
  const s: SessionInput = {
    transducer: 'supraAural',
    thresholds: {
      air: { right: { 1000: 70 }, left: { 1000: 15 } },
      bone: { right: { 1000: 70 }, left: { 1000: 15 } },
    },
  };
  const plan = planFor(s, 'air:right:1000');
  const result = classifyRamp(plan, [
    { maskerDb: 25, thresholdDb: 55 },
    { maskerDb: 30, thresholdDb: 60 },
    { maskerDb: 35, thresholdDb: 65 },
  ]);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.nextMaskerDb, 40);
});

test('空观测 → incomplete，建议从起始级开始', () => {
  const plan = planFor(plateauSession, 'air:right:1000');
  const result = classifyRamp(plan, []);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.nextMaskerDb, plan.initialMaskerDb);
});

test('交互式运行态：逐档录入，第 4 个稳定点后收敛为 plateau', () => {
  const plan = planFor(plateauSession, 'air:right:1000');
  let run = createRampRun(plan);
  const rungs = [
    { maskerDb: 30, thresholdDb: 65 },
    { maskerDb: 35, thresholdDb: 65 },
    { maskerDb: 40, thresholdDb: 65 },
  ];
  for (const o of rungs) {
    run = recordObservation(run, o);
    assert.equal(run.status, 'running');
  }
  run = recordObservation(run, { maskerDb: 45, thresholdDb: 65 });
  assert.equal(run.status, 'plateau');
  assert.equal(run.result?.maskedThresholdDb, 65);
  assert.equal(run.observations.length, 4);
});

test('交互式运行态：困境序列录入后终止为 pending', () => {
  const s: SessionInput = {
    transducer: 'supraAural',
    thresholds: {
      air: { right: { 250: 60 }, left: { 250: 60 } },
      bone: { right: { 250: 10 }, left: { 250: 10 } },
    },
  };
  const plan = planFor(s, 'bone:right:250');
  let run = createRampRun(plan);
  for (const o of [
    { maskerDb: 70, thresholdDb: 20 },
    { maskerDb: 75, thresholdDb: 30 },
    { maskerDb: 80, thresholdDb: 40 },
  ]) {
    run = recordObservation(run, o);
  }
  // 到 80 仍未达过掩蔽起始点判定所需的末档条件（last>=onset=50 已满足，
  // 但分类器先查平台/过掩蔽；该序列无稳定段，last 80>=50 → pending-dilemma）
  assert.equal(run.status, 'pending');
  assert.equal(run.result?.status, 'pending-dilemma');
});

test('无效观测点被忽略且不影响判读', () => {
  const plan = planFor(plateauSession, 'air:right:1000');
  const result = classifyRamp(plan, [
    { maskerDb: 30, thresholdDb: 65 },
    { maskerDb: Number.NaN, thresholdDb: 65 },
    { maskerDb: 35, thresholdDb: 65 },
    { maskerDb: 40, thresholdDb: 65 },
    { maskerDb: 45, thresholdDb: 65 },
  ]);
  assert.equal(result.status, 'plateau-confirmed');
  assert.ok(result.warnings.some((w) => w.includes('无效观测')));
});
