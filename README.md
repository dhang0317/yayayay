# MyHand Font Studio

純前端單頁式手寫字體製作工作台，專為 **iPad Safari** 與桌面瀏覽器設計，支援去背切字、多變體重心對齊、SDF（Signed Distance Field）中位數／平均值融合與即時預覽。

## 檔案結構

- `index.html`：主頁面（零捲動桌面版三欄排版）
- `styles.css`：OLED 純黑（`#000000`）與深巧克力色（`#3E2723`）配色
- `sdf.js`：2D 歐幾里得距離場（EDT）、重心對齊、中位數／平均值融合引擎
- `app.js`：圖片匯入、連通元件切字、變體管理、即時預覽與匯出邏輯
- `build_myhand_average.py`：Google Colab／本機字體打包腳本（產出 `.ttf` / `.woff2`）
- `.nojekyll`：停用 Jekyll，確保 GitHub Pages 直接部署靜態檔

## 部署至 GitHub Pages（`dhang0317/yayayay`）

```bash
git add .
git commit -m "feat: add MyHand Font Studio single-page app"
git push origin main
```

1. 前往 GitHub 儲存庫 `https://github.com/dhang0317/yayayay`
2. 進入 **Settings → Pages**
3. **Source** 選擇 `Deploy from a branch`，Branch 選 `main`、資料夾選 `/ (root)`，點擊 **Save**
4. 稍候約 1 分鐘即可透過 `https://dhang0317.github.io/yayayay/` 開啟

## 使用 Python 腳本打包字體

```bash
pip install fonttools brotli pillow numpy scipy scikit-image
python build_myhand_average.py --input myhand_glyphs.json --name MyHandAverage
```
