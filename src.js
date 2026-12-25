import { readFile, writeFile } from 'node:fs/promises'

const DRY = process.argv.includes('--dry-run')
const SEEN_FILE = 'data/seen.json'

const decode = s => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim()

const tag = (xml, name) =>
  decode(xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1] ?? '')

// iThome 的時間沒有時區，視為台灣時間
export const parseDate = s => {
  const m = s.match(/^(\d{4}-\d\d-\d\d)\s+(\d\d:\d\d:\d\d)$/)
  return Date.parse(m ? `${m[1]}T${m[2]}+08:00` : s)
}

export const parseFeed = xml => [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)]
  .map(([item]) => ({ title: tag(item, 'title'), link: tag(item, 'link'), time: parseDate(tag(item, 'pubDate')) }))
  .filter(n => n.title && n.link.startsWith('http'))

// 英文關鍵字要整個字相符，避免 AI 配到 TAIWAN
const hit = (title, word) => /^[A-Za-z]+$/.test(word)
  ? new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`).test(title)
  : title.includes(word)

export const matchTopics = (title, topics) =>
  Object.keys(topics).filter(t => topics[t].some(w => hit(title, w)))

export function pick(items, seen, config, now = Date.now()) {
  const done = new Set(seen)
  return items
    .filter(n => !done.has(n.link) && !(now - n.time > config.maxAgeHours * 3600e3))
    .map(n => ({ ...n, topics: matchTopics(n.title, config.topics) }))
    .filter(n => n.topics.length && !done.has(n.link) && done.add(n.link))
    .sort((a, b) => a.time - b.time)
}

export const format = list => list
  .map(n => `【${n.topics.join('・')}】${n.title}\n${n.link}`)
  .join('\n\n') + '\n\n來源：中央通訊社、iThome'

const SKY = [[0, '晴'], [2, '多雲'], [3, '陰'], [48, '霧'], [57, '毛毛雨'], [67, '雨'], [77, '雪'], [82, '陣雨'], [86, '陣雪'], [99, '雷雨']]

const sky = code => SKY.find(([max]) => code <= max)?.[1] ?? ''

// 天氣只在台灣時間 07:00～20:00 傳送
export const weatherHours = (now = Date.now()) => {
  const h = new Date(now + 8 * 3600e3).getUTCHours()
  return h >= 7 && h < 20
}

// 從下一個小時到 20:00，每兩小時一筆
export const forecastLines = (h, current) => h.time
  .map((t, i) => ({ hour: +t.slice(11, 13), i, t }))
  .filter(x => x.t > current && x.hour <= 20 && (20 - x.hour) % 2 === 0)
  .map(({ hour, i }) => `${hour}:00 ${sky(h.weather_code[i])} ${h.temperature_2m[i]}°C 降雨 ${h.precipitation_probability[i]}%`)

export const formatWeather = (name, c, h) => [
  `【${name}天氣】${c.time.slice(11, 16)} ${sky(c.weather_code)}`,
  `氣溫 ${c.temperature_2m}°C（體感 ${c.apparent_temperature}°C），濕度 ${c.relative_humidity_2m}%`,
  `降水 ${c.precipitation} mm，風速 ${c.wind_speed_10m} km/h`,
  '— 到 20:00 預報 —',
  ...forecastLines(h, c.time),
  '天氣資料：Open-Meteo.com'
].join('\n')

async function weather({ name, latitude, longitude }) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m&hourly=temperature_2m,precipitation_probability,weather_code&forecast_days=1&timezone=Asia%2FTaipei`
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return formatWeather(name, data.current, data.hourly)
}

async function send(text) {
  const { SESSION_MNEMONIC: mnemonic, SESSION_RECIPIENT: to } = process.env
  if (!mnemonic || !to) throw new Error('缺少 SESSION_MNEMONIC 或 SESSION_RECIPIENT')
  const { Session, ready } = await import('@session.js/client')
  await ready
  const session = new Session()
  session.setMnemonic(mnemonic, '新聞通知')
  await session.sendMessage({ to, text })
}

async function main() {
  const config = JSON.parse(await readFile('config.json', 'utf8'))
  const seen = await readFile(SEEN_FILE, 'utf8').then(JSON.parse).catch(() => null)

  const results = await Promise.allSettled(config.feeds.map(async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const items = parseFeed(await res.text())
    if (!items.length) throw new Error('沒有解析到新聞')
    return items
  }))
  results.forEach((r, i) => r.status === 'rejected' && console.warn('抓取失敗', config.feeds[i], r.reason.message))
  const items = results.flatMap(r => r.value ?? [])
  // 天氣或新聞其中一邊失敗時，另一邊照常傳送
  const report = weatherHours()
    ? await weather(config.weather).catch(e => (console.warn('天氣抓取失敗', e.message), ''))
    : ''
  if (!items.length && !report) throw new Error('所有來源都抓取失敗')

  const matched = pick(items, seen ?? [], config)
  // 第一次執行只送啟動訊息，避免一次灌入大量舊聞
  const batch = seen ? matched.slice(0, config.maxPerRun) : matched
  const news = !seen ? '新聞通知已啟動，之後有關鍵字新聞會傳到這裡。' : batch.length ? format(batch) : ''
  // 天氣和新聞合併成一則，避免通知加倍
  const text = [report, news].filter(Boolean).join('\n\n')

  if (DRY) return console.log(text || '沒有新的關鍵字新聞')
  if (text) await send(text)
  const next = [...(seen ?? []), ...batch.map(n => n.link)].slice(-3000)
  if (items.length) await writeFile(SEEN_FILE, JSON.stringify(next, null, 1) + '\n')
  console.log(`已處理 ${batch.length} 則`)
}

// session 套件可能讓程序不會自行結束，所以明確退出
if (process.argv[1]?.endsWith('src.js')) main().then(() => process.exit(0), e => { console.error(e); process.exit(1) })
