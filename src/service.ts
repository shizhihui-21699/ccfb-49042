/**
 * 掩蔽判定服务入口：evaluateSession
 *
 * 读入一次纯音测听初测数据（两耳气导/骨导阈值、换能器、可选阶梯记录），
 * 输出每个定向目标（通路 × 受试耳 × 频率）的判定报告：
 *   - no-mask：未达指征，无需掩蔽；
 *   - mask：需要掩蔽，附起始级/阶梯/安全边界/操作步骤；若带 ramp 记录则附平台判读；
 *   - pending：数据缺失、掩蔽困境或阶梯无法收敛，明确标“待定”并给替代建议。
 */
import { SERVICE_NAME, SERVICE_VERSION } from './constants.ts';
import { resolveConfig, resolveFrequencies, validateThresholds } from './config.ts';
import { assessTarget } from './rules.ts';
import { classifyRamp } from './ramp.ts';
import type { Decision, SessionInput, SessionReport } from './types.ts';

/** 评估整个会话 */
export function evaluateSession(input: SessionInput): SessionReport {
  if (!input || typeof input !== 'object') {
    throw new Error('输入必须是 SessionInput JSON 对象');
  }
  if (!input.thresholds || typeof input.thresholds !== 'object') {
    throw new Error('输入缺少 thresholds（需包含 air，可选 bone）');
  }

  const config = resolveConfig(input.protocol);
  const validationWarnings = validateThresholds(input);

  const airTransducer = input.transducer ?? 'supraAural';
  const maskerTransducer = input.maskerTransducer ?? airTransducer;
  const frequencies = resolveFrequencies(input);

  // 显式列出但完全没有数据的频率给出提示
  if (input.frequencies) {
    for (const f of input.frequencies) {
      const hasAny =
        input.thresholds.air?.left?.[f] !== undefined ||
        input.thresholds.air?.right?.[f] !== undefined ||
        input.thresholds.bone?.left?.[f] !== undefined ||
        input.thresholds.bone?.right?.[f] !== undefined;
      if (!hasAny) validationWarnings.push(`频率 ${f} Hz 在阈值数据中完全缺失，未生成判定目标`);
    }
  }

  const decisions: Decision[] = [];
  const modes: Array<'air' | 'bone'> = ['air', 'bone'];
  const ears: Array<'left' | 'right'> = ['right', 'left']; // 报告中右耳在前

  for (const f of frequencies) {
    for (const mode of modes) {
      const maps = mode === 'air' ? input.thresholds.air : input.thresholds.bone;
      if (!maps) continue;
      for (const te of ears) {
        // 只为“受试耳一侧有该频率数据”的方向生成目标；
        // 对侧缺失会在 assessTarget 内转成 pending(missing-threshold)
        const teMap = maps[te];
        if (teMap?.[f] === undefined) continue;

        const decision = assessTarget({
          mode,
          testEar: te,
          frequencyHz: f,
          input,
          config,
          airTransducer,
          maskerTransducer,
        });

        // 挂接可选的阶梯观测并给出最终平台/待定判读
        const rampInput = input.ramps?.find(
          (r) => r.mode === mode && r.testEar === te && r.frequencyHz === f,
        );
        if (rampInput && decision.plan) {
          const ramp = classifyRamp(decision.plan, rampInput.observations);
          decision.ramp = ramp;
          if (ramp.status === 'plateau-confirmed' || ramp.status === 'plateau-provisional') {
            // 实测平台优先于静态窗口预判（静态困境也可能被现场平台推翻）
            decision.status = 'mask';
            decision.reasons.push(
              `阶梯实测${ramp.status === 'plateau-confirmed' ? '标准平台' : '短平台'}收敛，` +
                `掩蔽后${mode === 'air' ? '气导' : '骨导'}阈值 = ${ramp.maskedThresholdDb} dB HL，以平台结果为准` +
                (ramp.confirmation === 'short-window' ? '；平台宽度不足标准，建议复核或换插入式耳机重测' : ''),
            );
          } else if (ramp.status === 'pending-overmask' || ramp.status === 'pending-dilemma') {
            decision.status = 'pending';
            decision.alternatives = decision.plan.alternatives;
            decision.reasons.push(`阶梯判读为 ${ramp.status}，未取得可信平台，最终标记“待定”（原因见阶梯判读）`);
          }
          // incomplete 等中间状态：ramp.reason/warnings 由报告的阶梯块呈现，不改判定
        }

        decisions.push(decision);
      }
    }
  }

  // 排序：频率升序 -> 气导先于骨导 -> 右耳先于左耳
  const modeRank = { air: 0, bone: 1 } as const;
  const earRank = { right: 0, left: 1 } as const;
  decisions.sort(
    (a, b) =>
      a.frequencyHz - b.frequencyHz ||
      modeRank[a.mode] - modeRank[b.mode] ||
      earRank[a.testEar] - earRank[b.testEar],
  );

  const summary = {
    targets: decisions.length,
    mask: decisions.filter((d) => d.status === 'mask').length,
    noMask: decisions.filter((d) => d.status === 'no-mask').length,
    pending: decisions.filter((d) => d.status === 'pending').length,
    rampResolved: decisions.filter(
      (d) => d.ramp?.status === 'plateau-confirmed' || d.ramp?.status === 'plateau-provisional',
    ).length,
    rampPending: decisions.filter(
      (d) => d.ramp?.status === 'pending-overmask' || d.ramp?.status === 'pending-dilemma',
    ).length,
  };

  return {
    sessionId: input.sessionId,
    service: `${SERVICE_NAME}@${SERVICE_VERSION}`,
    protocol: config.protocol,
    transducers: {
      air: airTransducer,
      masker: maskerTransducer,
      ia: config.ia,
    },
    frequencies,
    summary,
    decisions,
    validationWarnings,
  };
}
