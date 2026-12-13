# 楓葉冒險 Online（網頁版橫向多人 MMORPG）

玩家只需要瀏覽器打開網址即可遊玩。需要：
- **遊戲伺服器**：Render（免費 Web Service）
- **資料庫**：Neon（免費 PostgreSQL，不會過期）— 用來永久保存帳號與角色

> 沒設定資料庫時，伺服器會改用本機檔案存檔，但 Render 免費方案休眠或重新部署後檔案會消失。正式上線請務必設定資料庫。

---

## 步驟一：建立資料庫（Neon）
1. 到 https://neon.tech 註冊（可用 GitHub / Google 登入）
2. 建立 Project，區域選離玩家近的（例如 AWS Asia Pacific (Singapore)）
3. 建立完成後，在 Dashboard 按「Connect」，複製連線字串，長得像：
   `postgresql://使用者:密碼@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
4. 這串就是 `DATABASE_URL`，**不要公開給別人**

資料表會在伺服器第一次啟動時自動建立，不用手動操作。

## 步驟二：上傳程式到 GitHub
1. 到 https://github.com →「+」→「New repository」，名稱 `maple-web`
2. 點「uploading an existing file」，把這個資料夾的所有檔案拖進去（不含 node_modules、data），Commit
3. 之後要更新程式，同樣上傳覆蓋即可，Render 會自動重新部署

## 步驟三：部署伺服器（Render）
1. 到 https://render.com 用 GitHub 登入
2.「New +」→「Web Service」→ 選 `maple-web`
3. 設定：
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Instance Type：Free
4. 展開「Environment Variables」，新增：
   - Key：`DATABASE_URL`
   - Value：貼上步驟一的連線字串
5. 按 Deploy。完成後在 Logs 看到「資料儲存：PostgreSQL」就代表資料庫接好了
6. 得到網址（例如 `https://maple-web-xxxx.onrender.com`）分享給玩家

---

## 帳號與存檔機制
- 註冊帳號：4～16 個英文/數字/底線；密碼至少 6 字元
- 密碼以 scrypt 加鹽雜湊儲存，資料庫中看不到明碼
- 登入後 30 天內同一瀏覽器免再次登入
- 每個帳號最多 3 個角色，角色名稱全伺服器不可重複
- 刪除角色需輸入密碼確認
- 存檔時機：每 30 秒自動存檔、升級時、離線時、伺服器關閉前
- 同一個帳號在別處登入時，原本的連線會被踢下線（防止複製道具）
- 註冊/登入有頻率限制，防止暴力破解

## 本機測試（開發者用）
```
npm install
npm start
```
打開 http://localhost:3000（未設 DATABASE_URL 時存檔在 data/db.json）
