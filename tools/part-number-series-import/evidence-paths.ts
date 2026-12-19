import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'

// Frozen manufacturer source hashes and verbatim transcription hashes. Paths remain
// historical repository-relative IDs; only explicitly listed bytes are externalized.
export const EXTERNAL_EVIDENCE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  "tests/fixtures/part-number/ag_codes.json": "C99F0F21669FFE8D10CCE0AA4517D67D7D3A8660D4E789885F69EB80BDF9E079",
  "tests/fixtures/part-number/bclass_regen.json": "9BAFA739901D0485CEDACE2E873569EFEFD693DB3BA0DA785729D397A2927CF9",
  "tests/fixtures/part-number/gaintOhm.csv": "0611127A601747B609ADCEC1C9E0478B9269F0C463D38912ED63E78DEC18754B",
  "tests/fixtures/part-number/gaintOhm.json": "C734B216CAF1B48F971B206C31C3578783E697B5FCE134ACECA92973931F63E2",
  "tests/fixtures/part-number/other.json": "0F903294A2FE0748F1A01D18D2B2F3BB7CA264CB2E296D9D4E1ADF47456EFC65",
  "tests/fixtures/part-number/reference-catalog/README.md": "467F83DBD5060F2CC24B8E4A62E1E8E8BF8A334A9210D9BBB86796C54F654BC6",
  "tests/fixtures/part-number/reference-catalog/part-database.json": "E472637134712531EB773B8D56309BD0C4F05E96CB0F8F5EEC620C219B2BA485",
  "tests/fixtures/part-number/workbench-anomalies-20261020.json": "DBC289019AC74B2C82349DA4F5EEDF0B0FE79A938ECF34426C7BBD7A35D36564",
  "catalog-fixtures/gr-v2-20261215.zip": "0949B3CF3A9590DB07D05C00E8F14111F9C96E88CB5197BD2EB460ED569704AC",
  "catalog-fixtures/verified-resistors.zip": "256909DC4213244BB20BFDB613DCF6E2F5C6F9621AF8E06739357C230A87B891",
  "docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/三环MLCC.pdf": "B2DF0ACDC0462DAAB468502151C77AE88D3FD5A5E101254E6079D3FAFACFAC4E",
  "docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/三环MLCC命名规则.jpg": "E20501831BA685A995DDD8742BA6D9ED8B93F33170CA9724C730F562F690DD07",
  "docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/TCC0603COG821J101CT.pdf": "AAAC9D6974E037D999047672342DC807FF7174DBB7269FCA26D2EEEAC2134A99",
  "docs/maintenance/evidence/part-number/cctc-mlcc-sku-source-confirmation/raw/TCC0603X5R106M250CT.pdf": "BBCF37A7DF22994CBF0880F00F7E66C624BF585DB566FF372A8E1EC845688EC8",
  "docs/maintenance/evidence/part-number/legacy-admission/pilot/GR0603F10KT5G00/electronica-shanghai-exhibitor-932.html": "4F5AA762C148CB6724D6C65A78E207ABFFC2D388737495566F2888DE6C7E305A",
  "docs/maintenance/evidence/part-number/legacy-admission/pilot/GR0603F10KT5G00/GR_QA-SP-001_GeneralPurposeThickFilmChipResistors-N-20250919.pdf": "E5E0B629D19F19C3AF9A196EE037614143DD328CE950FC8FC64C229C58594D3B",
  "docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/raw/SKFB160808PB2R2M Spec V2.0 20260313.pdf": "9B0849369AB56121A0B84E2DE2A8F36F7011960FB902E111AFFE9A6C15865897",
  "docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/raw/SKFB201210PL1R0MH01 SPEC V2.0 20260403.pdf": "F3375DCEF353A0C2D9C14B372FFC319537BBD5CF4655F14F97F337C25E263D80",
  "docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/raw/SKFB252010PL2R2M Spec  V2.0 20260512.pdf": "0F9D7A737B0B0CE2D62332570BB6CF791377A530A5AEBE52918BEFA5008C15B7",
  "docs/maintenance/evidence/part-number/new-brand-enablement/scientic-skfb/raw/SKFB322512-2R2M Spec V2.0 20260311(1).pdf": "5C1B0B0707C0EF9DAF69E201BB3F8BB0DEAE43B6C7876B6F337CFA4E65EDE538",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/basic-search.do.html": "D3076598FE4C3DF3313EA0D945865AD6636E0E5014076AD142A9CC899132D26A",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL03B104KQ3NNN.do.error500.html": "379976B4D3E7BDC8FFBBD9E6CF63AA6E726ACB58B45C65BA90BAD2392FD12721",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL05B104KA5NNN.do.html": "93CABC8062E7AC41331B7B2FBC085C398ADCF53A073CBB51E6A345F647BEED4D",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL10B104KA8NNN.do.html": "1F50FAC2E1E78C2768C4D00A73219C5BADD418E1D54D8720457F5A50992B3005",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL10B104KB8NNN.do.html": "7510DCE0AF43AFA7BF2E355F2C0357AE378D017ACD63244E323C4FEE1D2E677A",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL10C103JB8NNN.do.error500.html": "6B63EF72BCBE2A45C4682C03A7C4E4FCA28593CF08D9E608DE482E004D45FFA2",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL21B105KBFNNN.do.html": "27E7C964FC50DB4F4653557A0F37E2FF06E681396591FE8E569DEC381F7E7E5D",
  "docs/maintenance/evidence/part-number/samsung-cl-source-alignment/raw/CL31B106KLHNNN.do.html": "B3562A5103C9DB69E57A8CD7295588D125F8FD3EB1A40A7927AAF7ABDA3AEAE3",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/confirmed-candidates.jsonl": "29E42174BB429AA81894D54CAB6B865B7E27F3A8D5D152FC83BAEBF00C5A075A",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/definitions.jsonl": "4E8B261128C9D2317B2D98AA6DCE5B3F481F064471583425BAA4BFD05C3121FC",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/divergence-register.jsonl": "F481B408F62E554BAD9889FDA1609C9A6EE04F89F04BF3229FF39178AA3CF560",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/evidence-rows.jsonl": "5674998D62AD52A9B79BCDDC39117227B4F6A12DE105C36C8195D42A5102D1B1",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/excluded-template-candidates.jsonl": "4B7F48BD2A10228464545F1E22F5CE668B4E153853B8BF4C07A4A4206A2BAA99",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/raw/Scientic Product Brochure 2025 V1.01（单页版）.pdf": "B3990F96FC392B767A112B62EE2E73089F255484FE0393E3F20CAC9311C768B9",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/raw/Scientic_2025_All_Series_Part_Numbers.xlsx": "13B7D7CC72F42A0F7663BC89D7DC05CA821CAA1A1E432E63898EAE774E65F441",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/review-findings.jsonl": "593939B5275BC57570EA3A8FF3DB5B047876DB53938E36127D78A99DDAFC3F81",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/review-records.jsonl": "CDBD62C384892D7E0FD6D20509AF11677EA71B97C25F8CE15E6139132C47C779",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/supplements/swai252012h/raw/SWAI252012H-Series V0.4.pdf": "333FEFCC8F9166B6C3F991367FE01DEB708DC6B3DA7743EFCFE60E624147629E"
})

// Frozen replay manifests, fixtures, coverage indexes, supplements and reconciliation inputs.
// Mirrored read-only under DERATE_EVIDENCE_DIR and kept outside the public checkout.
export const EXTERNAL_REPLAY_SHA256: Readonly<Record<string, string>> = Object.freeze({
  "docs/maintenance/evidence/part-number/scientic-all-series-source/reconciliation-report.json": "08CEF5ED1B04A8B0D4990B2384FBF94B0EF07E62462BB20127299BFDC05C4571",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/series-coverage.json": "4E72C98441E5085CA6F3AF6C99FA32AE2065C090C04C8C46EFC9BB8291D6ABD2",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/source-index.json": "7C86F699D8439A5EF1C84D079F7563A948CC203C91A827365A1F23380D95E65D",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/supplements/swai252012h/expected-corpus.v1.json": "2CF99296EF5EB7204C3A828124236967FF594DFF311EB1A07638F6E833E7878F",
  "docs/maintenance/evidence/part-number/scientic-all-series-source/supplements/swai252012h/swai252012h-defaults.v1.json": "7A5781849DC2A9152FD2756B85B4CBF2223D36F60DADEF9695E154FA5872DE8C",
  "docs/maintenance/evidence/part-number/series-import/cctc-tcc.source-manifest.v1.json": "688F4A0410D9E3D43480F0748D7BFFCA8C271C4CD33E356242BA9AC3734B259B",
  "docs/maintenance/evidence/part-number/series-import/giantohm-gr.source-manifest.v1.json": "B5037941E7A24130B5A75DEA500063A3D88E8F0554DD9D783AA85740540E66D6",
  "docs/maintenance/evidence/part-number/series-import/samsung-cl.source-manifest.v1.json": "88F11A3042BE82D3EC7BE3452BC5D3CF0E63CDF087CF88D7D6D4F46B6A11D559",
  "docs/maintenance/evidence/part-number/series-import/scientic-skfb.source-manifest.v1.json": "98886771995FDFDD728274400697DDFC81429B5009A64258F09F845CC8B172C4",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/batch-compat/recipe.batch-supplements.json": "A837B3A3937B930A6AD5F885A8E1EC2D88B62C6B7694C5E7BAC0A8BAAC2F483E",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/batch-compat/recipe.batch.json": "69AFF2DFA9B8EE7260A743CE2D23C6AEDE7C182E60CA6400C564B65B89CC7F16",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/ccttc-tcc-level2/cctc-tcc.oracle-corpus.json": "D76EB709A1A32AF2446B6E1643D14CDF8C8EC018D8007636581B8590630EDC3D",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/ccttc-tcc-level2/config-registry-empty/.gitkeep": "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/ccttc-tcc-level2/config-registry/cctc-tcc.series-config.json": "4A771499F29EA9A9C0663B959592B2BBC49CCE71C52776B88813FD0F173C1BA3",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/ccttc-tcc-level2/recipe.level2-no-config.json": "8EA83742681F80DC84031C3A86A69601195F14890D3878A2958D162D842F0198",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/ccttc-tcc-level2/recipe.level2.json": "4BEB89864689AE716C68D8C843625FF2F08B42A086241BC016090254AA222488",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/registry-outside-scope/recipe.registry-out-of-scope.json": "2422EB3ECA28E87A07C9F119D606B7EF8F61B624786D511C4C2F6382461E2EF4",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/registry-outside-scope/registry/samsung-cl.series-config.json": "E925B94AC29C8ED7F548513A6DB262F88121A7512364B24FDFD68174E3C6F2DD",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/baseline/samsung-cl.oracle-corpus.json": "8ADF4B368125F7857A359927AC789F2065F213E8E8BE6FD522CD76BED27C4A38",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/baseline/samsung-cl.source-manifest.v1.json": "45D0947C2AE0621ED94063889DCA9855A93E68F2037FFCCC719F2E180B943EF3",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/build_case_a_manifest.py": "BC1226F5E8F0C714E00D4011F9CC70E1AA73749E704FC1FAC03F98B9B5FCCAEA",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/build_case_a_oracle.py": "4B46CB8D9257C46A4295B3B4D3069E85B6F394836FD9B6368320D6D796FC91CF",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/increment/samsung-cl.oracle-corpus.json": "5DF983804AB07C8D64A2423C922F21FA63B3BB6DF8DFBCA08E4C3ACCA9EA3607",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/increment/samsung-cl.source-manifest.v1.json": "2D5A27EF5E5D050BF17A3D2AC825E19734E403A6FF9FB23B2A5604851DE361A3",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/recipe.level1-baseline.json": "194FD7800AB3C970EDAF16431769AEBA28116AF2BE7C990F7CD6ADC317297C85",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/recipe.level1-increment.json": "64A5413D44516617D1B6CA16754E72EF67AABEE4BB9CD630070A86122DAD397C",
  "docs/maintenance/evidence/part-number/series-import/workflow-fixtures/samsung-cl-level1/samsung-cl.series-config.json": "E925B94AC29C8ED7F548513A6DB262F88121A7512364B24FDFD68174E3C6F2DD"
})

export class PrivateEvidenceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PrivateEvidenceError'
  }
}

function evidenceKey(relative: string): string {
  const key = relative.replace(/\\/g, '/')
  if (key.includes(':') || key.includes('\0') || key.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new PrivateEvidenceError('Invalid repository-relative evidence path: ' + relative)
  }
  return key
}

const windowsEvidenceKey = new Map(Object.keys(EXTERNAL_EVIDENCE_SHA256).map(key => [key.toLowerCase(), key]))
const windowsReplayKey = new Map(Object.keys(EXTERNAL_REPLAY_SHA256).map(key => [key.toLowerCase(), key]))

function pinnedKey(relative: string): string {
  const key = evidenceKey(relative)
  // Windows worktrees may accept a differently cased spelling of the same file.
  return process.platform === 'win32' ? windowsEvidenceKey.get(key.toLowerCase()) ?? key : key
}

function pinnedReplayKey(relative: string): string {
  const key = evidenceKey(relative)
  return process.platform === 'win32' ? windowsReplayKey.get(key.toLowerCase()) ?? key : key
}

export function isExternalEvidence(relative: string): boolean {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_EVIDENCE_SHA256, pinnedKey(relative))
}

export function isExternalReplayFile(relative: string): boolean {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_REPLAY_SHA256, pinnedReplayKey(relative))
}

export function privateEvidenceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DERATE_EVIDENCE_DIR?.trim())
}

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function evidenceRoot(env: NodeJS.ProcessEnv, frontendRoot: string): string {
  const configured = env.DERATE_EVIDENCE_DIR
  if (!configured) {
    throw new PrivateEvidenceError('Private evidence unavailable: set DERATE_EVIDENCE_DIR to the absolute external archive directory.')
  }
  if (configured.trim() !== configured || !path.isAbsolute(configured) || /^[\\/]{2}/.test(configured) ||
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(configured))) {
    throw new PrivateEvidenceError('DERATE_EVIDENCE_DIR must be an absolute local directory (not UNC or drive-relative).')
  }
  let root: string
  try {
    if (!lstatSync(configured).isDirectory()) throw new Error('not a real directory')
    root = realpathSync(configured)
  } catch {
    throw new PrivateEvidenceError('DERATE_EVIDENCE_DIR is missing, inaccessible, or a link instead of a real directory.')
  }
  const frontend = realpathSync(frontendRoot)
  if (contains(frontend, root) || contains(root, frontend)) {
    throw new PrivateEvidenceError('DERATE_EVIDENCE_DIR must be separate from the checkout; neither may contain the other.')
  }
  return root
}

function checkedEvidence(relative: string, env: NodeJS.ProcessEnv, frontendRoot: string): { file: string; bytes: Buffer } {
  const key = pinnedKey(relative)
  if (!Object.prototype.hasOwnProperty.call(EXTERNAL_EVIDENCE_SHA256, key)) {
    throw new PrivateEvidenceError('Evidence path is not in the frozen external inventory: ' + key)
  }
  return checkedArchiveFile(key, EXTERNAL_EVIDENCE_SHA256[key], evidenceRoot(env, frontendRoot))
}

function checkedReplay(relative: string, env: NodeJS.ProcessEnv, frontendRoot: string): { file: string; bytes: Buffer } {
  const key = pinnedReplayKey(relative)
  if (!Object.prototype.hasOwnProperty.call(EXTERNAL_REPLAY_SHA256, key)) {
    throw new PrivateEvidenceError('Replay path is not in the frozen external replay inventory: ' + key)
  }
  return checkedArchiveFile(key, EXTERNAL_REPLAY_SHA256[key], evidenceRoot(env, frontendRoot))
}

function checkedArchiveFile(key: string, sha256: string, root: string): { file: string; bytes: Buffer } {
  const parts = key.split('/')
  let file = root
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part)
    try {
      const stat = lstatSync(file)
      if (stat.isSymbolicLink() || !(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) {
        throw new PrivateEvidenceError('Private evidence may not traverse links or non-file entries: ' + key)
      }
    } catch (error) {
      if (error instanceof PrivateEvidenceError) throw error
      throw new PrivateEvidenceError('Private evidence missing or unreadable under DERATE_EVIDENCE_DIR: ' + key)
    }
  }
  let bytes: Buffer
  try {
    file = realpathSync(file)
    if (!contains(root, file) || file === root) throw new PrivateEvidenceError('Private evidence path escapes its archive: ' + key)
    bytes = readFileSync(file)
  } catch (error) {
    if (error instanceof PrivateEvidenceError) throw error
    throw new PrivateEvidenceError('Private evidence missing or unreadable under DERATE_EVIDENCE_DIR: ' + key)
  }
  const actual = createHash('sha256').update(bytes).digest('hex').toUpperCase()
  if (actual !== sha256.toUpperCase()) {
    throw new PrivateEvidenceError('Private evidence SHA-256 mismatch: ' + key)
  }
  return { file, bytes }
}

export function resolveEvidencePath(relative: string, env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): string {
  return checkedEvidence(relative, env, frontendRoot).file
}

/** Consumers parse the same Buffer that passed byte-level verification. */
export function readEvidenceFile(relative: string, env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): Buffer {
  return checkedEvidence(relative, env, frontendRoot).bytes
}

export function assertPrivateEvidenceInventory(env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): void {
  for (const relative of Object.keys(EXTERNAL_EVIDENCE_SHA256)) readEvidenceFile(relative, env, frontendRoot)
}

export function resolveReplayPath(relative: string, env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): string {
  return checkedReplay(relative, env, frontendRoot).file
}

/** Consumers parse the same Buffer that passed byte-level replay verification. */
export function readReplayFile(relative: string, env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): Buffer {
  return checkedReplay(relative, env, frontendRoot).bytes
}

export function assertPrivateReplayInventory(env: NodeJS.ProcessEnv = process.env, frontendRoot = process.cwd()): void {
  for (const relative of Object.keys(EXTERNAL_REPLAY_SHA256)) readReplayFile(relative, env, frontendRoot)
}

const GOVERNANCE_ROOT = 'tools/part-number-governance'
const GOVERNANCE_INDEX = GOVERNANCE_ROOT + '/artifact-index.json'
// The index pins every signed payload at its original relative path. The two
// frozen documents are separately pinned because approvals reference them.
const GOVERNANCE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  [GOVERNANCE_INDEX]: '4BEC50784D98CE2F29DF34B15002FB79BA2387D9B8518C72D2D47C9C4BB55568',
  'docs/maintenance/PART_NUMBER_DATA_AUTHORITY_DECISIONS.md': '7E01FE13953D8D5AD6BE5AB37510ACEEC86BA0C9731CA203C4F2D2CAC557B3AD',
  'docs/maintenance/PART_NUMBER_APPROVER_IDENTITY_PROVENANCE.md': 'FA45CA08DE2AAB3405B5CC5CECF43520B026101B5748938F19380816F2DA235C'
})

interface GovernanceRecord {
  path: string
  bytes: number
  sha256: string
}

interface GovernanceIndex {
  tag: string
  files: GovernanceRecord[]
}

/** Byte preservation only. The archived tag and signature history are not verified here. */
export function assertPrivateGovernanceInventory(
  env: NodeJS.ProcessEnv = process.env,
  frontendRoot = process.cwd()
): GovernanceIndex {
  const root = evidenceRoot(env, frontendRoot)
  const pinnedIndex = checkedArchiveFile(GOVERNANCE_INDEX, GOVERNANCE_SHA256[GOVERNANCE_INDEX], root)
  const index = JSON.parse(pinnedIndex.bytes.toString('utf8')) as GovernanceIndex
  const paths = new Set<string>()
  for (const entry of index.files) {
    const key = evidenceKey(entry.path)
    if (!key.startsWith(GOVERNANCE_ROOT + '/artifacts/') || paths.has(key)) {
      throw new PrivateEvidenceError('Invalid archived governance inventory path: ' + key)
    }
    paths.add(key)
    const object = checkedArchiveFile(key, entry.sha256, root)
    if (object.bytes.length !== entry.bytes) {
      throw new PrivateEvidenceError('Archived governance byte count mismatch: ' + key)
    }
  }
  for (const [key, hash] of Object.entries(GOVERNANCE_SHA256)) {
    if (key !== GOVERNANCE_INDEX) checkedArchiveFile(key, hash, root)
  }
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const key = dir + '/' + entry.name
      if (entry.isDirectory()) walk(key)
      else if (!paths.delete(key)) throw new PrivateEvidenceError('Unexpected archived governance entry: ' + key)
    }
  }
  walk(GOVERNANCE_ROOT + '/artifacts')
  if (paths.size) throw new PrivateEvidenceError('Archived governance paths differ from original inventory.')
  return index
}
