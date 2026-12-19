/** Source and runtime-asset closure hashes; checked by business-identity.spec.ts. */
export const BUSINESS_RULE_IDENTITIES: Readonly<
  Record<
    string,
    { readonly ruleVersion: string; readonly contentHash: string; readonly sourceModule: string }
  >
> = Object.freeze({
  "murata-lqh": {
    "ruleVersion": "1",
    "contentHash": "d264463bc36fb0ca904978e7cd906d0b794ba047dda975f1741200b3687d8023",
    "sourceModule": "src/data/part-number/rules/inductor/murata.definitions.ts"
  },
  "murata-lqw": {
    "ruleVersion": "1",
    "contentHash": "d264463bc36fb0ca904978e7cd906d0b794ba047dda975f1741200b3687d8023",
    "sourceModule": "src/data/part-number/rules/inductor/murata.definitions.ts"
  },
  "murata-general-inductor": {
    "ruleVersion": "1",
    "contentHash": "d264463bc36fb0ca904978e7cd906d0b794ba047dda975f1741200b3687d8023",
    "sourceModule": "src/data/part-number/rules/inductor/murata.definitions.ts"
  },
  "tdk-vls": {
    "ruleVersion": "1",
    "contentHash": "27ee47082578aae6ab4017a4dbf309a657b3c4f0fb263bcdd04b187b0adc80fd",
    "sourceModule": "src/data/part-number/rules/inductor/tdk.definitions.ts"
  },
  "tdk-clf": {
    "ruleVersion": "1",
    "contentHash": "27ee47082578aae6ab4017a4dbf309a657b3c4f0fb263bcdd04b187b0adc80fd",
    "sourceModule": "src/data/part-number/rules/inductor/tdk.definitions.ts"
  },
  "tdk-spm": {
    "ruleVersion": "1",
    "contentHash": "27ee47082578aae6ab4017a4dbf309a657b3c4f0fb263bcdd04b187b0adc80fd",
    "sourceModule": "src/data/part-number/rules/inductor/tdk.definitions.ts"
  },
  "wurth-we": {
    "ruleVersion": "1",
    "contentHash": "ad7bc4ce644788cadabe7ea63e3039effc395bbfd4961e45365f906830523936",
    "sourceModule": "src/data/part-number/rules/inductor/wurth-sunlord.definitions.ts"
  },
  "sunlord-swpa": {
    "ruleVersion": "1",
    "contentHash": "ad7bc4ce644788cadabe7ea63e3039effc395bbfd4961e45365f906830523936",
    "sourceModule": "src/data/part-number/rules/inductor/wurth-sunlord.definitions.ts"
  },
  "scientic-skfb": {
    "ruleVersion": "1",
    "contentHash": "bc9c83fda090f87ee27b20fcd878a75a5e6efcf4dde51e55d97aa1b69888c15d",
    "sourceModule": "src/data/part-number/rules/inductor/scientic-skfb.definitions.ts"
  },
  "rc-reel-series": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm-std": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "yageo-rl": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "ms-metal-strip": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm-cs": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "cr-13-series": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "dingsheng-gr": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "dingsheng-ag": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "yageo-rc": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "uniohm": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "samsung-rc": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "vishay-crcw": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "fenghua": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "ralec": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "walsin": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "cctc": {
    "ruleVersion": "1",
    "contentHash": "eaf6f71977ccee95d47f2a2a899b14bf9c2fe2a31e9a58a5efa5fe29a10a6dfe",
    "sourceModule": "src/data/part-number/rules/resistor/index.definitions.ts"
  },
  "murata-grm": {
    "ruleVersion": "1",
    "contentHash": "9948ccf8796d95ebc4f49179daa0a404b9709ef0b5522d0cab2f20cd9eb431ac",
    "sourceModule": "src/data/part-number/rules/mlcc/murata.definitions.ts"
  },
  "samsung-cl": {
    "ruleVersion": "1",
    "contentHash": "c7dffea01c302109363508458759677afabb9c50e8cbc0dada56d8d64cedbb45",
    "sourceModule": "src/data/part-number/rules/mlcc/samsung.definitions.ts"
  },
  "tdk-c": {
    "ruleVersion": "1",
    "contentHash": "3629d79939f7c50a741973a603f5a72a1e1a8d39982abc811e373542596e64ae",
    "sourceModule": "src/data/part-number/rules/mlcc/tdk.definitions.ts"
  },
  "yageo-cc": {
    "ruleVersion": "1",
    "contentHash": "bb0bf25d99273a0b946dc4dcf06d1485870580b362cd17d7a087527808a382d0",
    "sourceModule": "src/data/part-number/rules/mlcc/yageo.definitions.ts"
  },
  "cctc-mlcc": {
    "ruleVersion": "1",
    "contentHash": "4195a80ac5444ab5a7887d2b898881a661c8acc939556f218a9475b7c60b912e",
    "sourceModule": "src/data/part-number/rules/mlcc/cctc-tcc.definitions.ts"
  }
})
