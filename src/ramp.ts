/**
 * 平台法阶梯判读（纯函数 + 轻量运行态）
 *
 * 给定一份“掩蔽级 -> 受试耳阈值”的观测序列：
 *  - 标准平台：末尾稳定窗口跨 >= plateauMinWidthDb(15 dB)、>= plateauMinPoints(4) 点、
 *    阈值极差 <= plateauToleranceDb(5 dB)，对应 Hood 法“连续三次 5 dB 增量阈值不变”；
 *  - 短平台(provisional)：见到 >=3 点、跨 >=2 个步长的稳定段，但宽度不足标准
 *    （常见于插入式耳机的窄困境窗口），给出低置信度阈值并告警；
 *  - 过掩蔽(pending-overmask)：稳定段之后阈值再上抬 >= overmaskShiftDb；
 *  - 掩蔽困境(pending-dilemma)：掩蔽达到过掩蔽起始点仍无稳定平台；
 *  - incomplete：记录未走完，给出下一档建议级。
 */
import { medianUpper } from './config.ts';
import type {
  MaskingPlan,
  ObservationInput,
  PlateauWindow,
  RampResult,
  RampRun,
} from './types.ts';

interface NormObs {
  maskerDb: number;
  thresholdDb: number;
}

function normalize(obs: ObservationInput[]): { obs: NormObs[]; dropped: number } {
  const valid = obs.filter(
    (o) => o && Number.isFinite(o.maskerDb) && Number.isFinite(o.thresholdDb),
  );
  const sorted = valid
    .map((o) => ({ maskerDb: o.maskerDb, thresholdDb: o.thresholdDb }))
    .sort((a, b) => a.maskerDb - b.maskerDb);
  return { obs: sorted, dropped: obs.length - valid.length };
}

function windowOf(obs: NormObs[], k: number, j: number): PlateauWindow {
  const slice = obs.slice(k, j + 1);
  const thresholdsDb = slice.map((o) => o.thresholdDb);
  return {
    firstMaskerDb: obs[k].maskerDb,
    lastMaskerDb: obs[j].maskerDb,
    widthDb: Math.round((obs[j].maskerDb - obs[k].maskerDb) * 100) / 100,
    points: slice.length,
    thresholdsDb,
    thresholdDb: medianUpper(thresholdsDb),
  };
}

/** 以 j 为末点的最长稳定后缀（阈值极差 <= tol），返回起点 k */
function longestStableSuffix(obs: NormObs[], j: number, tol: number): number {
  let k = j;
  let min = obs[j].thresholdDb;
  let max = obs[j].thresholdDb;
  while (k - 1 >= 0) {
    const t = obs[k - 1].thresholdDb;
    const nextMin = Math.min(min, t);
    const nextMax = Math.max(max, t);
    if (nextMax - nextMin > tol + 1e-9) break;
    k -= 1;
    min = nextMin;
    max = nextMax;
  }
  return k;
}

/** 查找首个满足标准平台宽度的窗口（按观测先后） */
export function findStandardPlateau(plan: MaskingPlan, obs: NormObs[]): PlateauWindow | null {
  const rule = plan.plateauRule;
  for (let j = 0; j < obs.length; j++) {
    const k = longestStableSuffix(obs, j, rule.toleranceDb);
    const win = windowOf(obs, k, j);
    if (win.points >= rule.minPoints && win.widthDb + 1e-9 >= rule.minWidthDb) {
      return win;
    }
  }
  return null;
}

/** 查找最佳短稳定段（不足标准宽度但确实平稳） */
function findProvisionalPlateau(plan: MaskingPlan, obs: NormObs[]): PlateauWindow | null {
  const tol = plan.plateauRule.toleranceDb;
  let best: PlateauWindow | null = null;
  for (let j = 0; j < obs.length; j++) {
    const k = longestStableSuffix(obs, j, tol);
    const win = windowOf(obs, k, j);
    // 短平台也要求至少 3 个点、跨 >=2 个步长，避免把上升段中相邻 5 dB 波动误判为稳定
    if (win.points >= 3 && win.widthDb + 1e-9 >= plan.stepDb * 2) {
      if (!best || win.widthDb > best.widthDb || (win.widthDb === best.widthDb && win.points > best.points)) {
        best = win;
      }
    }
  }
  return best;
}

/**
 * 过掩蔽形态：存在一个稳定段（>=2 点），且其后的末点阈值相对该段上抬 >= shift。
 * 仅在掩蔽级进入保守停止线附近后才采信，避免把未掩蔽段的 1:1 上升误判为过掩蔽。
 */
function detectOvermask(
  plan: MaskingPlan,
  obs: NormObs[],
): { anchorThresholdDb: number; lastThresholdDb: number; shiftDb: number } | null {
  const tol = plan.plateauRule.toleranceDb;
  const requiredShift = plan.overmaskShiftDb;
  const last = obs[obs.length - 1];
  if (last.maskerDb < plan.safeStopMaskerDb - 1e-9) return null;

  // 找最长稳定连续段
  let bestRun: { a: number; b: number; median: number } | null = null;
  for (let a = 0; a < obs.length; a++) {
    let min = obs[a].thresholdDb;
    let max = obs[a].thresholdDb;
    let b = a;
    for (let j = a; j < obs.length; j++) {
      min = Math.min(min, obs[j].thresholdDb);
      max = Math.max(max, obs[j].thresholdDb);
      if (max - min > tol + 1e-9) break;
      b = j;
    }
    const len = b - a + 1;
    if (len >= 2 && b < obs.length - 1) {
      const median = medianUpper(obs.slice(a, b + 1).map((o) => o.thresholdDb));
      if (!bestRun || len > bestRun.b - bestRun.a + 1) {
        bestRun = { a, b, median };
      }
    }
  }
  if (!bestRun) return null;
  const rise = last.thresholdDb - bestRun.median;
  if (rise >= requiredShift) {
    return { anchorThresholdDb: bestRun.median, lastThresholdDb: last.thresholdDb, shiftDb: rise };
  }
  return null;
}

/** 对一份完整阶梯记录做最终判读 */
export function classifyRamp(plan: MaskingPlan, rawObservations: ObservationInput[]): RampResult {
  const warnings: string[] = [];
  const { obs, dropped } = normalize(rawObservations);
  if (dropped > 0) warnings.push(`已忽略 ${dropped} 个无效观测点（掩蔽级或阈值非有限数值）`);

  if (obs.length === 0) {
    return {
      status: 'incomplete',
      nextMaskerDb: plan.initialMaskerDb,
      reason: '无阶梯观测记录，应从方案起始掩蔽级开始逐档测量',
      warnings,
    };
  }

  // 掩蔽级越界告警按“是否越过边界”聚合，避免每个观测点重复一条
  const maxMasker = obs[obs.length - 1].maskerDb;
  if (maxMasker > plan.overmaskOnsetDb + 1e-9) {
    warnings.push(
      `最高掩蔽级 ${maxMasker} dB 已超过过掩蔽起始点 ${plan.overmaskOnsetDb} dB`,
    );
  } else if (maxMasker >= plan.safeStopMaskerDb - 1e-9) {
    warnings.push(
      `最高掩蔽级 ${maxMasker} dB 已达到/超过保守停止线 ${plan.safeStopMaskerDb} dB，进入过掩蔽余量区`,
    );
  }

  // 1) 标准平台
  const standard = findStandardPlateau(plan, obs);
  if (standard) {
    return {
      status: 'plateau-confirmed',
      maskedThresholdDb: standard.thresholdDb,
      confirmation: 'standard',
      plateau: standard,
      warnings,
    };
  }

  // 2) 过掩蔽形态（稳定段后持续上抬）
  const over = detectOvermask(plan, obs);
  if (over) {
    return {
      status: 'pending-overmask',
      reason:
        `阈值在稳定段代表值 ${over.anchorThresholdDb} dB 后随掩蔽升高上抬至 ${over.lastThresholdDb} dB` +
        `（+${over.shiftDb} dB），呈过掩蔽特征；该阶梯不能产出可信阈值，目标标待定`,
      warnings,
    };
  }

  const last = obs[obs.length - 1];
  const provisional = findProvisionalPlateau(plan, obs);

  // 3) 短平台：有平稳段；若已顶到过掩蔽点仍宽度不足，同样按短平台给出但强告警
  if (provisional) {
    const reachedCeiling = last.maskerDb + 1e-9 >= plan.overmaskOnsetDb;
    const switchHint =
      plan.transducer === 'insert'
        ? '建议复核该短平台、必要时结合客观测听或标待定'
        : '建议改用插入式耳机（IA 更高）重测，或谨慎采用该值';
    warnings.push(
      `稳定段宽度仅 ${provisional.widthDb} dB / ${provisional.points} 点，未达标准平台` +
        `（≥${plan.plateauRule.minWidthDb} dB 且 ≥${plan.plateauRule.minPoints} 点）；` +
        (reachedCeiling ? `且掩蔽已到过掩蔽点，${switchHint}` : '可继续按步长加档确认，或谨慎采用该值'),
    );
    return {
      status: 'plateau-provisional',
      maskedThresholdDb: provisional.thresholdDb,
      confirmation: 'short-window',
      plateau: provisional,
      warnings,
    };
  }

  // 4) 到过掩蔽点仍无稳定段：掩蔽困境
  if (last.maskerDb + 1e-9 >= plan.overmaskOnsetDb) {
    const rise = last.thresholdDb - obs[0].thresholdDb;
    return {
      status: 'pending-dilemma',
      reason:
        `掩蔽已加到 ${last.maskerDb} dB（过掩蔽起始点 ${plan.overmaskOnsetDb} dB）仍无平台` +
        `（首末阈值变化 ${rise >= 0 ? '+' : ''}${rise} dB，全程无稳定段），符合掩蔽困境，目标标待定`,
      warnings,
    };
  }

  // 5) 记录未走完
  const nextMaskerDb = Math.round((last.maskerDb + plan.stepDb) * 100) / 100;
  return {
    status: 'incomplete',
    nextMaskerDb,
    reason: `记录止于 ${last.maskerDb} dB，尚未形成平台；建议下一档 ${nextMaskerDb} dB 重测阈值`,
    warnings,
  };
}

/** 创建交互式阶梯运行态 */
export function createRampRun(plan: MaskingPlan): RampRun {
  return {
    plan,
    observations: [],
    status: 'running',
    nextMaskerDb: plan.initialMaskerDb,
    warnings: [],
  };
}

/** 录入一个观测点，返回新的运行态（不可变更新） */
export function recordObservation(run: RampRun, observation: ObservationInput): RampRun {
  const observations = [...run.observations, observation];
  const result = classifyRamp(run.plan, observations);

  if (result.status === 'plateau-confirmed') {
    return { ...run, observations, status: 'plateau', result, nextMaskerDb: observation.maskerDb, warnings: result.warnings };
  }
  if (result.status === 'pending-overmask' || result.status === 'pending-dilemma') {
    return { ...run, observations, status: 'pending', result, nextMaskerDb: observation.maskerDb, warnings: result.warnings };
  }

  const last = observations[observations.length - 1];
  const nextMaskerDb = Math.round((last.maskerDb + run.plan.stepDb) * 100) / 100;
  const warnings = [...result.warnings];
  if (last.maskerDb >= run.plan.safeStopMaskerDb && last.maskerDb < run.plan.overmaskOnsetDb) {
    warnings.push(`已达保守停止线 ${run.plan.safeStopMaskerDb} dB，继续加档时密切监测受试耳阈值是否上抬`);
  }
  return {
    ...run,
    observations,
    status: 'running',
    result: result.status === 'plateau-provisional' ? result : undefined,
    nextMaskerDb,
    warnings,
  };
}
