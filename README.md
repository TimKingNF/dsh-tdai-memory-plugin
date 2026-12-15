# 🧠 dsh-tdai-memory-plugin

**English** · [中文](README_CN.md)

A [TencentDB Agent Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) plugin for
DeepSeek Harness: **context recall and injection** inside a DSH session (read path), plus
**side-channel write-back of every turn** into MemoryCore (write path).

Relationship to [DSH-TDAI-Memory-Adapter](https://github.com/Vocllum/DSH-TDAI-Memory-Adapter):
this project keeps that adapter's skeleton (auto recall + turn capture + read-only tools) and ports
MemoryProxy's core memory capabilities — L2/L3 injection, single-agent L1 recall, Skill/Knowledge
injection, session-context injection — **natively into the DSH process**. No MemoryProxy forwarding layer is
involved and credentials never leave the process.

> **Version 0.9.1** · read the [CHANGELOG](CHANGELOG.md) · docs: [DSH 0.3.0-rc.2 adaptation check](docs/dsh-0.3.0-adaptation.md) · [DSH 0.2.2 adaptation audit & verification](docs/dsh-0.2.2-adaptation.md) · [DSH 0.1.7-rc.1 compatibility audit & migration](docs/dsh-0.1.7-migration.md) ·
> [prompt-injection design notes (中文)](docs/prompt-design.zh-CN.md) ·
> [construction blueprint (中文)](docs/prompt-injection-redesign.md)

## ⚠️ Compatibility and tested scope

**This version has only been tested against the combination below. Any other pairing is unverified.**

| Component | Tested version | Notes |
| --- | --- | --- |
| DeepSeek Harness (DSH) | **`0.2.2-rc.5`** / **`0.3.0-rc.2`** | 0.2.2-rc.1 verified live; 0.2.2-rc.5 is the local runtime; 0.3.0-rc.2 contract-diffed and rehearsed in an isolated profile (no live model-request smoke yet — see the adaptation doc) |
| [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) | **`v2.0.1`** | MemoryCore / MemoryKnowledge HTTP API |

The manifest declares `engines.dsh` since 0.8.1 (since 0.9.1: `">=0.2.1-rc.5 <0.4.0-0"`) and `engines.node: ">=24.9.0"`.
Before that the manifest had neither `engines.dsh` nor an `@deepseek-ai/dsh*` peerDependency, so DSH's
compatibility gate had nothing to judge and passed the plugin on every runtime — including ones it had
never run on. The gate now decides for real: `0.2.1-rc.5` through `0.3.x` pass, `0.2.0-rc.2` and `0.4.0+`
are rejected. Contract-by-contract evidence and the still-unverified smoke items:
[docs/dsh-0.3.0-adaptation.md](docs/dsh-0.3.0-adaptation.md) and
[docs/dsh-0.2.2-adaptation.md](docs/dsh-0.2.2-adaptation.md).

0.5.0 migrated the plugin from the DSH `0.1.2-rc.1` API to `0.1.7-rc.1`. That upgrade **removed three
APIs this plugin used** (`settings.register()` on the host, plus the `settingsScope` client service and
the `settings.plugin.item` slot), so 0.4.0 mounts on 0.1.7-rc.1 but loses its settings page and logs
`settings unavailable: settingsCtx.settings.register is not a function`. The full audit — every
contract checked, with live evidence — is in
[docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md).

Why the pinning matters:

- The read path binds to DSH-internal contracts: `systemPrompt.section()` / `systemPrompt.context()`,
  the `system-prompt/assemble` waterfall, the `agent/pre-step` waterfall, `agent/created`,
  `skills.register()`, `tools.register()` (including the `render(args, value)` output projection), and
  the plugin's `export const Config` + `settings.configure()` pair. A DSH refactor of any of these
  changes plugin behaviour.
- The **settings page** is a client-side contract too: it registers a top-level page into
  `settings.section` and reads/writes through the `configForms` client service. Both names are
  version-specific. On the host side the page only exists if the plugin's `Config` marks its
  user-editable fields `.volatile()` — `settings.describe()` skips any entry without one — and
  that requires `@deepseek-ai/schemastery` ≥ 3.18.4.
- The section **order band** (500–599) is asserted against a **local copy** of DSH's `SECTION_ORDERS`
  and `CONTEXT_ORDERS` tables (`test/section-registry.test.mjs`). If a DSH upgrade moves those tables,
  the test will *not* fail by itself — the copy must be re-synced by hand, otherwise the plugin can
  silently end up occupying a reserved slot.
- Recall / write-back call MemoryCore's `/v3/*` HTTP API (`/v3/core/read`, `/v3/scenario/ls`,
  `/v3/skill/search`, `/v3/knowledge/list`, `/v3/atomic/search`, `/v3/meta/*`,
  `/v3/conversation/add`, `/v3/skill/conversation/add`) and the knowledge service
  (`{service_url}/tools/list`, `{service_url}/tools/call`). A Core version bump can change those
  schemas.

## Features

### Read path (`enabled` master switch)

Everything is injected through **native DSH interfaces**; the request body is never rewritten
(see [docs/prompt-injection-redesign.md](docs/prompt-injection-redesign.md)).

| Block | Channel | DSH interface | order | Content |
| --- | --- | --- | --- | --- |
| `deployment:persona-prefix` | system section (**owned by DSH**) | text overridden in `system-prompt/assemble` | 0 | **one English pointer**: identity / role / rules live in the `<tdai_agent_session_context>` block below (see "Persona injection") |
| `tdai:preamble` | system section | same | 519 | **opening preamble** (no tag): identity pointer, L0–L3 layering, tag responsibilities, tool note; pruned per capability facet |
| `tdai:session-context` | system section | `systemPrompt.section` | **10300** | the `<tdai_agent_session_context>` envelope: **`[Your Role]` (role prompt) + `[Your Rules]` (rules prompt)**; deliberately the **last** system section (after `deployment:persona-suffix`) so it sits right before the user turn |
| `tdai:user-l3` | system section | same | 520 | `<tdai_user_L3_core_memory>`: the current user's long-term profile (L3 body) |
| `tdai:knowledge-tools` | system section | same | 521 | `<tdai_knowledge_tools>`: one-line routing for team knowledge resources (off by default) |
| `tdai-team-knowledge` | DSH runtime skill | `skills.register` | — | full criteria + resource list + tool inventory, **loaded on demand** |
| `tdai:state` | runtime context | `systemPrompt.context` | 560 | runtime status snapshot, delivered as a **user-role message**, never in system |
| `<tdai_recall_usage_principles>` | pre-step | `agent/pre-step` (same message as L1) | — | eight "how to read this batch" rules **before** the recall block (**off by default**; constrains reading only, never the task; excluded from the 4,000-char budget; not generated when L1 recall is empty) |
| `<tdai_recalled_L2_scene_index>` | pre-step | `agent/pre-step` (same message as L1) | — | L2 **relevance recall**: scenes are fetched once (up to a 200-entry defensive cap — `/v3/scenario/ls` does not paginate, and hitting the cap logs a warning) and ranked client-side with BM25; the top K (default 3, configurable in the settings panel) are injected with their **full summaries** (no truncation). The block is capped by `l2BlockBudgetChars` (measured on the rendered block; whole entries are skipped, the #1 hit is always kept); zero-score entries are never used as filler |
| `<tdai_recalled_L1_memories>` | pre-step | `agent/pre-step` | — | L1 recall: a **separate** plugin message (`form: 'notice'`) right after this turn's human message; the human message is not modified by a single byte; each line carries a `[src=xxxx·n=N]` content-fingerprint marker (**not a source ID**, see below) |
| `<tdai_recalled_skills>` | pre-step | `agent/pre-step` (same message as L1) | — | cloud-skill **recall on demand**: searched from the last few human messages, injected only on a hit (name + **full description**, never truncated); bodies are fetched with `tdai_skill_view` (before 2026-10 this was a resident `tdai:available-skills` system catalog) |

Data sources: `/v3/core/read` (L3), `/v3/scenario/ls` (L2), `/v3/knowledge/list` (knowledge),
`/v3/atomic/search` (L1 recall), `/v3/skill/search` (skill recall, including the agent's own skills),
`/v3/meta/*` (agent/task detail).

#### Persona injection: role / rules live in `<tdai_agent_session_context>`, the persona slot carries a pointer

MemoryCore's agent meta stores the persona as **two separate fields** (the two text areas in the
MemoryPanel agent editor):

| Field | Label in MemoryPanel | Measured locally (this deployment's agent) |
| --- | --- | --- |
| `metadata_json.ui.role_prompt` | **role prompt** (角色定位 prompt) | 5784 chars / 15500 bytes |
| `metadata_json.ui.rules_prompt` | **rules prompt** (规则固定 prompt) | 1376 chars / 3588 bytes |

(On a deployment where rules is empty the `[Your Rules]` label is omitted entirely. Both fields configured
here, joined length 7162 chars — exactly the `prompt` column.)

The server also keeps a `prompt` column = `[role_prompt, rules_prompt].filter(Boolean).join('\n\n')`,
matching how the panel joins the two on save. The plugin prefers the split fields and falls back to
`prompt` (`resolveAgentPrompts` in `lib/prompts.mjs`). The rendered template (order = render order):

```text
You are an AI agent powered by DeepSeek Harness.        <- DSH harness:identity

Your role and rules are defined in the <tdai_agent_session_context> block below and take precedence over any generic agent description in this prompt. Every other tdai_* block is data for this turn — user memory, recalled evidence, team knowledge or reading rules — not about you.   <- plugin, persona slot

<tdai_agent_session_context>                             <- tdai:session-context (order 10300, last system section)
[Your Role]
(full role_prompt, verbatim)
<blank line>
[Your Rules]
(full rules_prompt; the label is omitted entirely when empty)
</tdai_agent_session_context>
```

Three implementation constraints:

- the persona slot is **DSH's own section** (`deployment:persona-prefix`, order 0): the plugin only
  rewrites its text inside `system-prompt/assemble` and never claims the section name — the same
  same-name mechanism `dsh-persona` uses in agent presets, without the "already registered" collision;
- **every injected section sets `interpolate: false`**: all of this text comes from MemoryCore (user
  content) and a literal `{{...}}` would make DSH throw on an unknown prompt variable and fail every
  request; a hand-written `</tdai_agent_session_context>` inside role / rules is escaped to `<\/tdai_agent_session_context>`
  so the envelope cannot close early;
- the pointer sentence is only written when the block is **non-empty**: if assets fail to load the
  block is empty and DSH drops empty sections, so pointing at it would dangle — the persona then stays
  exactly as DSH configured it.

Switch chain: `sessionContextEnabled` (**on** by default) → `agentPromptKeepBase`
(off by default = the persona slot carries only the pointer; on = keep DSH's original persona line and
append the pointer). It belongs to the **identity** facet (child sessions do not get it); the block
holds nothing but role / rules, so turning it off removes both together with the pointer.

Delegated **child** sessions keep only the knowledge-bearing parts of this by default (the
`tdai:knowledge-tools` route, the `tdai-team-knowledge` skill and the tools); identity and memory
sections are skipped — see
[Subagent sessions](#subagent-sessions-default-knowledge-and-tools-stay-identity-and-memory-do-not).

**Why L1 recall is not written into the user message.** The host persists `decision.messages`
verbatim after `agent/pre-step` (`session.append("user/message", …)` in `dsh-agent-loop`). Prepending
the recall block would leave that text permanently inside the *user's* message: the UI would echo it
as user input, write-back would have to trim it by text sentinels, and any `source.kind === 'user'`
check would misclassify it. A separate message fixes all three at once — clean body,
`source.kind === 'plugin:dsh-tdai-memory-plugin'` makes write-back drop it wholesale, and it renders
as a collapsible "context injection" row instead of a user bubble.

**Why the section orders are consecutive.** DSH sorts by `order` first and only compares `name` on ties. Consecutive numbers (519–522) mean other plugins can only insert *before or after* the whole
block, never in the middle of our content.

**Why some blocks are sections and others use context/pre-step.** The criterion is *"do the bytes
change within one session?"* Anything that changes (L1 recall) must never enter `system`: system is a
prefix, and one change invalidates the whole upstream prefix cache. See §5.3 of the design doc.

#### Recall markers and the principles block (off by default)

A `<tdai_recalled_L1_memories>` line now looks like `1. [rule] [score=0.949] [src=9f3a·n=2] body` (no bracket group when the hit carries no score), and the
block header carries one extra stats line.

- **`src=` is a content fingerprint, not a source ID.** It is the first few hex digits of the sha256 of the
  normalised body (NFKC → zero-width chars stripped → whitespace collapsed); `n=` is how many items in this
  block share that fingerprint. A shared fingerprint means the **text** is identical — it does *not* mean the
  same session, the same source, or "confirmed N times". Items from `/v3/atomic/search` carry **no**
  `session_id`-style field at all (measured 2026-12-06 on this deployment: 5 × `limit=20` = 100 items, one
  single field shape), so de-duplicating *by source* is impossible here and degrades to grouping by content.
- **Same group ≠ same source.** The header says "N groups with identical content (M items)", never "N
  independent sources". The 8-hex candidate key is only 32 bit and does collide; real grouping uses the full
  sha256, and in-block `src=` labels grow (4→8→16→32 chars) until they are unique.
- **Measured cost** (2026-12-06, 8 queries × `limit=20`, 4,000-char budget): 112 items → 106 items (6 fewer);
  fixed overhead per single-item block is +77 chars (15 inline + 62 for the header stats line). A 20-query
  superset measured 272 → 254.
- **`<tdai_recall_usage_principles>` (the eight rules) is off by default.** When enabled it is inserted
  *before* the recall block, constrains only how the block is read, does not change the task, and does
  **not** consume the 4,000-char budget (the budget only measures the recall block, so both A/B arms have
  byte-identical memory content). Injection order: **principles → recall → skills**; with no L1 recall no
  principles block is generated either.
- It is a **soft constraint**: putting text in a prompt does not prove behaviour is constrained. The A/B
  evaluation of this switch **has not produced real output yet**
  ([docs/recall-migration-eval.md](docs/recall-migration-eval.md)), so it stays off and no effect is claimed.
- **Rollback switch**: `recallPrinciplesEnabled=false` (the principles block). Its default is already "off".

#### Cloud skills: recall on demand, no resident catalogue

The earlier design kept a resident top-20 catalogue (`/v3/skill/listing`) inside the system prompt
(`tdai:available-skills`). Measured on this machine it was **expensive** (20 owned skills with full
descriptions = 15,300 bytes, sent on every step), **incomplete** (the agent actually owns 77 active
skills, so top-20 covered a quarter of them) and **irrelevant** (ranking came from the agent's merged
prompt — 7,162 chars — not from what the user just said; that un-truncated query also hit core's
`query <= 2048` check and failed **permanently with 40001, degrading silently to an empty section**).

Now each turn searches from the current conversation and injects only the hits
(`<tdai_recalled_skills>`):

| Step | How |
| --- | --- |
| query | last 3 **human** messages joined into a window, cut at 512 chars (host-injected runtime-context / tool messages do not count) |
| search | `/v3/skill/search`: FTS5 over name + description + body (body truncated at 4,000 chars), Chinese through jieba segmentation |
| floor | score must be >= `skillRecallMinScore` (default 4) |
| cap | first `skillRecallLimit` hits (default 3) - **injected count = the first N above the floor** |
| description | **returned in full, never truncated** (only newlines folded); bodies come from `tdai_skill_view` on demand |
| placement | shares **one** plugin message with L1 recall, right after this turn's human message; an unchanged hit set is skipped |

Both knobs live in the settings panel (the two number inputs under "cloud-skill recall") and can also
be set through `TDAI_MEMORY_SKILL_RECALL_LIMIT` / `TDAI_MEMORY_SKILL_RECALL_MIN_SCORE` (the panel is
live, env needs a restart). Size: 3 hits ~2.5 KB, 5 hits ~4.5 KB, zero hits 0 — **to save bytes lower
the count, never shorten the description**: half a description forces the model to guess from the name.

Child sessions do **not** recall skills by default (turn on "subagents fully inherit the read side");
the `tdai_skill_search` / `tdai_skill_view` tools stay available in them either way.

### Recall ROI self-audit (`recallRoiEnabled`, on by default)

Recall blocks ride every turn's tail message, so they cost tokens, yet whether they are useful used to
be pure guesswork. This turns it into numbers (scope: **L2 scenes + cloud skills**; L1 atomic memories
contribute cost only, no per-item stats):

| Metric | Formula |
| --- | --- |
| recall cost | injected notice-block tokens **+** body tokens pulled this turn by `tdai_read_scene` / `tdai_skill_view` |
| token share | recall cost / this turn's latest request prompt tokens (provider-reported `pressureTokens`; "unavailable" when missing, never 0) |
| citations (strong / weak) | **strong** = a `tdai_read_scene{path}` / `tdai_skill_view{skill_name}` call hit that item; **weak** = the reply text mentioned one of its distinctive clues (scene path / skill name / file path / backticked span) |
| citation rate | (strong + weak) / decidable items; items with no clue are "undecidable" and leave the denominator |

- **Surfaces**: an icon at the end of every turn (placed after the usage pill, e.g. `召回 4.4% · 2/3`),
  click for per-item detail with the matching sentence; and a "Recall ROI" settings tab that groups by
  **workspace × agent**, with the top-5 / bottom-5 most-recalled L2 scenes and a zero-citation type list
  (>=10 recalls, 0 citations -> suggests down-weighting; **advice only, nothing runs automatically**).
- **Storage**: `<DSH_HOME>/storages/tdai-memory-plugin/recall-roi.json` with the last 300 turn records
  plus per-item counters; a corrupt file is renamed to `.corrupt-<ts>` and collection restarts empty.
  Only ids, types, an 80-char label, counters and timestamps are stored — no memory bodies, no reply
  text, no queries.
- **Two read-only routes**: `api/tdai-memory/recall-roi/turn?messageId=...`, `api/tdai-memory/recall-roi/stats`.
- **What it proves**: this is a "named or opened" rate, not semantic usage — paraphrase goes unseen,
  and "I checked X but it did not apply" still counts. The panel shows the matched sentence so a human
  can judge in one glance.
- **Rollback**: `recallRoiEnabled=false` (or `TDAI_MEMORY_RECALL_ROI_ENABLED=false`) = no collection, no
  file, no icon; **recall behaviour stays byte-identical**.
- Definitions, criteria, thresholds and the open-gap list live in [docs/recall-roi.zh-CN.md](docs/recall-roi.zh-CN.md).

### Why team knowledge is a skill

The wiki/code-graph "criteria + resource list + curl recipe" used to sit in system prompt as a 4.4KB
block, **paid for on every single turn**, while most turns never needed it. It is now split in two:

| Part | Where | When it enters context | Size |
| --- | --- | --- | --- |
| Which resources exist, when to use them | `tdai:knowledge-tools` (system section) | every turn | ~300 B |
| Full criteria + resource list + available tools | `tdai-team-knowledge` (DSH runtime skill) | **when the model loads it** | ~3.6 KB |
| How to actually call | `tdai_knowledge_tools` / `tdai_knowledge_call` (native tool schema) | in the tool catalog | — |

Measured: the four injected system sections went from **9953 → 5768 bytes (-42%)**. Note the full
resident bill: tool schemas grew from 2774 → 6446 bytes in the same release (two new knowledge tools
plus richer memory-tool descriptions), so total resident bytes went 12727 → 12214 (-4%). The real win
is structural — 4.4 KB paid on every turn became 307 B of routing plus a 3.6 KB skill body loaded on
demand. See [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) §0 for the full accounting.

The skill is registered only when `knowledgeEnabled=true` *and* the current agent actually has
knowledge resources bound.

Because the plugin prefetches each resource's `tools/list` at session start and writes it into the
skill body, the model has the tool names and parameters the moment it loads the skill — one
discovery round-trip saved.

### Read-only tools ×10

- Semantic search: `tdai_memory_search` (L1 atomic memories), `tdai_conversation_search` (raw L0
  conversation), `tdai_skill_search` (team Skill library)
- Structured queries: `tdai_memory_query` (L1 by type/time/pagination), `tdai_conversation_query`
  (L0 by session/time/pagination)
- Resource reads: `tdai_read_scene` (full L2 scene), `tdai_scenario_ls` (L2 path list),
  `tdai_skill_view` (full Skill + manifest)
- Team knowledge: `tdai_knowledge_tools` (list the tools a resource offers),
  `tdai_knowledge_call` (run a read-only query — e.g. code-graph `explore` / `search` / `callers` /
  `impact`, wiki `search` / `read_page`)

`tdai_knowledge_call` accepts **only resource ids bound to the current session**. If the model invents
an id, the tool refuses it instead of sending it to the server.

### Write-side tools ×4 (`taskWriteEnabled`, **off by default**)

Say "记一下…" in a conversation and the todo is written straight into a MemoryCore task
(server-side, visible in the Memory panel and to other agents) instead of a local file.
This goes through the meta plane and **additionally needs a User Key**.

- `tdai_task_add` — the write. **Only called when the user explicitly asks to record something**
  ("记一下" / "帮我记下来" / "加到 task 里"); inferred todos are not written, at most you get one
  question. `title` = the user's words compacted into an actionable phrase (≤40 chars), `note` =
  the original sentence plus context. Dedupes by **exact title**: a running task with the same
  title gets its description appended instead of a duplicate being created.
- `tdai_task_list` — list this team's tasks (default `running`); used for dedupe and "what are my
  open todos".
- `tdai_task_update` — replace the description (**replace, not append**) or set the status
  (`running` / `completed`).
- `tdai_task_delete` — undo (hard delete); only tasks you created can be deleted.

The reply carries the `task_id` — the only handle for undoing it — and `/tdai-task-undo` removes
whatever this session wrote last, so undo never depends on the model remembering an id.
The write side is **not fail-open**: 401 (missing/expired user key), 403 (someone else's task) and
404 (already deleted) are handed to the model verbatim, never turned into a "looks successful"
message. Design and live evidence: [docs/task-capture-design.zh-CN.md](docs/task-capture-design.zh-CN.md).

### Slash commands ×5

| Command | Purpose |
| --- | --- |
| `/tdai-sync` | refresh this session's memory asset cache (session_context / L2L3 / Skill / Knowledge) |
| `/tdai-status` | show plugin status (identity, switches, loaded assets, knowledge tool prefetch) |
| `/tdai-archive` | archive the current session now and trigger background Skill extraction (`mem:create-skill` in proxy terms) |
| `/tdai-task-undo [task_id]` | delete the todo this session wrote last (hard delete; id optional) |
| `/tdai-help` | quick reference for commands and tools |

### Write path (`captureEnabled`, an independent switch)

- At the end of every real turn: `/v3/conversation/add` (L0 short-term memory) +
  `/v3/skill/conversation/add` (Skill archiving trigger)
- Aligned with proxy: messages over 8192 code units are split (surrogate-safe), 100 per batch,
  serialized per session
- Injected recall blocks are filtered out so they never pollute memory
- L1/L2/L3 extraction is done asynchronously by MemoryCore; the plugin does not do it

**Two projections** (both endpoints have different schemas, so each turn is projected twice —
`lib/normalize.mjs`):

| Endpoint | roles | how tools are represented |
| --- | --- | --- |
| `/v3/skill/conversation/add` | user / assistant / `tool_call` / `tool_result` / system | separate messages + `tool_call_id` pairing anchor |
| `/v3/conversation/add` (L0) | user / assistant / system | **dropped entirely** — tool calls and results never reach L0 |

- **Internal reasoning and images are always dropped**, matching
  `MemoryProxy/src/skill/normalize-conversation.ts`. In DSH, reasoning and visible reply live in the
  same assistant content array; earlier they were written into L0 together (a measured turn wrote 32
  records of which 31 were raw thinking). L0 is the only input for L1/L2/L3 extraction, so thinking
  noise would poison long-term memory.
- **Failed turns are not written back**: the host only dispatches `agent/turn-stopping` on the success
  path, so turns that errored / were aborted / were rejected in pre-step never reach it. The plugin
  catches those on `agent/error` and `turn/end`: log + drop the buffer, **without writing memory** —
  half a turn would be consumed by extraction as if it were complete.

### Subagent sessions (default: knowledge and tools stay, identity and memory do not)

DSH's delegated child sessions (the `subagent` and `subagent_fork` tools) inherit the plugin's
globally registered sections and are seen by the same process-level listeners. Unguarded, measured:

- a child's system prompt was **byte-identical to its parent's** (13020 bytes — our four blocks are
  6093 of them, 47%), and it received its own L1 recall block (2 messages, ≈4.4 KB);
- because `captureEnabled` is process-wide, a 23-step research child wrote **37 messages** into L0
  (task prompt, a full diff, raw test output, every tool call) — background extraction would treat
  that tool noise as memory about the user.

The read side is therefore split into four facets (`lib/subagent.mjs`). A child session gets
**knowledge and tools** by default; **identity and memory** are withheld:

| Facet | Child default | What it covers |
| --- | --- | --- |
| `identity` | off | `tdai:session-context` (**`[Your Role]` / `[Your Rules]`**) and the English pointer in the persona slot |
| `memory` | off | `tdai:user-l3` (L3 profile), L1 recall, `tdai:state` snapshot |
| `skills` | off | cloud-skill **recall on demand** (per-turn `<tdai_recalled_skills>`) |
| `knowledge` | **on** | knowledge assets, the `tdai:knowledge-tools` route, the `tdai-team-knowledge` skill and the knowledge tools |

The all-or-nothing first cut broke real work: in one four-member research team every
`tdai_knowledge_call` was refused by the policy gate, so no child could read the team wiki at all —
the parent had to paste pages in by hand. Knowledge is exactly what a scoped child task needs, so it
stays on; the read-only tools were never taken away (and the four write-side todo tools came later).

| Switch | Default | Effect inside a child session |
| --- | --- | --- |
| `subagentInjectionEnabled` | **off** | withhold identity + memory and skip L1 / skill recall, and skip prewarming those; **knowledge assets, the knowledge skill and all 14 tools stay available** |
| `subagentCaptureEnabled` | **off** | the child's conversation is not written back to MemoryCore |

Setting `subagentInjectionEnabled` restores full inheritance (identity and memory included).

Detection uses DSH's durable `session.header.origin === 'subagent'` (`delegationDepth > 0` as a
fallback), so both spawn and fork children are covered; a session without a header is treated as a
top-level session (fail-open to the previous behaviour). `/tdai-status` reports both switches, the
per-session facet matrix, and whether the current session is a child session.

**Cache note (measured, not estimated)**: the figures below come from the all-off first cut —
system prompt 13020 → **6925 bytes**, total tokens per first request 13748 → **10594** (-23%), of
which **full-price tokens 2214 → 797**; cache hits 11264 → 9728. The current default only adds the
knowledge route block back (307 bytes, measured by `test/prompt-budget.test.mjs`); the knowledge
skill body is not resident, it loads on demand. So withholding identity and memory does **not** make
children pay a cache penalty: the big cache hit comes from the tools array at the front of the
request (38 schemas, unchanged position), and the bytes we drop are not charged at all. Only DSH's
own tail section loses its parent-cache hit (≈500–800 tokens, because it shifts position). If you
customise child agents with DSH's native `dsh-tool-subagent` `persona` or `toolFilter`, the prefix
diverges at the very front anyway.
Full accounting: [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) §3.4.

### Common

- **fail-open**: any Gateway failure is logged only, never blocks DSH
- **session-level asset cache**: prewarmed when the agent is created (`agent/created`) with lazy
  fallback in pre-step; sections read the cache synchronously so the first turn is already injected
- **static identity** (single-user assumption); no multi-user support, no auth/verify

## Install

```bash
cd dsh-tdai-memory-plugin
npm install            # pulls schemastery (settings schema dependency)
npm run build:client   # builds the Web settings card bundle (client.js)
```

Then install it as a profile bundle. The verified path (DSH `0.1.7-rc.1`) is the Plugin Manager's
`install_bundle` with this package directory as the target — it adds the dependency, registers the
bundle, and applies the change live (no restart needed; `application: applied`):

```
plugin_manager { action: "install_bundle", target: "/path/to/dsh-tdai-memory-plugin" }
```

The CLI equivalent, if you prefer a shell:

```bash
dsh plugin --profile web add ./dsh-tdai-memory-plugin
# restart the target profile if the change did not apply live
```

## Configuration

### Option 1: Web settings panel (recommended)

"Settings → TDAI Memory" page (a top-level entry in the settings navigation), organized into four
tabs — **Read / Write / Bot & subagents / Identity & workspaces** — switchable live:

- **Read side**: read master switch, memory recall (L1 + L2, with **per-turn caps**), **cloud-skill
  recall** (with its own **hit cap** and **score floor** — injected count = the first N hits above
  the floor; descriptions are returned in full, so the cost is count × description length),
  system prompt injection, and the sections under it (session context, **Agent role /
  rules prompt** — optionally keeping the original persona line — long-term memory, knowledge base)
- **Write side**: conversation write-back (independent of the read side), todo capture into tasks
  (independent, off by default, needs a User Key)
- **Bot & subagents**: ds-bot master switch / skill injection / write-back, room-context
  distillation (advanced knobs collapsed by default), and whether child sessions fully inherit the
  read side (identity + memory + skill recall; off by default — knowledge and the 14 tools are
  available in child sessions regardless)
- **Identity & workspaces**: MemoryCore endpoint, instance id, default Team / Agent / User / Task
  id, User Key, knowledge-service origin override, plus **Workspace agents** — override Team / Agent
  per session working directory (master switch off by default; no match or an empty field falls back
  to the default identity)

Long hints now sit on their own line below the label and wrap; inputs fill their container. The
settings panel scrolls vertically only — the old `white-space:nowrap` horizontal scrollbar is gone.

Switch dependencies (the card groups them and greys out anything that is currently inert):

```
read master enabled ──┬─ memory recall recallEnabled (L1 cap recallLimit, L2 cap l2Limit)
                      ├─ cloud-skill recall skillsEnabled (cap skillRecallLimit default 3
                      │                  + score floor skillRecallMinScore default 4)
                      ├─ System prompt injection injectionEnabled
                      │    ├─ session context  sessionContextEnabled
                      │    │    └─ keep the original persona line  agentPromptKeepBase
                      │    ├─ L3 long-term profile profileMemoryEnabled (L3 only; L2 moved under recall)
                      │    └─ knowledge base  knowledgeEnabled
                      └─ read-only tools (no separate switch)

write master captureEnabled —— independent of both enabled and injectionEnabled

write switch taskWriteEnabled —— equally independent (off by default, needs a User Key): gates the
                                four todo tools (add / list / update / delete). The tools are
                                **always registered** (it is a volatile field, so flipping it in the
                                panel does not re-apply the plugin) and the switch is checked at call
                                time — so while it is off, a call gets an explicit "not enabled".

workspace identity override (off by default)
  workspaceAgentsEnabled —— match workspace rules against the session cwd?  Off = one identity per process.
  workspaceAgents        —— rules: cwd → { teamId?, agentId? }. An empty field falls back to the
                            default; no match / master off → default identity. Resolution lives only
                            in config.mjs `identityForWorkspace()`. Paths must be absolute; the panel
                            de-duplicates on the normalized path (`/repo/a/` and `/repo/a` are one rule).

subagents (keyed on the child session, not on the switches above)
  subagentInjectionEnabled —— child sessions fully inherit the read side (identity + memory + skill recall)?  (default: no)
                              knowledge + tools are available in child sessions either way
  subagentCaptureEnabled   —— child conversations written back?                                (default: no)
```

Three easy traps:

1. **`injectionEnabled` only governs the system sections listed above**; turning it off does **not** disable
   L1 recall.
2. **Write-back does not depend on the read side**: with everything on the read side off, turns are
   still written back to MemoryCore (capture-only).
3. **Incomplete identity is the number one cause of a dead read side** (`readEnabled = enabled && effective identity complete`);
   the card names the missing fields at the top. If a workspace rule fills them in, that workspace's
   sessions still get the read side; sessions with no matching rule stay disabled (write-back is unaffected).

Switches apply immediately; identity fields and workspace rules are resolved per session, so **new
sessions** pick them up at once, and an existing session's asset cache is reloaded when its effective
team/agent changes. An empty text field falls back to env; leaving the recall cap empty falls back to
env/default 5, and values outside 1–20 are clamped with a note in the save result.

### Option 2: env

```bash
# ── required identity ──
export TDAI_MEMORY_INSTANCE_ID=default      # memory instance id (x-tdai-service-id / space_id)
export TDAI_MEMORY_TEAM_ID=team-xxx
export TDAI_MEMORY_AGENT_ID=agt-xxx
export TDAI_MEMORY_USER_ID=usr-xxx
export TDAI_MEMORY_API_KEY=...              # serviceToken (Bearer; env only, never in the panel)

# ── recommended ──
export TDAI_MEMORY_USER_KEY=sk-mem-xxx      # meta surface (agent detail, knowledge resources); without it those degrade

# ── switches ──
export TDAI_MEMORY_ENABLED=true             # read master: recall + injection + tools
export TDAI_MEMORY_CAPTURE_ENABLED=true     # write-back (write side), independent of every read switch
export TDAI_MEMORY_TASK_WRITE_ENABLED=false # todo capture into tasks (write side), independent; also needs USER_KEY
export TDAI_MEMORY_RECALL_ENABLED=true      # memory recall (L1 + L2)
export TDAI_MEMORY_INJECTION_ENABLED=true   # system prompt injection master (only the sections below)
export TDAI_MEMORY_SESSION_CONTEXT_ENABLED=true
export TDAI_MEMORY_AGENT_PROMPT_ENABLED=true         # role/rules -> [Your Role]/[Your Rules] in <tdai_agent_session_context> + persona pointer
export TDAI_MEMORY_AGENT_PROMPT_KEEP_BASE=false     # true = keep the DSH persona line in the persona slot, then append the pointer
export TDAI_MEMORY_PROFILE_MEMORY_ENABLED=true
export TDAI_MEMORY_SKILLS_ENABLED=true      # cloud-skill recall on demand (per-turn <tdai_recalled_skills>)
export TDAI_MEMORY_KNOWLEDGE_ENABLED=false  # team knowledge injection, off by default

# ── subagent (child) sessions ──
export TDAI_MEMORY_SUBAGENT_INJECTION_ENABLED=false  # full read-side inheritance for child sessions (default: no; knowledge + tools are on regardless)
export TDAI_MEMORY_SUBAGENT_CAPTURE_ENABLED=false    # write child conversations back (default: no)

# ── ds-bot sessions (bot DMs / rooms / hidden room-member sessions) ──
# Identity and memory are NEVER injected into Bot sessions (ds-bot owns the role; no per-Bot
# tdai agent yet), so only skill injection and write-back have switches.
# Effective value = master switch AND sub-switch AND the matching global gate.
export TDAI_MEMORY_DSBOT_AWARENESS_ENABLED=true          # master switch; off = pre-change behavior (the only rollback switch)
export TDAI_MEMORY_BOT_SKILL_INJECT_ENABLED=true         # inject on-demand cloud skills into Bot sessions
export TDAI_MEMORY_BOT_WRITEBACK_ENABLED=false           # write Bot turns back to L0 (human-anchored); off by default
export TDAI_MEMORY_BOT_CONTEXT_DISTILL_ENABLED=true      # distill room context (off = rooms write the human line only)
export TDAI_MEMORY_BOT_CONTEXT_MESSAGES=5                # room window size (0-20; 0 = no distillation)
export TDAI_MEMORY_BOT_CONTEXT_REUSE_MEMORY=false        # feed the room's MEMORY entries into the summary (off: avoid attribution loops)
export TDAI_MEMORY_BOT_CONTEXT_MODEL=                     # model used for distillation (empty = the admin bot's model; prefer a small model with no thinking levels, e.g. deepseek-official/deepseek-flash)
export TDAI_MEMORY_BOT_CONTEXT_MAX_TOKENS=5000            # distillation output cap (100-32000; thinking tokens are billed from it too)
export TDAI_MEMORY_BOT_CONTEXT_TIMEOUT_MS=15000           # distillation timeout (2000-60000; thinking models need more than 8s)
export TDAI_MEMORY_DSBOT_LEDGER_PATH=                    # ledger path; empty = <DSH_HOME>/storages/tdai-memory-plugin/dsbot-state.json

# ── workspace identity override (off by default; the panel is the recommended way) ──
export TDAI_MEMORY_WORKSPACE_AGENTS_ENABLED=false
# rules as a JSON string; workspace must be an absolute path (the plugin normalizes it lightly)
export TDAI_MEMORY_WORKSPACE_AGENTS='[{"workspace":"/repo/a","teamId":"team-a","agentId":"agt-a"}]'

# ── tuning ──
export TDAI_MEMORY_ENDPOINT=http://127.0.0.1:8420
export TDAI_MEMORY_RECALL_LIMIT=5           # merged top-K for L1 (1–20; also in the panel)
export TDAI_MEMORY_RECALL_PRINCIPLES_ENABLED=false  # the eight-rule principles block (off by default; excluded from the 4,000-char budget)
export TDAI_MEMORY_SKILL_RECALL_LIMIT=3      # max skill hits injected per turn (1–10; also in the panel)
export TDAI_MEMORY_SKILL_RECALL_MIN_SCORE=4  # score floor, below it nothing is injected; 0 disables it (also in the panel)
export TDAI_MEMORY_L2_LIMIT=3               # L2 entries injected per turn (1–20; also in the panel)
export TDAI_MEMORY_L2_RANKING=true          # L2 relevance recall master switch; false = system section + raw ls order
export TDAI_MEMORY_L2_BLOCK_BUDGET_CHARS=6000  # block-wide char budget, 0 = unlimited; whole entries are skipped
# TDAI_MEMORY_L2_MIN_RATIO=0.1              # relative cut: hits below top score × ratio are dropped, 0 = off
export TDAI_MEMORY_TIMEOUT_MS=5000          # per-HTTP-request timeout
export TDAI_MEMORY_KNOWLEDGE_ENDPOINT=http://127.0.0.1:8424  # rewrite the origin of knowledge service_url

# ── main-loop protection (do not raise these to "the message hangs" levels) ──
export TDAI_MEMORY_RECALL_TIMEOUT_MS=3000   # hard timeout for L1 retrieval: on timeout, skip recall for this turn
export TDAI_MEMORY_ASSET_LOAD_BUDGET_MS=5000    # total budget for the whole asset bundle (meta+L3/L2+knowledge)
export TDAI_MEMORY_ASSET_RETRY_COOLDOWN_MS=15000 # cooldown after a failed load: no retry within it (0 = retry every step)
```

Priority: **Web settings > env > built-in defaults**. With an incomplete identity the read side is
judged per session (sessions whose workspace rule fills the missing fields keep it; sessions with no
match stay disabled), while the write side is unaffected. `TDAI_MEMORY_API_KEY` is read from env only
and is never written into the settings panel.

**About the three "main-loop protection" knobs**: every read-side call to MemoryCore happens *before*
the model request (`system-prompt/assemble` injects assets, `agent/pre-step` recalls). If the gateway
is slow or down and we waited indefinitely — or retried the whole bundle at every step after a failure
— the user experience is "with recall on, sending a message blocks forever". Hence: asset loading has
a **total budget** (over budget it degrades, answering proceeds even without L2/L3/Skill), failures
have a **cooldown** (no per-step retry), and retrieval has a **hard timeout** (skipping one recall is
better than stalling the turn).

**About `TDAI_MEMORY_KNOWLEDGE_ENDPOINT`**: `/v3/knowledge/list` returns the address *the server*
can reach — in containerized deployments that is often `http://host.docker.internal:8424/v3`, which
the plugin process on the host cannot reach (symptom: `fetch failed`, empty `tools/list`, skill body
saying "tools not fetched"). Setting this replaces scheme/host/port while **keeping the path intact**;
an invalid URL falls back to the original address.

## Differences from MemoryProxy (intentional)

- **No proxy layer**: no LLM traffic forwarding, no rate limiting/billing/storage abstraction — those
  are proxy infrastructure, not a plugin's job
- **No auth/verify**: the data surface takes an explicit identity, the meta surface uses
  `x-tdai-user-key`; with static identities verify is unnecessary
- **No ACL filtering**: meta assets come from the agent's own bindings; the single-user scenario
  does not do acl/check (proxy's fail-closed design targets multi-user gateways)
- **Native tool registration**: replaces the skill-bridge/memory-bridge curl approach, so the
  serviceToken never enters the prompt
- **No session-init form**: the team/agent/task selection flow is skipped under a static identity

## Identity semantics (important)

**The default identity is process-wide; workspace rules can switch Team / Agent per session.** The
default comes from `TDAI_MEMORY_*` env vars or the Web settings panel (panel wins). Each session then
matches its `header.cwd` against `workspaceAgents`; a hit overrides team / agent (empty fields fall
back to the default). `session_id` is taken from the current session on every call.

This is deliberate: proxy's "choose Team/Agent/Task per session" form is a capability it needs
*because* it is a multi-user gateway. This plugin is a single-user component inside a DSH process, so
a default identity plus explicit workspace overrides is the lighter shape. Need more identities? Add
a workspace rule; turning the master switch off returns to one identity per process.

`/tdai-status` shows the currently effective identity, where it came from (env / settings /
workspace), the current session cwd and matched rule, and which fields are missing.

## Development

```bash
npm install
npm run build:client   # rebuild client.js after editing client.card.tsx
npm test               # syntax checks + pure-function and wiring tests (no network needed)
npm run check:secrets  # scan tracked files for credential-looking strings (also the last step of npm test)
```

Credentials never belong in this repo — every key is read from the environment at runtime
(`TDAI_MEMORY_API_KEY` is env-only and never enters the settings panel). `npm test` ends with the
secret scan, so a pasted token fails the suite; a genuine false positive is suppressed by adding the
literal to `scripts/secret-scan-allowlist.txt` **with a reason**.

The test suite is the release gate. Two of its guards are worth knowing before you change prompt
content:

- `test/prompt-budget.test.mjs` — hard byte ceilings per injected block plus a soft baseline
  (`node test/prompt-budget.test.mjs --save` to re-record after an intentional change).
- `test/section-registry.test.mjs` — asserts the plugin's order band does not collide with DSH's
  reserved orders (kept as a local copy of DSH's table — re-sync it after a DSH upgrade).

## Docs

| Document | Language | Content |
| --- | --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | 中文 | release history; 0.6.1 records the knowledge-skill hot update (process-level freeze) and the knowledge-tool allowlist alignment, 0.6.0 cloud-skill recall on demand and the role/rules injection template, 0.5.0 the DSH 0.1.7-rc.1 migration, 0.4.0 every fix with its root cause and covering test |
| [docs/dsh-0.1.7-migration.md](docs/dsh-0.1.7-migration.md) | 中文 | compatibility audit against DSH 0.1.7-rc.1: every contract checked, with live evidence, plus the migration record and verification results |
| [docs/prompt-design.zh-CN.md](docs/prompt-design.zh-CN.md) | 中文 | the prompt-injection optimisation rationale, prompt-cache risks (including "installing other plugins invalidates the prefix cache") and known open issues |
| [docs/prompt-injection-redesign.md](docs/prompt-injection-redesign.md) | 中文 | the construction blueprint: every decision, every citation into DSH / plugin / proxy source |
| [docs/proposals/workspace-agent-identity.zh-CN.md](docs/proposals/workspace-agent-identity.zh-CN.md) | 中文 | multi-workspace multi-agent: identity resolution semantics, settings interaction design, horizontal-overflow fix, runtime chain and rollback |
| [docs/recall-roi.zh-CN.md](docs/recall-roi.zh-CN.md) | 中文 | recall ROI self-audit: cost/share formulas, strong/weak citation criteria and known blind spots, storage schema and privacy, the two read-only routes, constants and open gaps |

## License

MIT
