/**
 * 掩蔽指征判定与掩蔽方案生成（纯函数）
 *
 * 规则体系（Hood 平台法 + 经典耳间衰减规则，边界策略在本服务中显式定死）：
 *
 * 气导目标 (TE=受试耳, NTE=对侧耳)：
 *   A. AC_ASYMMETRY  两耳气导差 >= IA(耳机)
 *      即 AC_TE - AC_NTE >= IA —— “两耳差得多就掩蔽”的口诀形式，
 *      TDH 类 IA 保守取 40，插入式保守取 70。
 *   B. AC_CROSSOVER_COCHLEAR  跨颅到达对侧耳蜗的级位仍高于对侧骨导阈值：
 *      AC_TE - IA >= BC_NTE
 *      物理上更严格；当对侧有传导性聋（BC 远好于 AC）时，规则 A 可能漏判，
 *      本服务在有骨导数据时同时评估 B，任一命中即掩蔽。
 *
 * 骨导目标：
 *   C. BC_ABG  受试耳气骨导差 >= 15 dB（教材：ABG>10，5 dB 网格上即 >=15）。
 *      骨振子 IA≈0，未掩蔽骨导反映“较好耳蜗”；TE 存在传导成分或 TE 耳蜗
 *      较差时，未掩蔽 BC 会被对侧好耳蜗代答，必须掩蔽确认。
 *   D. BC_PROTOCOL_ALWAYS  中心规程要求骨导常规掩蔽（可选开关）。
 *
 * 边界策略：所有“恰好等于阈值”的情形一律按需要掩蔽处理（maskOnEquality），
 * 因为掩蔽流程本身会收敛到平台或挂起为待定，而漏掩蔽会产出假阈值。
 */
import {
  DILEMMA_ALTERNATIVES,
  EAR_LABEL,
  MODE_LABEL,
  TRANSDUCER_LABEL,
} from './constants.ts';
import { iaForEarphone, otherEar, readThreshold, type ResolvedConfig } from './config.ts';
import type {
  Decision,
  Ear,
  MaskingPlan,
  Mode,
  SessionInput,
  TriggerEvidence,
} from './types.ts';

export interface TargetContext {
  mode: Mode;
  testEar: Ear;
  frequencyHz: number;
  input: SessionInput;
  config: ResolvedConfig;
  airTransducer: 'supraAural' | 'insert';
  maskerTransducer: 'supraAural' | 'insert';
}

/** 掩蔽困境时的替代处置建议（末条按气导/骨导措辞） */
function dilemmaAlternatives(mode: Mode, frequencyHz: number): string[] {
  const modeLabel = MODE_LABEL[mode];
  return [
    DILEMMA_ALTERNATIVES[0],
    DILEMMA_ALTERNATIVES[1],
    DILEMMA_ALTERNATIVES[2],
    `若仍无法获得平台，按规程将 ${frequencyHz} Hz ${modeLabel} 目标标记为“掩蔽困境/不可测”，` +
      '未掩蔽初测值仅代表较好耳蜗，不得当作受试耳真实阈值',
  ];
}

interface PlanArgs {
  mode: Mode;
  testEar: Ear;
  nte: Ear;
  frequencyHz: number;
  maskerTransducer: 'supraAural' | 'insert';
  iaSignalDb: number;
  iaMaskerDb: number;
  anchorThresholdDb: number;
  anchorKind: 'bone' | 'air-initial';
  initialMaskerDb: number;
  oeNote?: string;
}

/** 生成掩蔽方案（起始级、阶梯、过掩蔽上限、可行性） */
function buildPlan(args: PlanArgs, config: ResolvedConfig): MaskingPlan {
  const p = config.protocol;
  const { iaMaskerDb, anchorThresholdDb, initialMaskerDb } = args;

  const overmaskOnsetDb = anchorThresholdDb + iaMaskerDb;
  const safeStopMaskerDb = overmaskOnsetDb - p.overmaskSafetyMarginDb;

  // 建议阶梯：从起始级起，到“过掩蔽起始点”或设备上限为止
  const ladderEnd = Math.min(p.maxMaskerDb, overmaskOnsetDb);
  const ladder: number[] = [];
  if (initialMaskerDb > ladderEnd) {
    ladder.push(initialMaskerDb); // 困境情形：首档即超出安全区间，仍给出起始值
  } else {
    for (let i = 0; ; i++) {
      const level = Math.round((initialMaskerDb + i * p.stepDb) * 100) / 100;
      if (level > ladderEnd + 1e-9) break;
      ladder.push(level);
    }
  }

  const feasibilityNotes: string[] = [];
  let feasibility: MaskingPlan['feasibility'] = 'ready';
  if (initialMaskerDb > p.maxMaskerDb) {
    feasibility = 'dilemma';
    feasibilityNotes.push(
      `起始掩蔽 ${initialMaskerDb} dB HL 超过设备最大输出 ${p.maxMaskerDb} dB HL`,
    );
  } else if (initialMaskerDb > overmaskOnsetDb) {
    feasibility = 'dilemma';
    feasibilityNotes.push(
      `起始掩蔽 ${initialMaskerDb} dB HL 已高于过掩蔽起始点 ${overmaskOnsetDb} dB` +
        `（耳蜗锚点 ${anchorThresholdDb} + 掩蔽耳机 IA ${iaMaskerDb}），第一档就可能压住受试耳`,
    );
  } else if (initialMaskerDb > safeStopMaskerDb) {
    feasibility = 'tight';
    feasibilityNotes.push(
      `起始级 ${initialMaskerDb} 已进入保守停止线 ${safeStopMaskerDb} 附近的 ${p.overmaskSafetyMarginDb} dB 余量区`,
    );
  } else if (overmaskOnsetDb - initialMaskerDb < p.plateauMinWidthDb) {
    feasibility = 'tight';
    feasibilityNotes.push(
      `起始级到过掩蔽点仅 ${overmaskOnsetDb - initialMaskerDb} dB 窗口，` +
        `不足标准平台确认所需的 ${p.plateauMinWidthDb} dB 宽度，可能只得到短平台`,
    );
  }

  const teLabel = EAR_LABEL[args.testEar];
  const nteLabel = EAR_LABEL[args.nte];
  const modeLabel = MODE_LABEL[args.mode];
  const transducerLabel = TRANSDUCER_LABEL[args.maskerTransducer];

  const instructions: string[] = [
    `在${nteLabel}佩戴${transducerLabel}，给中心频率 ${args.frequencyHz} Hz 的窄带掩蔽噪声，` +
      `起始 ${initialMaskerDb} dB HL${args.oeNote ? `（含堵耳效应修正 ${args.oeNote}）` : ''}。`,
    `测试音仍给${teLabel}${modeLabel}；保持测试音在原阈值附近，掩蔽噪声按 ${p.stepDb} dB 一档升高，` +
      `每档用 5 dB 步进重测${teLabel}阈值（被试无反应时先升测试音再升噪声）。`,
    `平台确认：阈值在掩蔽宽度 ≥ ${p.plateauMinWidthDb} dB（至少 ${p.plateauMinPoints} 个测点）内极差 ≤ ${p.plateauToleranceDb} dB，` +
      `则该稳定值即掩蔽后${modeLabel}阈值。`,
    `安全边界：保守停止线 ${safeStopMaskerDb} dB，过掩蔽起始约 ${overmaskOnsetDb} dB` +
      `（${args.anchorKind === 'bone' ? '受试耳骨导锚点' : '受试耳气导初测锚点'} ${anchorThresholdDb} + IA ${iaMaskerDb}）。` +
      `若阈值短暂稳定后再上抬 ≥ ${p.overmaskShiftDb} dB，或达到过掩蔽点仍无平台，立即停止并标“待定”。`,
    `对侧噪声可引起约 5 dB（少见 10 dB）的中枢掩蔽位移，平台容差已计入，不必把单档 5 dB 波动当作过掩蔽。`,
  ];

  return {
    mode: args.mode,
    testEar: args.testEar,
    nonTestEar: args.nte,
    frequencyHz: args.frequencyHz,
    transducer: args.maskerTransducer,
    iaSignalDb: args.iaSignalDb,
    iaMaskerDb: args.iaMaskerDb,
    anchorThresholdDb: anchorThresholdDb,
    anchorKind: args.anchorKind,
    initialMaskerDb,
    stepDb: p.stepDb,
    ladder,
    overmaskOnsetDb,
    safeStopMaskerDb,
    feasibility,
    feasibilityNotes,
    overmaskShiftDb: p.overmaskShiftDb,
    plateauRule: {
      toleranceDb: p.plateauToleranceDb,
      minWidthDb: p.plateauMinWidthDb,
      minPoints: p.plateauMinPoints,
    },
    instructions,
    alternatives: dilemmaAlternatives(args.mode, args.frequencyHz),
  };
}

/** 评估单个定向目标，返回完整判定（含证据与方案） */
export function assessTarget(ctx: TargetContext): Decision {
  const { mode, testEar: te, frequencyHz: f, input, config } = ctx;
  const p = config.protocol;
  const nte = otherEar(te);
  const id = `${mode}:${te}:${f}`;
  const teLabel = EAR_LABEL[te];
  const nteLabel = EAR_LABEL[nte];

  const airMaps = input.thresholds.air;
  const boneMaps = input.thresholds.bone ?? {};

  const acTe = readThreshold(airMaps[te], f);
  const acNte = readThreshold(airMaps[nte], f);
  const bcTe = readThreshold(boneMaps[te], f);
  const bcNte = readThreshold(boneMaps[nte], f);

  const iaSignal = mode === 'air' ? iaForEarphone(ctx.airTransducer, config.ia) : config.ia.bone;
  const iaMasker = iaForEarphone(ctx.maskerTransducer, config.ia);

  const triggers: TriggerEvidence[] = [];
  const warnings: string[] = [];
  const reasons: string[] = [];

  // ---------- 数据缺失：无法判定，直接待定 ----------
  const missing: string[] = [];
  if (acTe === undefined) missing.push(`缺少${teLabel} ${f}Hz 气导初测阈值`);
  if (acNte === undefined) missing.push(`缺少${nteLabel} ${f}Hz 气导初测阈值（起始掩蔽级依赖对侧气导阈值）`);
  if (mode === 'bone') {
    if (bcTe === undefined) missing.push(`缺少${teLabel} ${f}Hz 骨导初测阈值`);
  }
  if (missing.length > 0) {
    return {
      id,
      mode,
      testEar: te,
      nonTestEar: nte,
      frequencyHz: f,
      status: 'pending',
      triggers,
      firedRules: [],
      reasons: missing.map((m) => `${m}，该频率目标标记为待定（missing-threshold）`),
      warnings,
      alternatives: ['补测两耳该频率气导/骨导阈值后重新调用判定服务'],
    };
  }

  const boundaryWord = p.maskOnEquality ? '恰好等于边界也判掩蔽（保守策略）' : '仅当严格超过边界才判掩蔽';

  // ---------- 气导规则 ----------
  if (mode === 'air') {
    const diff = (acTe as number) - (acNte as number);
    const aMargin = diff - iaSignal;
    const aHit = p.maskOnEquality ? aMargin >= 0 : aMargin > 0;
    triggers.push({
      rule: 'AC_ASYMMETRY',
      description:
        `两耳气导差：${teLabel} ${acTe} − ${nteLabel} ${acNte} = ${diff} dB；` +
        `${ctx.airTransducer === 'insert' ? '插入式' : '压耳式'}耳机保守 IA=${iaSignal} dB；` +
        `差值 ${aHit ? '≥' : '<'} IA（${boundaryWord}）`,
      satisfied: aHit,
      testThresholdDb: acTe,
      nteThresholdDb: acNte,
      differenceDb: diff,
      iaDb: iaSignal,
      atBoundary: Math.abs(diff - iaSignal) < 1e-9,
    });

    if (bcNte !== undefined) {
      const arrival = (acTe as number) - iaSignal;
      const bMargin = arrival - bcNte;
      const bHit = p.maskOnEquality ? bMargin >= 0 : bMargin > 0;
      triggers.push({
        rule: 'AC_CROSSOVER_COCHLEAR',
        description:
          `跨颅交叉听闻：测试音到达${nteLabel}耳蜗的等效级 ${acTe}−${iaSignal}=${arrival} dB，` +
          `对侧骨导阈值 ${bcNte} dB；${arrival >= bcNte ? '交叉音可被对侧耳蜗听到' : '低于对侧骨导阈值'}`,
        satisfied: bHit,
        testThresholdDb: acTe,
        nteThresholdDb: bcNte,
        differenceDb: bMargin,
        iaDb: iaSignal,
        atBoundary: Math.abs(arrival - bcNte) < 1e-9,
      });
    } else {
      warnings.push(`缺少${nteLabel} ${f}Hz 骨导阈值，AC_CROSSOVER_COCHLEAR 耳蜗级规则未参与，仅使用两耳气导差规则`);
    }
  }

  // ---------- 骨导规则 ----------
  if (mode === 'bone') {
    const abgTe = (acTe as number) - (bcTe as number);
    const cHit = abgTe >= p.boneAbgTriggerDb;
    triggers.push({
      rule: 'BC_AIR_BONE_GAP',
      description:
        `${teLabel}气骨导差：AC ${acTe} − BC ${bcTe} = ${abgTe} dB；` +
        `骨导掩蔽触发值 ABG≥${p.boneAbgTriggerDb} dB（教材“ABG>10”在 5 dB 网格上的落点）`,
      satisfied: cHit,
      testThresholdDb: bcTe,
      nteThresholdDb: acTe,
      abgDb: abgTe,
      atBoundary: Math.abs(abgTe - p.boneAbgTriggerDb) < 1e-9,
    });

    if (p.alwaysMaskBone) {
      triggers.push({
        rule: 'BC_PROTOCOL_ALWAYS',
        description: '中心规程开启 alwaysMaskBone：骨导测试常规对非测试耳加掩蔽',
        satisfied: true,
      });
    }
  }

  const firedRules = triggers.filter((t) => t.satisfied).map((t) => t.rule);
  if (triggers.some((t) => t.satisfied && t.atBoundary)) {
    warnings.push('存在恰好落在 IA/指征边界上的情形，按保守边界策略判为需要掩蔽');
  }

  // ---------- 无需掩蔽 ----------
  if (firedRules.length === 0) {
    if (mode === 'air') {
      const a = triggers.find((t) => t.rule === 'AC_ASYMMETRY');
      reasons.push(
        `${MODE_LABEL[mode]} ${teLabel} ${f}Hz 未命中掩蔽指征，无需掩蔽` +
          (a?.differenceDb !== undefined && a.iaDb !== undefined
            ? `（两耳气导差 ${a.differenceDb} dB，未达 IA ${a.iaDb} dB）`
            : ''),
      );
    } else {
      const c = triggers.find((t) => t.rule === 'BC_AIR_BONE_GAP');
      reasons.push(
        `${MODE_LABEL[mode]} ${teLabel} ${f}Hz 未命中掩蔽指征，无需掩蔽` +
          (c?.abgDb !== undefined
            ? `（受试耳气骨导差 ${c.abgDb} dB，未达触发值 ${p.boneAbgTriggerDb} dB）`
            : ''),
      );
    }
    return {
      id,
      mode,
      testEar: te,
      nonTestEar: nte,
      frequencyHz: f,
      status: 'no-mask',
      triggers,
      firedRules: [],
      reasons,
      warnings,
    };
  }

  // ---------- 需要掩蔽：生成方案 ----------
  // 初始掩蔽级：气导 = AC_NTE + 10；骨导 = AC_NTE + OE + 10
  let oe = 0;
  let oeNote: string | undefined;
  if (mode === 'bone') {
    const nteAbg = bcNte !== undefined ? (acNte as number) - bcNte : undefined;
    const oeMap = p.occlusionEffectDb;
    const rawOe = oeMap?.[f] ?? 0;
    // 规程：NTE 存在明显气骨导差（传导性成分）时省略堵耳效应修正
    if (nteAbg !== undefined && nteAbg > 10) {
      if (rawOe !== 0) warnings.push(`NTE 气骨导差 ${nteAbg} dB，按规程省略堵耳效应 OE=${rawOe} dB 修正`);
      oe = 0;
    } else {
      oe = rawOe;
      if (oe !== 0) oeNote = `${oe} dB`;
    }
  }
  const initialMaskerDb = (acNte as number) + p.startMarginDb + oe;

  // 过掩蔽锚点：优先 TE 骨导阈值（交叉掩蔽噪声经颅骨作用于 TE 耳蜗）
  const anchor = bcTe ?? (acTe as number);
  const anchorKind: MaskingPlan['anchorKind'] = bcTe !== undefined ? 'bone' : 'air-initial';
  if (anchorKind === 'air-initial') {
    warnings.push(
      `缺少${teLabel} ${f}Hz 骨导阈值，过掩蔽上限暂以${teLabel}气导初测 ${anchor} dB 为锚点（通常偏宽松）；` +
        '阶梯判读以实测阈值走势与平台为准',
    );
  }

  const plan = buildPlan(
    {
      mode,
      testEar: te,
      nte,
      frequencyHz: f,
      maskerTransducer: ctx.maskerTransducer,
      iaSignalDb: iaSignal,
      iaMaskerDb: iaMasker,
      anchorThresholdDb: anchor,
      anchorKind,
      initialMaskerDb,
      oeNote,
    },
    config,
  );

  reasons.push(
    `判定需要掩蔽（命中 ${firedRules.join('、')}）：向${nteLabel}给 ${f}Hz 窄带噪声，` +
      `起始 ${initialMaskerDb} dB HL，按 ${p.stepDb} dB 阶梯执行平台法。`,
  );

  const decision: Decision = {
    id,
    mode,
    testEar: te,
    nonTestEar: nte,
    frequencyHz: f,
    status: plan.feasibility === 'dilemma' ? 'pending' : 'mask',
    triggers,
    firedRules,
    plan,
    reasons,
    warnings,
  };

  if (plan.feasibility === 'dilemma') {
    decision.status = 'pending';
    decision.alternatives = plan.alternatives;
    decision.reasons.push(
      '静态窗口判定为“掩蔽困境”：起始掩蔽级已超过保守过掩蔽范围，大概率无法得到平台，' +
        '按服务边界策略直接标“待定（masking-dilemma）”；若现场仍执行阶梯，以 ramp 判读结果为准。',
    );
  } else if (plan.feasibility === 'tight') {
    decision.warnings.push('窗口偏窄（tight）：若阶梯中看不到标准宽度平台，将按短平台或待定处理');
  }

  return decision;
}
