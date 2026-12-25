# 關鍵字新聞通知v1.2（Session）

07:00～20:00 每 30 分鐘傳一次雲林斗六目前天氣與到 20:00 的預報；有標題命中關鍵字的新聞時一併附上。

## 設定
1. 在電腦安裝 Bun（https://bun.sh），在本資料夾執行 `bun install`，再執行 `bun run new-account.js`。
2. 在 GitHub 建立 repository，上傳本資料夾全部內容（含 `.github` 資料夾；不要上傳 `node_modules`）。
3. 到 Settings → Secrets and variables → Actions 新增：
   - `SESSION_MNEMONIC`：步驟 1 的復原短語
   - `CWA_API_KEY`：氣象署開放資料授權碼
   - `SESSION_RECIPIENT`：你自己手機 Session 的帳戶 ID
4. 到 Actions → news → Run workflow。手機應收到「新聞通知已啟動」（可能在「訊息請求」中，請接受）。

## 調整
改 `config.json`：`weather` 是天氣地點（鄉鎮），`topics` 是關鍵字，`maxPerRun` 是每次最多幾則。

v1.1：新增「重大」「鐵路」關鍵字，這兩組只看中央社國內分類。

v1.2：天氣改用中央氣象署；新增氣象警報（雲林縣特報、顯著有感地震）與經濟日報、科技新報、INSIDE、環境部、環境資訊中心、TWCERT/CC、CISA；相似標題只推一次。TWCERT/CC 與 CISA 全部推送，其他依關鍵字。新加入的來源第一次只取最新 2 則。

## 注意
- GitHub 排程可能延遲幾分鐘以上。
- Session.js 是非官方套件，Session 改版後可能失效。
- 天氣來自中央氣象署開放資料（斗六測站實測、斗六市預報）。
- 各來源僅供個人閱讀；中央社 RSS 限個人、非營利使用，須註明來源。
