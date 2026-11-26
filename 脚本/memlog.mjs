#!/usr/bin/env node
/**
 * memlog.mjs —— 记忆日志：每次改记忆 / 人格文件后追加一行。
 *
 * 为什么要有：git log 能查，但那是技术视角。这条日志回答的是
 * 「最近我动过自己哪些地方、为什么」，一条命令就能翻出来。
 * 而且「写一条」这个动作本身是一次确认——写着写着会发现「我其实没改清楚」。
 *
 * 天花板：主日志超过 MAX_LINES 行，把最旧的若干行移进
 *   `MEMORY-LOG-archive/YYYY-MM.md`（按每行自带的日期归档，归档不删）。
 *   裁剪在写入时自动发生，不依赖任何人的记性。
 *
 * 用法：
 *   node memlog.mjs "AGENTS.md · 加了「开工先看时间」 · 因为总在该收的时候不收"
 *   node memlog.mjs --list [n]       看最近 n 条（默认 20）
 *   node memlog.mjs --archive        手动强制归档一次
 *   node memlog.mjs --size           只看体积/行数
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const LOG = path.join(ROOT, 'MEMORY-LOG.md')
const ARCHIVE_DIR = path.join(ROOT, 'MEMORY-LOG-archive')

/** 主日志最多保留多少条记录 */
const MAX_LINES = 300
/** 超限时一次挪走多少条（留出余量，避免每加一条都裁剪） */
const CHUNK = 150
/** 记录区标题：裁剪只动它之后的行 */
const BODY_MARK = '## 记录'

const HEADER = `# 记忆日志

> 每次改记忆 / 人格文件后追加一行。
>
> 格式：\`- YYYY-MM-DD HH:MM · 文件 · 改了什么 · 为什么\`
>
> 天花板 ${MAX_LINES} 行，超了自动把最旧的 ${CHUNK} 行挪进 \`MEMORY-LOG-archive/YYYY-MM.md\`（归档不删）。

## 记录

`

function readLines() {
  if (!fs.existsSync(LOG)) {
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    fs.writeFileSync(LOG, HEADER, 'utf8')
  }
  return fs.readFileSync(LOG, 'utf8').split('\n')
}

/** 记录区起止：返回 [头部行, 记录行] */
function splitLines(lines) {
  const i = lines.findIndex((l) => l.trim() === BODY_MARK)
  if (i < 0) return { head: lines.slice(0, 1), body: lines.slice(1).filter((l) => l.trim()) }
  const head = lines.slice(0, i + 1)
  const body = lines.slice(i + 1).filter((l) => l.trim().startsWith('- '))
  return { head, body }
}

function writeLines(head, body) {
  fs.writeFileSync(LOG, [...head, '', ...body, ''].join('\n'), 'utf8')
}

/** 按行内日期 YYYY-MM 分组，追加到归档文件 */
function archiveRows(rows) {
  if (rows.length === 0) return []
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true })
  const buckets = new Map()
  for (const r of rows) {
    const m = r.match(/^-\s*(\d{4})-(\d{2})/)
    const key = m ? `${m[1]}-${m[2]}` : 'undated'
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(r)
  }
  const written = []
  for (const [key, list] of buckets) {
    const f = path.join(ARCHIVE_DIR, `${key}.md`)
    const exists = fs.existsSync(f)
    const text = (exists ? fs.readFileSync(f, 'utf8') : `# 记忆日志归档 ${key}\n\n`) + list.join('\n') + '\n'
    fs.writeFileSync(f, text, 'utf8')
    written.push(`${key}(${list.length} 条)`)
  }
  return written
}

/** 超限就裁：把最旧的 CHUNK 条挪进归档 */
function trim(head, body) {
  if (body.length <= MAX_LINES) return { body, moved: [] }
  const moved = body.slice(0, CHUNK)
  const kept = body.slice(CHUNK)
  const written = archiveRows(moved)
  writeLines(head, kept)
  return { body: kept, moved: written }
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const argv = process.argv.slice(2)
const cmd = argv[0]

if (!cmd) {
  console.error('用法：node memlog.mjs "文件 · 改了什么 · 为什么"  |  --list [n]  |  --archive  |  --size')
  process.exit(2)
}

const { head, body } = splitLines(readLines())

if (cmd === '--list') {
  const n = Number(argv[1]) || 20
  console.log(`记忆日志：${body.length} 条（显示最近 ${Math.min(n, body.length)} 条）`)
  for (const l of body.slice(-n)) console.log(l)
  process.exit(0)
}

if (cmd === '--size') {
  const kb = (fs.statSync(LOG).size / 1024).toFixed(1)
  console.log(`${kb} KB / ${body.length} 条（上限 ${MAX_LINES} 条）`)
  process.exit(0)
}

if (cmd === '--archive') {
  const { moved } = trim(head, body)
  console.log(moved.length ? `已归档：${moved.join('、')}` : `没到 ${MAX_LINES} 条，不用归档`)
  process.exit(0)
}

// 追加一条
const text = argv.join(' ').trim()
if (text.length < 4) {
  console.error('内容太短。格式：文件 · 改了什么 · 为什么')
  process.exit(2)
}
const row = `- ${stamp()} · ${text}`
const nextBody = [...body, row]
const { moved } = trim(head, nextBody)
writeLines(head, moved.length ? nextBody.slice(CHUNK) : nextBody)
console.log(`已记：${row}`)
if (moved.length) console.log(`（超 ${MAX_LINES} 条，已归档最旧的：${moved.join('、')}）`)
