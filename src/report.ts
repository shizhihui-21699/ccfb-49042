/**
 * 人类可读的中文文本报告（CLI --format text 使用）
 */
import { EAR_LABEL, MODE_LABEL, TRANSDUCER_LABEL } from './constants.ts';
import type { Decision, SessionReport } from './types.ts';

function ruleTag(rule: string): string {
  const map: Record<string, string> = {
    AC_ASYMMETRY: '气导两耳差',
    AC_CROSSOVER_COCHLEAR: '气导跨颅耳蜗级',
    BC_AIR_BONE_GAP: '骨导气骨差',
    BC_PROTOCOL_ALWAYS: '规程常规掩蔽',
  };
  return map[rule] ?? rule;
}

function formatDecision(d: Decision): string[] {
  const lines: string[] = [];
  const head =
    `【${d.frequencyHz} Hz · ${MODE_LABEL[d.mode]} · ${EAR_LABEL[d.testEar]}受试 → ${EAR_LABEL[d.nonTestEar]}掩蔽】` +
    ` => ${d.status === 'mask' ? '需要掩蔽' : d.status === 'no-mask' ? '无需掩蔽' : '待定'}`;
  lines.push(head);

  for (const t of d.triggers) {
    lines.push(`  - [${t.satisfied ? '命中' : '未命中'} ${ruleTag(t.rule)}] ${t.description}`);
  }
  if (d.firedRules.length > 0) lines.push(`  命中规则：${d.firedRules.map(ruleTag).join('、')}`);

  if (d.plan) {
    const p = d.plan;
    lines.push(
      `  方案：${TRANSDUCER_LABEL[p.transducer]}；测试信号 IA=${p.iaSignalDb} dB，掩蔽声跨回 IA=${p.iaMaskerDb} dB`,
    );
    lines.push(
      `  起始掩蔽 ${p.initialMaskerDb} dB HL → 每档 ${p.stepDb} dB；` +
        `建议阶梯 ${p.ladder.slice(0, 8).join(', ')}${p.ladder.length > 8 ? ` …（共 ${p.ladder.length} 档）` : ''}`,
    );
    lines.push(
      `  安全边界：过掩蔽起始约 ${p.overmaskOnsetDb} dB（锚点 ${p.anchorThresholdDb}` +
        `${p.anchorKind === 'bone' ? '=TE骨导' : '=TE气导初测'} + IA ${p.iaMaskerDb}），保守停止线 ${p.safeStopMaskerDb} dB；` +
        `窗口可行性：${p.feasibility === 'ready' ? '充足' : p.feasibility === 'tight' ? '偏窄' : '困境'}`,
    );
    for (const note of p.feasibilityNotes) lines.push(`  · ${note}`);
  }

  if (d.ramp) {
    const r = d.ramp;
    if (r.maskedThresholdDb !== undefined) {
      lines.push(
        `  阶梯结果：${r.status === 'plateau-confirmed' ? '✓ 标准平台' : '△ 短平台（低置信）'}，` +
          `掩蔽后阈值 ${r.maskedThresholdDb} dB HL` +
          (r.plateau ? `（平台掩蔽级 ${r.plateau.firstMaskerDb}–${r.plateau.lastMaskerDb} dB，宽 ${r.plateau.widthDb} dB，${r.plateau.points} 点）` : ''),
      );
    } else {
      lines.push(`  阶梯结果：${r.status} —— ${r.reason ?? ''}`);
    }
    for (const w of r.warnings) lines.push(`  ⚠ ${w}`);
  }

  for (const r of d.reasons) lines.push(`  结论：${r}`);
  for (const w of d.warnings) lines.push(`  ⚠ ${w}`);
  if (d.alternatives && d.alternatives.length > 0) {
    lines.push('  建议处置：');
    for (const a of d.alternatives) lines.push(`    · ${a}`);
  }
  lines.push('');
  return lines;
}

export function formatReportText(report: SessionReport): string {
  const out: string[] = [];
  out.push('════════════════════════════════════════════════════════');
  out.push('        纯音测听掩蔽判定报告（Masking Decision Service）');
  out.push('════════════════════════════════════════════════════════');
  if (report.sessionId) out.push(`会话：${report.sessionId}`);
  out.push(
    `换能器：气导 ${report.transducers.air === 'insert' ? '插入式' : '压耳式'}；` +
      `掩蔽耳机 ${report.transducers.masker === 'insert' ? '插入式' : '压耳式'}；` +
      `IA 保守值 压耳 ${report.transducers.ia.supraAural} / 插入 ${report.transducers.ia.insert} / 骨导 ${report.transducers.ia.bone} dB`,
  );
  out.push(
    `频率：${report.frequencies.join(', ')} Hz　|　目标 ${report.summary.targets}：` +
      `需掩蔽 ${report.summary.mask}，无需 ${report.summary.noMask}，待定 ${report.summary.pending}` +
      `（阶梯已收敛 ${report.summary.rampResolved}，阶梯挂起 ${report.summary.rampPending}）`,
  );
  if (report.validationWarnings.length > 0) {
    out.push('数据告警：');
    for (const w of report.validationWarnings) out.push(`  ⚠ ${w}`);
  }
  out.push('────────────────────────────────────────────────────────');
  for (const d of report.decisions) out.push(...formatDecision(d));
  out.push('────────────────────────────────────────────────────────');
  out.push('说明：本报告为决策支持，规则采用保守 IA 下限与 Hood 平台法；');
  out.push('临床结论与最终掩蔽阈值由听力师结合现场反应、设备校准与其他检查确认。');
  return out.join('\n');
}
