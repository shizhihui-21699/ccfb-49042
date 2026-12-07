import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSession } from '../src/service.ts';
import type { SessionInput } from '../src/types.ts';

/** 最小会话构造：只给指定频率的两耳气导（骨导可选） */
function session(opts: {
  acR?: number;
  acL?: number;
  bcR?: number;
  bcL?: number;
  f?: number;
  transducer?: 'supraAural' | 'insert';
  maskerTransducer?: 'supraAural' | 'insert';
  protocol?: SessionInput['protocol'];
}): SessionInput {
  const f = opts.f ?? 1000;
  const air: SessionInput['thresholds']['air'] = {};
  if (opts.acR !== undefined) air.right = { [f]: opts.acR };
  if (opts.acL !== undefined) air.left = { [f]: opts.acL };
  const bone: NonNullable<SessionInput['thresholds']['bone']> = {};
  if (opts.bcR !== undefined) bone.right = { [f]: opts.bcR };
  if (opts.bcL !== undefined) bone.left = { [f]: opts.bcL };
  return {
    transducer: opts.transducer ?? 'supraAural',
    maskerTransducer: opts.maskerTransducer,
    protocol: opts.protocol,
    thresholds: { air, bone: Object.keys(bone).length > 0 ? bone : undefined },
  };
}

function decision(s: SessionInput, id: string) {
  const report = evaluateSession(s);
  const d = report.decisions.find((x) => x.id === id);
  assert.ok(d, `应存在目标 ${id}，实际：${report.decisions.map((x) => x.id).join(', ')}`);
  return d;
}

test('气导指征：两耳差恰好等于 IA(40) 按保守边界判掩蔽；差 35 不掩蔽（压耳式）', () => {
  const atBoundary = decision(session({ acR: 50, acL: 10 }), 'air:right:1000');
  assert.equal(atBoundary.status, 'mask');
  assert.ok(atBoundary.firedRules.includes('AC_ASYMMETRY'));
  assert.equal(atBoundary.plan?.initialMaskerDb, 20); // AC_NTE 10 + 10
  assert.equal(atBoundary.plan?.iaSignalDb, 40);
  assert.equal(atBoundary.triggers[0]?.atBoundary, true);
  assert.ok(atBoundary.warnings.some((w) => w.includes('边界')));

  const below = decision(session({ acR: 45, acL: 10 }), 'air:right:1000');
  assert.equal(below.status, 'no-mask');
  assert.deepEqual(below.firedRules, []);

  // 反方向：好耳作为受试耳，差值为负，不掩蔽
  const goodEar = decision(session({ acR: 50, acL: 10 }), 'air:left:1000');
  assert.equal(goodEar.status, 'no-mask');
});

test('气导指征：插入式耳机 IA=70，差 70 判掩蔽、差 65 不掩蔽', () => {
  const atBoundary = decision(session({ acR: 80, acL: 10, transducer: 'insert' }), 'air:right:1000');
  assert.equal(atBoundary.status, 'mask');
  assert.equal(atBoundary.plan?.iaSignalDb, 70);

  const below = decision(session({ acR: 75, acL: 10, transducer: 'insert' }), 'air:right:1000');
  assert.equal(below.status, 'no-mask');
});

test('气导跨颅耳蜗级规则：对侧传导性聋时，两耳气导差不大仍可命中', () => {
  // TE=右 AC50；NTE=左 AC60/BC10（左耳传导性）。经典两耳差 -10 不命中，
  // 但 50-IA40=10 >= BC_NTE10（边界相等）→ 交叉音可被左耳蜗听到
  const d = decision(session({ acR: 50, acL: 60, bcR: 20, bcL: 10 }), 'air:right:1000');
  const crossover = d.triggers.find((t) => t.rule === 'AC_CROSSOVER_COCHLEAR');
  assert.ok(crossover, '应评估 AC_CROSSOVER_COCHLEAR');
  assert.equal(crossover?.satisfied, true);
  assert.ok(d.firedRules.includes('AC_CROSSOVER_COCHLEAR'));
  // 该例起始级 70（AC_NTE60+10）已高于过掩蔽点 20+40=60 → 静态困境待定
  assert.equal(d.status, 'pending');
  assert.equal(d.plan?.feasibility, 'dilemma');
});

test('骨导指征：受试耳 ABG≥15 判掩蔽；ABG=5/10 不判（5dB 网格落点）', () => {
  const abg15 = decision(session({ acR: 25, bcR: 10, acL: 10, bcL: 10 }), 'bone:right:1000');
  assert.equal(abg15.status, 'mask');
  assert.ok(abg15.firedRules.includes('BC_AIR_BONE_GAP'));
  assert.equal(abg15.triggers.find((t) => t.rule === 'BC_AIR_BONE_GAP')?.atBoundary, true);

  const abg5 = decision(session({ acR: 15, bcR: 10, acL: 10, bcL: 10 }), 'bone:right:1000');
  assert.equal(abg5.status, 'no-mask');

  const abg10 = decision(session({ acR: 20, bcR: 10, acL: 10, bcL: 10 }), 'bone:right:1000');
  assert.equal(abg10.status, 'no-mask');
});

test('骨导常规掩蔽开关 alwaysMaskBone 可让正常 ABG 目标也出方案', () => {
  const d = decision(
    session({ acR: 10, bcR: 10, acL: 10, bcL: 10, protocol: { alwaysMaskBone: true } }),
    'bone:right:1000',
  );
  assert.equal(d.status, 'mask');
  assert.ok(d.firedRules.includes('BC_PROTOCOL_ALWAYS'));
});

test('经典双侧耳硬化算例（教材数值）：TDH 下掩蔽困境待定；换插入式后窗口可行', () => {
  const tdh = session({ f: 500, acR: 60, acL: 60, bcR: 10, bcL: 10, transducer: 'supraAural' });
  const boneR = decision(tdh, 'bone:right:500');
  assert.equal(boneR.status, 'pending');
  assert.equal(boneR.plan?.initialMaskerDb, 70); // AC_NTE 60 + 10（NTE 有 ABG，省略 OE）
  assert.equal(boneR.plan?.overmaskOnsetDb, 50); // BC_TE 10 + IA 40
  assert.equal(boneR.plan?.safeStopMaskerDb, 45); // 50 - 5
  assert.equal(boneR.plan?.feasibility, 'dilemma');
  assert.ok(boneR.alternatives?.some((a) => a.includes('插入式')));
  assert.ok(boneR.reasons.some((r) => r.includes('掩蔽困境')));

  // 气导目标在同一情形下也被耳蜗级规则命中并判困境
  const airR = decision(tdh, 'air:right:500');
  assert.equal(airR.status, 'pending');
  assert.ok(airR.firedRules.includes('AC_CROSSOVER_COCHLEAR'));

  const insert = session({
    f: 500,
    acR: 60,
    acL: 60,
    bcR: 10,
    bcL: 10,
    transducer: 'insert',
  });
  const boneRi = decision(insert, 'bone:right:500');
  assert.equal(boneRi.status, 'mask');
  assert.equal(boneRi.plan?.iaMaskerDb, 70);
  assert.equal(boneRi.plan?.overmaskOnsetDb, 80); // 10 + 70
  assert.equal(boneRi.plan?.feasibility, 'tight'); // 70 起，窗口仅 10 dB
  // 插入式下气导两耳差 0 且跨颅规则不命中 → 气导无需掩蔽
  const airRi = decision(insert, 'air:right:500');
  assert.equal(airRi.status, 'no-mask');
});

test('缺数据：缺少对侧气导阈值 → pending(missing-threshold) 并给补测建议', () => {
  const s: SessionInput = { thresholds: { air: { right: { 1000: 40 } } } };
  const d = decision(s, 'air:right:1000');
  assert.equal(d.status, 'pending');
  assert.ok(d.reasons.some((r) => r.includes('缺少')));
  assert.ok(d.alternatives?.some((a) => a.includes('补测')));
});

test('IA 覆盖值生效：中心实测 IA=50 时，差 45 不再触发', () => {
  const custom = session({
    acR: 55,
    acL: 10,
    protocol: { iaOverride: { supraAural: 50 } },
  });
  const customReport = evaluateSession(custom);
  assert.equal(customReport.transducers.ia.supraAural, 50);
  const d = customReport.decisions.find((x) => x.id === 'air:right:1000')!;
  assert.equal(d.status, 'no-mask');
  assert.equal(d.triggers.find((t) => t.rule === 'AC_ASYMMETRY')?.iaDb, 50);

  const defaults = decision(session({ acR: 55, acL: 10 }), 'air:right:1000');
  assert.equal(defaults.status, 'mask');
  assert.equal(defaults.plan?.iaSignalDb, 40);
});

test('边界策略可关闭：maskOnEquality=false 时恰好等于 IA 不掩蔽', () => {
  const s = session({ acR: 50, acL: 10, protocol: { maskOnEquality: false } });
  const d = decision(s, 'air:right:1000');
  assert.equal(d.status, 'no-mask');
});
