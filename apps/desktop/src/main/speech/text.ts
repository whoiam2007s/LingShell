// 语音识别结果文本规整：Zipformer BPE 会在汉字 / 中文标点 / 中英混排之间插空格，
// 去掉中文一侧的多余空格（保留英文单词之间空格）。
const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff'
const CJK_PUNCT = '，。！？；：、（）《》〈〉【】「」『』“”‘’"' // i18n-ignore 正则字符集

const RE_CJK_SPACE = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, 'g')
const RE_CJK_LATIN = new RegExp(`(?<=[${CJK}])\\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\\s+(?=[${CJK}])`, 'g')
const RE_CJK_BEFORE_PUNCT = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK_PUNCT}])`, 'g')
const RE_PUNCT_BEFORE_CJK = new RegExp(`(?<=[${CJK_PUNCT}])\\s+(?=[${CJK}])`, 'g')
const RE_PUNCT_PAIR = new RegExp(`(?<=[${CJK_PUNCT}])\\s+(?=[${CJK_PUNCT}])`, 'g')
const RE_PUNCT_BEFORE_LATIN = new RegExp(`(?<=[${CJK_PUNCT}])\\s+(?=[A-Za-z0-9])`, 'g')
const RE_BEFORE_ASCII_PUNCT = /\s+(?=[,.!?;:%)\]])/g

export function normalizeTranscript(text: string): string {
  return text
    .replace(RE_CJK_SPACE, '')
    .replace(RE_CJK_LATIN, '')
    .replace(RE_CJK_BEFORE_PUNCT, '')
    .replace(RE_PUNCT_BEFORE_CJK, '')
    .replace(RE_PUNCT_PAIR, '')
    .replace(RE_PUNCT_BEFORE_LATIN, '')
    .replace(RE_BEFORE_ASCII_PUNCT, '')
    .replace(/\s+/g, ' ')
    .trim()
}
