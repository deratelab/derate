/** Source and runtime-asset closure hashes; checked by business-identity.spec.ts. */
export const BUSINESS_RULE_IDENTITIES: Readonly<
  Record<
    string,
    { readonly ruleVersion: string; readonly contentHash: string; readonly sourceModule: string }
  >
> = Object.freeze({
  "murata-lqh": {
    "ruleVersion": "1",
    "contentHash": "92ccab6ea7a2180da6f92f1c96857ae8206a8a5077e1193e3adeea32fa4125ed",
    "sourceModule": "src/domain/part-number/rules/inductor/murata.definitions.ts"
  },
  "murata-lqw": {
    "ruleVersion": "1",
    "contentHash": "92ccab6ea7a2180da6f92f1c96857ae8206a8a5077e1193e3adeea32fa4125ed",
    "sourceModule": "src/domain/part-number/rules/inductor/murata.definitions.ts"
  },
  "murata-general-inductor": {
    "ruleVersion": "1",
    "contentHash": "92ccab6ea7a2180da6f92f1c96857ae8206a8a5077e1193e3adeea32fa4125ed",
    "sourceModule": "src/domain/part-number/rules/inductor/murata.definitions.ts"
  },
  "tdk-vls": {
    "ruleVersion": "1",
    "contentHash": "649bfe888b745cad1a882fd5d4513d13c8ffac54b57cc8676485272e3e8cee08",
    "sourceModule": "src/domain/part-number/rules/inductor/tdk.definitions.ts"
  },
  "tdk-clf": {
    "ruleVersion": "1",
    "contentHash": "649bfe888b745cad1a882fd5d4513d13c8ffac54b57cc8676485272e3e8cee08",
    "sourceModule": "src/domain/part-number/rules/inductor/tdk.definitions.ts"
  },
  "tdk-spm": {
    "ruleVersion": "1",
    "contentHash": "649bfe888b745cad1a882fd5d4513d13c8ffac54b57cc8676485272e3e8cee08",
    "sourceModule": "src/domain/part-number/rules/inductor/tdk.definitions.ts"
  },
  "wurth-we": {
    "ruleVersion": "1",
    "contentHash": "c62c8aae3820ab51362815d71e3a745cd0b74e3c971e2f541721067b8d1e6da6",
    "sourceModule": "src/domain/part-number/rules/inductor/wurth-sunlord.definitions.ts"
  },
  "sunlord-swpa": {
    "ruleVersion": "1",
    "contentHash": "c62c8aae3820ab51362815d71e3a745cd0b74e3c971e2f541721067b8d1e6da6",
    "sourceModule": "src/domain/part-number/rules/inductor/wurth-sunlord.definitions.ts"
  },
  "scientic-skfb": {
    "ruleVersion": "1",
    "contentHash": "0f7e26a8a89f0b777007e62f9bbc6c15c1fc1cf6e3630fc14f869839e4445e61",
    "sourceModule": "src/domain/part-number/rules/inductor/scientic-skfb.definitions.ts"
  },
  "rc-reel-series": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm-std": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "yageo-rl": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "ms-metal-strip": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm-cs": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "cr-13-series": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "dingsheng-gr": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "dingsheng-ag": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "yageo-rc": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "samsung-rc": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "vishay-crcw": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "fenghua": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "ralec": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "walsin": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "cctc": {
    "ruleVersion": "1",
    "contentHash": "1545b3dcf1dfc2322ba5bd51ed330460a055bf710e1c5801bd4778b233364cb7",
    "sourceModule": "src/domain/part-number/rules/resistor/index.definitions.ts"
  },
  "murata-grm": {
    "ruleVersion": "1",
    "contentHash": "57881ef6b7a4fa214128ce37651ccafe93949b43b85124d46e1a97d97bf10466",
    "sourceModule": "src/domain/part-number/rules/mlcc/murata.definitions.ts"
  },
  "samsung-cl": {
    "ruleVersion": "1",
    "contentHash": "b9141af10beb4ffbbf3f1d7f1203667e47592db5778de0a75339d0f4cc43a0ef",
    "sourceModule": "src/domain/part-number/rules/mlcc/samsung.definitions.ts"
  },
  "tdk-c": {
    "ruleVersion": "1",
    "contentHash": "221d8e729cf604ee68657bfdc30555f3910ed5c09587a1c2aa440f56c8731dd9",
    "sourceModule": "src/domain/part-number/rules/mlcc/tdk.definitions.ts"
  },
  "yageo-cc": {
    "ruleVersion": "1",
    "contentHash": "fbcc7802bc06dfa4d2544af5c38e63fb0cc8bcaf4381e9010b721d59aaf414b8",
    "sourceModule": "src/domain/part-number/rules/mlcc/yageo.definitions.ts"
  },
  "cctc-mlcc": {
    "ruleVersion": "1",
    "contentHash": "ba543c0d4692a6f192a93d1533af8c7adf096b97e2ea4cf6e792f97be40fa47c",
    "sourceModule": "src/domain/part-number/rules/mlcc/cctc-tcc.definitions.ts"
  }
})
