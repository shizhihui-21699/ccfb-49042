/**
 * 测试用：Hood 平台法三阶段曲线合成器
 * 分段模型（默认量化到 5 dB 网格）：
 *  - undermask：阈值随掩蔽级 1:1（或线性）上升，到平台起点达到 plateauThreshold；
 *  - plateau：阈值恒定；
 *  - overmask：从 overmaskStartMasker 起阈值随掩蔽级 1:1 上抬。
 */
import type { ObservationInput } from '../../src/types.ts';

export interface CurveSpec {
  firstMasker: number;
  step: number;
  lastMasker: number;
  /** 首档测得的受试耳阈值 */
  thresholdAtFirst: number;
  /** 平台段阈值（即真实掩蔽阈值） */
  plateauThreshold: number;
  /** 进入平台的掩蔽级 */
  plateauStartMasker: number;
  /** 进入过掩蔽的掩蔽级；缺省表示曲线不过掩蔽 */
  overmaskStartMasker?: number;
  /** 量化网格，默认 5 dB；传 0 不量化 */
  quantize?: number;
}

export function syntheticCurve(spec: CurveSpec): ObservationInput[] {
  const grid = spec.quantize ?? 5;
  const obs: ObservationInput[] = [];
  for (let m = spec.firstMasker; m <= spec.lastMasker + 1e-9; m += spec.step) {
    let t: number;
    if (m < spec.plateauStartMasker - 1e-9) {
      const spanM = spec.plateauStartMasker - spec.firstMasker;
      const ratio = spanM === 0 ? 1 : (m - spec.firstMasker) / spanM;
      t = spec.thresholdAtFirst + (spec.plateauThreshold - spec.thresholdAtFirst) * ratio;
    } else if (spec.overmaskStartMasker !== undefined && m >= spec.overmaskStartMasker - 1e-9) {
      t = spec.plateauThreshold + (m - spec.overmaskStartMasker);
    } else {
      t = spec.plateauThreshold;
    }
    if (grid > 0) t = Math.round(t / grid) * grid;
    obs.push({ maskerDb: Math.round(m * 100) / 100, thresholdDb: t });
  }
  return obs;
}
