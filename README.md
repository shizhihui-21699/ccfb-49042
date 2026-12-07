# 纯音测听掩蔽判定服务（masking-decision-service）

用 TypeScript 实现的纯音测听**掩蔽决策支持服务**：读入两耳气导/骨导初测值与耳机类型，
判定每个频率、每个受试耳方向**是否需要掩蔽**、**掩蔽噪声起始给多大**、**按什么阶梯加**、
**怎样识别平台（真阈值）**、**何时判过掩蔽**，以及哪些两耳情形**根本不存在可用平台，只能标“待定”（掩蔽困境）**。

> ⚠️ 本服务是听力师的决策辅助与规则引擎，不是已注册的医疗器械，不替代临床判断、
> 设备校准（如 NBS-9A/人工耳校准）与规范操作规程。所有阈值单位均为 dB HL。

## 快速开始

需要 Node.js ≥ 22.6（开发机为 Node 26，可直接运行 `.ts`）；类型检查与测试仅依赖 TypeScript。

```bash
npm install          # 安装 typescript / @types/node（仅开发依赖）

npm run demo         # 运行 examples/session-sample.json，输出中文可读报告
npm run report      # 同一示例输出机器可读 JSON 报告
npm test             # 26 个 node:test 用例（规则边界 + 平台判读 + 示例集成 + HTTP/CLI 冒烟）
npm run typecheck    # tsc --noEmit 严格类型检查
npm run serve        # 启动零依赖 HTTP 服务（默认 127.0.0.1:8787，PORT 可覆盖）

# 对自己的数据跑：
node src/cli.ts path/to/session.json --format text     # 中文报告到 stdout
node src/cli.ts path/to/session.json --format json    # JSON 报告
node src/cli.ts path/to/session.json --out report.json # 写入文件

# HTTP 调用：
curl -s http://127.0.0.1:8787/health
curl -s -X POST http://127.0.0.1:8787/mask \
  -H 'content-type: application/json' \
  --data-binary @examples/session-sample.json | jq .summary
```

三个示例：

| 文件 | 场景 | 预期 |
|---|---|---|
| `examples/session-sample.json` | TDH 压耳式；1000 Hz 经典不对称 + 250 Hz 双侧传导（耳硬化样）+ 4000 Hz 边界 ABG + 2000 Hz 缺数据 | 13 个目标：需掩蔽 3、无需 5、待定 5；2 个阶梯标准平台收敛、1 个困境阶梯挂起 |
| `examples/session-insert.json` | 同样的双侧传导数值，换 ER-3A 插入式 | 250/500 Hz 骨导由“困境”变为 tight 短平台，恢复 BC=10；气导不再需要掩蔽 |
| `examples/session-ramp-incomplete.json` | 阶梯只走到上升段 | 判 `incomplete`，给出下一档建议级 40 dB |

## 它解决的临床问题

纯音测听时，给受试耳（TE）的声音会经颅骨绕过/串到对侧耳（NTE）耳蜗（**交叉听闻**），
串过去的衰减量叫**耳间衰减 IA**，与换能器强相关：

| 换能器 | 保守最小 IA（本服务采用） | 典型范围 |
|---|---:|---:|
| 压耳式耳机 TDH-39/49 类 | **40 dB** | 40–80 dB |
| 插入式耳机 ER-3A 类 | **70 dB** | 70–100 dB |
| 骨振子 B-71/B-81（骨导信号跨颅） | **0 dB** | 0–10 dB |

IA 取**保守下限**：IA 越小越容易达到掩蔽指征，宁可多触发一次掩蔽流程（流程会收敛或挂起），
也不漏掩蔽产出“影子曲线”。中心若有实测/校准 IA，可用 `protocol.iaOverride` 覆盖。

掩蔽不是“一次给够”：噪声要**一档档加**，观察受试耳阈值随掩蔽级的三段曲线
（Hood 平台法，1960）：

1. **欠掩蔽段**：对侧耳蜗还在替答，掩蔽每 +5 dB，表观阈值约 +5 dB（1:1 上升）；
2. **平台段**：对侧被压住、而掩蔽声还没串回受试耳，阈值在连续多档内不动——**这就是受试耳真实阈值**；
3. **过掩蔽段**：掩蔽噪声经颅骨串回受试耳并压住其耳蜗，阈值再次 1:1 上抬。

当“压住对侧所需的噪声级”已经高于“开始压住受试耳的噪声级”时，三段曲线里没有平台——
即**掩蔽困境（masking dilemma）**，典型见于**双侧传导性/混合性聋且双侧气骨导差都大**
（双侧耳硬化、慢性中耳炎、耳道闭锁等）。本服务对这类目标直接标 `pending` 并给替代路径。

## 判定规则与边界决策（本服务的明确取舍）

所有规则都是纯函数、每条结论带 `triggers` 证据（含代入数值），边界策略集中在
`src/constants.ts` 的 `DEFAULT_PROTOCOL`，可按中心规程覆盖。

### 1. 哪些目标需要掩蔽

对每个 `频率 × 通路(气导/骨导) × 受试耳(左/右)` 定向目标独立评估：

**气导（`mode: "air"`）**

- **`AC_ASYMMETRY`（口诀主规则）**：两耳气导差达到耳机 IA
  `AC_TE − AC_NTE ≥ IA_耳机`。
  例：TDH(IA=40)，右 65 / 左 20 → 差 45 ≥ 40 → 掩蔽左耳。
- **`AC_CROSSOVER_COCHLEAR`（物理严格规则，有骨导数据时同时评估）**：
  测试音跨颅到达对侧耳蜗的等效级仍不低于对侧骨导阈值：
  `AC_TE − IA ≥ BC_NTE`。
  它能抓住经典两耳差规则的盲区——**对侧有传导性聋时 `AC_NTE` 很差但 `BC_NTE` 很好**，
  此时两耳气导差可能不大，交叉音却已能被对侧好耳蜗听到。任一规则命中即掩蔽。

**骨导（`mode: "bone"`）**

- **`BC_AIR_BONE_GAP`（主规则）**：受试耳气骨导差达到触发值
  `AC_TE − BC_TE ≥ 15 dB`（教材表述“ABG > 10 dB”，在 5 dB 网格上的落点即 ≥15）。
  骨振子 IA≈0，未掩蔽骨导反映的是**较好耳蜗**；TE 有传导成分、或 TE 耳蜗较差时，
  未掩蔽 BC 会被对侧好耳蜗代答，必须掩蔽确认。
- **`BC_PROTOCOL_ALWAYS`**：若中心规程要求骨导常规掩蔽，设 `protocol.alwaysMaskBone: true`。

**边界策略（用户授权“边界你拿主意”，这里定死）**：

- 阈值差**恰好等于 IA / 触发值**时，一律判**需要掩蔽**（`maskOnEquality: true`，取 `≥`）。
  理由：假阴性会污染阈值，假阳性只多走一次平台流程；该开关可关闭。
- 数据缺失（缺某耳某频率 AC、骨导目标缺 BC/AC_NTE）→ 不猜，直接 `pending: missing-threshold`。
- 阈值不在 5 dB 网格或超出 [-10, 130] dB HL → 出 `validationWarnings`，仍按原值计算。

### 2. 噪声给多大、阶梯怎么走

命中掩蔽后生成 `MaskingPlan`：

| 参数 | 取值/公式 | 说明 |
|---|---|---|
| 初始掩蔽级（气导） | `EM_initial = AC_NTE + 10` | 教材标准起始（10 dB 安全余量） |
| 初始掩蔽级（骨导） | `EM_initial = AC_NTE + OE + 10` | `OE` 为堵耳效应修正（`protocol.occlusionEffectDb[频率]`，默认 0）；**NTE 存在气骨导差(>10)时按规程省略 OE** |
| 步长 | `stepDb = 5` | Hood 法 5 dB 一档（可改 10） |
| 平台确认 | 窗口跨 **≥15 dB**（至少 4 个测点，即 M0/+5/+10/+15）且阈值极差 **≤5 dB** | 对应“连续三次 5 dB 增量阈值不变”；5 dB 容差同时容纳网格分辨率与约 5 dB 的中枢掩蔽位移 |
| 过掩蔽起始点 | `EM_over = 耳蜗锚点_TE + IA_掩蔽耳机` | 锚点优先用 **TE 骨导阈值**（交叉掩蔽声经颅骨作用于 TE 耳蜗）；缺 BC 时退回 TE 气导初测并告警（偏宽松） |
| 保守停止线 | `EM_max = EM_over − 5` | 教材 `BC_TE + IA − 5` |
| 可行性 | `ready / tight / dilemma` | 见下 |

**可行性与待定判定（静态窗口预判）**：

- `dilemma`：`初始级 > 过掩蔽起始点`（或超过设备最大输出 `maxMaskerDb=120`）——
  第一档就可能过掩蔽，服务直接把目标判 `pending`（`masking-dilemma`），附替代处置；
- `tight`：起始级进入停止线余量区，或“起始→过掩蔽点”宽度 < 15 dB（不够做标准平台确认）；
  仍出方案，但提示可能只得到短平台；
- `ready`：窗口充足。

教材经典算例被测试固化：双侧耳硬化 `AC 60/60、BC 10/10 @500Hz`，TDH(IA=40)：
`EM_initial = 60+10 = 70`，`EM_over = 10+40 = 50` → **70 > 50 困境待定**；
换插入式(IA=70)：`EM_over = 80`，起始 70 → `tight`，现场 70/75/80 三档阈值均 10 →
**短平台恢复 BC=10**。这正是 `examples/session-insert.json` 的演示路径。

### 3. 阶梯观测判读（可只给初测，也可回传完整阶梯）

若输入带 `ramps`（或集成方逐档调用 `recordObservation`），`classifyRamp` 对观测序列分类：

| `RampStatus` | 判据 | 服务最终决策 |
|---|---|---|
| `plateau-confirmed` | 存在满足宽度/点数/极差的稳定窗口，阈值取窗口中位值 | `mask`，给出 `maskedThresholdDb`（标准平台） |
| `plateau-provisional` | 有 ≥3 点、跨 ≥2 步长的稳定段但宽度不足 15 dB（窄窗口） | `mask` + 低置信阈值 + 复核/换耳机告警 |
| `pending-overmask` | 稳定段后阈值再上抬 ≥ `overmaskShiftDb`(10)，且掩蔽已进入停止线附近 | `pending` |
| `pending-dilemma` | 加到过掩蔽起始点仍无稳定段（如阈值逐档 1:1 上抬） | `pending` |
| `incomplete` | 记录未走完 | 保持 `mask`，返回 `nextMaskerDb` 建议下一档 |

**实测平台优先于静态预判**：即使初测数据算出 `dilemma`，若回传阶梯中确有标准平台，
服务以平台结果为准把决策改回 `mask`（反之亦然：静态 `ready` 但阶梯过掩蔽则改 `pending`）。

## 输入契约（`SessionInput`）

```jsonc
{
  "sessionId": "demo-001",            // 可选
  "patientId": "P-001",               // 可选（注意隐私，服务不落盘、不联网）
  "transducer": "supraAural",          // "supraAural"(默认) | "insert"：气导耳机
  "maskerTransducer": "insert",        // 可选：掩蔽耳机与测试耳机不同时指定
  "protocol": {                        // 可选：覆盖任意 DEFAULT_PROTOCOL 字段
    "stepDb": 5,
    "startMarginDb": 10,
    "plateauToleranceDb": 5,
    "plateauMinWidthDb": 15,
    "plateauMinPoints": 4,
    "overmaskShiftDb": 10,
    "overmaskSafetyMarginDb": 5,
    "maxMaskerDb": 120,
    "boneIaDb": 0,
    "boneAbgTriggerDb": 15,
    "maskOnEquality": true,
    "alwaysMaskBone": false,
    "iaOverride": { "supraAural": 40, "insert": 70, "bone": 0 },
    "occlusionEffectDb": { "250": 20 } // 可选：按频率的堵耳效应修正
  },
  "frequencies": [250, 500, 1000],    // 可选；缺省取阈值中出现的全部频率
  "thresholds": {
    "air": {
      "right": { "250": 60, "1000": 65 },
      "left":  { "250": 60, "1000": 20 }
    },
    "bone": {
      "right": { "250": 10, "1000": 15 },
      "left":  { "250": 10, "1000": 15 }
    }
  },
  "ramps": [                           // 可选：已完成/进行中的阶梯记录
    {
      "mode": "air", "testEar": "right", "frequencyHz": 1000,
      "observations": [
        { "maskerDb": 30, "thresholdDb": 65 },
        { "maskerDb": 35, "thresholdDb": 65 }
      ]
    }
  ]
}
```

输出 `SessionReport` 关键字段：`summary`（targets/mask/noMask/pending/rampResolved/rampPending）、
`decisions[]`（每个目标的 `status`、`triggers[]` 证据、`firedRules[]`、`plan`、`ramp`、
`reasons[]`、`warnings[]`、`alternatives[]`）、`validationWarnings[]`、`protocol`、`transducers.ia`。
完整类型见 [`src/types.ts`](src/types.ts)。

## 作为库集成（TypeScript / Node）

```ts
import { evaluateSession, classifyRamp, createRampRun, recordObservation } from 'masking-decision-service';

// 1) 初测值 → 判定 + 方案（可先只调这一步，把 plan.instructions 给听力师/前端）
const report = evaluateSession(sessionInput);
for (const d of report.decisions) {
  if (d.status === 'pending') { /* 展示“待定 + alternatives”，走换耳机/客观测听流程 */ }
  if (d.status === 'mask' && d.plan) { /* 展示起始级 d.plan.initialMaskerDb 与阶梯 */ }
}

// 2a) 批量：听力师跑完阶梯后回传 observations，直接拿平台/待定结论
const d = report.decisions.find(x => x.id === 'air:right:1000')!;
const verdict = classifyRamp(d.plan!, observations);

// 2b) 交互式：UI 每测一档录入一个点，运行态给出 status 与 nextMaskerDb
let run = createRampRun(d.plan!);
run = recordObservation(run, { maskerDb: 30, thresholdDb: 65 });
// run.status: 'running' | 'plateau' | 'pending'；run.nextMaskerDb 为下一档建议
```

模块零运行时依赖、纯函数、不访问网络/文件系统（CLI 除外），可直接在 Node 服务、
Electron 听力仪上位机或经打包后在浏览器端使用（`src/` 为标准 ESM + `.ts` 类型）。

## 建议的中心系统流程

1. 测听仪/系统采集两耳 AC/BC 初测值与当前耳机类型 → 调 `evaluateSession`；
2. 把 `mask` 目标的 `plan.initialMaskerDb / ladder / instructions` 推给听力师，
   报告同时列出每条规则的代入数值，方便师傅核对“口诀”；
3. 现场按 5 dB 阶梯执行，每档阈值可逐点 `recordObservation`（前端实时画三段曲线），
   或跑完后一次性回传 `ramps`；
4. `plateau-confirmed` → 回填掩蔽后阈值；`plateau-provisional` → 提示复核/换插入式；
   `pending-*` / 静态 `dilemma` → 按 `alternatives` 处置（换插入式、Weber/Bing、
   鼓室图/声反射、骨导 ABR/ASSR），并在 Audiogram 上把该点标“掩蔽困境/不可测”，
   未掩蔽 BC 仅注释为“较好耳蜗”。

## 目录结构

```
src/
  types.ts      领域类型（输入/报告/方案/阶梯状态）
  constants.ts  IA 表、默认协议参数、中文标签、困境建议
  config.ts     协议解析、频率收集、阈值体检、数值工具
  rules.ts      指征规则（A/B/C/D）+ 掩蔽方案 + 可行性/困境判定
  ramp.ts       平台窗口检测、阶梯分类器、交互式运行态
  service.ts    evaluateSession 编排（目标生成、ramp 挂接、汇总排序）
  report.ts     中文文本报告
  cli.ts        命令行入口
  server.ts     零依赖 HTTP 包装（GET /health、POST /mask）
  index.ts      公共 API
test/
  rules.test.ts   规则边界/IA/困境算例/覆盖开关（10 例）
  ramp.test.ts    平台/过掩蔽/困境/短平台/交互运行态（10 例）
  service.test.ts  示例集成/数据体检/CLI 冒烟（5 例）
  server.test.ts  HTTP 端到端（1 例）
  helpers/curve.ts  Hood 三阶段合成曲线
examples/       三个可直接运行的会话 JSON
```

### HTTP 服务

`npm run serve` 启动后：`POST /mask` 接收 `SessionInput` JSON、返回 `SessionReport` JSON
（输入非法返回 400）；`GET /health` 存活检查。服务无状态、不写盘、不联网，
可直接放进中心系统的内网后端，或用 `createMaskingServer()` 挂载到现有 Node 服务。

## 设计边界与非目标

- 只建模**纯音、窄带掩蔽噪声、Hood 阶梯平台法**；不涉及言语掩蔽、数字掩蔽算法、
  掩蔽噪声的频谱校准（窄带噪声有效掩蔽级换算留给设备校准层）。
- IA 使用文献保守下限而非个体实测；频率特异性 IA（如低频堵耳效应）通过覆盖参数接入。
- 不做听力诊断、不生成医学结论；`pending` 是一等输出而非异常。
- 未实现持久化/多用户/鉴权——服务层无状态，由集成方负责。

## 临床依据与参考

- [Audiology Clinical Masking — StatPearls (NCBI Bookshelf NBK580541)](https://www.ncbi.nlm.nih.gov/books/NBK580541/)
- [Clinical Masking of the Non-Test Ear in Pure-Tone Audiometry (Korean J Otorhinolaryngol)](https://www.kjorl.org/upload/pdf/0011971009.pdf)
- [Clinical Masking Principles, Interaural Attenuation & Plateau Method (OpenExamPrep)](https://open-exam-prep.com/study-guides/praxis-aud/pure-tone-audiometry-masking/clinical-masking-techniques)
- [BSA Recommended Procedure: Pure Tone Audiometry 2018](https://www.meshguides.org/guides/sites/default/files/BSA%20Recommended%20Procedure%20Pure%20Tone%20Audiometry%20August%202018%20FINAL.pdf)
- [Clinical Masking for Audiometric Testing in Adults (CHCPBC PROT-QA-03)](https://chcpbc.org/wp-content/uploads/2026/03/AUD-HIP-Clinical-Masking-for-Audiometric-Testing-in-Adults.pdf)
- [Comparison of the Minimum Plateau Width by Plateau and a New Method (PMC6233935)](https://pmc.ncbi.nlm.nih.gov/articles/PMC6233935/)
- Hood JD. *The principles and practice of bone conduction audiometry* / 平台法（1960）；
  经典教材：Gelfand, *Essentials of Audiology*；Katz, *Handbook of Clinical Audiology*。
