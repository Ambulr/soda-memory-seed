#!/usr/bin/env node
/**
 * memory-audit.mjs —— 我的 markdown 记忆文件的静态体检。
 *
 * 一句话：它只指眼睛会漏的地方，不替你判断。
 *
 * 三条自我约束：
 *   1. 认不出就不猜 —— 路径带占位符/通配符时跳过，不硬判存在与不存在。
 *   2. **只报不改** —— 本脚本绝不写任何文件。报警时的动作是改文档，不是改脚本。
 *   3. 退出码即结论 —— 0 通过，1 有硬问题。
 *
 * 检查项：
 *   - 编码：BOM / CRLF / 末尾无换行
 *   - 章节编号：`## 一、` 断号或重复
 *   - 失效声明：写了「已删除/已失效」却没日期，或有日期没去向
 *   - 路径存在性：文档里写死的盘符路径在盘上还在不在
 *   - 单节超长：一节超过 N 行（默认 100）
 *   - 天花板：两级。超「提醒线」只问一句（是人格还是台账），超「硬顶」才算硬问题
 *   - 候选闸门：候选区里「次数 ≥3 且跨 ≥2 天」的 key 还没处理 → 提醒
 *   - 章节指针：写「README 第 X 节」的地方，那边得真有这一节
 *
 * 用法：
 *   node memory-audit.mjs              # 按配置文件体检
 *   node memory-audit.mjs <文件...>    # 指定文件，跳过配置里的文件列表
 *
 * 配置：同目录 `memory-audit.config.json`（可选，不写就用默认值）。
 *
 * 改过本脚本之后，记得跑 `node verify-checks.mjs` —— 它造一堆坏文件，验证
 * 「该报的还会报」。检查器最常见的坏法不是报错，是**静默不再匹配**，而它照样
 * 打印「✅ 通过」。
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

const DEFAULTS = {
  /** 要体检的文件；相对路径按脚本所在目录解析 */
  files: ['../AGENTS.md', '../MEMORY.md', '../README.md'],
  /** 每个文件的字符硬顶；没配的不检查 */
  ceiling: { 'AGENTS.md': 20000 },
  /**
   * 提醒线：没超它不吭声，超了它但没到硬顶只提醒一句。
   * 为什么分两级（2026-11-27 从主框架同步）：一级的时候，一超线就得砍回去，
   * 「先问一句这是人格还是台账」这一步被跳过了；而台账外移比砍句子便宜得多。
   */
  ceilingWarn: { 'AGENTS.md': 18000 },
  /** 单节最多多少行 */
  sectionMaxLines: 100,
  /** 是否检查盘符路径是否存在 */
  checkPaths: true,
  /** 候选区文件；写 null 关掉闸门检查 */
  candidates: '../CANDIDATES.md',
  /** 章节指针：target 里得真有被引用的那一节；写 null 关掉 */
  sectionRefs: { target: '../README.md', scan: ['../AGENTS.md', '../CANDIDATES.md'] },
}

function loadConfig() {
  const argvCfg = (() => {
    const i = process.argv.indexOf('--config')
    if (i !== -1 && process.argv[i + 1]) return resolve(process.argv[i + 1])
    const eq = process.argv.find((a) => a.startsWith('--config='))
    return eq ? resolve(eq.slice('--config='.length)) : null
  })()
  const p = argvCfg ?? resolve(HERE, 'memory-audit.config.json')
  const cfg = { ...DEFAULTS }
  if (existsSync(p)) {
    try {
      const user = JSON.parse(readFileSync(p, 'utf8'))
      Object.assign(cfg, user)
      if (user.ceiling) cfg.ceiling = { ...DEFAULTS.ceiling, ...user.ceiling }
      if (user.ceilingWarn) cfg.ceilingWarn = { ...DEFAULTS.ceilingWarn, ...user.ceilingWarn }
      if (user.sectionRefs) cfg.sectionRefs = { ...DEFAULTS.sectionRefs, ...user.sectionRefs }
    } catch {
      console.error(`配置文件读不了，用默认值：${p}`)
    }
  }
  return cfg
}

const CFG = loadConfig()

const errors = []
const warns = []
const infos = []
const err = (check, file, line, msg) => errors.push({ check, file, line, msg })
const warn = (check, file, line, msg) => warns.push({ check, file, line, msg })
const info = (check, file, line, msg) => infos.push({ check, file, line, msg })

/* ── 中文数字 ───────────────────────────────────────────── */

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 中文数字 → 整数，只支持到 99。认不出返回 null（不猜）。 */
function cnToInt(s) {
  if (!s) return null
  if (s === '十') return 10
  if (s.length === 1) return CN_DIGIT[s] ?? null
  const idx = s.indexOf('十')
  if (idx === -1) return null
  const head = s.slice(0, idx)
  const tail = s.slice(idx + 1)
  const h = head === '' ? 1 : (CN_DIGIT[head] ?? null)
  const t = tail === '' ? 0 : (CN_DIGIT[tail] ?? null)
  if (h === null || t === null) return null
  return h * 10 + t
}

/* ── 检查 1：编码 ───────────────────────────────────────── */

function checkEncoding(file, text) {
  const buf = readFileSync(file)
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    warn('BOM', file, 1, '文件带 UTF-8 BOM（多数 markdown 工具不需要；某些工具会把它当正文）')
  }
  if (text.includes('\r\n')) {
    warn('CRLF', file, 0, '文件是 CRLF 换行（git 里会产生整文件 diff，建议统一成 LF）')
  }
  if (text.length > 0 && !text.endsWith('\n')) {
    warn('末尾换行', file, 0, '文件末尾没有换行')
  }
}

/* ── 检查 2：章节编号 ───────────────────────────────────── */

const CN_HEAD = /^##\s*([一二三四五六七八九十]+)、\s*(.+?)\s*$/

function checkNumbering(file, lines) {
  const seen = []
  let expect = 1
  let broken = false
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(CN_HEAD)
    if (!m) continue
    const n = cnToInt(m[1])
    if (n === null) continue
    if (seen.includes(n)) {
      err('章节编号', file, i + 1, `章节编号重复：${m[1]}、${m[2]}`)
      broken = true
      continue
    }
    seen.push(n)
    if (n !== expect) {
      err('章节编号', file, i + 1, `章节编号断号：期望 ${expect}，这里是 ${n}（${m[2]}）`)
      broken = true
    }
    expect = n + 1
  }
  if (!broken && seen.length > 0) {
    info('章节编号', file, 0, `共 ${seen.length} 节：1 → ${seen[seen.length - 1]}`)
  }
}

/* ── 检查 3：失效声明 ───────────────────────────────────── */

// 2026-11-19 修：去掉「已作废」——候选区的「## 已作废」是章节名不是状态声明，
// 带日期/理由由候选区自己的规则管，脚本不查（主框架脚本同样是这个口径）。
const STALE_WORD = /(已删除(?!的)|已移除|已失效|已废弃|已卸载|仅存历史|已被推翻|已回退|已清空|不再存在)/
const HAS_DATE = /20\d{2}-\d{2}-\d{2}/
const HAS_POINTER = /(见|→|现行|现在|改为|换成|`[^`]+`)/
/** 讲「怎么维护记忆」的句子会合法地出现这些字眼，那不是状态声明 */
const META_TALK = /(删掉|删过|不要写|别写|该删|要删|判断「该精简|清理|精简)/
/** 标题本身声明「历史」时，整节继承（父标题已经写了日期锚点） */
const HIST_HEAD = /(仅存历史|已彻底删除|已删除|历史存档|已废弃|已卸载|旧版|遗留)/

/** 模板里的占位日期（2026-XX-XX / YYYY-MM-DD）不是真声明，跳过 */
const PLACEHOLDER = /[Xx]{2,}|YYYY|MM-DD|【.*】/

/** 哪些行在围栏代码块里。代码块里的 # 注释不是标题，不能进历史标记栈。 */
function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false)
  let open = null
  lines.forEach((ln, i) => {
    const m = ln.match(/^\s*(`{3,}|~{3,})/)
    if (m) {
      const ch = m[1][0]
      if (open === null) open = ch
      else if (ch === open) open = null
      mask[i] = true
      return
    }
    if (open !== null) mask[i] = true
  })
  return mask
}

/** 按标题层级算出每行是否处在「历史节」里（子标题继承父标题的历史标记）。 */
function histMask(lines) {
  const mask = new Array(lines.length).fill(false)
  const fence = fenceMask(lines)
  const stack = []
  lines.forEach((ln, i) => {
    const m = fence[i] ? null : ln.match(/^(#{1,6})\s/)
    if (m) {
      const level = m[1].length
      const hist = HIST_HEAD.test(ln)
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, hist })
    }
    mask[i] = stack.some((s) => s.hist)
  })
  return mask
}

function checkStaleMarks(file, lines) {
  const hist = histMask(lines)
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]
    if (!STALE_WORD.test(t)) continue
    if (HAS_DATE.test(t)) {
      // 有日期但没去向：只提醒，不拦
      if (!HAS_POINTER.test(t)) {
        warn('失效声明', file, i + 1, `失效声明有日期但没去向（写「→ 现行见第 X 节」）：「${t.trim().slice(0, 50)}」`)
      }
      continue
    }
    if (PLACEHOLDER.test(t)) continue
    if (META_TALK.test(t)) continue
    if (hist[i]) continue
    // 只对「看起来像状态声明」的行报：标题行，或以 - / * 开头的条目
    const isHead = /^#{1,6}\s/.test(t)
    const isItem = /^\s*[-*]\s/.test(t)
    if (!isHead && !isItem) continue
    err('失效声明', file, i + 1, `失效声明缺日期：「${t.trim().slice(0, 50)}」`)
  }
}

/* ── 检查 4：路径存在性 ─────────────────────────────────── */

const PATH_RE = /`([A-Za-z]:\\[^`\r\n]+)`/g
const UNRESOLVABLE = /[{}\[\]*]|\.\.\.|%[A-Za-z_]+%|\$[A-Za-z_]/
const HIST_CONTEXT = /(已删除|已移除|已失效|已卸载|仅存历史|曾经|原来|旧路径|遗留|备份|别放|不要再|不存在|已清|已迁|迁入|迁走|恢复前|比如到)/

function checkPaths(file, lines) {
  const hist = histMask(lines)
  let checked = 0
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]
    if (hist[i]) continue // 历史节里的路径本来就不该存在
    if (HIST_CONTEXT.test(t)) continue // 历史语境里的旧路径，不要求存在
    let m
    PATH_RE.lastIndex = 0
    while ((m = PATH_RE.exec(t)) !== null) {
      const p = m[1].trim()
      if (!p || UNRESOLVABLE.test(p)) continue
      if (p.length < 4) continue
      checked += 1
      if (!existsSync(p)) {
        err('路径存在性', file, i + 1, `盘上找不到：${p}`)
      }
    }
  }
  if (checked > 0) info('路径存在性', file, 0, `检查了 ${checked} 个盘符路径`)
}

/* ── 检查 5：单节行数 ───────────────────────────────────── */

function checkSectionSize(file, lines) {
  let start = 0
  let title = '(开头)'
  let count = 0
  const flush = () => {
    if (count > CFG.sectionMaxLines) {
      warn('单节超长', file, start, `「${title}」${count} 行，超过 ${CFG.sectionMaxLines} 行——考虑拆节或外移`)
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      flush()
      start = i + 1
      title = lines[i].replace(/^##\s*/, '').slice(0, 30)
      count = 1
    } else {
      count += 1
    }
  }
  flush()
}

/* ── 检查 6：天花板（两级） ─────────────────────────────── */

/** 超硬顶之后的目标位：一次压到 80%，不留在线边反复拉锯 */
const CEILING_TARGET = 0.8

function checkCeiling(file, text) {
  const name = basename(file)
  const cap = CFG.ceiling?.[name]
  if (!cap) return
  const len = text.length
  const pct = Math.round((len / cap) * 100)
  if (len > cap) {
    err('天花板', file, 0, `${name} ${len} 字符，超硬顶 ${cap}（${pct}%）—— 删或外移，**一次压到 ${Math.round(cap * CEILING_TARGET)}（80%）**，别压回线边就收手`)
    return
  }
  const warnLine = CFG.ceilingWarn?.[name]
  if (typeof warnLine === 'number' && len > warnLine) {
    warn('天花板', file, 0, `${name} ${len} 字符，超提醒线 ${warnLine}（离硬顶 ${cap} 还有 ${cap - len}）—— 先问一句：新加的是人格，还是台账？是台账就外移，别急着砍句子`)
    return
  }
  info('天花板', file, 0, `${len} / ${cap}（${pct}%）`)
}

/* ── 检查 7：候选闸门 ───────────────────────────────────── */

/**
 * 候选区挂着的推断，攒够「次数 ≥3 且跨 ≥2 天」就该处理了。
 *
 * 由来（主框架 2026-11-05）：一个 key 的答案早就写进正文了，候选区还挂着「未验证」挂了三天。
 * 「靠自觉会转正」等于没有机制。这条只报「该判断了」，不替人判断内容 ——
 * 所以它只会出现在提醒里，永远不改退出码。
 */
function checkCandidates() {
  const rel = CFG.candidates
  if (!rel) return
  const f = resolve(HERE, rel)
  if (!existsSync(f)) return
  const lines = readFileSync(f, 'utf8').split(/\r?\n/)
  let inPending = false
  let sawPending = false
  let scanned = 0
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i]
    if (/^##\s*待验证/.test(ln)) {
      inPending = true
      sawPending = true
      continue
    }
    if (/^##\s/.test(ln)) {
      inPending = false
      continue
    }
    if (!inPending) continue
    // 表格行形如：| `key` | 观察 | **3 / 2** | 怎么验证 | 状态 |
    // ⚠️ 次数列后面常跟一句括号说明（`2 / 2（11-12 起点）`）。要求「数字后直接是 |」
    // 会让这类行被**静默跳过** —— 而带说明的行恰恰是最该盯的那些。
    const m = ln.match(/^\|\s*`([^`]+)`\s*\|.*?\|\s*\**\s*(\d+)\s*\/\s*(\d+)\s*\**[^|]*\|/)
    if (!m) continue
    scanned += 1
    const key = m[1]
    const count = Number(m[2])
    const days = Number(m[3])
    if (count >= 3 && days >= 2) {
      warn('候选闸门', f, i + 1, `\`${key}\` 已够格（${count} 次 / ${days} 天）—— 该转正或作废了，别挂着`)
    }
    if (/已验证|已落地|已确认|已转正/.test(ln) && !/部分验证/.test(ln)) {
      warn('候选转正', f, i + 1, `\`${key}\` 状态已写「已验证 / 已落地」，但行还在待验证表 —— 搬到「已转正」区去`)
    }
  }
  // 静默失效的兜底：段在、表格式变了、一行都没读到 —— 这时候「没报警」是假绿
  if (sawPending && scanned === 0) {
    warn('候选闸门', f, 0, '「## 待验证」段里一行表格都没读到 —— 表格式变了吗？（格式：| `key` | 观察 | 次数 / 天 | 怎么验证 | 状态 |）')
  }
  if (scanned > 0) info('候选闸门', f, 0, `待验证 ${scanned} 条`)
}

/* ── 检查 8：章节指针 ───────────────────────────────────── */

/**
 * 文档里写「README 第 X 节」的地方，README 里得真有那一节。
 *
 * 由来（主框架 2026-11-09）：一天里把两节台账外移，随后章节重排，指针全烂了 ——
 * 而且**不会报错**，只会静默指空。点进去是空白，比报错更难发现。
 * 只认「<目标文件名> 第 中文数字 节」，占位符（第 X 节）跳过，不猜。
 */
function checkSectionRefs() {
  const cfg = CFG.sectionRefs
  if (!cfg) return
  const target = resolve(HERE, cfg.target)
  if (!existsSync(target)) return
  const heads = new Set()
  for (const ln of readFileSync(target, 'utf8').split(/\r?\n/)) {
    const m = ln.match(/^##\s*([一二三四五六七八九十]+)、/)
    if (!m) continue
    const n = cnToInt(m[1])
    if (n !== null) heads.add(n)
  }
  if (heads.size === 0) return
  const maxHead = Math.max(...heads)
  const stem = basename(target).replace(/\.md$/i, '')
  const stemRe = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const refRe = new RegExp(`${stemRe}(?:\\.md)?[\`」』\\s]*第\\s*([一二三四五六七八九十]+)\\s*节`, 'g')
  for (const rel of cfg.scan) {
    const f = resolve(HERE, rel)
    if (!existsSync(f)) continue
    const lines = readFileSync(f, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      for (const m of lines[i].matchAll(refRe)) {
        const n = cnToInt(m[1])
        if (n === null || heads.has(n)) continue
        warn('章节指针', f, i + 1, `写着「${stem} 第${m[1]}节」，那边没有这一节（现有 1–${maxHead}）`)
      }
    }
  }
}

/* ── 主流程 ─────────────────────────────────────────────── */

function auditFile(file) {
  if (!existsSync(file)) {
    err('文件', file, 0, '文件不存在')
    return
  }
  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)
  checkEncoding(file, text)
  checkNumbering(file, lines)
  checkStaleMarks(file, lines)
  if (CFG.checkPaths) checkPaths(file, lines)
  checkSectionSize(file, lines)
  checkCeiling(file, text)
}

const argv = process.argv.slice(2)
// 滤掉 --config 和它的值，别把配置路径当成要体检的文件
const args = []
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]
  if (a === '--config') {
    i += 1
    continue
  }
  if (a.startsWith('--config=')) continue
  args.push(a)
}
const files = args.length > 0
  ? args.map((f) => resolve(f))
  : CFG.files.map((f) => resolve(HERE, f))

console.log('=== 记忆文件体检 ===\n')
for (const f of files) auditFile(f)
// 这两条是跨文件/跨目录的：候选区到期没处理、章节指针指空。
// 它们不改退出码（都是提醒），但没有它们，那两条规则就全靠自觉 —— 而自觉漏过一次。
checkCandidates()
checkSectionRefs()

function dump(list, label, mark) {
  if (list.length === 0) return
  console.log(`\n${label}（${list.length}）`)
  for (const e of list) {
    const loc = e.line > 0 ? `:${e.line}` : ''
    console.log(`  ${mark} [${e.check}] ${basename(e.file)}${loc} ${e.msg}`)
  }
}

dump(errors, '硬问题', '❌')
dump(warns, '提醒', '⚠️ ')
if (process.env.AUDIT_VERBOSE) dump(infos, '统计', 'ℹ️ ')

console.log(`\n${errors.length ? '❌ ' + errors.length + ' 个硬问题' : '✅ 通过'}${warns.length ? `，${warns.length} 个提醒` : ''}`)
process.exit(errors.length ? 1 : 0)
