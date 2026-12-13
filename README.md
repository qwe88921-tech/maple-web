# 楓葉冒險（網頁版橫向多人 MMORPG 原型）

## 部署成公開網址（玩家只需要瀏覽器）

### 步驟一：上傳到 GitHub
1. 到 https://github.com 註冊並登入
2. 右上角「+」→「New repository」，名稱填 `maple-web`，按 Create
3. 在新的 repository 頁面點「uploading an existing file」
4. 把這個資料夾裡的「所有檔案」拖進去（不要包含 node_modules），按 Commit changes

### 步驟二：部署到 Render
1. 到 https://render.com 用 GitHub 帳號登入
2. 「New +」→「Web Service」→ 選剛剛的 `maple-web`
3. 設定：
   - Runtime：Node
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Instance Type：Free
4. 按 Deploy，等 1～3 分鐘
5. 完成後會得到網址，例如 `https://maple-web-xxxx.onrender.com`，傳給朋友就能玩

### 免費方案注意事項
- 15 分鐘沒人連線會休眠，下一位玩家打開時要等約 1 分鐘喚醒
- 伺服器重啟後等級、楓幣會重置（之後可接資料庫存檔）
- 想要不休眠，可以把該服務改成付費方案

## 本機測試（開發者用）
```
npm install
npm start
```
打開 http://localhost:3000
