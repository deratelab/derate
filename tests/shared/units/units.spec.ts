import { describe, expect, it } from 'vitest'
import {
  formatOhm,
  formatFractionalPower,
  parsePower,
  parseInductance,
  parseDcr,
  parseBareDcrValue,
  parseDcrValue,
  parseCurrent,
  normalizeSpecAtomWidth
} from '@/shared/units/component-units'

describe('阻值格式化 formatOhm', () => {
  it('按量级选择单位', () => {
    expect(formatOhm(10000)).toBe('10kΩ')
    expect(formatOhm(4.7e6)).toBe('4.7MΩ')
    expect(formatOhm(0.01)).toBe('10mΩ')
    expect(formatOhm(100)).toBe('100Ω')
  })

  it('整数阻值省略小数点（P-修复：237.00kΩ → 237kΩ）', () => {
    expect(formatOhm(237000)).toBe('237kΩ')
    expect(formatOhm(200000)).toBe('200kΩ')
    expect(formatOhm(10e6)).toBe('10MΩ')
  })

  it('小数阻值保留有效位并去尾零（4.70kΩ → 4.7kΩ）', () => {
    expect(formatOhm(4700)).toBe('4.7kΩ')
    expect(formatOhm(47000)).toBe('47kΩ')
    expect(formatOhm(4750)).toBe('4.75kΩ')
  })

  it('mΩ 分支保留实际精度（实测反馈：4.7mR 显示 5mΩ 错误，应 4.7mΩ）', () => {
    expect(formatOhm(0.0047)).toBe('4.7mΩ')
    expect(formatOhm(0.00047)).toBe('0.47mΩ')
    expect(formatOhm(0.001)).toBe('1mΩ')
    // 浮点噪音清洗：0.0047*1000 可能是 4.700000000000001，不产生冗余尾数
    expect(formatOhm(0.0047)).toBe('4.7mΩ')
    expect(formatOhm(0.01)).toBe('10mΩ')
  })

  it('0Ω 跳线保持 0Ω（不落入 mΩ 分支显示 0mΩ，不回归）', () => {
    expect(formatOhm(0)).toBe('0Ω')
    expect(formatOhm(-0.5)).toBe('0Ω')
  })
})

describe('功率格式化 formatFractionalPower', () => {
  it('小于 1W 使用分数，大于等于 1W 显示小数', () => {
    expect(formatFractionalPower(1 / 16)).toBe('1/16W')
    expect(formatFractionalPower(0.5)).toBe('1/2W')
    expect(formatFractionalPower(1.2)).toBe('1.2W')
  })

  it('0 与负值守卫：避免产出 1/InfinityW', () => {
    expect(formatFractionalPower(0)).toBe('0W')
    expect(formatFractionalPower(-0.25)).toBe('0W')
    expect(formatFractionalPower(-1)).toBe('0W')
  })

  it('非有限值守卫：避免产出 1/NaNW', () => {
    expect(formatFractionalPower(Number.NaN)).toBe('0W')
    expect(formatFractionalPower(Number.POSITIVE_INFINITY)).toBe('0W')
  })

  it('边界值：恰为 1W 使用小数分支', () => {
    expect(formatFractionalPower(1)).toBe('1W')
  })
})

describe('功率解析 parsePower', () => {
  it('支持 1/16W 分数与 mW/W 小数', () => {
    expect(parsePower('1/16W')).toBeCloseTo(1 / 16, 12)
    expect(parsePower('500mW')).toBeCloseTo(0.5, 12)
    expect(parsePower('1W')).toBeCloseTo(1, 12)
    expect(parsePower('')).toBe(0)
  })
})

describe('感值解析 parseInductance', () => {
  it('支持 μH/mH/nH/H 单位换算为 H', () => {
    expect(parseInductance('10μH')).toBeCloseTo(1e-5, 12)
    expect(parseInductance('4.7mH')).toBeCloseTo(0.0047, 12)
    expect(parseInductance('100nH')).toBeCloseTo(1e-7, 12)
    expect(parseInductance('')).toBe(0)
  })
})

describe('DCR 解析 parseDcr', () => {
  it('支持 mΩ/Ω 与 DCR 前缀', () => {
    expect(parseDcr('DCR：240mΩ')).toBeCloseTo(0.24, 12)
    expect(parseDcr('150mΩ')).toBeCloseTo(0.15, 12)
    expect(parseDcr('')).toBe(0)
  })

  it('小数 mΩ 不取整数子串；已知 DCR 角色完整单值守卫', () => {
    expect(parseDcr('0.25mΩ')).toBeCloseTo(0.00025, 12)
    expect(parseDcrValue('0.25mΩ')).toBeCloseTo(0.00025, 12)
    expect(parseDcrValue('０．２５ｍΩ')).toBeCloseTo(0.00025, 12)
    expect(parseBareDcrValue('0.25mΩ')).toBeCloseTo(0.00025, 12)
    expect(parseBareDcrValue('0.25Ω')).toBe(0)
    expect(parseDcrValue('-240mΩ')).toBe(0)
    expect(parseDcrValue('240mΩjunk')).toBe(0)
    expect(parseDcrValue('240mΩ 300mΩ')).toBe(0)
    expect(parseDcrValue('0mΩ')).toBe(0)
    expect(parseDcrValue(`${'9'.repeat(400)}mΩ`)).toBe(0)
  })
})

describe('电流解析 parseCurrent', () => {
  it('支持额定/饱和/温升电流前缀与 A/mA/µA/μA/uA 单位', () => {
    expect(parseCurrent('额定电流：3.5A')).toBeCloseTo(3.5, 12)
    expect(parseCurrent('0.85A')).toBeCloseTo(0.85, 12)
    expect(parseCurrent('500mA')).toBeCloseTo(0.5, 12)
    expect(parseCurrent('500 mA')).toBeCloseTo(0.5, 12)
    expect(parseCurrent('Irated 500mA')).toBeCloseTo(0.5, 12)
    expect(parseCurrent('Isat: 1200mA')).toBeCloseTo(1.2, 12)
    expect(parseCurrent('饱和电流：250mA')).toBeCloseTo(0.25, 12)
    expect(parseCurrent('250uA')).toBeCloseTo(0.00025, 12)
    expect(parseCurrent('250µA')).toBeCloseTo(0.00025, 12)
    expect(parseCurrent('250μA')).toBeCloseTo(0.00025, 12)
    expect(parseCurrent('')).toBe(0)
  })

  it('拒绝负值、零值、非电流后缀与料号后缀误识别', () => {
    expect(parseCurrent('-500mA')).toBe(0)
    expect(parseCurrent('- 500mA')).toBe(0)
    expect(parseCurrent('0mA')).toBe(0)
    expect(parseCurrent('0A')).toBe(0)
    expect(parseCurrent('LM317A')).toBe(0)
    expect(parseCurrent('74HC04MA')).toBe(0)
    expect(parseCurrent('100mAh')).toBe(0)
    expect(parseCurrent(`${'9'.repeat(400)}A`)).toBe(0)
  })

  it('全角电流原子支持 uA/mA/A 映射', () => {
    expect(normalizeSpecAtomWidth('５００ｍＡ')).toBe('500mA')
    expect(normalizeSpecAtomWidth('２５０ｕＡ')).toBe('250uA')
  })
})

describe('规格原子全角字符等价 normalizeSpecAtomWidth', () => {
  it('只映射完整明确数值规格原子内的全角数字/小数点/单位 Latin/百分号', () => {
    expect(normalizeSpecAtomWidth('１０ｋΩ')).toBe('10kΩ')
    expect(normalizeSpecAtomWidth('１００．００１ｎＦ')).toBe('100.001nF')
    expect(normalizeSpecAtomWidth('２５Ｖ')).toBe('25V')
    expect(normalizeSpecAtomWidth('±１．５％')).toBe('±1.5%')
    expect(normalizeSpecAtomWidth('２．５×２．０ｍｍ')).toBe('2.5×2.0mm')
  })

  it('保留大小写：M/m、K/k 不互换', () => {
    expect(normalizeSpecAtomWidth('１０ＭΩ')).toBe('10MΩ')
    expect(normalizeSpecAtomWidth('１０ｍΩ')).toBe('10mΩ')
    expect(normalizeSpecAtomWidth('１０ＫＲ')).toBe('10KR')
  })

  it('覆盖既有 mH/mF 单位大小写形式，值解释仍交原解析函数', () => {
    expect(normalizeSpecAtomWidth('１０ｍＨ')).toBe('10mH')
    expect(normalizeSpecAtomWidth('１０ｍＦ')).toBe('10mF')
    expect(normalizeSpecAtomWidth('１０ＭＨ')).toBe('10MH')
  })

  it('门禁接受下游既有 /i 单位大小写形式，返回映射原大小写', () => {
    expect(normalizeSpecAtomWidth('１０ｕｆ')).toBe('10uf')
    expect(normalizeSpecAtomWidth('１０ｕｈ')).toBe('10uh')
    expect(normalizeSpecAtomWidth('１０ｕＦ')).toBe('10uF')
    expect(normalizeSpecAtomWidth('１０ＯＨＭ')).toBe('10OHM')
    expect(normalizeSpecAtomWidth('１０ＫＯＨＭ')).toBe('10KOHM')
  })

  it('mΩ/MΩ 仅由下游既有单位语义决定，映射保留原大小写', () => {
    expect(normalizeSpecAtomWidth('１ｍΩ')).toBe('1mΩ')
    expect(normalizeSpecAtomWidth('１ＭΩ')).toBe('1MΩ')
  })

  it('ASCII 原样返回 null（不重写已合法输入）', () => {
    expect(normalizeSpecAtomWidth('10kΩ')).toBeNull()
    expect(normalizeSpecAtomWidth('±1%')).toBeNull()
  })

  it('R 作小数点/RKM 仅接受既有单小数语义，不把 1.2R2 升格', () => {
    expect(normalizeSpecAtomWidth('１．２Ｒ')).toBe('1.2R')
    expect(normalizeSpecAtomWidth('１．２Ｒ２')).toBeNull()
    expect(normalizeSpecAtomWidth('１．２Ｋ２')).toBeNull()
    expect(normalizeSpecAtomWidth('４Ｋ７')).toBe('4K7')
  })

  it('负号、多表达式、PN 字样、垃圾与非有限数值不被转换/升格', () => {
    expect(normalizeSpecAtomWidth('-１０ｋΩ')).toBeNull()
    expect(normalizeSpecAtomWidth('１０ｋΩ １０ｋΩ')).toBeNull()
    expect(normalizeSpecAtomWidth('Ｒ０６０３Ｆ１０Ｋ')).toBeNull()
    expect(normalizeSpecAtomWidth('ＧＲ０６０３Ｆ１０ＫＴ５Ｇ００')).toBeNull()
    expect(normalizeSpecAtomWidth('１０ｋΩｘ')).toBeNull()
    expect(normalizeSpecAtomWidth(`${'９'.repeat(400)}Ω`)).toBeNull()
  })
})
