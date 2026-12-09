/**
 * BM25 检索（纯函数、零依赖、无 IO）。
 *
 * ── 为什么在客户端自己算 ────────────────────────────────────────────────────
 *
 * `/v3/scenario/ls` 一次返回**全部** L2 条目（无分页，见 MemoryCore 的
 * `v2-router.ts` handleScenarioLs），而服务端不对 L2 做相关性检索（L2 只按 path 读）。
 * 所以"在这 N 条里挑最相关的 K 条"只能在客户端做 —— 数据已经全在手里，不值得为它
 * 加一次往返，也不值得引向量化。
 *
 * ── 分词：中文二元组，英文小写词 ────────────────────────────────────────────
 *
 * 本插件只有 schemastery 一个依赖，不能引 jieba。中文按**连续汉字段取二元组**
 * （「睡眠数据」→ 睡眠/眠数/数据），单字段取一元；ASCII/数字段取长度 ≥2 的小写词。
 * 二元组是中文无词典检索的标准退路：召回够用，代价是索引比词表大。
 *
 * ── 参数为什么是标准的 k1=1.2 / b=0.75 ──────────────────────────────────────
 *
 * 担心过"L2 摘要长度极不均（268 字符 vs 8,530 字符）会系统性压低长块"，实测否掉了：
 * 长度归一化（b）已经把长块拉回合理区间，且 b=0.75 与 b=0.9 在四类文档 × 五组中文
 * 查询上给出**逐条一致**的排序。所以不调参、不留调参口实（见 test/l2-recall.test.mjs
 * 的长度偏置回归用例）。同一次实测还否掉了"段级取最大分"：短段落靠高 idf 抢分，
 * 五问里三问判错。
 */

/** 汉字与全角标点区分：只把 CJK 统一表意文字当"汉字段"。 */
const CJK_RUN = /[\u4e00-\u9fff]+|[A-Za-z0-9]+/g

/** ASCII 词的最短长度：单字母（`a` / `X`）几乎全是噪声，不进词表。 */
const ASCII_MIN = 2

/**
 * 把一段文本切成检索词。
 *
 * 不做停用词表：中文停用词（的/了/是）在二元组里本来就会被大量条目摊薄，
 * 加表只会让调参变成玄学。
 *
 * @param {string} text
 * @returns {string[]} 词序列（保留重复，供 tf 统计）
 */
export function tokenize(text) {
  const tokens = []
  const runs = String(text ?? '').toLowerCase().match(CJK_RUN)
  if (!runs) return tokens
  for (const run of runs) {
    if (!/^\d+$/.test(run[0]) && /[\u4e00-\u9fff]/.test(run[0])) {
      if (run.length === 1) tokens.push(run)
      else for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
    } else if (run.length >= ASCII_MIN) {
      tokens.push(run)
    }
  }
  return tokens
}

/**
 * 建倒排索引。
 *
 * @param {Array<{ key?: string, text: string }>} docs
 * @returns {{ n: number, avgdl: number, lens: number[], df: Map<string, number>,
 *   postings: Map<string, Map<number, number>> }}
 */
export function buildIndex(docs) {
  const list = Array.isArray(docs) ? docs : []
  const postings = new Map()
  const lens = []
  list.forEach((doc, id) => {
    const tokens = tokenize(doc?.text)
    lens.push(tokens.length)
    const tf = new Map()
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    for (const [token, count] of tf) {
      let bucket = postings.get(token)
      if (!bucket) postings.set(token, (bucket = new Map()))
      bucket.set(id, count)
    }
  })
  const n = list.length
  const avgdl = n > 0 ? lens.reduce((sum, len) => sum + len, 0) / n : 0
  const df = new Map()
  for (const [token, bucket] of postings) df.set(token, bucket.size)
  return { n, avgdl: avgdl || 1, lens, df, postings }
}

/**
 * 打分并排序。
 *
 * 只遍历倒排里命中的文档 —— 没有任何 query 词的文档不会出现在结果里（分数恒 0），
 * 这正好是"零分不注入"的实现基础，不用另外扫一遍全量。
 *
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} query
 * @param {{ k1?: number, b?: number }} [options]
 * @returns {Array<{ docId: number, score: number }>} 分数降序；同分按原下标升序
 */
export function search(index, query, options = {}) {
  const k1 = Number.isFinite(options.k1) ? options.k1 : 1.2
  const b = Number.isFinite(options.b) ? options.b : 0.75
  if (!index || index.n === 0) return []
  const queryTokens = new Set(tokenize(query))
  if (queryTokens.size === 0) return []

  const acc = new Map()
  for (const token of queryTokens) {
    const bucket = index.postings.get(token)
    if (!bucket) continue
    const dfToken = index.df.get(token) ?? 0
    const idf = Math.log(1 + (index.n - dfToken + 0.5) / (dfToken + 0.5))
    for (const [docId, tf] of bucket) {
      const dl = index.lens[docId] ?? 0
      const norm = k1 * (1 - b + b * (dl / index.avgdl))
      acc.set(docId, (acc.get(docId) ?? 0) + (idf * tf * (k1 + 1)) / (tf + norm))
    }
  }
  return [...acc]
    .map(([docId, score]) => ({ docId, score }))
    .sort((a, b2) => (b2.score - a.score) || (a.docId - b2.docId))
}
