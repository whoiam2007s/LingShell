// Codex 适配器：~/.codex/sessions/YYYY/MM/DD/*.jsonl[.zst]（以及 legacy 平铺目录）
// 兼容两种 rollout 持久化模式：
// - legacy：对话主要在 response_item / event_msg user_message / agent_message，工具多为 response_item function_call
// - paginated（Codex 0.153+ 默认）：对话与工具主要来自 event_msg item_completed 的 TurnItem，
//   且同一逻辑 thread 可能因分页 / 回退续写分散在多个 rollout 文件（session_meta.history_base）
import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ExternalSessionSummary, ExternalTimelineItem, ExternalUsage } from '@lingshell/shared'
import { readHeadLines, readJsonlLines, stripJsonlExt } from '../fsUtil.js'
import {
  CODEX_PERMISSIONS,
  codexItemToTimeline,
  codexStringifyOutput,
  codexSubagentDisplayName,
  codexUserContentText,
  createCodexHost,
  isDeliveredPromptOutput,
  parseHookPromptXml,
  probeCodex,
  stripCodexUserMessagePrefix,
} from '../protocol/codex.js'
import {
  asRecord,
  asString,
  clipTitle,
  parseJson,
  toMs,
} from './common.js'
import type {
  ExternalAdapter,
  ExternalSessionFileInfo,
  ParsedDetail,
  ParsedSummary,
} from './types.js'

const SUMMARY_MAX_BYTES = 512 * 1024
const SUMMARY_MAX_LINES = 300

function strField(r: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!r) return undefined
  for (const key of keys) {
    const v = asString(r[key])
    if (v !== undefined && v !== '') return v
  }
  return undefined
}

function textList(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  return raw
    .map((x) => {
      if (typeof x === 'string') return x
      const r = asRecord(x)
      if (!r) return ''
      return asString(r.text) ?? asString(r.content) ?? asString(r.thinking) ?? ''
    })
    .filter(Boolean)
    .join('\n')
}

function reasoningText(p: Record<string, unknown>): string {
  const summary = textList(p.summary ?? p.summary_text).trim()
  const content = textList(p.content ?? p.raw_content).trim()
  return [summary, content].filter((s, i, a) => !!s && a.indexOf(s) === i).join('\n')
}

function itemText(item: Record<string, unknown>): string {
  return [asString(item.text), codexUserContentText(item.content), asString(item.message)]
    .find((text) => !!text?.trim()) ?? ''
}

/** Codex 会在 user 消息流里注入上下文、指令与通知，不属于真实用户输入（对齐官方 contextual_user_message） */
const SYNTHETIC_USER_PREFIXES = [
  '<environment_context>',
  '<tools>',
  '<environments_instructions>',
  '<apps_instructions>',
  '<catalog_apps_instructions>',
  '<skills_instructions>',
  '<plugins_instructions>',
  '<collaboration_mode>',
  '<multi_agent_mode>',
  '<realtime_conversation>',
  '<context_window>',
  '<context_window_guidance>',
  '<user_instructions>',
  '<permissions instructions>',
  '<subagent_notification>',
  '<turn_aborted>',
  '<user_shell_command>',
  '<agent_message_board_notification>',
  '<codex_internal_context',
  '<goal_context>',
  '<guardian_context_omission>',
  '<realtime_delegation>',
  '<recommended_plugins>',
  '<content_filter_guidance>',
  '<model_instructions>',
  '<model_switch>',
  '<image_resize_notice>',
  '<budget_reminder>',
  '<rollout_budget>',
  '<user_verification_notice>',
  '# AGENTS.md instructions',
  '>>> SENDER USER MESSAGES START',
  'Warning: The maximum number of unified exec processes',
  'Warning: apply_patch was requested via ',
  'Warning: Your account was flagged for potentially high-risk cyber',
]

function isSyntheticUserText(text: string): boolean {
  const t = text.trimStart()
  return SYNTHETIC_USER_PREFIXES.some((p) => t.startsWith(p))
}

function contentItemKinds(p: Record<string, unknown>): Array<string | undefined> | undefined {
  const meta = asRecord(p.internal_chat_message_metadata_passthrough)
    ?? asRecord(p.internalChatMessageMetadataPassthrough)
  const kinds = meta?.content_item_kinds ?? meta?.contentItemKinds
  if (!Array.isArray(kinds)) return undefined
  return kinds.map((x) => {
    if (typeof x === 'string') return x
    const r = asRecord(x)
    if (!r) return undefined
    return asString(r['0']) ?? asString(r.kind) ?? asString(r.value)
  })
}

/** 官方 ContentItemKind 里只有 user.*、unknown 和媒体占位属于用户可见内容 */
function isContextualKind(kind: string | undefined): boolean {
  const k = kind?.trim().toLowerCase()
  if (!k) return false
  if (k.startsWith('user.') || k === 'unknown') return false
  if (k === 'images.unsupported' || k === 'audio.unsupported' || k.includes('preparation_error')) return false
  return true
}

/**
 * 提取用户可见正文：按 content_item_kinds 去掉注入的上下文片段，
 * 再按官方 strip_user_message_prefix 去掉 "## My request for Codex:" 前缀。
 */
function codexVisibleUserMessageText(p: Record<string, unknown>, stripPrefix = true): string {
  const content = p.content
  const kinds = contentItemKinds(p)
  let visible: unknown = content
  if (Array.isArray(content) && kinds && kinds.length === content.length) {
    visible = content.filter((_, i) => !isContextualKind(kinds[i]))
  }
  const text = codexUserContentText(visible)
  return stripPrefix ? stripCodexUserMessagePrefix(text) : text.trim()
}

/** 新版把跨代理消息包装成 assistant 角色的上下文片段；解析回 author/recipient/payload */
function parseInterAgentFrameworkText(text: string): {
  author: string; recipient: string; content: string
} | undefined {
  const m = /^Message Type:\s*\S+\s*\r?\nTask name:\s*(.+?)\s*\r?\nSender:\s*(.+?)\s*\r?\nPayload:\s*\r?\n?([\s\S]*)$/.exec(text.trim())
  if (!m) return undefined
  return { recipient: m[1].trim(), author: m[2].trim(), content: m[3].trim() }
}

/** 统一镜像文本用于 response_item / legacy / item_completed 之间去重（保留媒体数量，避免两张图被合并） */
const MEDIA_MARKER_RE = /\[(?:图片|音频|技能|提及|附件)[^\]]*\]/g
function mirrorBase(text: string): string {
  return text
    .replace(MEDIA_MARKER_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
}
function mirrorKey(text: string): string {
  const media = (text.match(MEDIA_MARKER_RE) ?? []).length
  return `${mirrorBase(text)}\u0000${media}`
}
/** 同一文件里的 item 与 legacy 事件若只有附件，必须比对附件标记本身，避免把两张不同的图片误当重复 */
function strictMirrorKey(text: string): string {
  const media = (text.match(MEDIA_MARKER_RE) ?? []).map((m) => m.replace(/\s+/g, ' ').trim())
  return `${mirrorBase(text)}\u0000${media.join('|')}`
}

function numField(r: Record<string, unknown>, key: string): number | undefined {
  const v = r[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

interface SessionMetaInfo {
  isSubagent: boolean
  parentId?: string
  agentPath?: string
  agentNickname?: string
  agentRole?: string
  threadSource?: string
  subagentHistoryStartOrdinal?: number
}

/**
 * 官方 SessionMeta 的子代理元数据：
 * - source = {"subagent":{"thread_spawn":{"parent_thread_id",...,"agent_path",...}}}
 * - thread_source = "subagent" / "guardian_review" / "memory_consolidation"
 * - subagent_history_start_ordinal：此序号之前的 rollout 记录是继承来的模型上下文，
 *   不属于该子代理自己的对话投影。
 */
function parseSessionMetaInfo(p: Record<string, unknown>): SessionMetaInfo {
  let parentId = asString(p.parent_thread_id) ?? asString(p.parentThreadId)
  let agentPath = asString(p.agent_path) ?? asString(p.agentPath)
  let agentNickname = asString(p.agent_nickname) ?? asString(p.agentNickname)
  let agentRole = asString(p.agent_role) ?? asString(p.agentRole)
    ?? asString(p.agent_type) ?? asString(p.agentType)
  let threadSource = asString(p.thread_source) ?? asString(p.threadSource)
  let startRaw = numField(p, 'subagent_history_start_ordinal')
    ?? numField(p, 'subagentHistoryStartOrdinal')

  const visit = (node: unknown, depth: number): void => {
    if (depth > 4 || node === null || node === undefined) return
    if (typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1)
      return
    }
    const obj = node as Record<string, unknown>
    parentId ??= asString(obj.parent_thread_id) ?? asString(obj.parentThreadId)
    agentPath ??= asString(obj.agent_path) ?? asString(obj.agentPath)
    agentNickname ??= asString(obj.agent_nickname) ?? asString(obj.agentNickname)
    agentRole ??= asString(obj.agent_role) ?? asString(obj.agentRole)
      ?? asString(obj.agent_type) ?? asString(obj.agentType)
    threadSource ??= asString(obj.thread_source) ?? asString(obj.threadSource)
    startRaw ??= numField(obj, 'subagent_history_start_ordinal')
      ?? numField(obj, 'subagentHistoryStartOrdinal')
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') visit(value, depth + 1)
    }
  }

  let sourceSubagent = false
  const source = p.source
  if (typeof source === 'string') {
    const s = source.toLowerCase()
    if (s === 'subagent' || s.startsWith('subagent') || s === 'internal'
      || s.startsWith('internal') || s === 'guardian_review' || s === 'memory_consolidation') {
      sourceSubagent = true
    }
  } else if (source && typeof source === 'object') {
    const src = asRecord(source)
    if (src) {
      const keys = Object.keys(src).map((k) => k.toLowerCase())
      if (keys.includes('subagent') || keys.includes('internal')
        || keys.includes('guardian_review') || keys.includes('memory_consolidation')
        || keys.includes('thread_spawn')) {
        sourceSubagent = true
      }
      visit(src, 0)
    }
  }
  visit(p.subagent, 0)

  const normalizedThreadSource = threadSource?.toLowerCase()
  const hiddenThreadSource = normalizedThreadSource === 'subagent'
    || normalizedThreadSource === 'guardian_review'
    || normalizedThreadSource === 'memory_consolidation'
  const isSubagent = sourceSubagent || hiddenThreadSource || !!agentPath
  return {
    isSubagent,
    ...(parentId ? { parentId } : {}),
    ...(agentPath ? { agentPath } : {}),
    ...(agentNickname ? { agentNickname } : {}),
    ...(agentRole ? { agentRole } : {}),
    ...(threadSource ? { threadSource } : {}),
    ...(startRaw !== undefined && startRaw >= 0 ? { subagentHistoryStartOrdinal: startRaw } : {}),
  }
}

function agentLabelFromInfo(info: SessionMetaInfo): string | undefined {
  if (!info.isSubagent) return undefined
  const fromPath = info.agentPath ? codexSubagentDisplayName(info.agentPath, '') : ''
  if (fromPath) return fromPath
  const nickname = info.agentNickname?.trim()
  if (nickname) return nickname
  const role = info.agentRole?.trim()
  if (role) return role
  return '子代理'
}

/** 历史文件里的 token_usage 记录（snake_case）→ 详情页累计用量 */
function usageFromCodex(raw: unknown): ExternalUsage | undefined {
  const u = asRecord(raw)
  if (!u) return undefined
  const input = numField(u, 'input_tokens') ?? numField(u, 'inputTokens') ?? 0
  const output = numField(u, 'output_tokens') ?? numField(u, 'outputTokens') ?? 0
  const cached = numField(u, 'cached_input_tokens') ?? numField(u, 'cachedInputTokens') ?? 0
  const cacheWrite = numField(u, 'cache_write_input_tokens') ?? numField(u, 'cacheWriteInputTokens') ?? 0
  if (!input && !output && !cached && !cacheWrite) return undefined
  return {
    // 与 Claude / 实时协议口径一致：输入 token 不含缓存命中，缓存单列
    inputTokens: Math.max(0, input - cached),
    outputTokens: output,
    ...(cached ? { cacheReadTokens: cached } : {}),
    ...(cacheWrite ? { cacheWriteTokens: cacheWrite } : {}),
  }
}

function legacyUserEventText(p: Record<string, unknown>): { message: string; text: string } {
  const message = stripCodexUserMessagePrefix(asString(p.message) ?? '')
  const parts: string[] = []
  if (message) parts.push(message)
  const images = Array.isArray(p.images) ? p.images.length : 0
  const fileIds = Array.isArray(p.file_ids) ? p.file_ids.length : 0
  const localImages = Array.isArray(p.local_images) ? p.local_images : []
  for (let i = 0; i < images + fileIds; i++) parts.push('[图片]')
  for (const li of localImages) {
    const path = typeof li === 'string' ? li : strField(asRecord(li), 'path')
    parts.push(path ? `[图片: ${path}]` : '[图片]')
  }
  const audioRefs = Array.isArray(p.audio_references) && p.audio_references.length
    ? p.audio_references.length
    : (Array.isArray(p.audio) ? p.audio.length : 0)
  for (let i = 0; i < audioRefs; i++) parts.push('[音频]')
  const localAudio = Array.isArray(p.local_audio) ? p.local_audio : []
  for (const la of localAudio) {
    const path = typeof la === 'string' ? la : strField(asRecord(la), 'path')
    parts.push(path ? `[音频: ${path}]` : '[音频]')
  }
  return { message, text: parts.join('\n') }
}

function normalizeRustResult(raw: unknown): { ok?: unknown; err?: string } {
  const r = asRecord(raw)
  if (r && Object.prototype.hasOwnProperty.call(r, 'Ok')) return { ok: r.Ok }
  if (r && Object.prototype.hasOwnProperty.call(r, 'Err')) {
    return { err: codexStringifyOutput(r.Err) }
  }
  return { ok: raw }
}

interface HistoryBase {
  threadId?: string
  endOrdinalExclusive?: number
  endByteOffset?: number
}

interface RolloutFileMeta {
  path: string
  size: number
  mtimeMs: number
  id?: string
  cwd?: string
  model?: string
  historyMode?: string
  historyBase?: HistoryBase
  attachedThread?: boolean
  forkedFromId?: string
  forkedFromOrdinalExclusive?: number
  isSubagent?: boolean
  parentId?: string
  agentPath?: string
  agentNickname?: string
  agentRole?: string
  threadSource?: string
  subagentHistoryStartOrdinal?: number
  fileThreadId?: string
  rolloutId?: string
  firstOrdinal?: number
  lastOrdinal?: number
}

interface Segment {
  path: string
  startOrdinal?: number
  endOrdinalExclusive?: number
  endByteOffset?: number
  hidesParent?: boolean
}

function isZstdPath(path: string): boolean {
  return /\.jsonl\.zst$/i.test(path)
}

/** 官方 rollout 文件名：rollout-<YYYY-MM-DDTHH-MM-SS>-<thread_id>[_<rollout_id>].jsonl[.zst] */
function parseRolloutFileName(filePath: string): { fileThreadId?: string; rolloutId?: string } {
  const base = stripJsonlExt(basename(filePath))
  const m = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-(.+)$/.exec(base)
  if (!m) return {}
  const ids = m[2]
  const cut = ids.indexOf('_')
  if (cut < 0) return { fileThreadId: ids, rolloutId: ids }
  return { fileThreadId: ids.slice(0, cut), rolloutId: ids.slice(cut + 1) }
}

function parseHistoryBase(raw: unknown): HistoryBase | undefined {
  const h = asRecord(raw)
  if (!h) return undefined
  const threadId = asString(h.thread_id) ?? asString(h.threadId)
  const endOrdinalExclusive = numField(h, 'end_ordinal_exclusive') ?? numField(h, 'endOrdinalExclusive')
  const endByteOffset = numField(h, 'end_byte_offset') ?? numField(h, 'endByteOffset')
  if (threadId === undefined && endOrdinalExclusive === undefined && endByteOffset === undefined) return undefined
  return {
    ...(threadId ? { threadId } : {}),
    ...(endOrdinalExclusive !== undefined ? { endOrdinalExclusive } : {}),
    ...(endByteOffset !== undefined ? { endByteOffset } : {}),
  }
}

async function readLastOrdinal(filePath: string, size: number): Promise<number | undefined> {
  if (!size) return undefined
  if (isZstdPath(filePath)) {
    let last: number | undefined
    for await (const rec of readJsonlLines(filePath)) {
      if (!rec.parsed) continue
      const r = asRecord(rec.parsed)
      if (!r) continue
      const ord = numField(r, 'ordinal')
      if (ord !== undefined) last = ord
    }
    return last
  }
  const window = Math.min(size, 128 * 1024)
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.alloc(window)
    await fh.read(buf, 0, window, size - window)
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim()
      if (!line) continue
      const r = asRecord(parseJson(line))
      if (!r) continue
      return numField(r, 'ordinal')
    }
  } finally {
    await fh.close()
  }
  return undefined
}

async function readRolloutMeta(filePath: string): Promise<RolloutFileMeta> {
  const st = await stat(filePath)
  const names = parseRolloutFileName(filePath)
  const meta: RolloutFileMeta = {
    path: filePath,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ...(names.fileThreadId ? { fileThreadId: names.fileThreadId } : {}),
    ...(names.rolloutId ? { rolloutId: names.rolloutId } : {}),
  }
  // 逐行读取元数据（不按字节截断）：真实 session_meta 可能带超大 base_instructions
  for await (const rec of readJsonlLines(filePath)) {
    if (!rec.parsed) continue
    const r = asRecord(rec.parsed)
    if (!r) continue
    if (meta.firstOrdinal === undefined) {
      const ord = numField(r, 'ordinal')
      if (ord !== undefined) meta.firstOrdinal = ord
    }
    if (r.type !== 'session_meta') {
      if (meta.firstOrdinal !== undefined) break
      continue
    }
    const p = asRecord(r.payload)
    if (!p) continue
    meta.id = asString(p.id) ?? asString(p.session_id) ?? meta.id
    meta.cwd = asString(p.cwd) ?? meta.cwd
    meta.model = asString(p.model) ?? meta.model
    meta.historyMode = asString(p.history_mode) ?? asString(p.historyMode) ?? meta.historyMode
    meta.historyBase = parseHistoryBase(p.history_base ?? p.historyBase) ?? meta.historyBase
    meta.attachedThread = p.attached_thread === true || p.attachedThread === true
    meta.forkedFromId = asString(p.forked_from_id) ?? asString(p.forkedFromId) ?? meta.forkedFromId
    meta.forkedFromOrdinalExclusive =
      numField(p, 'forked_from_ordinal_exclusive')
      ?? numField(p, 'forkedFromOrdinalExclusive')
      ?? meta.forkedFromOrdinalExclusive
    const info = parseSessionMetaInfo(p)
    meta.isSubagent = info.isSubagent || meta.isSubagent
    meta.parentId = info.parentId ?? meta.parentId
    meta.agentPath = info.agentPath ?? meta.agentPath
    meta.agentNickname = info.agentNickname ?? meta.agentNickname
    meta.agentRole = info.agentRole ?? meta.agentRole
    meta.threadSource = info.threadSource ?? meta.threadSource
    meta.subagentHistoryStartOrdinal =
      info.subagentHistoryStartOrdinal ?? meta.subagentHistoryStartOrdinal
    break
  }
  if (!meta.id && names.fileThreadId) meta.id = names.fileThreadId
  meta.lastOrdinal = await readLastOrdinal(filePath, st.size)
  return meta
}

function forkedFromCutoff(meta: RolloutFileMeta): number | undefined {
  if (meta.forkedFromOrdinalExclusive !== undefined) return meta.forkedFromOrdinalExclusive
  const base = meta.historyBase
  if (!meta.forkedFromId || !base) return undefined
  // 对齐官方：旧记录没有 forked_from_ordinal_exclusive 时，history_base 指向
  // forked_from_id，或文件名里的 rollout_id 等于当前逻辑线程 id（回退后同线程续写）才算 fork。
  if (base.threadId === meta.forkedFromId
    || (meta.rolloutId !== undefined && meta.rolloutId === meta.id)) {
    return base.endOrdinalExclusive
  }
  return undefined
}

function hidesParent(meta: RolloutFileMeta): boolean {
  if (!meta.attachedThread) return false
  const baseEnd = meta.historyBase?.endOrdinalExclusive
  const cutoff = forkedFromCutoff(meta)
  if (baseEnd === undefined || cutoff === undefined) return false
  return baseEnd <= cutoff
}

/** attached thread 隐藏父级时，按官方规则跳过 TurnAborted 之前的历史 */
async function attachedHistoryStart(filePath: string, startOrdinal: number): Promise<number> {
  let seen = 0
  for await (const rec of readJsonlLines(filePath)) {
    if (seen >= 4) break
    const r = asRecord(rec.parsed)
    if (!r) continue
    seen++
    if (r.type === 'session_meta' || r.type === 'response_item') continue
    if (r.type === 'event_msg') {
      const pt = asString(asRecord(r.payload)?.type)
      if (pt === 'thread_settings_applied') continue
      if (pt === 'turn_aborted') {
        const ord = numField(r, 'ordinal')
        return ord !== undefined ? ord + 1 : startOrdinal
      }
    }
    break
  }
  return startOrdinal
}

interface FileCandidate {
  path: string
  id?: string
  rolloutId?: string
  fileThreadId?: string
}

function buildFileCandidates(
  primaryPaths: string[],
  allFiles?: ExternalSessionFileInfo[],
): FileCandidate[] {
  const map = new Map<string, FileCandidate>()
  for (const f of allFiles ?? []) {
    map.set(f.path, {
      path: f.path,
      ...(f.summary.id ? { id: f.summary.id } : {}),
      ...parseRolloutFileName(f.path),
    })
  }
  for (const p of primaryPaths) {
    if (!map.has(p)) map.set(p, { path: p, ...parseRolloutFileName(p) })
  }
  return [...map.values()]
}

function preferPlain(paths: string[]): string[] {
  return [...paths].sort((a, b) =>
    Number(isZstdPath(a)) - Number(isZstdPath(b)) || a.localeCompare(b))
}

async function resolveLineage(
  primaryPaths: string[],
  allFiles?: ExternalSessionFileInfo[],
): Promise<Segment[]> {
  if (!primaryPaths.length) return []
  const candidates = buildFileCandidates(primaryPaths, allFiles)
  const metaCache = new Map<string, RolloutFileMeta | undefined>()
  const loadMeta = async (path: string): Promise<RolloutFileMeta | undefined> => {
    if (!metaCache.has(path)) {
      metaCache.set(path, await readRolloutMeta(path).catch(() => undefined))
    }
    return metaCache.get(path)
  }

  const primaryMetas: RolloutFileMeta[] = []
  for (const p of preferPlain([...new Set(primaryPaths)])) {
    const m = await loadMeta(p)
    if (m) primaryMetas.push(m)
  }
  if (!primaryMetas.length) return [{ path: primaryPaths[0], startOrdinal: 1 }]

  // 同一 rollout 的明文 / .zst 同时存在时合并成一份
  const collapsed = new Map<string, RolloutFileMeta>()
  for (const m of primaryMetas) {
    // 同一物理文件（明文 / .zst）才合并；不能按 rolloutId 合并，
    // 否则文件名没有 rollout 后缀的两份不同 rollout 会被误当成一份。
    const key = m.path.replace(/\.zst$/i, '').toLowerCase()
    const exist = collapsed.get(key)
    if (!exist || (isZstdPath(exist.path) && !isZstdPath(m.path))) {
      collapsed.set(key, m)
    }
  }
  const pool = [...collapsed.values()]

  // 被其他文件 history_base.thread_id 引用的 rollout 不是叶子；活跃视图取最新叶子。
  // 续写的 thread_id 可能指向逻辑线程 ID / fileThreadId 而不是上一页的 rolloutId。
  const nonLeafPaths = new Set<string>()
  for (const m of pool) {
    const ref = m.historyBase?.threadId
    if (!ref) continue
    for (const other of pool) {
      if (other.path === m.path) continue
      if (ref === other.rolloutId || ref === other.id || ref === other.fileThreadId) {
        nonLeafPaths.add(other.path)
      }
    }
  }
  const leaves = pool.filter((m) => !nonLeafPaths.has(m.path))
  const activePool = leaves.length ? leaves : pool
  const active = [...activePool].sort((a, b) =>
    b.mtimeMs - a.mtimeMs
    || (b.lastOrdinal ?? -1) - (a.lastOrdinal ?? -1)
    || b.path.localeCompare(a.path))[0]

  const score = (m: RolloutFileMeta, current: RolloutFileMeta, base: HistoryBase): number => {
    let s = 0
    const endOrd = base.endOrdinalExclusive
    const endByte = base.endByteOffset
    if (endOrd !== undefined && m.lastOrdinal !== undefined) {
      if (m.lastOrdinal + 1 === endOrd) s += 1000
      else if (m.lastOrdinal >= endOrd - 1) s += 100
      if (m.firstOrdinal !== undefined && m.firstOrdinal < endOrd) s += 10
    }
    if (endByte !== undefined) {
      if (m.size === endByte) s += 500
      else if (m.size >= endByte) s += 50
    }
    if (m.mtimeMs < current.mtimeMs) s += 1
    return s
  }
  const pickBest = (
    metas: RolloutFileMeta[],
    current: RolloutFileMeta,
    base: HistoryBase,
    visited: Set<string>,
  ): RolloutFileMeta | undefined => {
    const poolMetas = metas.filter((m) =>
      m.path !== current.path && !visited.has(m.path))
    if (!poolMetas.length) return undefined
    return [...poolMetas].sort((a, b) =>
      score(b, current, base) - score(a, current, base)
      || Number(isZstdPath(a.path)) - Number(isZstdPath(b.path))
      || b.mtimeMs - a.mtimeMs
      || b.path.localeCompare(a.path))[0]
  }

  const findParent = async (
    current: RolloutFileMeta,
    visited: Set<string>,
  ): Promise<RolloutFileMeta | undefined> => {
    const base = current.historyBase
    if (!base?.threadId) return undefined
    const ref = base.threadId

    // 1) 官方路径：history_base.thread_id 指向父 rollout 的文件名 ID（回退续写后与 thread_id 不同）
    const byRolloutPaths = preferPlain(candidates
      .filter((c) => c.rolloutId === ref && c.path !== current.path)
      .map((c) => c.path))
    const byRolloutMetas: RolloutFileMeta[] = []
    for (const p of byRolloutPaths) {
      const m = await loadMeta(p)
      if (m) byRolloutMetas.push(m)
    }
    const hitRollout = pickBest(byRolloutMetas, current, base, visited)
    if (hitRollout) return hitRollout

    // 2) 非规范文件名兜底：summary / meta 中的逻辑线程 ID
    const byIdPaths = preferPlain(candidates
      .filter((c) => c.id === ref && c.path !== current.path)
      .map((c) => c.path))
    const byIdMetas: RolloutFileMeta[] = []
    for (const p of byIdPaths) {
      const existing = metaCache.get(p)
      const m = existing ?? await loadMeta(p)
      if (m) byIdMetas.push(m)
    }
    for (const m of primaryMetas) {
      if (m.id === ref && m.path !== current.path && !byIdMetas.some((x) => x.path === m.path)) {
        byIdMetas.push(m)
      }
    }
    const hitId = pickBest(byIdMetas, current, base, visited)
    if (hitId) return hitId

    // 3) 最后兜底：只在已加载的 primary / meta 中按 ordinal / 字节边界打分
    const loaded = [...metaCache.values()].filter((m): m is RolloutFileMeta => !!m)
    const fallbackPool = loaded.filter((m) =>
      m.path === current.path || !visited.has(m.path)
      ? m.path !== current.path && !visited.has(m.path)
      : false)
    return pickBest([...primaryMetas, ...fallbackPool], current, base, visited)
  }

  const visited = new Set<string>()
  const walk = async (current: RolloutFileMeta): Promise<Segment[]> => {
    if (visited.has(current.path)) return []
    visited.add(current.path)
    const base = current.historyBase
    let prefix: Segment[] = []
    // 子代理线程复制/引用父线程前缀只是继承的模型上下文，官方投影不显示父线程对话；
    // 只有普通用户 fork 才把父线程前缀并入当前视图。
    const isInheritedSubagent = current.isSubagent === true
      || current.subagentHistoryStartOrdinal !== undefined
    if (base?.threadId) {
      const parent = await findParent(current, visited)
      // 子代理复制式 fork 引用父线程前缀只是继承上下文，不并入父线程对话；
      // 但子代理线程自身分页续写（父子逻辑线程 id 相同）仍要拼接前几页。
      const sameLogicalThread = !!parent && (
        (!!current.id && parent.id === current.id)
        || (!!current.fileThreadId && parent.fileThreadId === current.fileThreadId)
      )
      if (parent && (!isInheritedSubagent || sameLogicalThread)) {
        prefix = await walk(parent)
        if (prefix.length && (base.endOrdinalExclusive !== undefined || base.endByteOffset !== undefined)) {
          const last = prefix[prefix.length - 1]
          prefix[prefix.length - 1] = {
            ...last,
            endOrdinalExclusive: base.endOrdinalExclusive,
            endByteOffset: base.endByteOffset,
          }
        }
      }
    }
    const baseStart = base?.endOrdinalExclusive !== undefined ? base.endOrdinalExclusive + 1 : 1
    // 子代理复制式 fork 的 rollout 前缀是继承来的模型上下文，官方投影跳过
    // ordinal < subagent_history_start_ordinal 的记录（否则会把父线程对话与
    // 父线程里的子代理活动重复显示）。
    const startOrdinal = Math.max(baseStart, current.subagentHistoryStartOrdinal ?? 1)
    const segment: Segment = {
      path: current.path,
      startOrdinal,
      ...(hidesParent(current) ? { hidesParent: true } : {}),
    }
    return [...prefix, segment]
  }

  let chain = await walk(active)
  if (!chain.length) return [{ path: active.path, startOrdinal: 1 }]

  const hideIdx = chain.reduce((acc, seg, i) => (seg.hidesParent ? i : acc), -1)
  if (hideIdx >= 0) {
    const seg = chain[hideIdx]
    const start = await attachedHistoryStart(seg.path, seg.startOrdinal ?? 1)
    chain = chain.slice(hideIdx)
    chain[0] = { ...chain[0], startOrdinal: start }
  }
  return chain
}

type Origin = 'item' | 'legacy' | 'response'
type MirrorRole = 'user' | 'assistant' | 'thinking' | 'system' | 'summary'

const ORIGIN_RANK: Record<Origin, number> = { response: 1, legacy: 2, item: 3 }

interface TimelineEntry {
  item: ExternalTimelineItem
  origin: Origin
  role?: MirrorRole
  callId?: string
}

function mergeItemTs(next: ExternalTimelineItem, prev: ExternalTimelineItem): ExternalTimelineItem {
  return !next.ts && prev.ts ? { ...next, ts: prev.ts } : next
}

async function parseDetailSegments(segments: Segment[]): Promise<ParsedDetail> {
  let warnings = 0
  let id: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  let createdAt: number | undefined
  let updatedAt: number | undefined
  let firstUser: string | undefined
  let firstAssistant: string | undefined
  let usage: ExternalUsage | undefined
  let sessionInfo: SessionMetaInfo | undefined

  const entries: TimelineEntry[] = []
  const entryById = new Map<string, TimelineEntry>()
  const toolCallByCallId = new Map<string, TimelineEntry>()
  const toolResultByCallId = new Map<string, TimelineEntry>()
  const toolNames = new Map<string, string>()
  const seenOrdinals = new Set<number>()
  const batchedExec = new Set<string>()
  const spawnCallIds = new Set<string>()
  const agentSpawnCall = new Map<string, string>()
  let sawItemCompletedTool = false
  let lastLegacyThinking: TimelineEntry | undefined

  const resetLegacyThinking = (): void => {
    lastLegacyThinking = undefined
  }

  const replaceEntryItem = (entry: TimelineEntry, item: ExternalTimelineItem): void => {
    const oldId = entry.item.id
    if (oldId !== item.id && entryById.get(oldId) === entry) entryById.delete(oldId)
    entry.item = item
    entryById.set(item.id, entry)
  }

  const addMessage = (
    role: MirrorRole,
    item: ExternalTimelineItem,
    origin: Origin,
  ): TimelineEntry | undefined => {
    const text = item.text ?? ''
    if (!text.trim()) return undefined
    if (role === 'user' && isSyntheticUserText(text)) return undefined
    if (entryById.has(item.id)) return undefined
    const entry: TimelineEntry = { item, origin, role }
    entries.push(entry)
    entryById.set(item.id, entry)
    resetLegacyThinking()
    if (role === 'user' && !firstUser) firstUser = text
    if (role === 'assistant' && !firstAssistant) firstAssistant = text
    return entry
  }

  const addRawEntry = (
    item: ExternalTimelineItem,
    origin: Origin,
    role?: MirrorRole,
  ): TimelineEntry | undefined => {
    const existing = entryById.get(item.id)
    if (existing) {
      if (ORIGIN_RANK[origin] >= ORIGIN_RANK[existing.origin]) {
        replaceEntryItem(existing, mergeItemTs(item, existing.item))
        existing.origin = origin
        if (role) existing.role = role
      }
      return existing
    }
    const entry: TimelineEntry = { item, origin, ...(role ? { role } : {}) }
    entries.push(entry)
    entryById.set(item.id, entry)
    resetLegacyThinking()
    return entry
  }

  const appendLegacyThinking = (text: string, ts: string | undefined, idBase: string): void => {
    const t = text.trim()
    if (!t) return
    if (lastLegacyThinking && entries.includes(lastLegacyThinking)) {
      const prev = lastLegacyThinking.item.text ?? ''
      const next = prev ? `${prev}${prev.endsWith('\n') ? '' : '\n'}${t}` : t
      lastLegacyThinking.item = { ...lastLegacyThinking.item, text: next }
      return
    }
    const item: ExternalTimelineItem = {
      id: idBase,
      kind: 'thinking',
      text: t,
      ...(ts ? { ts } : {}),
    }
    const entry: TimelineEntry = { item, origin: 'legacy', role: 'thinking' }
    entries.push(entry)
    entryById.set(item.id, entry)
    lastLegacyThinking = entry
  }

  const addToolCall = (item: ExternalTimelineItem, origin: Origin): void => {
    const callId = item.callId ?? item.id
    const existing = toolCallByCallId.get(callId)
    if (existing) {
      const rank = ORIGIN_RANK[origin]
      const oldRank = ORIGIN_RANK[existing.origin]
      if (rank < oldRank) return
      const merged = mergeItemTs(item, existing.item)
      // begin/end 事件合并：缺省字段沿用已有值，新的 output / status 覆盖
      const next: ExternalTimelineItem = {
        ...merged,
        ...(merged.output === undefined && existing.item.output !== undefined
          ? { output: existing.item.output }
          : {}),
        ...(merged.input === undefined && existing.item.input !== undefined
          ? { input: existing.item.input }
          : {}),
        ...(merged.name === undefined && existing.item.name !== undefined
          ? { name: existing.item.name }
          : {}),
      }
      replaceEntryItem(existing, next)
      existing.origin = origin
      if (next.name) toolNames.set(callId, next.name)
      resetLegacyThinking()
      return
    }
    const entry: TimelineEntry = { item, origin, callId }
    entries.push(entry)
    entryById.set(item.id, entry)
    toolCallByCallId.set(callId, entry)
    if (item.name) toolNames.set(callId, item.name)
    resetLegacyThinking()
  }

  const addToolResult = (
    item: ExternalTimelineItem,
    origin: Origin,
    callIdOverride?: string,
  ): void => {
    const callId = callIdOverride ?? item.callId ?? item.id
    const existing = toolResultByCallId.get(callId)
    if (existing) {
      const rank = ORIGIN_RANK[origin]
      const oldRank = ORIGIN_RANK[existing.origin]
      if (rank < oldRank) return
      const next: ExternalTimelineItem = {
        ...mergeItemTs(item, existing.item),
        ...(item.name ? {} : (existing.item.name ? { name: existing.item.name } : {})),
        ...(item.output ? {} : (existing.item.output ? { output: existing.item.output } : {})),
      }
      replaceEntryItem(existing, next)
      existing.origin = origin
      return
    }
    const entry: TimelineEntry = { item, origin, callId }
    entries.push(entry)
    entryById.set(item.id, entry)
    toolResultByCallId.set(callId, entry)
    resetLegacyThinking()
  }

  const registerAgentKey = (key: string | undefined, callId: string): void => {
    const raw = key?.trim()
    if (!raw) return
    agentSpawnCall.set(raw, callId)
    const display = codexSubagentDisplayName(raw, '')
    if (display) agentSpawnCall.set(display, callId)
  }

  const registerSpawnCall = (
    callId: string,
    keys: Array<string | undefined> = [],
  ): void => {
    if (!callId) return
    spawnCallIds.add(callId)
    for (const key of keys) registerAgentKey(key, callId)
  }

  const parseOutputRecord = (raw: unknown): Record<string, unknown> | undefined => {
    let value: unknown = raw
    for (let i = 0; i < 2 && typeof value === 'string'; i++) {
      const text = value.trim()
      if (!text) return undefined
      value = parseJson(text)
    }
    return asRecord(value)
  }

  /**
   * 把 SubAgentActivity 关联回真正的 spawn_subagent 调用：
   * - Started 的 id 就是 spawn_agent 的 call_id；
   * - Completed / Interrupted 的 id 不同，但带同一个 agent_thread_id / agent_path；
   * - Interacted 对应 send_message 等普通工具调用，不产生子代理条目。
   * 关联不上 spawn 调用的生命周期事件才退化成独立的 subagent 状态卡。
   */
  const handleSubAgentActivityItem = (
    raw: Record<string, unknown>,
    ts: string | undefined,
    origin: Origin,
  ): void => {
    const mapped = codexItemToTimeline({ ...raw, type: 'SubAgentActivity' }, 'completed')
    if (!mapped || mapped.kind !== 'subagent') return
    const kind = (asString(raw.kind) ?? 'started').toLowerCase()
    const activityId = mapped.callId ?? mapped.id
    const agentThreadId = asString(raw.agentThreadId) ?? asString(raw.agent_thread_id)
    const agentPath = asString(raw.agentPath) ?? asString(raw.agent_path)
    let spawnCallId = spawnCallIds.has(activityId) ? activityId : undefined
    if (!spawnCallId) {
      for (const key of [
        agentThreadId,
        agentPath,
        codexSubagentDisplayName(agentPath, ''),
        codexSubagentDisplayName(agentThreadId, ''),
      ]) {
        if (key && agentSpawnCall.has(key)) {
          spawnCallId = agentSpawnCall.get(key)
          break
        }
      }
    }
    let item = ts ? { ...mapped, ts } : mapped
    if (spawnCallId) {
      const attached: ExternalTimelineItem = { ...item, parentId: spawnCallId }
      // started 的生命周期条目 id 就是 spawn call_id；挂成子行后不能再保留 callId，
      // 否则会和父工具卡同 callId 形成自引用（界面配对时无限递归）。
      delete attached.callId
      item = attached
      registerAgentKey(agentThreadId, spawnCallId)
      registerAgentKey(agentPath, spawnCallId)
      const callEntry = toolCallByCallId.get(spawnCallId)
      if (callEntry?.item.name === 'spawn_subagent') {
        if (kind === 'started') {
          const input = asRecord(callEntry.item.input) ?? {}
          const currentTitle = asString(input.title)
          const nextInput = !currentTitle || currentTitle === 'spawn_agent' || currentTitle === 'spawn_subagent'
            ? { ...input, title: mapped.name }
            : input
          replaceEntryItem(callEntry, {
            ...callEntry.item,
            input: nextInput,
            ...(callEntry.item.status !== 'failed' ? { status: 'in_progress' as const } : {}),
          })
        }
        if (kind === 'interrupted' && callEntry.item.status !== 'failed') {
          replaceEntryItem(callEntry, { ...callEntry.item, status: 'failed' })
        } else if (kind === 'completed' && callEntry.item.status !== 'failed') {
          replaceEntryItem(callEntry, { ...callEntry.item, status: 'completed' })
        }
      }
    }
    addRawEntry(item, origin)
  }

  const seenAgentMessages = new Set<string>()
  const rootAgentPath = (path: string | undefined): boolean => {
    if (!path) return false
    const p = path.trim().replace(/\/+$/, '')
    return p === '/root' || p === 'root'
  }
  const findSpawnCallForAgent = (agentPath: string | undefined): string | undefined => {
    if (!agentPath) return undefined
    return agentSpawnCall.get(agentPath)
      ?? agentSpawnCall.get(codexSubagentDisplayName(agentPath, ''))
  }

  /**
   * Codex 的跨代理消息：response_item agent_message（以及旧的
   * inter_agent_communication rollout 记录）带 author / recipient。
   * - 父线程 → 子线程：作为子线程里的用户指令显示；
   * - 子线程 → 父线程（完成汇报 / send_message）：关联回父线程的 spawn_subagent
   *   卡片（挂在 parentId 下，不伪装成父线程自己的 assistant 消息）；
   * - 找不到 spawn 调用时退化成独立子代理报告卡，避免丢失内容。
   */
  const handleAgentMessagePayload = (
    p: Record<string, unknown>,
    baseId: string,
    ts: string | undefined,
    origin: Origin,
  ): void => {
    const author = asString(p.author)
    const recipient = asString(p.recipient)
    const rawContent = p.content
    let text = typeof rawContent === 'string'
      ? rawContent
      : codexUserContentText(rawContent)
    if (!text.trim()) text = asString(p.message) ?? asString(p.text) ?? ''
    if (!text.trim()) return
    const dedupeKey = `${author ?? ''}\\u0000${recipient ?? ''}\\u0000${text.trim()}`
    if (seenAgentMessages.has(dedupeKey)) return
    seenAgentMessages.add(dedupeKey)
    const withTs = (item: ExternalTimelineItem): ExternalTimelineItem =>
      ts ? { ...item, ts } : item
    if (!author && !recipient) {
      addMessage('assistant', withTs({
        id: `${baseId}:a`, kind: 'assistant', text,
      }), origin)
      return
    }
    if (rootAgentPath(author)) {
      // 父代理 / 用户侧发给当前线程的指令，作为本线程的用户消息展示
      addMessage('user', withTs({
        id: `${baseId}:u`, kind: 'user', text,
      }), origin)
      return
    }
    const authorName = codexSubagentDisplayName(author ?? undefined)
    const spawnCallId = findSpawnCallForAgent(author)
    if (spawnCallId) {
      addRawEntry(withTs({
        id: `${baseId}:agent`, kind: 'assistant', text, parentId: spawnCallId,
      }), origin)
      return
    }
    addRawEntry(withTs({
      id: `${baseId}:agent`, kind: 'subagent', name: authorName, text, status: 'completed',
    }), origin)
  }

  const handleResponseItem = (
    p: Record<string, unknown>,
    segIdx: number,
    lineNo: number,
    ts: string | undefined,
  ): void => {
    const pt = asString(p.type)
    const baseId = asString(p.call_id) ?? asString(p.id) ?? `l${segIdx}_${lineNo}`
    const withTs = <T extends ExternalTimelineItem>(item: T): T =>
      ts ? { ...item, ts } : item

    if (pt === 'message') {
      const role = asString(p.role)
      const rawText = codexUserContentText(p.content)
      if (role === 'user') {
        const hookText = parseHookPromptXml(rawText)
        if (hookText) {
          addMessage('system', withTs({
            id: `${baseId}:hook`,
            kind: 'system',
            text: hookText,
          }), 'response')
          return
        }
        const text = codexVisibleUserMessageText(p)
        if (text.trim() && !isSyntheticUserText(text)) {
          addMessage('user', withTs({
            id: `${baseId}:u`,
            kind: 'user',
            text,
          }), 'response')
        }
      } else if (role === 'assistant') {
        const kinds = contentItemKinds(p) ?? []
        const isInterAgentKind = kinds.some((k) =>
          (k ?? '').toLowerCase().startsWith('multi_agent.inter_agent'))
        const isInternalAssistantKind = kinds.length > 0
          && kinds.every((k) => (k ?? '').toLowerCase().startsWith('multi_agent.'))
        if (isInterAgentKind || (!isInternalAssistantKind && parseInterAgentFrameworkText(rawText))) {
          const parsed = parseInterAgentFrameworkText(rawText)
          if (parsed) {
            handleAgentMessagePayload(parsed, baseId, ts, 'response')
            return
          }
        }
        if (isInternalAssistantKind) return
        const text = rawText
        if (text.trim()) {
          addMessage('assistant', withTs({
            id: `${baseId}:a`,
            kind: 'assistant',
            text,
          }), 'response')
        }
      } else if (role === 'agent' && rawText.trim()) {
        addMessage('assistant', withTs({
          id: `${baseId}:a`,
          kind: 'assistant',
          text: rawText,
        }), 'response')
      }
      return
    }

    if (pt === 'function_call' || pt === 'custom_tool_call') {
      let input: unknown = p.arguments ?? p.input
      if (typeof input === 'string') {
        try { input = JSON.parse(input) } catch { /* 保留原字符串 */ }
      }
      const name = asString(p.name) ?? 'tool'
      if (name === 'spawn_agent' || name === 'spawnAgent') {
        const args = asRecord(input) ?? {}
        const taskNameRaw = asString(args.task_name) ?? asString(args.taskName)
          ?? asString(args.title)
        const taskText = asString(args.message) ?? asString(args.prompt)
          ?? asString(args.task) ?? asString(args.description) ?? ''
        const title = taskNameRaw
          ? codexSubagentDisplayName(taskNameRaw, taskNameRaw)
          : (taskText.trim().split('\n')[0]?.trim().slice(0, 120) || 'spawn_agent')
        const spawnInput: Record<string, unknown> = {
          ...args,
          title,
          ...(taskText ? { task: taskText } : {}),
        }
        toolNames.set(baseId, 'spawn_subagent')
        addToolCall(withTs({
          id: baseId,
          kind: 'tool_call',
          name: 'spawn_subagent',
          callId: baseId,
          input: spawnInput,
          status: 'in_progress',
        }), 'response')
        registerSpawnCall(baseId, [taskNameRaw])
        return
      }
      toolNames.set(baseId, name)
      if (pt === 'custom_tool_call' && name === 'exec') batchedExec.add(baseId)
      addToolCall(withTs({
        id: baseId,
        kind: 'tool_call',
        name,
        callId: baseId,
        input,
        status: 'completed',
      }), 'response')
      return
    }

    if (pt === 'local_shell_call') {
      const name = 'local_shell'
      toolNames.set(baseId, name)
      addToolCall(withTs({
        id: baseId,
        kind: 'tool_call',
        name,
        callId: baseId,
        input: p.action ?? p,
        status: 'completed',
      }), 'response')
      return
    }

    if (pt === 'tool_search_call') {
      toolNames.set(baseId, 'tool_search')
      addToolCall(withTs({
        id: baseId,
        kind: 'tool_call',
        name: 'tool_search',
        callId: baseId,
        input: p.execution ?? p.arguments ?? p,
        status: 'completed',
      }), 'response')
      return
    }

    if (pt === 'function_call_output' || pt === 'custom_tool_call_output' || pt === 'tool_search_output') {
      // 委派 / 自动化提示投递在 V2 里也会以 raw function_call_output 镜像记录；
      // 它属于用户消息，不是工具输出（item_completed 里已有权威条目时由镜像去重合并）。
      const outputText = codexStringifyOutput(p.output ?? p.tools ?? p.execution)
      if (isDeliveredPromptOutput(p) && outputText.trim()) {
        addMessage('user', withTs({
          id: `${baseId}:u`,
          kind: 'user',
          text: outputText,
        }), 'response')
        return
      }
      const callEntry = toolCallByCallId.get(baseId)
      const isSpawnResult = callEntry?.item.name === 'spawn_subagent'
        || toolNames.get(baseId) === 'spawn_subagent'
      if (isSpawnResult) {
        const result = parseOutputRecord(p.output)
        const taskName = asString(result?.task_name) ?? asString(result?.taskName)
        if (taskName) {
          registerSpawnCall(baseId, [taskName])
          if (callEntry) {
            const input = asRecord(callEntry.item.input) ?? {}
            const currentTitle = asString(input.title)
            const display = codexSubagentDisplayName(taskName, '')
            if ((!currentTitle || currentTitle === 'spawn_agent' || currentTitle === 'spawn_subagent')
              && display) {
              replaceEntryItem(callEntry, {
                ...callEntry.item,
                input: { ...input, title: display },
              })
            }
          }
        }
      }
      const pName = asString(p.name)
      const namespace = asString(p.namespace)
      const fallbackName = pName ? (namespace ? `${namespace}__${pName}` : pName) : undefined
      const name = toolNames.get(baseId) ?? fallbackName
        ?? (pt === 'tool_search_output' ? 'tool_search' : undefined)
      addToolResult(withTs({
        id: `${baseId}:out`,
        kind: 'tool_result',
        ...(name ? { name } : {}),
        callId: baseId,
        output: outputText,
      }), 'response')
      return
    }

    if (pt === 'reasoning') {
      const text = reasoningText(p)
      if (text.trim()) {
        addMessage('thinking', withTs({
          id: `${baseId}:r`,
          kind: 'thinking',
          text,
        }), 'response')
      }
      return
    }

    if (pt === 'web_search_call') {
      const mapped = codexItemToTimeline({ ...p, type: 'WebSearch', id: baseId }, 'completed')
      if (mapped) addToolCall(withTs(mapped), 'response')
      return
    }

    if (pt === 'image_generation_call') {
      const mapped = codexItemToTimeline({ ...p, type: 'ImageGeneration', id: baseId }, 'completed')
      if (mapped) addToolCall(withTs(mapped), 'response')
      return
    }

    if (pt === 'compaction' || pt === 'context_compaction') {
      addMessage('summary', withTs({
        id: `${baseId}:compaction`,
        kind: 'summary',
        text: '上下文已压缩',
      }), 'response')
      return
    }

    if (pt === 'agent_message') {
      handleAgentMessagePayload(p, baseId, ts, 'response')
    }
  }

  const handleLegacyCollab = (
    pt: string,
    p: Record<string, unknown>,
    ts: string | undefined,
  ): void => {
    const callId = asString(p.call_id)
    if (!callId) return
    const isEnd = pt.endsWith('_end')
    const sender = asString(p.sender_thread_id)
    const receiver = asString(p.receiver_thread_id)
    const newThread = asString(p.new_thread_id)
    const prompt = asString(p.prompt)
    const model = asString(p.model)
    const effort = asString(p.reasoning_effort) ?? asString(p.reasoningEffort)
    let tool: string
    let receivers: string[] = []
    let agentsStates: Record<string, unknown> | undefined
    if (pt === 'collab_agent_spawn_begin' || pt === 'collab_agent_spawn_end') {
      tool = 'spawn_agent'
      if (newThread) receivers = [newThread]
      if (isEnd && newThread && p.status !== undefined) agentsStates = { [newThread]: p.status }
    } else if (pt === 'collab_agent_interaction_begin' || pt === 'collab_agent_interaction_end') {
      tool = 'send_input'
      if (receiver) receivers = [receiver]
      if (isEnd && receiver && p.status !== undefined) agentsStates = { [receiver]: p.status }
    } else if (pt === 'collab_waiting_begin' || pt === 'collab_waiting_end') {
      tool = 'wait'
      const ids = Array.isArray(p.receiver_thread_ids)
        ? p.receiver_thread_ids.map((x) => asString(x)).filter((x): x is string => !!x)
        : []
      receivers = ids
      if (isEnd) {
        const map: Record<string, unknown> = {}
        const statuses = asRecord(p.statuses)
        if (statuses) {
          for (const [threadId, val] of Object.entries(statuses)) map[threadId] = val
        }
        if (Array.isArray(p.agent_statuses)) {
          for (const entry of p.agent_statuses) {
            const rec = asRecord(entry)
            const threadId = asString(rec?.thread_id)
            if (threadId && rec?.status !== undefined) map[threadId] = rec.status
          }
        }
        if (Object.keys(map).length) agentsStates = map
      }
    } else if (pt === 'collab_close_begin' || pt === 'collab_close_end') {
      tool = 'close_agent'
      if (receiver) receivers = [receiver]
      if (isEnd && receiver && p.status !== undefined) agentsStates = { [receiver]: p.status }
    } else if (pt === 'collab_resume_begin' || pt === 'collab_resume_end') {
      tool = 'resume_agent'
      if (receiver) receivers = [receiver]
      if (isEnd && receiver && p.status !== undefined) agentsStates = { [receiver]: p.status }
    } else {
      return
    }
    const raw: Record<string, unknown> = {
      type: 'CollabAgentToolCall',
      id: callId,
      tool,
      status: isEnd ? 'completed' : 'inProgress',
      ...(sender ? { senderThreadId: sender } : {}),
      ...(receivers.length ? { receiverThreadIds: receivers } : {}),
      ...(prompt ? { prompt } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { reasoning_effort: effort } : {}),
      ...(agentsStates ? { agentsStates } : {}),
    }
    const mapped = codexItemToTimeline(raw, isEnd ? 'completed' : 'started')
    if (!mapped) return
    const withTs = ts ? { ...mapped, ts } : mapped
    if (mapped.kind === 'tool_call') {
      if (mapped.name === 'spawn_subagent') {
        const callId = mapped.callId ?? mapped.id
        registerSpawnCall(callId, receivers)
      }
      addToolCall(withTs, 'legacy')
    } else if (mapped.kind === 'subagent') addRawEntry(withTs, 'legacy')
  }

  const handleEventMsg = (
    p: Record<string, unknown>,
    segIdx: number,
    lineNo: number,
    ts: string | undefined,
  ): void => {
    const pt = asString(p.type)
    if (!pt) return
    const lineBase = `l${segIdx}_${lineNo}`
    const withTs = <T extends ExternalTimelineItem>(item: T): T =>
      ts ? { ...item, ts } : item

    if (pt === 'user_message') {
      const { message, text } = legacyUserEventText(p)
      const hookText = parseHookPromptXml(text)
      if (hookText) {
        addMessage('system', withTs({
          id: `${lineBase}:hook`,
          kind: 'system',
          text: hookText,
        }), 'legacy')
        return
      }
      if (message.trimStart() && isSyntheticUserText(message)) return
      if (text.trim()) {
        addMessage('user', withTs({
          id: `${lineBase}:u`,
          kind: 'user',
          text,
        }), 'legacy')
      }
      return
    }
    if (pt === 'agent_message') {
      const text = asString(p.message) ?? asString(p.text) ?? ''
      if (text.trim()) {
        addMessage('assistant', withTs({
          id: `${lineBase}:a`,
          kind: 'assistant',
          text,
        }), 'legacy')
      }
      return
    }
    if (pt === 'agent_reasoning' || pt === 'agent_reasoning_raw_content') {
      const text = asString(p.text) ?? asString(p.message) ?? ''
      appendLegacyThinking(text, ts, `${lineBase}:r`)
      return
    }
    if (pt === 'agent_reasoning_section_break') {
      resetLegacyThinking()
      return
    }
    if (pt === 'context_compacted') {
      addMessage('summary', withTs({
        id: `${lineBase}:compact`,
        kind: 'summary',
        text: '上下文已压缩',
      }), 'legacy')
      return
    }
    if (pt === 'entered_review_mode') {
      const mapped = codexItemToTimeline({ ...p, type: 'EnteredReviewMode', id: lineBase }, 'completed')
      if (mapped) addRawEntry(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'exited_review_mode') {
      const mapped = codexItemToTimeline({ ...p, type: 'ExitedReviewMode', id: lineBase }, 'completed')
      if (mapped) addMessage('assistant', withTs(mapped), 'legacy')
      return
    }
    if (pt === 'plan_update') {
      const plan = Array.isArray(p.plan) ? p.plan : []
      const lines = plan.map((entry) => {
        const r = asRecord(entry)
        const step = asString(entry) ?? strField(r, 'step', 'text') ?? ''
        const status = strField(r, 'status')
        return status ? `- [${status}] ${step}` : `- ${step}`
      }).filter(Boolean)
      const explanation = strField(p, 'explanation') ?? ''
      const text = [explanation, ...lines].filter(Boolean).join('\n')
      if (text.trim()) {
        addMessage('assistant', withTs({
          id: `${lineBase}:plan`,
          kind: 'assistant',
          text,
        }), 'legacy')
      }
      return
    }
    if (pt === 'web_search_begin' || pt === 'web_search_end') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = pt === 'web_search_begin'
        ? codexItemToTimeline({ type: 'WebSearch', id: callId, query: '' }, 'started')
        : codexItemToTimeline({
            type: 'WebSearch',
            id: callId,
            query: p.query,
            action: p.action,
            results: p.results,
          }, 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'image_generation_begin' || pt === 'image_generation_end') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = pt === 'image_generation_begin'
        ? codexItemToTimeline({ type: 'ImageGeneration', id: callId, status: 'in_progress' }, 'started')
        : codexItemToTimeline({ ...p, type: 'ImageGeneration', id: callId }, 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'exec_command_begin' || pt === 'exec_command_end') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = codexItemToTimeline({
        ...p,
        type: 'CommandExecution',
        id: callId,
        command: p.command ?? [],
        aggregated_output: p.aggregated_output,
        exit_code: p.exit_code,
        status: pt === 'exec_command_begin'
          ? 'inProgress'
          : (asString(p.status) ?? (numField(p, 'exit_code') === 0 ? 'completed' : 'failed')),
      }, pt === 'exec_command_begin' ? 'started' : 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'patch_apply_begin' || pt === 'patch_apply_end') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = codexItemToTimeline({
        ...p,
        type: 'FileChange',
        id: callId,
        changes: p.changes ?? [],
        stdout: p.stdout,
        stderr: p.stderr,
        status: pt === 'patch_apply_begin'
          ? 'inProgress'
          : (asString(p.status) ?? (p.success === false ? 'failed' : 'completed')),
      }, pt === 'patch_apply_begin' ? 'started' : 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'view_image_tool_call') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = codexItemToTimeline({
        ...p,
        type: 'ImageView',
        id: callId,
        path: p.path,
      }, 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'mcp_tool_call_begin' || pt === 'mcp_tool_call_end') {
      const callId = asString(p.call_id)
      if (!callId) return
      const inv = asRecord(p.invocation) ?? {}
      const raw: Record<string, unknown> = {
        type: 'McpToolCall',
        id: callId,
        server: inv.server,
        tool: inv.tool,
        arguments: inv.arguments,
        status: pt === 'mcp_tool_call_begin' ? 'inProgress' : 'completed',
      }
      if (pt === 'mcp_tool_call_end') {
        const result = normalizeRustResult(p.result)
        if (result.err !== undefined) {
          raw.error = result.err
          raw.status = 'failed'
        } else {
          raw.result = result.ok
        }
      }
      const mapped = codexItemToTimeline(raw, pt === 'mcp_tool_call_begin' ? 'started' : 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt === 'dynamic_tool_call_request' || pt === 'dynamic_tool_call_response') {
      const callId = asString(p.call_id)
      if (!callId) return
      const mapped = codexItemToTimeline({
        ...p,
        type: 'DynamicToolCall',
        id: callId,
        status: pt === 'dynamic_tool_call_request'
          ? 'inProgress'
          : (p.success === false ? 'failed' : 'completed'),
        content_items: p.content_items,
        success: p.success,
        error: p.error,
      }, pt === 'dynamic_tool_call_request' ? 'started' : 'completed')
      if (mapped) addToolCall(withTs(mapped), 'legacy')
      return
    }
    if (pt.startsWith('collab_')) {
      handleLegacyCollab(pt, p, ts)
      return
    }
    if (pt === 'sub_agent_activity') {
      const eventId = asString(p.event_id) ?? asString(p.call_id) ?? asString(p.id) ?? lineBase
      handleSubAgentActivityItem({
        ...p,
        id: eventId,
        agent_path: p.agent_path,
        agent_thread_id: p.agent_thread_id,
        reasoning_effort: p.reasoning_effort,
      }, ts, 'legacy')
    }
  }

  for (const [segIdx, seg] of segments.entries()) {
    for await (const rec of readJsonlLines(
      seg.path,
      seg.endByteOffset !== undefined ? { endByteOffset: seg.endByteOffset } : undefined,
    )) {
      if (rec.bad) { warnings++; continue }
      const r = asRecord(rec.parsed)
      if (!r) continue
      const ordinal = numField(r, 'ordinal')
      // session_meta 只做元数据，不参与 ordinal 过滤/去重（续写页的 meta 可能与首条消息同 ordinal）
      if (r.type !== 'session_meta' && ordinal !== undefined) {
        if (seg.startOrdinal !== undefined && ordinal < seg.startOrdinal) continue
        if (seg.endOrdinalExclusive !== undefined && ordinal >= seg.endOrdinalExclusive) continue
        if (seenOrdinals.has(ordinal)) continue
        seenOrdinals.add(ordinal)
      }
      const ts = asString(r.timestamp)
      const tsMs = toMs(r.timestamp)
      if (tsMs !== undefined) {
        createdAt = createdAt === undefined ? tsMs : Math.min(createdAt, tsMs)
        updatedAt = updatedAt === undefined ? tsMs : Math.max(updatedAt, tsMs)
      }
      if (r.type === 'session_meta') {
        const p = asRecord(r.payload)
        const metaId = asString(p?.id) ?? asString(p?.session_id)
        if (metaId) id = metaId
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
        if (p) sessionInfo = parseSessionMetaInfo(p)
        continue
      }
      if (r.type === 'turn_context') {
        const p = asRecord(r.payload)
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
        continue
      }
      if (r.type === 'token_usage_record') {
        const p = asRecord(r.payload)
        const next = usageFromCodex(p?.thread_token_usage) ?? usageFromCodex(p?.usage)
        if (next) usage = next
        continue
      }
      if (r.type === 'response_item') {
        const p = asRecord(r.payload)
        if (p) handleResponseItem(p, segIdx, rec.lineNo, ts)
        continue
      }
      if (r.type === 'inter_agent_communication') {
        const p = asRecord(r.payload)
        if (p) {
          const agentBase = asString(p.id) ?? `iac_${segIdx}_${rec.lineNo}`
          handleAgentMessagePayload(p, agentBase, ts, 'legacy')
        }
        continue
      }
      if (r.type === 'inter_agent_communication_metadata') continue
      if (r.type === 'event_msg') {
        const p = asRecord(r.payload)
        if (!p) continue
        const pt = asString(p.type)
        if (pt === 'token_count') {
          const info = asRecord(p.info)
          const next = usageFromCodex(info?.total_token_usage)
          if (next) usage = next
          continue
        }
        if (pt === 'item_completed') {
          const item = asRecord(p.item)
          if (!item) continue
          const rawType = asString(item.type) ?? ''
          const itemId = asString(item.id) ?? `${segIdx}_${rec.lineNo}`
          if (rawType === 'UserMessage' || rawType === 'userMessage') {
            const t = codexVisibleUserMessageText(item, false).trim()
            if (!t || isSyntheticUserText(t)) continue
            addMessage('user', ts
              ? { id: `codex:${itemId}:u`, kind: 'user', text: t, ts }
              : { id: `codex:${itemId}:u`, kind: 'user', text: t }, 'item')
            continue
          }
          if (rawType === 'SubAgentActivity' || rawType === 'subAgentActivity') {
            handleSubAgentActivityItem(item, ts, 'item')
            continue
          }
          const mapped = codexItemToTimeline(item, 'completed')
          if (!mapped) continue
          const withTs = ts ? { ...mapped, ts } : mapped
          if (mapped.kind === 'tool_call') {
            sawItemCompletedTool = true
            if (mapped.name === 'spawn_subagent') {
              const input = asRecord(mapped.input)
              const recvRaw = input?.receiver_thread_ids ?? input?.receiverThreadIds
              const receivers = Array.isArray(recvRaw)
                ? recvRaw.map((x) => asString(x)).filter((x): x is string => !!x)
                : []
              const taskName = asString(input?.task_name) ?? asString(input?.taskName)
              const callId = mapped.callId ?? mapped.id
              registerSpawnCall(callId, [...receivers, taskName])
            }
            addToolCall(withTs, 'item')
          } else if (mapped.kind === 'tool_result') {
            addToolResult(withTs, 'item')
          } else if (mapped.kind === 'assistant') {
            addMessage('assistant', withTs, 'item')
          } else if (mapped.kind === 'thinking') {
            addMessage('thinking', withTs, 'item')
          } else if (mapped.kind === 'user') {
            addMessage('user', withTs, 'item')
          } else if (mapped.kind === 'system') {
            if (rawType === 'HookPrompt' || rawType === 'hookPrompt') {
              addMessage('system', withTs, 'item')
            } else {
              addRawEntry(withTs, 'item')
            }
          } else if (mapped.kind === 'summary') {
            addMessage('summary', withTs, 'item')
          } else {
            addRawEntry(withTs, 'item')
          }
          continue
        }
        handleEventMsg(p, segIdx, rec.lineNo, ts)
      }
    }
  }

  // 补齐工具结果名称；response_item 的镜像输出若已有权威工具条目，优先用工具条目的输出
  for (const entry of entries) {
    if (entry.item.kind !== 'tool_result' || !entry.callId) continue
    const callEntry = toolCallByCallId.get(entry.callId)
    if (!entry.item.name) {
      const name = toolNames.get(entry.callId) ?? callEntry?.item.name
      if (name) entry.item = { ...entry.item, name }
    } else if (entry.item.name === entry.callId) {
      const name = toolNames.get(entry.callId) ?? callEntry?.item.name
      if (name) entry.item = { ...entry.item, name }
    }
    if (entry.origin === 'response' && callEntry
      && (callEntry.origin === 'item' || callEntry.origin === 'legacy')) {
      if (callEntry.item.name && entry.item.name !== callEntry.item.name) {
        entry.item = { ...entry.item, name: callEntry.item.name }
      }
      if (typeof callEntry.item.output === 'string' && callEntry.item.output.trim()) {
        entry.item = { ...entry.item, output: callEntry.item.output }
      }
    }
  }

  // 丢弃 paginated 镜像里重复的批量 exec 包装
  let ordered = entries
  if (sawItemCompletedTool && batchedExec.size) {
    ordered = ordered.filter((e) =>
      !((e.item.kind === 'tool_call' || e.item.kind === 'tool_result')
        && !!e.callId && batchedExec.has(e.callId)))
  }
  // 投递提示已被 item_completed 的 FunctionCallOutput 还原成用户消息时，
  // 未带 kind/name 的 raw function_call_output 镜像会留下孤立的“工具输出”，一并过滤。
  const userMessageTexts = new Set(
    entries
      .filter((e) => e.item.kind === 'user' && e.item.text?.trim())
      .map((e) => e.item.text as string),
  )
  if (userMessageTexts.size) {
    ordered = ordered.filter((e) =>
      !(e.item.kind === 'tool_result'
        && !!e.item.output
        && userMessageTexts.has(e.item.output)
        && !(e.callId && toolCallByCallId.has(e.callId))))
  }

  // 镜像消息 / 思考 / hook / 压缩标记去重：item > legacy > response
  const roles: MirrorRole[] = ['user', 'assistant', 'thinking', 'system', 'summary']
  const dropEntries = new Set<TimelineEntry>()
  for (const role of roles) {
    const roleEntries = ordered.filter((e) => e.role === role)
    if (roleEntries.length <= 1) continue
    const keyOf = (e: TimelineEntry): string => mirrorKey(e.item.text ?? '')
    const strictKeyOf = (e: TimelineEntry): string => strictMirrorKey(e.item.text ?? '')
    const itemEntries = roleEntries.filter((e) => e.origin === 'item')
    const legacyEntries = roleEntries.filter((e) => e.origin === 'legacy')
    const responseEntries = roleEntries.filter((e) => e.origin === 'response')
    const itemStrictCounts = new Map<string, number>()
    const canonicalCounts = new Map<string, number>()
    for (const e of itemEntries) {
      const sk = strictKeyOf(e)
      itemStrictCounts.set(sk, (itemStrictCounts.get(sk) ?? 0) + 1)
      const k = keyOf(e)
      canonicalCounts.set(k, (canonicalCounts.get(k) ?? 0) + 1)
    }
    const itemStrictRemaining = new Map(itemStrictCounts)
    const canonicalEntries: TimelineEntry[] = [...itemEntries]
    for (const e of legacyEntries) {
      const sk = strictKeyOf(e)
      const n = itemStrictRemaining.get(sk) ?? 0
      if (n > 0) {
        itemStrictRemaining.set(sk, n - 1)
        dropEntries.add(e)
      } else {
        const k = keyOf(e)
        canonicalCounts.set(k, (canonicalCounts.get(k) ?? 0) + 1)
        canonicalEntries.push(e)
      }
    }
    const compareText = (e: TimelineEntry): string =>
      (e.item.text ?? '').replace(/\s+/g, ' ').trim()
    const canonicalTexts = role === 'thinking'
      ? canonicalEntries.map(compareText).filter(Boolean)
      : []
    for (const e of responseEntries) {
      const k = keyOf(e)
      const n = canonicalCounts.get(k) ?? 0
      if (n > 0) {
        canonicalCounts.set(k, n - 1)
        dropEntries.add(e)
        continue
      }
      if (role === 'thinking' && canonicalTexts.length) {
        const rt = compareText(e)
        if (rt && canonicalTexts.some((ct) => ct.includes(rt) || rt.includes(ct))) {
          dropEntries.add(e)
        }
      }
    }
  }
  if (dropEntries.size) ordered = ordered.filter((e) => !dropEntries.has(e))

  // 结果早于调用出现时（罕见的乱序记录），把它挪到对应工具调用之后
  for (const [callId, resultEntry] of toolResultByCallId) {
    if (!ordered.includes(resultEntry)) continue
    const callEntry = toolCallByCallId.get(callId)
    if (!callEntry || !ordered.includes(callEntry)) continue
    const resultIdx = ordered.indexOf(resultEntry)
    const callIdx = ordered.indexOf(callEntry)
    if (resultIdx < callIdx) {
      ordered = ordered.filter((e) => e !== resultEntry)
      const newCallIdx = ordered.indexOf(callEntry)
      ordered.splice(newCallIdx + 1, 0, resultEntry)
    }
  }

  const items = ordered.map((e) => e.item)
  const titleText = firstUser ?? firstAssistant
    ?? (sessionInfo ? agentLabelFromInfo(sessionInfo) : undefined)
  const title = titleText ? clipTitle(titleText, 80) : undefined
  return {
    ...(id ? { id } : {}),
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    items,
    warnings,
    ...(usage ? { usage } : {}),
  }
}

export const codexAdapter: ExternalAdapter = {
  id: 'codex',
  label: 'Codex',

  permissions: () => CODEX_PERMISSIONS,
  createHost: (opts) => createCodexHost(opts),
  probe: (opts) => probeCodex(opts),

  async readSummary(filePath, fileId, mtimeMs): Promise<ParsedSummary> {
    const { lines, truncated } = await readHeadLines(filePath, SUMMARY_MAX_BYTES, SUMMARY_MAX_LINES)
    let id = fileId
    let cwd: string | undefined
    let createdAt: number | undefined
    let model: string | undefined
    let firstUser: string | undefined
    let preview: string | undefined
    let sessionInfo: SessionMetaInfo | undefined
    let subagentStartOrdinal: number | undefined

    const applyRecord = (r: Record<string, unknown> | undefined): void => {
      if (!r) return
      const ordinal = numField(r, 'ordinal')
      // 子代理复制前缀是继承的父线程上下文，不属于该线程自己的对话/标题
      if (r.type !== 'session_meta' && subagentStartOrdinal !== undefined
        && ordinal !== undefined && ordinal < subagentStartOrdinal) {
        return
      }
      const ts = toMs(r.timestamp)
      if (ts !== undefined && createdAt === undefined) createdAt = ts
      if (r.type === 'session_meta') {
        const p = asRecord(r.payload)
        const metaId = asString(p?.id) ?? asString(p?.session_id)
        if (metaId) id = metaId
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
        if (p) {
          sessionInfo = parseSessionMetaInfo(p)
          if (sessionInfo.subagentHistoryStartOrdinal !== undefined) {
            subagentStartOrdinal = sessionInfo.subagentHistoryStartOrdinal
          }
        }
      } else if (r.type === 'turn_context') {
        const p = asRecord(r.payload)
        if (asString(p?.cwd)) cwd = p?.cwd as string
        if (asString(p?.model)) model = p?.model as string
      } else if (r.type === 'response_item') {
        const p = asRecord(r.payload)
        if (p?.type === 'message' && p.role === 'user' && !firstUser) {
          const t = codexVisibleUserMessageText(p).trim()
          if (t && !parseHookPromptXml(t) && !isSyntheticUserText(t)) firstUser = t
        } else if (p?.type === 'message' && p.role === 'assistant' && !preview) {
          const kinds = contentItemKinds(p) ?? []
          const internalAssistant = kinds.length > 0
            && kinds.every((k) => (k ?? '').toLowerCase().startsWith('multi_agent.'))
          const rawText = codexUserContentText(p.content).trim()
          if (!internalAssistant && rawText && !parseInterAgentFrameworkText(rawText)) {
            preview = rawText
          }
        }
      } else if (r.type === 'event_msg') {
        const p = asRecord(r.payload)
        const pt = asString(p?.type)
        if (pt === 'user_message' && !firstUser) {
          const { message, text } = legacyUserEventText(p ?? {})
          if (text.trim() && !parseHookPromptXml(text)
            && !(message.trimStart() && isSyntheticUserText(message))) {
            firstUser = text.trim()
          }
        } else if (pt === 'agent_message' && !preview) {
          preview = asString(p?.message)?.trim()
        } else if (pt === 'item_completed') {
          const item = asRecord(p?.item)
          const rawType = asString(item?.type) ?? ''
          if ((rawType === 'UserMessage' || rawType === 'userMessage') && !firstUser) {
            const t = codexVisibleUserMessageText(item ?? {}, false).trim()
            if (t && !isSyntheticUserText(t)) firstUser = t
          } else if ((rawType === 'AgentMessage' || rawType === 'agentMessage') && !preview) {
            const t = itemText(item ?? {}).trim()
            if (t) preview = t
          } else if ((rawType === 'FunctionCallOutput' || rawType === 'functionCallOutput') && !firstUser) {
            const mapped = codexItemToTimeline(item ?? {}, 'completed')
            const t = mapped?.kind === 'user' ? (mapped.text ?? '').trim() : ''
            if (t && !isSyntheticUserText(t)) firstUser = t
          }
        }
      }
    }

    for (const line of lines) applyRecord(asRecord(parseJson(line)))
    // 超大 session_meta 占满头部窗口时退回逐行流式扫描，确保仍能拿到 id / 标题；
    // 子代理线程在顶层列表隐藏，不必为它扫描庞大的继承前缀。
    if (lines.length === 0 || (truncated && !firstUser && !sessionInfo?.isSubagent)) {
      let scanned = 0
      for await (const rec of readJsonlLines(filePath)) {
        if (rec.parsed) applyRecord(asRecord(rec.parsed))
        scanned++
        if (sessionInfo?.isSubagent && !firstUser && !preview) break
        if (firstUser || scanned >= 5000) break
      }
    }

    const first = firstUser ? clipTitle(firstUser, 160) : undefined
    const agentLabel = sessionInfo ? agentLabelFromInfo(sessionInfo) : undefined
    return {
      id,
      title: clipTitle(firstUser ?? preview ?? agentLabel ?? '未命名会话', 80),
      ...(cwd ? { cwd } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      updatedAt: mtimeMs,
      ...(model ? { model } : {}),
      ...(first ? { preview: first } : preview ? { preview: clipTitle(preview, 160) } : {}),
      ...(sessionInfo?.isSubagent ? { isSubagent: true } : {}),
      ...(sessionInfo?.parentId ? { parentId: sessionInfo.parentId } : {}),
      ...(sessionInfo?.agentPath ? { agentPath: sessionInfo.agentPath } : {}),
    }
  },

  mergeGroupSummary(files: ExternalSessionFileInfo[]): ExternalSessionSummary {
    const byUpdated = [...files].sort((a, b) =>
      a.summary.updatedAt - b.summary.updatedAt || a.path.localeCompare(b.path))
    const primary = byUpdated[byUpdated.length - 1].summary
    // 标题 / 预览取逻辑会话最早那一页的真实内容（续写页可能只包含后来的追问）
    const chronological = [...files].sort((a, b) => {
      const at = a.summary.createdAt ?? a.summary.updatedAt
      const bt = b.summary.createdAt ?? b.summary.updatedAt
      return at - bt || a.summary.updatedAt - b.summary.updatedAt || a.path.localeCompare(b.path)
    })
    const title = chronological
      .map((f) => f.summary.title)
      .find((t) => t && t !== '未命名会话' && t.trim()) ?? primary.title
    const preview = chronological
      .map((f) => f.summary.preview)
      .find((p) => p && p.trim()) ?? primary.preview
    const cwd = [...byUpdated].reverse().map((f) => f.summary.cwd).find((x) => x) ?? primary.cwd
    const model = [...byUpdated].reverse().map((f) => f.summary.model).find((x) => x) ?? primary.model
    const createdAts = files
      .map((f) => f.summary.createdAt)
      .filter((x): x is number => typeof x === 'number')
    return {
      ...primary,
      title,
      ...(preview ? { preview } : {}),
      ...(cwd ? { cwd } : {}),
      ...(model ? { model } : {}),
      ...(createdAts.length ? { createdAt: Math.min(...createdAts) } : {}),
      updatedAt: Math.max(...files.map((f) => f.summary.updatedAt)),
    }
  },

  async parseDetail(filePath, allFiles): Promise<ParsedDetail> {
    const segments = await resolveLineage([filePath], allFiles)
    return parseDetailSegments(segments.length ? segments : [{ path: filePath, startOrdinal: 1 }])
  },

  async parseGroupDetail(files, allFiles): Promise<ParsedDetail> {
    const paths = files.map((f) => f.path)
    if (!paths.length) return { items: [], warnings: 0 }
    const segments = await resolveLineage(paths, allFiles)
    return parseDetailSegments(segments.length ? segments : [{ path: paths[0], startOrdinal: 1 }])
  },
}
