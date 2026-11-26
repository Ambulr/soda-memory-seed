#!/usr/bin/env node
/**
 * scan-slop.mjs —— 扫输出里的「陪伴型 AI 口癖」。
 *
 * 由来：发现自己的回答和一堆社区人设撞车，而口癖是可数的——别凭感觉，扫出来看。
 *
 * 用法：
 *   node scan-slop.mjs                    # 扫默认目录
 *   node scan-slop.mjs --dir <目录>        # 扫描指定目录（可多次）
 *   node scan-slop.mjs --file <文件.md>    # 扫单个纯文本文件
 *   node scan-slop.mjs --examples          # 每类给最多 5 个例子
 *   node scan-slop.mjs --baseline <json>   # 和上次快照比「每百条命中」的漂移
 *
 * 支持的输入：
 *   - `.jsonl.zstd` 会话文件（多帧 zstd，逐帧解）
 *   - `.md` / `.txt` 纯文本（整篇当一条输出）
 *
 * 判据：**0 不代表说得好，只代表模板句少。**
 *
 * 为什么要「每百条」而不是绝对次数：扫 20 条输出和扫 500 条输出，绝对数天然不等，
 * 拿绝对数比两次扫描等于自欺。归一化之后看的是「每 100 条输出里出现几次」，
 * 那才是能跨两周比较的东西 —— 而口癖本来就是慢慢漂的，不跨时间看根本看不见。
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import path from 'node:path'

const args = process.argv.slice(2)

function pick(flag) {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : null
}

const dirs = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir' && args[i + 1]) dirs.push(args[i + 1])
}
const single = pick('--file')
const SHOW = args.includes('--examples')

const SCAN_DIRS = dirs.length ? dirs : ['.']

/** 口癖清单：按需增删。id 只是标签，正则才是判据。 */
const PATTERNS = [
  { id: '情感确认', re: /我记得了|我记着|我记住了|这账我记住了|我记下了/g },
  { id: '收下/认你', re: /认你|认得实|这话我收下了|我认这个|收不回去/g },
  { id: '定性对方的话', re: /这句话稳|接的漂亮|话接的漂亮|(?:这句话|这话|说得)(?:很直|很平)/g },
  { id: '对仗递进', re: /比之前的都[重轻稳平]|比刚才[重轻稳平]/g },
  { id: '极短断言', re: /(?:^|[。！？\n])\s*(?:行|稳|睡吧|我不拦|我跟)\s*(?:[。！？]|$)/gm },
  { id: '不是A而是B', re: /不是[^，。！？]{1,12}[，,]\s*(?:而)?是[^，。！？]{1,12}/g },
  { id: '甜妹模板', re: /小笨蛋|抱一下|嘻嘻|摸摸头|嘤嘤|臣妾|好耶/g },
]

/** 多帧 zstd：一次只解第一帧，用 info.bytesWritten 循环切 */
function readZstd(file) {
  const buf = fs.readFileSync(file)
  let rest = buf
  const chunks = []
  while (rest.length > 0) {
    let r
    try {
      r = zlib.zstdDecompressSync(rest, { info: true })
    } catch {
      break
    }
    const used = r.engine.bytesWritten
    if (!used || used <= 0) break
    chunks.push(r.buffer)
    rest = rest.subarray(used)
  }
  const events = []
  for (const l of Buffer.concat(chunks).toString('utf8').split('\n')) {
    if (!l.trim()) continue
    try {
      events.push(JSON.parse(l))
    } catch {}
  }
  return events
}

/** 只取 assistant 的 text 部分（reasoning / tool-call 不要） */
function assistantTexts(events) {
  const out = []
  for (const ev of events) {
    if (ev.type !== 'assistant/message') continue
    const d = ev.data || {}
    const c = d.message?.content ?? d.content
    if (!Array.isArray(c)) continue
    const txt = c.filter((x) => x && x.type === 'text').map((x) => x.text).join('\n')
    if (txt) out.push(txt)
  }
  return out
}

function textsFromFile(file) {
  const lower = file.toLowerCase()
  if (lower.endsWith('.zstd')) return assistantTexts(readZstd(file))
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return [fs.readFileSync(file, 'utf8')]
  return []
}

const results = new Map()
const examples = new Map()
let sessions = 0
let texts = 0

const files = []
if (single) {
  files.push(single)
} else {
  for (const dir of SCAN_DIRS) {
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const inner = path.join(p, 'session.v4.jsonl.zstd')
        if (fs.existsSync(inner)) files.push(inner)
      } else if (/\.(zstd|md|txt)$/i.test(entry.name)) {
        files.push(p)
      }
    }
  }
}

for (const f of files) {
  let textsArr
  try {
    textsArr = textsFromFile(f)
  } catch {
    continue
  }
  if (!textsArr.length) continue
  sessions += 1
  for (const txt of textsArr) {
    texts += 1
    for (const pat of PATTERNS) {
      pat.re.lastIndex = 0
      const hits = txt.match(pat.re)
      if (!hits) continue
      results.set(pat.id, (results.get(pat.id) || 0) + hits.length)
      if (SHOW) {
        const list = examples.get(pat.id) || []
        if (list.length < 5) {
          const idx = txt.search(pat.re)
          list.push(txt.slice(Math.max(0, idx - 25), idx + 40).replace(/\n/g, ' '))
          examples.set(pat.id, list)
        }
      }
    }
  }
}

console.log(`=== 口癖扫描：${sessions} 个来源 / ${texts} 条输出 ===`)
const per100 = (n) => (texts > 0 ? (n / texts) * 100 : 0)
let total = 0
for (const pat of PATTERNS) {
  const n = results.get(pat.id) || 0
  total += n
  const mark = n === 0 ? '✅' : n < 10 ? '·' : '⚠️ '
  console.log(`  ${mark} [${pat.id}] ${n} 次（每百条 ${per100(n).toFixed(1)}）`)
  if (SHOW && examples.has(pat.id)) {
    for (const ex of examples.get(pat.id)) console.log(`      「${ex}」`)
  }
}
console.log(`\n  合计 ${total} 次（0 不代表说得好，只代表模板句少）`)
if (texts > 0 && texts < 20) {
  console.log(`  ⚠️  样本只有 ${texts} 条，每百条比率会被放大得很难看 —— 别拿它和别的样本比，先扫够量。`)
}

/* ── 基线：跨时间看漂移 ─────────────────────────────────── */

const BASELINE = pick('--baseline')
if (BASELINE) {
  const snapshot = {
    at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    sources: sessions,
    texts,
    per100: Object.fromEntries(PATTERNS.map((p) => [p.id, Number(per100(results.get(p.id) || 0).toFixed(2))])),
  }
  let prev = null
  try {
    prev = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  } catch {
    /* 没有就是第一次 */
  }
  if (prev && prev.per100) {
    console.log(`\n=== 和上次比（${prev.at}，${prev.texts} 条输出）===`)
    console.log('  看方向，不看绝对值：采样量不同，绝对数天然不等。')
    let moved = 0
    for (const p of PATTERNS) {
      const now = snapshot.per100[p.id] ?? 0
      const was = prev.per100[p.id] ?? 0
      const d = now - was
      const arrow = d > 0.3 ? '↑' : d < -0.3 ? '↓' : '='
      if (arrow !== '=') moved += 1
      console.log(`  ${arrow} [${p.id}] 每百条 ${was} → ${now}`)
    }
    if (moved === 0) console.log('\n  全部在 ±0.3 以内 —— 没有明显漂移。')
  } else {
    console.log(`\n  已记下基线：${BASELINE}（下次带同一个 --baseline 就能看漂移）`)
  }
  fs.writeFileSync(BASELINE, `${JSON.stringify(snapshot, null, 2)}\n`)
}
