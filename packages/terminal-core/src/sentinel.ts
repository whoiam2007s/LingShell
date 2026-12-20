import { randomBytes } from 'node:crypto'

// 剥控制序列：CSI（含 ? > = ! 等私有前缀/中间字节）、OSC（BEL 或 ESC \ 结尾）、字符集切换 ESC ( B、单字符 ESC 7/8/=/>/M 等。
// 不只是 bash 的输出：在 tmux 里（保持会话）看到的是 tmux 重绘出来的字节流，常夹着 ESC(B ESC[m ESC[K ESC[?25l 光标定位等
// eslint-disable-next-line no-control-regex -- 剥 ANSI 必须匹配 ESC(\x1b)/BEL(\x07) 控制字符
const ANSI = /\x1b\[[0-9;?<=>! ]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()*+][0-9A-Za-z]|\x1b[78=>DEHMc]/g
export function stripAnsi(s: string): string { return s.replace(ANSI, '') }

export interface Sentinel {
  id: string
  startMarker: string   // __CW_START_<id>__
  endMarker: string     // __CW_END_<id>__   (后跟 <exitCode>__)
  wrapped: string       // 实际写入终端的命令行
}

export function makeSentinel(command: string): Sentinel {
  // 真随机：可预测的 id 能被命令输出伪造结束标记
  const id = randomBytes(8).toString('hex')
  const startMarker = `__CW_START_${id}__`
  const endMarker = `__CW_END_${id}__`
  // 命令单引号包起来交给 eval：原样拼接时 `#` 会注释掉结束标记、`cmd &` 拼成 `&;` 语法错、
  // 多行/heredoc 收不了尾。整条仍是一行，bash 先解析完再执行，回显不会混进捕获。
  // 行首空格 → 利用 HISTCONTROL=ignorespace 抑制 history
  // eval 前缀 PAGER/GIT_PAGER=cat：只对本次 eval 生效且导出给子进程，git log 等不会卡进分页器
  const quoted = `'${command.replace(/'/g, `'\\''`)}'`
  const wrapped = ` printf '%s\\n' '${startMarker}'; PAGER=cat GIT_PAGER=cat eval ${quoted}; printf '${endMarker}%d__\\n' $?`
  return { id, startMarker, endMarker, wrapped }
}

export interface SentinelResult {
  output: string
  exitCode: number
  truncated?: boolean
  /** 命令停在等用户输入：这里是那句提示（如 "(y/n)"），调用方据此提示模型换非交互写法 */
  needsInput?: string
  /** 因为长时间无输出被判为卡住（stalled 只在 needsInput 时出现，也是超时兜底的前置标记） */
  stalled?: boolean
  /**
   * handoff 模式：判定为等输入后**没有中止**，命令和终端都留在原地交给用户敲答案。
   * 这时终端里那条命令还在跑，调用方不应再往这个终端发命令。
   */
  handedOff?: boolean
  /** auto 模式：中途替用户自动回答过的答案（按顺序，最多 5 个）—— 上层据此告诉用户「AI 替你答了什么」 */
  autoAnswered?: string[]
}

export class SentinelParser {
  // 输出按 chunk 只追加、收尾时 join 一次：以前维护一个不断变大的 buf，
  // 每次 slice 都会把拼接树扁平化（整串复制），长输出是实打实的 O(n²)。
  private parts: string[] = []
  private len = 0        // parts 的总长度（= 已开始的输出长度，用于换算结束标记的绝对位置）
  private scan = ''      // 待扫的尾巴（有界）：结束标记只可能出现在最近的数据里
  private pre = ''       // 还没找到开始标记时的累积（有界；标记前是回显行，本来就要丢）
  private started = false
  private done: SentinelResult | null = null
  private rest = ''   // 结束标记行之后的剩余文本（已剥 ANSI），原始 chunk 定位不到标记时兜底
  private startRe: RegExp
  private endRe: RegExp

  private static readonly SCAN_CAP = 64 * 1024
  private static readonly PRE_CAP = 8 * 1024

  constructor(private s: Sentinel) {
    // startMarker 后紧跟换行（printf '%s\n' 打印的那个），借此跳过命令回显行里的字面量 startMarker
    this.startRe = new RegExp(`${escapeRe(s.startMarker)}\\r?\\n`)
    this.endRe = new RegExp(`${escapeRe(s.endMarker)}(\\d+)__`)
  }

  feed(chunk: string): void {
    if (this.done) return
    const s = stripAnsi(chunk)
    if (!this.started) {
      // 关键：startMarker 会出现两次——① 命令回显行（bash 把整条 wrapped 命令回显，
      // 内含 `'__CW_START__'` 字面量）② printf 真正打印的、独占一行的 startMarker。
      // 必须锚定 ②：要求 startMarker 紧跟换行（printf '%s\n' 打印后是换行）。
      this.pre += s
      const sm = this.startRe.exec(this.pre)
      if (!sm) {
        if (this.pre.length > SentinelParser.PRE_CAP) this.pre = this.pre.slice(-SentinelParser.PRE_CAP)
        return
      }
      const head = this.pre.slice(sm.index + sm[0].length)
      this.pre = ''
      this.started = true
      this.ingest(head)
      return
    }
    this.ingest(s)
  }

  private ingest(s: string): void {
    if (!s) return
    this.parts.push(s)
    this.len += s.length
    this.scan += s
    const m = this.endRe.exec(this.scan)
    if (!m) {
      if (this.scan.length > SentinelParser.SCAN_CAP) this.scan = this.scan.slice(-SentinelParser.SCAN_CAP)
      return
    }
    // scan 是输出的尾巴：绝对位置 = 总长 - 尾巴长 + 命中下标
    const at = this.len - this.scan.length + m.index
    const all = this.parts.join('')
    this.done = { output: stripTrailingNewline(stripLeadingNewline(all.slice(0, at))), exitCode: parseInt(m[1], 10) }
    this.rest = stripLeadingNewline(all.slice(at + m[0].length))
    this.parts = []; this.len = 0; this.scan = ''
  }

  result(): SentinelResult | null { return this.done }

  // 超时时取已捕获的部分输出（startMarker 之后，结束标记未到）
  partial(): string { return !this.started ? '' : this.done ? this.done.output : stripLeadingNewline(this.parts.join('')) }

  // 结束标记所在 chunk 里标记行之后的文本（通常是 shell 提示符），需转发给 UI。
  // 优先在原始 chunk 里定位以保留颜色；标记跨 chunk 时退回剥过 ANSI 的剩余文本。
  tail(rawChunk: string): string {
    const m = new RegExp(`${escapeRe(this.s.endMarker)}\\d+__(\\r?\\n)?`).exec(rawChunk)
    return m ? rawChunk.slice(m.index + m[0].length) : this.rest
  }
}

function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function stripLeadingNewline(s: string): string { return s.replace(/^\r?\n/, '') }
function stripTrailingNewline(s: string): string { return s.replace(/\r?\n$/, '') }

// ── 不可见标记（OSC 6973）：Windows 本地 Git Bash 用 ──
// ConPTY 自己维护一份屏幕，终端尺寸一变就整屏重画：哨兵包装行和 __CW_ 文字标记即使当时没转给 UI，事后也会被重画出来。
// 所以那边改成：终端里只敲 ` AI`（启动终端时经环境变量导入的 bash 函数，见 LocalTerminal.ts），函数把它换成青色的命令文字，
// 真正要执行的命令（含保险箱明文）和随机 id 写在临时文件里由函数读出。输出原样显示给用户（和 ConPTY 屏幕一致，重画不出怪东西）。
// 标记：ConPTY 只保证「屏幕上的文字」之间的先后，OSC 是立即转发、文字要等下一帧才发（实测短输出 20 次全部是 OSC 先到）。所以
//   开始 = OSC 6973;S;<id>（命令输出一定在它之后产生，不会跑到它前面）；
//   结束 = 隐藏属性（SGR 8）的文字 __CW_END_<id>_<码>__ 独占一行：和输出同为文字、顺序可靠，重画时也保持隐藏（看起来是一行空白）
export const OSC_MARK = 6973

/** 和 SentinelParser 同样的用法：feed 原始数据，result / partial / tail */
export interface CaptureParser { feed(chunk: string): void; result(): SentinelResult | null; partial(): string; tail(rawChunk: string): string }

export class OscSentinelParser implements CaptureParser {
  // 同 SentinelParser：原始字节按 chunk 追加，只在收尾时 join + 剥一次 ANSI；
  // 判断结束标记用有界的尾巴，避免每次 slice 触发整串扁平化（长输出 O(n²) 的另一半来源）。
  private parts: string[] = []
  private pre = ''
  private scan = ''
  private started = false
  private done: SentinelResult | null = null
  private rest = ''
  private start: string
  private endRe: RegExp
  /** display：函数在开始标记前写回提示符那行的命令文字。ConPTY 可能让它晚于开始标记到达，混进输出开头，要去掉 */
  constructor(private id: string, private display = '') {
    this.start = `\x1b]${OSC_MARK};S;${id}`
    this.endRe = new RegExp(`__CW_END_${id}_(\\d+)__`)
  }
  private dropDisplay(out: string): string {
    const d = this.display.split('\n').map((l) => l.trimEnd())
    const lines = out.split('\n')
    while (lines.length && !lines[0].trim()) lines.shift()   // 回提示符那行的 \r 剥完是空行
    // 第一行前面可能带着重画出来的提示符（"$ echo hi"），只比结尾；其余行逐行相等
    if (d[0] && lines.length >= d.length && lines[0].trimEnd().endsWith(d[0]) && d.slice(1).every((l, k) => lines[k + 1].trimEnd() === l)) lines.splice(0, d.length)
    return lines.join('\n')
  }
  feed(chunk: string): void {
    if (this.done) return
    if (!this.started) {
      this.pre += chunk
      const i = this.pre.indexOf(this.start)
      if (i < 0) { this.pre = this.pre.slice(-64); return }   // 标记前是回显行，只留尾巴防标记跨 chunk
      const j = this.pre.slice(i).search(/\x07|\x1b\\/)   // eslint-disable-line no-control-regex
      if (j < 0) { if (this.pre.length > 65536) this.pre = this.pre.slice(-65536); return }
      const after = this.pre.slice(i + j + (this.pre[i + j] === '\x07' ? 1 : 2))
      this.pre = ''
      this.started = true
      this.ingest(after)
      return
    }
    this.ingest(chunk)
  }

  private ingest(s: string): void {
    if (!s) return
    this.parts.push(s)
    this.scan += s
    // 结束标记只有 ~35 字节：留 16KB 尾巴足够覆盖 ConPTY 插入的控制序列，剥的字节数比 64KB 少 4 倍
    const WIN = 8 * 1024
    // 结束标记只可能在最近的数据里：只剥有界的尾巴来判断（以前每个 chunk 都剥整个 buf）
    if (!this.endRe.test(stripAnsi(this.scan))) {
      if (this.scan.length > WIN * 2) this.scan = this.scan.slice(-WIN * 2)
      return
    }
    // 命中才整段拼一次、剥一次（收尾只发生一次）
    const plain = stripAnsi(this.parts.join(''))
    const m = this.endRe.exec(plain)
    if (m) {
      const out = this.dropDisplay(plain.slice(0, m.index).replace(/\r\n?/g, '\n'))
      this.done = { output: out.replace(/\n+$/, ''), exitCode: parseInt(m[1], 10) }
      this.rest = plain.slice(m.index + m[0].length).replace(/^\r?\n/, '')
      this.parts = []; this.scan = ''
    }
  }
  result(): SentinelResult | null { return this.done }
  partial(): string { return !this.started ? '' : this.done ? this.done.output : stripAnsi(this.parts.join('')).replace(/\r\n?/g, '\n') }
  // 原样显示模式下 tail 不会再转发（输出已经原样到了 UI），这里只给接口兜底
  tail(rawChunk: string): string {
    const m = this.endRe.exec(stripAnsi(rawChunk))
    return m ? this.rest : ''
  }
}
