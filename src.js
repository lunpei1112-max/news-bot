import { readFile, writeFile } from 'node:fs/promises'

const DRY = process.argv.includes('--dry-run')
const SEEN_FILE = 'data/seen.json'
const STATE_FILE = 'data/state.json'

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
  // 「國軍演訓」不是軍演
  : title.replaceAll('演訓', ' ').includes(word)

export const matchTopics = (title, topics) =>
  Object.keys(topics).filter(t => topics[t].some(w => hit(title, w)))

// 不同媒體常報同一件事：比較標題的雙字組重疊程度
const grams = t => {
  const x = t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return new Set([...x].slice(1).map((c, i) => x[i] + c))
}
export const similar = (a, b) => {
  const [x, y] = [grams(a), grams(b)]
  const same = [...x].filter(g => y.has(g)).length
  return same > 0 && same / (x.size + y.size - same) >= 0.5
}

export function pick(items, seen, config, now = Date.now(), sentTitles = []) {
  const done = new Set(seen)
  const titles = [...sentTitles]
  return items
    .filter(n => !done.has(n.key ?? n.link) && !(now - n.time > config.maxAgeHours * 3600e3))
    .map(n => {
      if (n.alert) return { ...n, topics: [n.alert] }
      const fixed = config.always?.[n.feed]
      if (fixed) return { ...n, topics: [fixed] }
      return { ...n, topics: matchTopics(n.title, config.topics)
        // 「重大」「鐵路」只看國內分類，避免國外事故混入
        .filter(t => !config.domestic?.topics.includes(t) || config.domestic.feeds.includes(n.feed))
        // only：這些分類只看指定來源
        .filter(t => config.only?.[t]?.includes(n.feed) ?? true) }
    })
    // 氣象警報優先，其次依時間
    .sort((a, b) => !!b.alert - !!a.alert || a.time - b.time)
    .filter(n => {
      const key = n.key ?? n.link
      if (!n.topics.length || done.has(key)) return false
      // 警報與漏洞公告標題格式相近，不做相似度過濾
      const news = !n.alert && !config.always?.[n.feed]
      if (news && titles.some(t => similar(t, n.title))) return false
      if (news) titles.push(n.title)
      done.add(key)
      return true
    })
}

// 分類上限：只屬於受限分類的新聞，每次只留最新幾則，其餘記為已讀
export function cap(list, limit = {}) {
  const count = {}
  const drop = new Set([...list].sort((a, b) => b.time - a.time).filter(n => {
    if (!n.topics.every(t => t in limit)) return false
    if (n.topics.every(t => (count[t] ?? 0) >= limit[t])) return true
    n.topics.forEach(t => count[t] = (count[t] ?? 0) + 1)
    return false
  }))
  return { keep: list.filter(n => !drop.has(n)), drop: [...drop] }
}

const SOURCES = {
  'cna.com.tw': '中央社', 'ithome.com.tw': 'iThome', 'udn.com': '經濟日報', 'technews.tw': '科技新報',
  'inside.com.tw': 'INSIDE', 'moenv.gov.tw': '環境部', 'e-info.org.tw': '環境資訊中心',
  'twcert.org.tw': 'TWCERT/CC', 'cisa.gov': 'CISA', 'cwa.gov.tw': '中央氣象署'
}
const source = link => Object.entries(SOURCES)
  .find(([host]) => new URL(link).hostname.endsWith(host))?.[1] ?? new URL(link).hostname

export const format = list => list
  .map(n => `【${n.topics.join('・')}】${n.title}（${source(n.link)}）\n${n.link}`)
  .join('\n\n')

// Session 單則訊息有字數上限，太長就依段落分開傳
export const split = (text, max = 1900) => text.split('\n\n').reduce((out, part) => {
  const last = out.at(-1)
  if (last !== undefined && last.length + part.length + 2 <= max) out[out.length - 1] = `${last}\n\n${part}`
  else out.push(part)
  return out
}, [])

// 天氣只在台灣時間 07:00～20:00 傳送
export const weatherHours = (now = Date.now()) => {
  const h = new Date(now + 8 * 3600e3).getUTCHours()
  return h >= 7 && h < 20
}

// 氣象署用 -99 之類的數值表示缺資料
const val = v => v === undefined || v === null || v === '' || v === '-' || Number(v) <= -90 ? null : v
const show = (v, unit) => val(v) === null ? '－' : `${v}${unit}`

// 鄉鎮內可能有多個測站：優先取有氣溫、站名含鄉鎮名的
export const pickStation = (stations, { county, town }) => stations
  .filter(s => s.GeoInfo?.CountyName === county && s.GeoInfo?.TownName === town && val(s.WeatherElement?.AirTemperature) !== null)
  .sort((a, b) => b.StationName.includes(town.slice(0, -1)) - a.StationName.includes(town.slice(0, -1)))[0]

export const formatObs = s => {
  const w = s.WeatherElement
  return [
    `實測 ${s.ObsTime.DateTime.slice(11, 16)}（${s.StationName}站）${val(w.Weather) ?? ''}`,
    `氣溫 ${show(w.AirTemperature, '°C')}，濕度 ${show(w.RelativeHumidity, '%')}`,
    `今日雨量 ${show(w.Now?.Precipitation, ' mm')}，風速 ${show(w.WindSpeed, ' m/s')}`
  ].join('\n')
}

// 從現在之後到 20:00，每兩小時一筆
export function forecastLines(location, now = Date.now()) {
  const times = name => location.WeatherElement.find(e => e.ElementName === name)?.Time ?? []
  const today = new Date(now + 8 * 3600e3).toISOString().slice(0, 10)
  const lines = []
  for (let hour = 8; hour <= 20; hour += 2) {
    const t = Date.parse(`${today}T${String(hour).padStart(2, '0')}:00:00+08:00`)
    if (t <= now) continue
    const at = name => times(name).find(x => x.DataTime
      ? Date.parse(x.DataTime) === t
      : Date.parse(x.StartTime) <= t && t < Date.parse(x.EndTime))?.ElementValue[0]
    const sky = at('天氣現象')?.Weather
    const temp = at('溫度')?.Temperature
    const rain = at('3小時降雨機率')?.ProbabilityOfPrecipitation
    if (sky === undefined && temp === undefined) continue
    lines.push(`${hour}:00 ${sky ?? ''} ${show(temp, '°C')} 降雨 ${show(rain, '%')}`)
  }
  return lines
}

async function cwa(id, params = {}) {
  const key = process.env.CWA_API_KEY
  if (!key) throw new Error('缺少 CWA_API_KEY')
  const query = new URLSearchParams({ Authorization: key.trim(), format: 'JSON', ...params })
  // 錯誤訊息不帶網址，避免授權碼外露
  const res = await fetch(`https://opendata.cwa.gov.tw/api/v1/rest/datastore/${id}?${query}`, { signal: AbortSignal.timeout(20000) })
    .catch(e => { throw new Error(`連線失敗（${e.name}）`) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()).records
}

const WARNING_PAGE = 'https://www.cwa.gov.tw/V8/C/P/Warning/FIFOWS.html'

// 雲林縣的天氣特報與全台顯著有感地震
export async function alerts({ county }, now = Date.now()) {
  const [warn, quake] = await Promise.allSettled([
    cwa('W-C0033-001', { locationName: county }).then(r => r.location
      .filter(l => l.locationName === county)
      .flatMap(l => l.hazardConditions?.hazards ?? [])
      .map(({ info, validTime }) => ({
        alert: '氣象警報', time: now, link: WARNING_PAGE,
        key: `warn:${info.phenomena}${info.significance}:${validTime.startTime}`,
        title: `${county} ${info.phenomena}${info.significance}（至 ${validTime.endTime.slice(5, 16)}）`
      }))),
    cwa('E-A0015-001', { limit: '5' }).then(r => r.Earthquake.map(q => ({
      alert: '地震', link: q.Web, time: parseDate(q.EarthquakeInfo.OriginTime), title: q.ReportContent
    })))
  ])
  for (const r of [warn, quake]) if (r.status === 'rejected') console.warn('警報抓取失敗', r.reason.message)
  return [warn, quake].flatMap(r => r.value ?? [])
}

export async function weather(config, now = Date.now()) {
  const [obs, forecast] = await Promise.allSettled([
    cwa('O-A0001-001').then(r => {
      const station = pickStation(r.Station, config)
      if (!station) throw new Error('找不到測站資料')
      return formatObs(station)
    }),
    cwa(config.forecastId, { LocationName: config.town }).then(r => {
      const location = r.Locations[0].Location.find(l => l.LocationName === config.town)
      const lines = forecastLines(location, now)
      if (!lines.length) throw new Error('沒有可用的預報時段')
      return ['— 到 20:00 預報 —', ...lines].join('\n')
    })
  ])
  // 失敗原因直接寫在訊息裡，方便回報
  const part = (r, label) => r.status === 'fulfilled' ? r.value : `${label}抓取失敗：${r.reason.message}`
  return [`【${config.name}天氣】`, part(obs, '實測'), part(forecast, '預報'), '資料來源：中央氣象署'].join('\n')
}

// Session 節點偶爾連不上，失敗就重試
export async function retry(fn, times = 3, wait = 10000) {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (e) {
      if (i >= times) throw e
      console.warn(`傳送失敗，第 ${i} 次重試`, e.message)
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

async function send(text) {
  const { SESSION_MNEMONIC: mnemonic, SESSION_RECIPIENT: to } = process.env
  if (!mnemonic || !to) throw new Error('缺少 SESSION_MNEMONIC 或 SESSION_RECIPIENT')
  const { Session, ready } = await import('@session.js/client')
  await ready
  const session = new Session()
  session.setMnemonic(mnemonic, '新聞通知')
  for (const part of split(text)) await retry(() => session.sendMessage({ to, text: part }))
}

async function main() {
  const config = JSON.parse(await readFile('config.json', 'utf8'))
  const seen = await readFile(SEEN_FILE, 'utf8').then(JSON.parse).catch(() => null)

  const results = await Promise.allSettled(config.feeds.map(async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const items = parseFeed(await res.text())
    if (!items.length) throw new Error('沒有解析到新聞')
    return items.map(n => ({ ...n, feed: url }))
  }))
  results.forEach((r, i) => r.status === 'rejected' && console.warn('抓取失敗', config.feeds[i], r.reason.message))
  const items = results.flatMap(r => r.value ?? [])
  // 天氣或新聞其中一邊失敗時，另一邊照常傳送
  const report = weatherHours()
    ? await weather(config.weather).catch(e => (console.warn('天氣抓取失敗', e.message), ''))
    : ''
  if (!items.length && !report) throw new Error('所有來源都抓取失敗')
  const warnings = config.cwaAlerts ? await alerts(config.weather) : []

  // state 記錄推過的標題與已認得的來源；舊版沒有此檔時，中央社與 iThome 視為已認得
  const state = await readFile(STATE_FILE, 'utf8').then(JSON.parse).catch(() =>
    ({ titles: [], feeds: config.feeds.filter(u => /rsscna|ithome/.test(u)) }))
  const known = new Set(state.feeds)
  // 新加入的來源只留最新 2 則，其餘直接記為已讀，避免洗版
  const skipped = !seen ? [] : config.feeds.filter(u => !known.has(u)).flatMap(u => items
    .filter(n => n.feed === u && !seen.includes(n.link))
    .sort((a, b) => b.time - a.time).slice(2).map(n => n.link))

  const picked = pick([...warnings, ...items], [...(seen ?? []), ...skipped], config, Date.now(), state.titles)
  const { keep: matched, drop } = seen ? cap(picked, config.limit) : { keep: picked, drop: [] }
  // 第一次執行只送啟動訊息，避免一次灌入大量舊聞
  const batch = seen ? matched.slice(0, config.maxPerRun) : matched
  const news = !seen ? '新聞通知已啟動，之後有關鍵字新聞會傳到這裡。' : batch.length ? format(batch) : ''
  // 天氣和新聞合併成一則，避免通知加倍
  const body = [report, news].filter(Boolean).join('\n\n')
  const text = body && `${body}\n\nnews-bot v${config.version}`

  if (DRY) return console.log(text || '沒有新的關鍵字新聞')
  if (text) await send(text)
  const next = [...(seen ?? []), ...skipped, ...[...drop, ...batch].map(n => n.key ?? n.link)].slice(-5000)
  if (items.length) {
    await writeFile(SEEN_FILE, JSON.stringify(next, null, 1) + '\n')
    results.forEach((r, i) => r.status === 'fulfilled' && known.add(config.feeds[i]))
    const titles = [...state.titles, ...batch.map(n => n.title)].slice(-300)
    await writeFile(STATE_FILE, JSON.stringify({ titles, feeds: [...known] }, null, 1) + '\n')
  }
  console.log(`已處理 ${batch.length} 則`)
}

// session 套件可能讓程序不會自行結束，所以明確退出
if (process.argv[1]?.endsWith('src.js')) main().then(() => process.exit(0), e => { console.error(e); process.exit(1) })
