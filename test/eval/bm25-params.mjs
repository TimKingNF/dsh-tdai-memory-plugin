/**
 * BM25 参数选择的**可复现**依据（手工跑，不进 `npm test`）。
 *
 * 用途：证明 `lib/l2-recall.mjs` 那三个决定不是拍脑袋——
 *   1. `b=0.75` 与 `b=0.9` 在四类文档 × 五组查询上排序**逐条一致** ⇒ 不调 b；
 *   2. 「段级取最大分」（max-pooling over passages）**更差** ⇒ 不做段落切分；
 *   3. 长块（3,319 字符）不会靠「顺便提一句」抢走短块的问题 ⇒ 长度归一化够用。
 *
 * 运行：node test/eval/bm25-params.mjs
 *
 * 注意：这是**合成语料**（四段真实风格文本拼到目标长度），不是本机真实 22 个场景。
 * 真实语料上的 Top-1 准确性仍需上线后抽查——本脚本只负责回答「参数有没有选错」。
 */
import assert from 'node:assert'
import { buildIndex, search, tokenize } from '../../lib/bm25.mjs'

// 四类文档：兴趣（短而准）/ 健康（中）/ 技术（长而杂）/ 财务（中）
const DOCS = [
  {
    key: '个人兴趣-摄影与数码消费.md',
    summary: '用户想入门摄影，真正目的是借约人拍照作社交抓手、重建社交；已购入 vivo X500 Pro Max，'
      + '国庆拟用新机为84岁爷爷拍照；婚礼上帮多人拍照获当场夸赞，自称半个摄影师。',
  },
  {
    key: '个人健康-睡眠与身心状态.md',
    summary: '31岁深圳程序员，纯睡4小时57分、入睡02:31、晚睡逾七年；手表到手机段空跑导致断流，'
      .concat('106小时后补回2夜；TSH 5.565 与体检七项只留事实备查；告警已装、采集双档、上传每日4次。').repeat(6),
  },
  {
    key: '技术开发-记忆插件项目.md',
    summary: 'L2 场景块蒸馏与写回：四章组织，压缩率96.9%；v2-router 回滚链是断的；注入块体积 353 字节，'
      .concat('预算上界 500；测试用 prompt-budget 断言；调用链走 assemble waterfall。').repeat(30)
      + ' 顺带记一句：他睡眠不足、也提过摄影。',
  },
  {
    key: '个人财务-账本与投资.md',
    summary: '年账：存 63.45 万、投资 −62.05 万，权益占比 56.1%；07709 一价 12.17 清仓亏 4.18 万。'.repeat(3),
  },
]

// 期望 Top-1（人工判定：这五问的真相关块是谁）
const CASES = [
  ['睡眠 手表 数据断流', '个人健康-睡眠与身心状态.md'],
  ['摄影 手机 社交', '个人兴趣-摄影与数码消费.md'],
  ['投资收益 账本 清仓', '个人财务-账本与投资.md'],
  ['插件 召回 注入块 预算', '技术开发-记忆插件项目.md'],
  ['体检 指标 TSH', '个人健康-睡眠与身心状态.md'],
]

/** 与 lib/l2-recall.mjs 同形的文档文本：path 词 ×3 + summary。 */
const docText = (doc) => {
  const bare = doc.key.replace(/\.md$/, '')
  return `${bare} ${bare} ${bare} ${doc.summary}`
}

function rankFull(query, b, leadChars = 0) {
  const docs = DOCS.map((doc) => ({ text: leadChars ? docText(doc).slice(0, leadChars) : docText(doc) }))
  const hits = search(buildIndex(docs), query, { b })
  return hits.map((hit) => DOCS[hit.docId].key)
}

/** 段级 max-pooling：切段、各段单独建索引、取最高分。 */
function rankPassage(query) {
  const split = (text) => text.split(/\n|(?<=[；。])/).map((s) => s.trim()).filter((s) => s.length > 8)
  const best = DOCS.map((doc) => {
    const passages = split(docText(doc))
    const hits = search(buildIndex(passages.map((text) => ({ text }))), query)
    return hits.length > 0 ? hits[0].score : 0
  })
  return best.map((score, i) => [score, DOCS[i].key]).sort((a, b) => b[0] - a[0]).map(([, key]) => key)
}

const top1 = (rank) => rank[0]
const accuracy = (rankFn) => CASES.filter(([query, expected]) => top1(rankFn(query)) === expected).length

console.log('语料（摘要字符数，实测）：')
for (const doc of DOCS) console.log(`  ${String(doc.summary.length).padStart(5)}  ${doc.key}  (tokens=${tokenize(doc.summary).length})`)

const variants = [
  ['全量 b=0.75', (q) => rankFull(q, 0.75)],
  ['全量 b=0.9', (q) => rankFull(q, 0.9)],
  ['截前 600 字符 b=0.75', (q) => rankFull(q, 0.75, 600)],
  ['段级 max-pooling', (q) => rankPassage(q)],
]

console.log('\nTop-1 结果：')
const table = {}
for (const [name, fn] of variants) {
  const rows = CASES.map(([query]) => top1(fn(query)).replace('.md', ''))
  table[name] = rows
  console.log(`  ${name.padEnd(22)} ${rows.map((r) => r.slice(0, 6)).join(' | ')}  → 命中 ${accuracy(fn)}/5`)
}

// ── 两条结论由断言钉住（改了参数再跑这个脚本就会红）────────────────────────────
assert.deepEqual(table['全量 b=0.9'], table['全量 b=0.75'],
  'b=0.75 与 b=0.9 的排序必须逐条一致，否则“不调参”这个决定就不成立了')

const passageAccuracy = accuracy((q) => rankPassage(q))
const fullAccuracy = accuracy((q) => rankFull(q, 0.75))
assert.ok(passageAccuracy < fullAccuracy,
  `段级 max-pooling 必须更差（实测 ${passageAccuracy}/5 vs 全量 ${fullAccuracy}/5），否则“不做段落切分”无据`)

console.log('\n结论成立：b 不用调；不做段落切分。')
