/** Explicit rule version registry and deterministic semantic fingerprints (no raw-source byte locks). */

export interface BusinessRuleIdentity {
  readonly ruleVersion: string
  readonly contentHash: string
  readonly sourceModule: string
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
] as const

const SHA256_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
] as const

const rotr = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits))

function sha256Hex(text: string): string {
  const input = new TextEncoder().encode(text)
  const bitLen = input.length * 8
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(input)
  buf[input.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  const h: number[] = [...SHA256_INIT]
  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h[0] = (h[0] + a) >>> 0
    h[1] = (h[1] + b) >>> 0
    h[2] = (h[2] + c) >>> 0
    h[3] = (h[3] + d) >>> 0
    h[4] = (h[4] + e) >>> 0
    h[5] = (h[5] + f) >>> 0
    h[6] = (h[6] + g) >>> 0
    h[7] = (h[7] + hh) >>> 0
  }
  return h.map((word) => word.toString(16).padStart(8, '0')).join('')
}

/** Deterministic 64-hex semantic fingerprint bound to explicit ruleId + ruleVersion. */
export function semanticRuleFingerprint(ruleId: string, ruleVersion: string): string {
  return sha256Hex(`derate.rule/v1:${ruleId}@${ruleVersion}`)
}

function defineRuleIdentities(
  entries: Readonly<Record<string, { readonly ruleVersion: string; readonly sourceModule: string }>>
): Readonly<Record<string, BusinessRuleIdentity>> {
  const result: Record<string, BusinessRuleIdentity> = {}
  for (const [ruleId, meta] of Object.entries(entries)) {
    result[ruleId] = Object.freeze({
      ruleVersion: meta.ruleVersion,
      contentHash: semanticRuleFingerprint(ruleId, meta.ruleVersion),
      sourceModule: meta.sourceModule
    })
  }
  return Object.freeze(result)
}

const MURATA_INDUCTOR = 'src/domain/part-number/rules/inductor/murata.definitions.ts'
const TDK_INDUCTOR = 'src/domain/part-number/rules/inductor/tdk.definitions.ts'
const WURTH_SUNLORD_INDUCTOR = 'src/domain/part-number/rules/inductor/wurth-sunlord.definitions.ts'
const SCIENTIC_INDUCTOR = 'src/domain/part-number/rules/inductor/scientic-skfb.definitions.ts'
const RESISTOR_INDEX = 'src/domain/part-number/rules/resistor/index.definitions.ts'

export const BUSINESS_RULE_IDENTITIES: Readonly<Record<string, BusinessRuleIdentity>> =
  defineRuleIdentities({
    'murata-lqh': { ruleVersion: '1', sourceModule: MURATA_INDUCTOR },
    'murata-lqw': { ruleVersion: '1', sourceModule: MURATA_INDUCTOR },
    'murata-general-inductor': { ruleVersion: '1', sourceModule: MURATA_INDUCTOR },
    'tdk-vls': { ruleVersion: '1', sourceModule: TDK_INDUCTOR },
    'tdk-clf': { ruleVersion: '1', sourceModule: TDK_INDUCTOR },
    'tdk-spm': { ruleVersion: '1', sourceModule: TDK_INDUCTOR },
    'wurth-we': { ruleVersion: '1', sourceModule: WURTH_SUNLORD_INDUCTOR },
    'sunlord-swpa': { ruleVersion: '1', sourceModule: WURTH_SUNLORD_INDUCTOR },
    'scientic-skfb': { ruleVersion: '1', sourceModule: SCIENTIC_INDUCTOR },
    'rc-reel-series': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'uniohm-std': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'yageo-rl': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'ms-metal-strip': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'uniohm-cs': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'cr-13-series': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'dingsheng-gr': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'dingsheng-ag': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'yageo-rc': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    uniohm: { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'samsung-rc': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'vishay-crcw': { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    fenghua: { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    ralec: { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    walsin: { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    cctc: { ruleVersion: '1', sourceModule: RESISTOR_INDEX },
    'murata-grm': {
      ruleVersion: '1',
      sourceModule: 'src/domain/part-number/rules/mlcc/murata.definitions.ts'
    },
    'samsung-cl': {
      ruleVersion: '1',
      sourceModule: 'src/domain/part-number/rules/mlcc/samsung.definitions.ts'
    },
    'tdk-c': {
      ruleVersion: '1',
      sourceModule: 'src/domain/part-number/rules/mlcc/tdk.definitions.ts'
    },
    'yageo-cc': {
      ruleVersion: '1',
      sourceModule: 'src/domain/part-number/rules/mlcc/yageo.definitions.ts'
    },
    'cctc-mlcc': {
      ruleVersion: '1',
      sourceModule: 'src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts'
    }
  })
