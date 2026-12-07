/**
 * 掩蔽判定服务 —— 领域类型定义
 *
 * 所有阈值单位均为 dB HL（纯音测听常规 5 dB 网格）。
 * 服务是决策支持工具：输出指征、掩蔽方案与平台法判读，不替代听力师判断。
 */

/** 耳别 */
export type Ear = 'left' | 'right';

/** 测试通路：气导 / 骨导 */
export type Mode = 'air' | 'bone';

/** 气导耳机（同时也是向对侧耳送掩蔽噪声的换能器） */
export type EarphoneKind = 'supraAural' | 'insert';

/** 频率 -> 阈值(dB HL) 的映射；JSON 反序列化后键为字符串，按 number 索引同样可用 */
export type ThresholdMap = Record<number, number>;

/** 协议参数：平台法阶梯与边界判定，全部可按中心规程覆盖 */
export interface ProtocolConfig {
  /** 掩蔽噪声递增步长 dB（Hood 平台法默认 5） */
  stepDb: number;
  /** 初始掩蔽余量：EM_initial = NTE 阈值 + startMarginDb（教材默认 10） */
  startMarginDb: number;
  /** 平台窗口内阈值允许的最大极差 dB（5 dB 网格 + 中枢掩蔽 5 dB 位移） */
  plateauToleranceDb: number;
  /** 确认标准平台所需的最小掩蔽宽度 dB（连续三次 5 dB 增量 = 15） */
  plateauMinWidthDb: number;
  /** 确认标准平台所需的最少观测点数 */
  plateauMinPoints: number;
  /** 平台建立后阈值再上抬达到该值(dB)，判为过掩蔽趋势 */
  overmaskShiftDb: number;
  /** 过掩蔽保守余量：保守停止线 = 耳蜗锚点 + IA - overmaskSafetyMarginDb（教材取 5） */
  overmaskSafetyMarginDb: number;
  /** 掩蔽噪声设备最大输出 dB HL */
  maxMaskerDb: number;
  /** 骨导信号跨颅耳间衰减 IA_B，保守取 0（骨振子置于任一乳突，两耳蜗等能受激） */
  boneIaDb: number;
  /** 骨导掩蔽指征：受试耳气骨导差 >= 该值即掩蔽（“ABG>10”在 5 dB 网格上即 >=15） */
  boneAbgTriggerDb: number;
  /** 判定边界策略：阈值差恰好等于 IA / 指征边界时是否判“需要掩蔽”（true=保守，取 >=） */
  maskOnEquality: boolean;
  /** 规程要求所有骨导频率常规加掩蔽时置 true */
  alwaysMaskBone: boolean;
  /** 换能器 IA 保守下限覆盖值（例如本中心实测校准值） */
  iaOverride?: {
    supraAural?: number;
    insert?: number;
    bone?: number;
  };
  /** 堵耳效应修正 dB（按频率）；骨导初始掩蔽叠加 OE。NTE 存在气骨导差时按规程省略 OE */
  occlusionEffectDb?: Record<number, number>;
}

/** 一次掩蔽阶梯上的观测：某掩蔽级下重测到的受试耳阈值 */
export interface ObservationInput {
  maskerDb: number;
  thresholdDb: number;
}

/** 某个定向目标（通路+受试耳+频率）的完整阶梯记录 */
export interface RampInput {
  mode: Mode;
  testEar: Ear;
  frequencyHz: number;
  observations: ObservationInput[];
}

/** 服务输入：两耳气导/骨导初测值 + 换能器 + 可选的阶梯观测 */
export interface SessionInput {
  sessionId?: string;
  patientId?: string;
  /** 气导测试耳机类型，默认压耳式 */
  transducer?: EarphoneKind;
  /** 掩蔽耳机类型；与测试耳机不同（如气导筛查用压耳、骨导掩蔽换插入）时指定 */
  maskerTransducer?: EarphoneKind;
  /** 协议参数覆盖 */
  protocol?: Partial<ProtocolConfig>;
  /** 待评估频率；缺省取阈值数据中出现的全部频率并按标准频率排序 */
  frequencies?: number[];
  thresholds: {
    air: Partial<Record<Ear, ThresholdMap>>;
    bone?: Partial<Record<Ear, ThresholdMap>>;
  };
  /** 可选：已完成的掩蔽阶梯观测，用于直接给出平台/待定结论 */
  ramps?: RampInput[];
}

/** 单条指征证据 */
export interface TriggerEvidence {
  /** 规则代码，如 AC_ASYMMETRY */
  rule: string;
  /** 中文规则说明与代入数值 */
  description: string;
  /** 该规则是否满足 */
  satisfied: boolean;
  testThresholdDb?: number;
  nteThresholdDb?: number;
  /** 关键差值（dB），含义随规则而定 */
  differenceDb?: number;
  /** 适用的耳间衰减（dB） */
  iaDb?: number;
  /** 气骨导差（dB） */
  abgDb?: number;
  /** 是否恰好落在该规则的判定边界上（用于保守边界提示） */
  atBoundary?: boolean;
}

/** 掩蔽方案：起始级、阶梯、安全上限与可行性 */
export interface MaskingPlan {
  mode: Mode;
  testEar: Ear;
  nonTestEar: Ear;
  frequencyHz: number;
  /** 气导耳机（掩蔽噪声送达 NTE 的换能器） */
  transducer: EarphoneKind;
  /** 测试信号跨到 NTE 的 IA */
  iaSignalDb: number;
  /** 掩蔽噪声跨回 TE 的 IA */
  iaMaskerDb: number;
  /** 过掩蔽计算用 TE 耳蜗锚点（优先 TE 骨导阈值） */
  anchorThresholdDb: number;
  anchorKind: 'bone' | 'air-initial';
  /** 初始掩蔽噪声级 dB HL */
  initialMaskerDb: number;
  /** 阶梯步长 dB */
  stepDb: number;
  /** 建议阶梯档位（从起始级到过掩蔽点/设备上限） */
  ladder: number[];
  /** 过掩蔽起始点 = 锚点 + IA_masker */
  overmaskOnsetDb: number;
  /** 保守停止线 = 过掩蔽起始点 - 安全余量 */
  safeStopMaskerDb: number;
  /** ready：窗口足够做标准平台确认；tight：窗口偏窄需谨慎；dilemma：首步即可能过掩蔽 */
  feasibility: 'ready' | 'tight' | 'dilemma';
  feasibilityNotes: string[];
  /** 平台后阈值上抬达到该值(dB)判过掩蔽趋势 */
  overmaskShiftDb: number;
  plateauRule: {
    toleranceDb: number;
    minWidthDb: number;
    minPoints: number;
  };
  /** 给听力师的操作步骤（中文） */
  instructions: string[];
  /** 困境时的替代处置建议 */
  alternatives: string[];
}

/** 阶梯判读状态 */
export type RampStatus =
  | 'plateau-confirmed' // 达到标准平台宽度
  | 'plateau-provisional' // 见到稳定段但宽度不足标准（窄窗口）
  | 'pending-overmask' // 阈值在稳定段后持续上抬，过掩蔽
  | 'pending-dilemma' // 到过掩蔽点仍无平台（掩蔽困境）
  | 'incomplete'; // 记录尚未走完，建议继续加档

export interface PlateauWindow {
  firstMaskerDb: number;
  lastMaskerDb: number;
  widthDb: number;
  points: number;
  thresholdsDb: number[];
  /** 平台代表阈值（窗口中位值） */
  thresholdDb: number;
}

export interface RampResult {
  status: RampStatus;
  /** 平台法得到的受试耳阈值 dB HL */
  maskedThresholdDb?: number;
  confirmation?: 'standard' | 'short-window';
  plateau?: PlateauWindow;
  /** 末档之后建议的下一个掩蔽级（incomplete 时） */
  nextMaskerDb?: number;
  reason?: string;
  warnings: string[];
}

/** 单个定向目标的最终判定 */
export interface Decision {
  id: string;
  mode: Mode;
  testEar: Ear;
  nonTestEar: Ear;
  frequencyHz: number;
  /** mask=需要掩蔽（且方案可行/已有平台结果）；no-mask=无需掩蔽；pending=待定 */
  status: 'mask' | 'no-mask' | 'pending';
  /** 评估过的全部规则（含未命中），保证可解释 */
  triggers: TriggerEvidence[];
  /** 命中的规则代码 */
  firedRules: string[];
  plan?: MaskingPlan;
  ramp?: RampResult;
  /** 结论说明（中文） */
  reasons: string[];
  warnings: string[];
  /** 待定/困境时的建议 */
  alternatives?: string[];
}

/** 整次会话报告 */
export interface SessionReport {
  sessionId?: string;
  service: string;
  protocol: ProtocolConfig;
  transducers: {
    air: EarphoneKind;
    masker: EarphoneKind;
    ia: { supraAural: number; insert: number; bone: number };
  };
  frequencies: number[];
  summary: {
    targets: number;
    mask: number;
    noMask: number;
    pending: number;
    rampResolved: number;
    rampPending: number;
  };
  decisions: Decision[];
  validationWarnings: string[];
}

/** 交互式阶梯运行态（供未来 UI / 服务逐档调用） */
export interface RampRun {
  plan: MaskingPlan;
  observations: ObservationInput[];
  status: 'running' | 'plateau' | 'pending';
  result?: RampResult;
  /** 下一档建议掩蔽级 */
  nextMaskerDb: number;
  warnings: string[];
}
