/**
 * masking-decision-service 公共 API
 */
export { evaluateSession } from './service.ts';
export { assessTarget } from './rules.ts';
export { classifyRamp, createRampRun, recordObservation, findStandardPlateau } from './ramp.ts';
export { resolveConfig, resolveFrequencies, validateThresholds, readThreshold, otherEar } from './config.ts';
export { formatReportText } from './report.ts';
export {
  DEFAULT_PROTOCOL,
  DEFAULT_IA,
  STANDARD_AIR_FREQUENCIES,
  STANDARD_BONE_FREQUENCIES,
  EAR_LABEL,
  MODE_LABEL,
  TRANSDUCER_LABEL,
  DILEMMA_ALTERNATIVES,
  SERVICE_NAME,
  SERVICE_VERSION,
} from './constants.ts';
export type {
  Ear,
  Mode,
  EarphoneKind,
  ThresholdMap,
  ProtocolConfig,
  SessionInput,
  RampInput,
  ObservationInput,
  SessionReport,
  Decision,
  MaskingPlan,
  TriggerEvidence,
  RampResult,
  RampStatus,
  RampRun,
  PlateauWindow,
} from './types.ts';
