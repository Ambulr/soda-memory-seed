#!/usr/bin/env node
/**
 * verify-checks.mjs —— 验证「体检自己还活着」。
 *
 * 由来：检查器最常见的坏法不是报错，是**静默不再匹配** —— 然后它照样打印
 * 「✅ 通过」。一个永远不会失败的检查，比不上没有检查，因为它还在挥霍那些
 * 真能失败的检查的可信度。
 *
 * 两个方向都要验：
 *   ① 干净的时候必须别乱报 —— 先跑 baseline。baseline 只要有一项红，
 *      后面的「变红」就全是废话，直接中止。
 *   ② 该报的时候必须报 —— 造一处违规，看它变红。
 *
 * 还有一条（变异的第一个断言）：**先确认变异真的应用了**。
 * 没生效的变异给出的假绿比不测更糟 —— 所以每个 fixture 写完都读回核对。
 *
 * 用法：
 *   node verify-checks.mjs            # 全部
 *   node verify-checks.mjs --keep     # 保留临时目录，自己翻着看
 *
 * 它只写系统临时目录，跑完删掉；不碰你的记忆文件。
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const AUDIT = resolve(HERE, 'memory-audit.mjs')
const KEEP = process.argv.includes('--keep')
/** 路径检查只认 Windows 盘符路径；别的平台上这条用例没有意义，标跳过而不是判失败 */
const IS_WIN = process.platform === 'win32'
const ROOT = join(tmpdir(), `memory-seed-verify-${process.pid}`)

if (!existsSync(AUDIT)) {
  console.error(`找不到 memory-audit.mjs：${AUDIT}`)
  process.exit(1)
}

const CLEAN = ['# 干净样本', '', '## 一、甲', '', '一行正文。', '', '## 二、乙', '', '又一行正文。', ''].join('\n')

/** 每个用例：造哪些文件 → 跑脚本 → 断言输出里有什么 / 不该有什么 */
const CASES = [
  {
    id: 'baseline',
    what: '干净文件，什么都不该报',
    files: { 'clean.md': CLEAN },
    cfg: { files: [], ceiling: {}, ceilingWarn: {}, candidates: null, sectionRefs: null },
    expect: ['✅ 通过'],
    deny: ['❌', '⚠️'],
  },
  {
    id: '编号断号',
    what: '「一、」后面直接「三、」→ 硬问题',
    files: { 'bad.md': '# 样本\n\n## 一、甲\n\n正文。\n\n## 三、丙\n\n正文。\n' },
    expect: ['❌ [章节编号]', '断号'],
  },
  {
    id: '失效无日期',
    what: '写「已删除」不带日期 → 硬问题',
    files: { 'bad.md': '# 样本\n\n- 这个功能已删除，没写日期。\n' },
    expect: ['❌ [失效声明]', '缺日期'],
  },
  {
    id: '路径不存在',
    what: '写死的盘符路径盘上没有 → 硬问题',
    skip: !IS_WIN,
    files: { 'bad.md': '# 样本\n\n- 配置在 `Z:\\__no_such_dir__\\missing.json`\n' },
    expect: ['❌ [路径存在性]'],
  },
  {
    id: '单节超长',
    what: '一节超过 sectionMaxLines → 提醒',
    files: { 'bad.md': `# 样本\n\n## 一、长节\n\n${'正文行。\n'.repeat(10)}` },
    cfg: { sectionMaxLines: 5 },
    expect: ['⚠️  [单节超长]'],
  },
  {
    id: '天花板超硬顶',
    what: '字符数超硬顶 → 硬问题，并给出 80% 目标',
    files: { 'big.md': `# 样本\n\n${'正'.repeat(200)}\n` },
    cfg: { ceiling: { 'big.md': 100 }, ceilingWarn: {} },
    expect: ['❌ [天花板]', '超硬顶', '80%'],
  },
  {
    id: '天花板提醒线',
    what: '超提醒线但没到硬顶 → 只提醒，不算硬问题',
    files: { 'mid.md': `# 样本\n\n${'正'.repeat(200)}\n` },
    cfg: { ceiling: { 'mid.md': 500 }, ceilingWarn: { 'mid.md': 100 } },
    expect: ['⚠️  [天花板]', '提醒线', '人格，还是台账'],
    deny: ['❌ [天花板]'],
  },
  {
    id: '候选闸门',
    what: '候选够 3 次 / 2 天还没处理 → 提醒',
    files: {
      'cand.md': [
        '# 候选区',
        '',
        '## 待验证',
        '',
        '| key | 观察 | 次数 / 天 | 怎么验证 | 状态 |',
        '|---|---|---|---|---|',
        '| `测试:到期` | 一条观察 | 3 / 2（11-01 起点） | 看 X | 未验证 |',
        '| `测试:还早` | 一条观察 | 1 / 1 | 看 Y | 未验证 |',
        '',
      ].join('\n'),
    },
    cfg: { candidates: '__CAND__', sectionRefs: null },
    expect: ['⚠️  [候选闸门]', '测试:到期', '3 次 / 2 天'],
    deny: ['测试:还早'],
  },
  {
    id: '候选转正',
    what: '状态写了「已落地」但行还挂在待验证表 → 提醒',
    files: {
      'cand.md': [
        '# 候选区',
        '',
        '## 待验证',
        '',
        '| key | 观察 | 次数 / 天 | 怎么验证 | 状态 |',
        '|---|---|---|---|---|',
        '| `测试:已落地` | 一条观察 | 1 / 1 | 看 X | 已落地 |',
        '',
      ].join('\n'),
    },
    cfg: { candidates: '__CAND__', sectionRefs: null },
    expect: ['⚠️  [候选转正]', '搬到「已转正」区'],
  },
  {
    id: '候选表格式变了',
    what: '段在、表格一行都读不到 → 假绿要现形',
    files: { 'cand.md': '# 候选区\n\n## 待验证\n\n表格我改成列表了。\n' },
    cfg: { candidates: '__CAND__', sectionRefs: null },
    expect: ['⚠️  [候选闸门]', '一行表格都没读到'],
  },
  {
    id: '章节指针',
    what: '写「README 第五节」，README 只有两节 → 提醒',
    files: {
      'ref.md': '# 样本\n\n- 细节见 README 第五节。\n- 占位符 README 第 X 节不该被报。\n',
      'README.md': '# 目标\n\n## 一、甲\n\n正文。\n\n## 二、乙\n\n正文。\n',
    },
    cfg: { candidates: null, sectionRefs: { target: '__TARGET__', scan: ['__REF__'] } },
    expect: ['⚠️  [章节指针]', '没有这一节'],
    deny: ['第X节'],
  },
  {
    id: 'BOM',
    what: '文件带 UTF-8 BOM → 提醒',
    files: { 'bom.md': '\uFEFF# 样本\n\n正文。\n' },
    expect: ['⚠️  [BOM]'],
  },
  {
    id: 'CRLF',
    what: '文件是 CRLF → 提醒',
    files: { 'crlf.md': '# 样本\r\n\r\n正文。\r\n' },
    expect: ['⚠️  [CRLF]'],
  },
  {
    id: '文件不存在',
    what: '配置里写的文件没了 → 硬问题（别静默跳过）',
    files: {},
    args: ['__MISSING__'],
    expect: ['❌ [文件]', '文件不存在'],
  },
]

/* ── 跑起来 ─────────────────────────────────────────────── */

let pass = 0
let skipped = 0
const failures = []

function runCase(c) {
  const dir = join(ROOT, c.id)
  mkdirSync(dir, { recursive: true })
  const written = {}
  for (const [name, body] of Object.entries(c.files)) {
    const p = join(dir, name)
    writeFileSync(p, body, 'utf8')
    written[name] = p
  }
  // Rule zero：先确认 fixture 真的落盘了，内容也没被破坏
  for (const [name, p] of Object.entries(written)) {
    const back = readFileSync(p, 'utf8')
    if (back.length === 0 && c.files[name].length > 0) {
      return { ok: false, why: `fixture 写空了：${name}` }
    }
  }

  const cfg = { files: [], ceiling: {}, ceilingWarn: {}, candidates: null, sectionRefs: null, ...(c.cfg ?? {}) }
  const fix = (v) => {
    if (typeof v === 'string') return v.replace('__CAND__', join(dir, 'cand.md')).replace('__TARGET__', join(dir, 'README.md')).replace('__REF__', join(dir, 'ref.md'))
    if (Array.isArray(v)) return v.map(fix)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]))
    return v
  }
  const cfgPath = join(dir, 'audit.json')
  writeFileSync(cfgPath, JSON.stringify(fix(cfg), null, 2), 'utf8')

  const targets = (c.args ?? Object.keys(c.files)).map((a) =>
    a.startsWith('__') ? join(dir, 'gone.md') : (written[a] ?? join(dir, a)),
  )
  const r = spawnSync(process.execPath, [AUDIT, '--config', cfgPath, ...targets], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, AUDIT_VERBOSE: '' },
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`

  const missing = (c.expect ?? []).filter((s) => !out.includes(s))
  const leaked = (c.deny ?? []).filter((s) => out.includes(s))
  if (missing.length) return { ok: false, why: `没报出预期的 ${missing.map((s) => `「${s}」`).join('、')}`, out }
  if (leaked.length) return { ok: false, why: `不该出现却出现了 ${leaked.map((s) => `「${s}」`).join('、')}`, out }
  return { ok: true }
}

console.log('=== 体检自测（verify-checks）===\n')

// baseline 先跑：它一红，后面全是废话
const base = CASES[0]
const baseRes = runCase(base)
if (!baseRes.ok) {
  console.log('❌ baseline 就不干净，后面的用例没有意义，中止。')
  console.log(`   原因：${baseRes.why}`)
  if (baseRes.out) console.log(baseRes.out)
  process.exit(1)
}
console.log(`✅ ${base.id.padEnd(14, ' ')} ${base.what}`)
pass += 1

for (const c of CASES.slice(1)) {
  if (c.skip) {
    console.log(`⏭  ${c.id.padEnd(14, ' ')} ${c.what}（本平台没有这个检查，跳过）`)
    skipped += 1
    continue
  }
  const res = runCase(c)
  if (res.ok) {
    console.log(`✅ ${c.id.padEnd(14, ' ')} ${c.what}`)
    pass += 1
  } else {
    console.log(`❌ ${c.id.padEnd(14, ' ')} ${c.what}`)
    console.log(`   原因：${res.why}`)
    if (res.out) console.log(res.out.split('\n').map((l) => `   │ ${l}`).join('\n'))
    failures.push(c.id)
  }
}

if (!KEEP) {
  try {
    rmSync(ROOT, { recursive: true, force: true })
  } catch {
    /* 删不掉就留着，不重要 */
  }
}

const total = CASES.length - skipped
console.log('')
if (failures.length === 0) {
  console.log(`✅ ${pass} / ${total} 项通过${skipped ? `（${skipped} 项本平台跳过）` : ''} —— 体检还是活的`)
  process.exit(0)
}
console.log(`❌ ${failures.length} 项失败（${failures.join('、')}）—— 该报的没报，先修检查项再信它的绿`)
if (KEEP) console.log(`fixture 留在 ${ROOT}`)
process.exit(1)
