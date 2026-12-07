/**
 * 常量与临床默认值
 *
 * 耳间衰减(IA)取各换能器的“保守下限”：判定掩蔽需求时用最小 IA 最安全
 * （IA 越小，两耳差越容易达到指征，越倾向于掩蔽）。
 * 数值来源：经典听力学教材与 Hood 平台法临床规程
 * （TDH-39 压耳式约 40 dB 起；ER-3A 插入式约 70 dB 起；骨振子约 0 dB）。
 */
import type { Ear, EarphoneKind, Mode, ProtocolConfig } from './types.ts';

export const SERVICE_NAME = 'masking-decision-service';
export const SERVICE_VERSION = '0.1.0';

export const EAR_LABEL: Record<Ear, string> = {
  left: '左耳',
  right: '右耳',
};

export const EAR_SHORT: Record<Ear, string> = {
  left: 'L',
  right: 'R',
};

export const MODE_LABEL: Record<Mode, string> = {
  air: '气导',
  bone: '骨导',
};

export const TRANSDUCER_LABEL: Record<EarphoneKind, string> = {
  supraAural: '压耳式耳机（TDH-39/49 类，IA 保守 40 dB）',
  insert: '插入式耳机（ER-3A 类，IA 保守 70 dB）',
};

/** 标准气导测试频率（含 750/1500 等半倍频程） */
export const STANDARD_AIR_FREQUENCIES: number[] = [
  250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000,
];

/** 骨导常规测试频率范围 */
export const STANDARD_BONE_FREQUENCIES: number[] = [
  250, 500, 750, 1000, 1500, 2000, 3000, 4000,
];

/** 各换能器保守最小耳间衰减 dB */
export const DEFAULT_IA = {
  supraAural: 40,
  insert: 70,
  bone: 0,
} as const;

/** 阈值合理范围（dB HL），超出仅告警不阻断 */
export const THRESHOLD_MIN_DB = -10;
export const THRESHOLD_MAX_DB = 130;
export const THRESHOLD_GRID_DB = 5;

/**
 * 默认平台法协议参数。
 * 经典 Hood 法：掩蔽噪声 5 dB 一档；阈值在连续三次 5 dB 增量
 * （掩蔽宽度至少 15 dB）内保持稳定即确认平台；
 * 过掩蔽上限 EM_max = BC_TE + IA - 5。
 */
export const DEFAULT_PROTOCOL: ProtocolConfig = {
  stepDb: 5,
  startMarginDb: 10,
  plateauToleranceDb: 5,
  plateauMinWidthDb: 15,
  plateauMinPoints: 4, // M0 及 +5/+10/+15 共 4 个观测点
  overmaskShiftDb: 10,
  overmaskSafetyMarginDb: 5,
  maxMaskerDb: 120,
  boneIaDb: 0,
  boneAbgTriggerDb: 15,
  maskOnEquality: true,
  alwaysMaskBone: false,
};

/** 掩蔽困境时的标准替代处置建议 */
export const DILEMMA_ALTERNATIVES: string[] = [
  '改用插入式耳机（ER-3A 类，IA 约 70 dB）重测：过掩蔽点随 IA 抬高约 30 dB，深插入还可消除堵耳效应，常能出现可用平台',
  '结合 Weber 试验、Bing 试验与鼓室图/声反射判断传导性成分',
  '必要时行骨导 ABR/ASSR 等客观测听并以插入式掩蔽交叉验证',
  '若仍无法获得平台，按规程将该频率骨导标记为“掩蔽困境/不可测”，未掩蔽骨导仅代表较好耳蜗，不得当作受试耳真实阈值',
];
