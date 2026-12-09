/**
 * L2 场景相关性召回（BM25）的判据。
 *
 * 背景：`<tdai_recalled_L2_scene_index>` 原来是「`/v3/scenario/ls` 原始顺序前 3 条」——
 * 而那个接口**不排序**（MemoryCore `v2-router.ts` 的 handleScenarioLs 直接返回
 * `listObjects` 的顺序），所以"前 3 条"本质是任意的。改成客户端 BM25 选 Top-K 之后，
 * 这个文件锁住四件事：
 *
 *   1. 分词口径（中文二元组 / 英文小写词 / 标点丢弃）—— 改它等于改召回效果，
 *      不能悄悄改；
 *   2. **长度偏置回归**：268 字符的短块与 8,530 字符的长块同场竞争时，长块不因"长"
 *      被系统性压低、也不因"话多"霸榜。夹具用四类真实风格文档（兴趣 / 健康 / 技术 /
 *      财务）× 五组中文查询，Top-1 必须全对。b=0.75 的归一化已经够用，实测 b=0.9
 *      与"段级取最大分"都没有更好（后者五问错三问），所以这里同时钉住"不做段级切分"；
 *   3. 相对分差闸门与"零分不填充"：BM25 原始分跨 query 不可比，绝对阈值没有意义；
 *   4. 预算装箱**不切断条目**：超预算整条跳过，但第一名无条件保留。
 *
 * 运行：node test/l2-recall.test.mjs
 */
import assert from 'node:assert'
import { tokenize, buildIndex, search } from '../lib/bm25.mjs'
import { rankL2Entries, DEFAULT_L2_LIMIT } from '../lib/l2-recall.mjs'

// ── 1) 分词 ────────────────────────────────────────────────────────────────
assert.deepEqual(tokenize('睡眠数据'), ['睡眠', '眠数', '数据'], '中文按二元组切（连续汉字段）')
assert.deepEqual(tokenize('睡'), ['睡'], '单字汉字段退回一元（否则整段查不到）')
assert.deepEqual(tokenize('BM25 召回 v0.9'), ['bm25', '召回', 'v0'], '英文/数字小写化，单字符片段（"9"）丢弃')
assert.deepEqual(tokenize('，。！？ \n\t'), [], '标点与空白不产生词')
assert.deepEqual(tokenize(''), [], '空串返回空数组（不抛）')
assert.deepEqual(tokenize(null), [], 'null 不抛')

// ── 2) 打分：倒排只回命中，同分按原下标 ──────────────────────────────────────
{
  const idx = buildIndex([{ text: '睡眠 睡眠' }, { text: '摄影' }, { text: '睡眠' }])
  assert.equal(idx.n, 3, 'N = 文档数')
  const hits = search(idx, '睡眠')
  assert.deepEqual(hits.map((h) => h.docId), [0, 2], '未命中的文档不出现在结果里')
  assert.ok(hits[0].score > hits[1].score, 'tf 高的分高')
  assert.deepEqual(search(idx, 'zzz'), [], '零命中返回空数组')
  const tie = search(buildIndex([{ text: '账本' }, { text: '账本' }]), '账本')
  assert.deepEqual(tie.map((h) => h.docId), [0, 1], '同分按原下标升序（结果可复现）')
}

// ── 3) 长度偏置回归：四类真实风格文档 × 五组查询 ─────────────────────────────
//
// 长度刻意拉到 88 / 570 / 3,319 / 186 字符（**摘要**字符数，实测；不含路径片段），
// 覆盖"短而准"与"长而杂"两端。技术块里还故意塞了一句「他睡眠不足、也提过摄影」，
// 用来验证它不会靠一句顺便的话抢走健康 / 摄影两问的第一名。
const ENTRIES = [
  {
    path: '个人兴趣-摄影与数码消费.md',
    summary: '用户想入门摄影，真正目的是借约人拍照作社交抓手、重建社交；已购入 vivo X500 Pro Max，'
      + '国庆拟用新机为84岁爷爷拍照；婚礼上帮多人拍照获当场夸赞，自称半个摄影师。',
  },
  {
    path: '个人健康-睡眠与身心状态.md',
    summary: '31岁深圳程序员，纯睡4小时57分、入睡02:31、晚睡逾七年；手表到手机段空跑导致断流，'
      .concat('106小时后补回2夜；TSH 5.565 与体检七项只留事实备查；告警已装、采集双档、上传每日4次。').repeat(6),
  },
  {
    path: '技术开发-记忆插件项目.md',
    summary: 'L2 场景块蒸馏与写回：四章组织，压缩率96.9%；v2-router 回滚链是断的；注入块体积 353 字节，'
      .concat('预算上界 500；测试用 prompt-budget 断言；调用链走 assemble waterfall。').repeat(30)
      + ' 顺带记一句：他睡眠不足、也提过摄影。',
  },
  {
    path: '个人财务-账本与投资.md',
    summary: '年账：存 63.45 万、投资 −62.05 万，权益占比 56.1%；07709 一价 12.17 清仓亏 4.18 万。'.repeat(3),
  },
]
const CASES = [
  ['睡眠 手表 数据断流', '个人健康-睡眠与身心状态.md'],
  ['摄影 手机 社交', '个人兴趣-摄影与数码消费.md'],
  ['投资收益 账本 清仓', '个人财务-账本与投资.md'],
  ['插件 召回 注入块 预算', '技术开发-记忆插件项目.md'],
  ['体检 指标 TSH', '个人健康-睡眠与身心状态.md'],
]
for (const [query, expected] of CASES) {
  const result = rankL2Entries(ENTRIES, query, { limit: 3, budgetChars: 0 })
  assert.equal(result.mode, 'ranked', `「${query}」应走排序路径`)
  assert.equal(result.entries[0].path, expected,
    `「${query}」Top-1 判错：长块不因长度被系统性压低，也不该靠一句顺便的话抢榜`)
}

// b 不调参的依据：0.9 与 0.75 在这五问上必须给出**完全相同**的排序。
// （可复现的完整对比见 `test/eval/bm25-params.mjs`，那里同时验了“不做段落切分”。）
const rankWith = (query, b) => {
  const toDoc = (entry) => {
    const bare = entry.path.replace(/\.md$/, '')
    return { text: `${bare} ${bare} ${bare} ${entry.summary}` }
  }
  return search(buildIndex(ENTRIES.map(toDoc)), query, { b }).map((hit) => ENTRIES[hit.docId].path)
}
for (const [query] of CASES) {
  assert.deepEqual(rankWith(query, 0.9), rankWith(query, 0.75),
    `「${query}」在 b=0.75 / b=0.9 下的排序必须一致，否则“不调参”这个决定不成立`)
}

// ── 4) 相对分差闸门 + 零分不填充 ────────────────────────────────────────────
{
  // 「摄影 手机 社交」下技术块只靠"也提过摄影"拿到弱分（约为最高分的 11%）：0.5 的闸门
  // 应把它挡掉，0 的闸门应放它进来。两个方向都断，闸门才算真的接了线。
  const strict = rankL2Entries(ENTRIES, '摄影 手机 社交', { limit: 3, minRatio: 0.5, budgetChars: 0 })
  assert.equal(strict.entries[0].path, '个人兴趣-摄影与数码消费.md')
  assert.ok(!strict.entries.some((e) => e.path === '技术开发-记忆插件项目.md'),
    '闸门抬高后，只靠一句顺带提及的弱命中被挡掉')

  const loose = rankL2Entries(ENTRIES, '摄影 手机 社交', { limit: 3, minRatio: 0, budgetChars: 0 })
  assert.ok(loose.entries.some((e) => e.path === '技术开发-记忆插件项目.md'),
    '闸门清零后同一条弱命中又进来（说明闸门是唯一变量，不是别的过滤）')
  assert.ok(loose.entries.length > strict.entries.length, '闸门放宽后可注入的条目变多')

  // 零命中：不拿零分条凑数，而是整块退回原顺序前 K（保底，避免模型以为没有 L2）。
  const miss = rankL2Entries(ENTRIES, 'zzzzzz', { limit: 2, budgetChars: 0 })
  assert.equal(miss.mode, 'fallback', '零命中要标成 fallback（供日志观测）')
  assert.deepEqual(miss.entries.map((e) => e.path), ENTRIES.slice(0, 2).map((e) => e.path),
    '零命中退回原顺序前 K，而不是留空块')
  assert.deepEqual(miss.scores, [0, 0], 'fallback 的分数是全 0')
}

// ── 5) 预算装箱：整条跳过，第一名豁免 ───────────────────────────────────────
{
  const docs = [
    { path: 'a-技术块.md', summary: 'x'.repeat(900) },
    { path: 'b-小.md', summary: 'y'.repeat(300) },
    { path: 'c-小.md', summary: 'z'.repeat(300) },
  ]
  const packed = rankL2Entries(docs, 'x', { limit: 3, minRatio: 0, budgetChars: 1000 })
  assert.deepEqual(packed.entries.map((e) => e.path), ['a-技术块.md'], '预算装不下时整条跳过，不切半句')
  assert.equal(packed.dropped, 2, 'dropped 要能报出被预算挡掉的条数')

  const unlimited = rankL2Entries(docs, 'x', { limit: 3, minRatio: 0, budgetChars: 0 })
  assert.equal(unlimited.entries.length, 3, 'budgetChars=0 = 不限')
  assert.equal(unlimited.dropped, 0)

  // 第一名自己就超预算：仍必须完整保留（否则最相关的那条反而消失）。
  const huge = [{ path: 'big.md', summary: 'w'.repeat(9000) }, { path: 'small.md', summary: 'w' }]
  const kept = rankL2Entries(huge, 'w', { limit: 2, minRatio: 0, budgetChars: 1000 })
  assert.deepEqual(kept.entries.map((e) => e.path), ['big.md'], '第一名无条件保留，之后装不下的整条跳过')
}

// ── 6) 退化与边界 ──────────────────────────────────────────────────────────
{
  assert.deepEqual(rankL2Entries([], 'x').entries, [], '无候选返回空')
  assert.deepEqual(rankL2Entries(ENTRIES, '睡眠', { limit: 0 }).entries, [], 'limit=0 返回空')

  const all = rankL2Entries(ENTRIES, '睡眠 摄影 账本 插件', { limit: 99, minRatio: 0, budgetChars: 0 })
  assert.ok(all.entries.length <= ENTRIES.length, 'K > N 时最多给 N 条')

  const empty = rankL2Entries(ENTRIES, '', { limit: 2, budgetChars: 0 })
  assert.equal(empty.mode, 'fallback', '空 query 走原顺序保底')
  assert.equal(empty.entries.length, 2)

  const dup = rankL2Entries([{ path: 'a.md', summary: '睡眠' }, { path: 'a.md', summary: '摄影' }], '摄影')
  assert.equal(dup.entries.length, 1, '同 path 去重（单一真相源）')

  // 路径本身是强线索：摘要里一个关键词都没有，但路径命中，仍应进 Top-K。
  const byPath = rankL2Entries([
    { path: '个人健康-睡眠与身心状态.md', summary: '正文不含查询词' },
    { path: '无关键词-其他块.md', summary: '正文不含查询词' },
  ], '睡眠', { limit: 2, budgetChars: 0 })
  assert.equal(byPath.entries[0].path, '个人健康-睡眠与身心状态.md', '路径权重：话题名命中要算分')

  assert.equal(DEFAULT_L2_LIMIT, 3, '默认条数 3 与配置默认值一致')

  // 索引缓存：同一个**数组**第二次调用必须复用（否则每轮重建倒排，验收就提过这一点）。
  // 证据用行为倒推：原地改数组内容后结果不变（= 吃的是缓存），换新数组才生效。
  // 这也是 corpusFor 的契约：资产数组在会话内不改写，要改就换数组。
  const cached = [{ path: 'a.md', summary: '睡眠' }]
  const before = rankL2Entries(cached, '睡眠', { limit: 1, budgetChars: 0 })
  cached[0].summary = '账本'
  const afterMutate = rankL2Entries(cached, '睡眠', { limit: 1, budgetChars: 0 })
  assert.equal(afterMutate.mode, 'ranked', '同一数组复用缓存索引（原地改内容不会生效）')
  assert.deepEqual(afterMutate.entries, before.entries)
  const fresh = rankL2Entries([{ path: 'a.md', summary: '账本' }], '睡眠', { limit: 1, budgetChars: 0 })
  assert.equal(fresh.mode, 'fallback', '换新数组就重建索引，新内容生效')
}

console.log('l2 recall tests passed: 分词口径 / 倒排与同分稳定 / 长度偏置回归(5/5) / 相对分差闸门 / 零分不填充 / 预算装箱(第一名豁免) / 去重与边界')
