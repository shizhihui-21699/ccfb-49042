/**
 * 配置解析与数值工具
 */
import { DEFAULT_IA, DEFAULT_PROTOCOL, THRESHOLD_GRID_DB, THRESHOLD_MAX_DB, THRESHOLD_MIN_DB } from './constants.ts';
import type { Ear, EarphoneKind, ProtocolConfig, SessionInput } from './types.ts';

export interface ResolvedConfig {
  protocol: ProtocolConfig;
  ia: { supraAural: number; insert: number; bone: number };
}

/** 合并默认协议与会话覆盖，并解析最终 IA（覆盖值优先于保守默认） */
export function resolveConfig(override?: Partial<ProtocolConfig>): ResolvedConfig {
  const protocol: ProtocolConfig = {
    ...DEFAULT_PROTOCOL,
    ...(override ?? {}),
  };
  if (override?.occlusionEffectDb) {
    protocol.occlusionEffectDb = { ...override.occlusionEffectDb };
  }
  // 基本自检：步长必须为正，否则阶梯逻辑无意义
  if (!Number.isFinite(protocol.stepDb) || protocol.stepDb <= 0) {
    throw new Error(`protocol.stepDb 必须为正数，收到 ${String(protocol.stepDb)}`);
  }
  const ia = {
    supraAural: protocol.iaOverride?.supraAural ?? DEFAULT_IA.supraAural,
    insert: protocol.iaOverride?.insert ?? DEFAULT_IA.insert,
    bone: protocol.iaOverride?.bone ?? protocol.boneIaDb ?? DEFAULT_IA.bone,
  };
  return { protocol, ia };
}

export function iaForEarphone(kind: EarphoneKind, ia: ResolvedConfig['ia']): number {
  return kind === 'insert' ? ia.insert : ia.supraAural;
}

export function otherEar(ear: Ear): Ear {
  return ear === 'left' ? 'right' : 'left';
}

/** 安全读取阈值；键在 JSON 中可能是字符串，这里统一用 number 索引 */
export function readThreshold(
  map: Record<number, number> | undefined,
  frequencyHz: number,
): number | undefined {
  if (!map) return undefined;
  const v = map[frequencyHz];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** 收集会话中需要评估的频率：显式 frequencies 优先，否则取数据中出现的全部频率 */
export function resolveFrequencies(input: SessionInput): number[] {
  if (input.frequencies && input.frequencies.length > 0) {
    return [...new Set(input.frequencies)]
      .filter((f) => Number.isFinite(f) && f > 0)
      .sort((a, b) => a - b);
  }
  const keys = new Set<number>();
  for (const earMap of Object.values(input.thresholds.air ?? {})) {
    for (const k of Object.keys(earMap ?? {})) keys.add(Number(k));
  }
  for (const earMap of Object.values(input.thresholds.bone ?? {})) {
    for (const k of Object.keys(earMap ?? {})) keys.add(Number(k));
  }
  return [...keys].filter((f) => Number.isFinite(f) && f > 0).sort((a, b) => a - b);
}

/** 阈值数据体检：范围与 5 dB 网格，返回告警文案（不阻断判定） */
export function validateThresholds(input: SessionInput): string[] {
  const warnings: string[] = [];
  const check = (value: number, where: string) => {
    if (value < THRESHOLD_MIN_DB || value > THRESHOLD_MAX_DB) {
      warnings.push(`${where} 阈值 ${value} dB HL 超出常见范围 [${THRESHOLD_MIN_DB}, ${THRESHOLD_MAX_DB}]，请核对录入`);
    }
    if (Math.abs(value / THRESHOLD_GRID_DB - Math.round(value / THRESHOLD_GRID_DB)) > 1e-6) {
      warnings.push(`${where} 阈值 ${value} 不在 ${THRESHOLD_GRID_DB} dB 网格上，判定仍按原值计算`);
    }
  };
  const walk = (maps: Partial<Record<Ear, Record<number, number>>> | undefined, mode: string) => {
    for (const [ear, map] of Object.entries(maps ?? {})) {
      for (const [f, v] of Object.entries(map ?? {})) {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          warnings.push(`${mode} ${ear} ${f}Hz 阈值不是有效数值，该频率相关目标将标待定`);
          continue;
        }
        check(v, `${mode} ${ear} ${f}Hz`);
      }
    }
  };
  walk(input.thresholds.air, '气导');
  walk(input.thresholds.bone, '骨导');
  return warnings;
}

/** 中位数（窗口阈值代表值）；偶数个时取上中位，避免出现非 5 dB 网格的 .5 */
export function medianUpper(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
