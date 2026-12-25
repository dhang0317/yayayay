/**
 * MyHand Font Studio - Main Application Logic
 * Zero-dependency pure HTML5 Canvas handwriting segmentation, SDF averaging,
 * live preview, and export.
 */
(function () {
  const GRID_SIZE = 128; // Canonical SDF grid resolution
  const EXPORT_SIZE = 512; // Exported PNG resolution

  const CHAR_GROUPS = {
    upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""),
    digits: "0123456789".split(""),
    french: ["é", "è", "ê", "à", "â", "ç", "ô", "ù", "û", "î", "ï", "ë"],
    math: ["θ", "°", "+", "=", "×", "<", ">", "≤", "≥", "∵", "∴", "∠", "√"],
  };

  const state = {
    sourceImage: null,
    threshold: 165,
    minNoiseArea: 28,
    detectedGlyphs: [], // { w, h, mask: Uint8Array, box: {x,y,w,h} }
    activeGroup: "upper",
    activeChar: "A",
    sdfMode: "median",
    // Map char -> array of { w, h, mask, aligned, sdf }
    variants: new Map(),
    // Map char -> { sdf: Float32Array, canvas: HTMLCanvasElement }
    averaged: new Map(),
  };

  // DOM References
  const el = {
    statusPill: document.getElementById("statusPill"),
    fileInput: document.getElementById("fileInput"),
    btnClipboardRead: document.getElementById("btnClipboardRead"),
    btnLoadDemo: document.getElementById("btnLoadDemo"),
    pasteZone: document.getElementById("pasteZone"),
    thresholdSlider: document.getElementById("thresholdSlider"),
    thresholdVal: document.getElementById("thresholdVal"),
    noiseSlider: document.getElementById("noiseSlider"),
    noiseVal: document.getElementById("noiseVal"),
    sourceCanvas: document.getElementById("sourceCanvas"),
    sourceEmpty: document.getElementById("sourceEmpty"),
    detectedCount: document.getElementById("detectedCount"),
    detectedStrip: document.getElementById("detectedStrip"),
    btnAddAllDetected: document.getElementById("btnAddAllDetected"),

    modeMedian: document.getElementById("modeMedian"),
    modeMean: document.getElementById("modeMean"),
    charGrid: document.getElementById("charGrid"),
    activeCharLabel: document.getElementById("activeCharLabel"),
    variantCountLabel: document.getElementById("variantCountLabel"),
    avgCanvas: document.getElementById("avgCanvas"),
    sdfFieldCanvas: document.getElementById("sdfFieldCanvas"),
    variantStrip: document.getElementById("variantStrip"),
    btnClearVariants: document.getElementById("btnClearVariants"),

    mappedCount: document.getElementById("mappedCount"),
    previewInput: document.getElementById("previewInput"),
    previewCanvas: document.getElementById("previewCanvas"),
    previewSizeSlider: document.getElementById("previewSizeSlider"),
    previewSizeVal: document.getElementById("previewSizeVal"),

    btnExportGlyph: document.getElementById("btnExportGlyph"),
    btnExportAllJson: document.getElementById("btnExportAllJson"),
    btnDownloadPy: document.getElementById("btnDownloadPy"),
  };

  function setStatus(msg) {
    el.statusPill.textContent = msg;
  }

  /* =========================================================
   * 1. Image Import (Upload / Clipboard API / Paste / Drag)
   * ========================================================= */
  let heic2anyPromise = null;
  function loadHeic2Any() {
    if (window.heic2any) return Promise.resolve(window.heic2any);
    if (heic2anyPromise) return heic2anyPromise;
    heic2anyPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js";
      s.onload = () => (window.heic2any ? resolve(window.heic2any) : reject(new Error("heic2any unavailable")));
      s.onerror = () => reject(new Error("Failed to load heic2any"));
      document.head.appendChild(s);
    });
    return heic2anyPromise;
  }

  function applyLoadedImage(img, label) {
    state.sourceImage = img;
    el.sourceEmpty.classList.add("hidden");
    processSourceImage();
    setStatus(label || "已載入圖片並完成切字");
  }

  function loadViaDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("dataurl decode failed"));
        img.src = reader.result;
      };
      reader.onerror = () => reject(new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
  }

  function loadViaObjectURL(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("objecturl decode failed"));
      };
      img.src = url;
    });
  }

  async function loadImageFromBlob(blob) {
    if (!blob) return;
    const type = (blob.type || "").toLowerCase();
    const name = (blob.name || "").toLowerCase();
    const isHeic =
      type.includes("heic") ||
      type.includes("heif") ||
      name.endsWith(".heic") ||
      name.endsWith(".heif");

    setStatus("正在讀取圖片...");

    // 1. Try native ImageBitmap (handles EXIF orientation well on iOS/desktop)
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(blob);
        applyLoadedImage(bmp, "已載入圖片並完成切字");
        return;
      } catch (_) {
        // continue to fallbacks
      }
    }

    // 2. Try FileReader Data URL (more reliable than blob URL on iPad Safari paste)
    try {
      const img = await loadViaDataURL(blob);
      applyLoadedImage(img, "已載入圖片並完成切字");
      return;
    } catch (_) {
      // continue to fallbacks
    }

    // 3. Try Object URL
    try {
      const img = await loadViaObjectURL(blob);
      applyLoadedImage(img, "已載入圖片並完成切字");
      return;
    } catch (_) {
      // continue to HEIC fallback
    }

    // 4. HEIC / HEIF conversion fallback (iPhone / iPad photos)
    if (isHeic || type === "" || type === "application/octet-stream") {
      try {
        setStatus("偵測到 HEIC/HEIF，正在轉換為 JPG...");
        const heic2any = await loadHeic2Any();
        const converted = await heic2any({
          blob,
          toType: "image/jpeg",
          quality: 0.92,
        });
        const jpgBlob = Array.isArray(converted) ? converted[0] : converted;
        const img = await loadViaDataURL(jpgBlob);
        applyLoadedImage(img, "已轉換 HEIC 並完成切字");
        return;
      } catch (err) {
        console.warn("HEIC conversion failed:", err);
      }
    }

    const label = type || (name ? name.split(".").pop() : "未知");
    setStatus(`無法讀取圖片格式（${label}），請截圖或轉為 JPG/PNG`);
  }

  el.fileInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) loadImageFromBlob(file);
    e.target.value = "";
  });

  el.btnClipboardRead.addEventListener("click", async () => {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      setStatus("瀏覽器不支援剪貼簿 API，請長按貼上區");
      el.pasteZone.focus();
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          loadImageFromBlob(blob);
          return;
        }
      }
      setStatus("剪貼簿中沒有找到圖片");
    } catch (err) {
      setStatus("無法自動讀取剪貼簿，請長按貼上區");
      el.pasteZone.focus();
    }
  });

  function handlePasteEvent(e) {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (blob) loadImageFromBlob(blob);
        return;
      }
    }
  }

  window.addEventListener("paste", handlePasteEvent);
  el.pasteZone.addEventListener("paste", handlePasteEvent);

  el.pasteZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    el.pasteZone.classList.add("dragover");
  });
  el.pasteZone.addEventListener("dragleave", () => {
    el.pasteZone.classList.remove("dragover");
  });
  el.pasteZone.addEventListener("drop", (e) => {
    e.preventDefault();
    el.pasteZone.classList.remove("dragover");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) {
      loadImageFromBlob(file);
    }
  });

  // Generate a clean demo handwriting sheet with 4 slightly varied "A"s and subtle paper noise
  el.btnLoadDemo.addEventListener("click", () => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 240;
    const ctx = c.getContext("2d");

    ctx.fillStyle = "#F4F0E8";
    ctx.fillRect(0, 0, c.width, c.height);

    // Subtle paper grain / bleed-through specks
    for (let i = 0; i < 65; i++) {
      ctx.fillStyle = i % 3 === 0 ? "rgba(90,85,80,0.22)" : "rgba(40,35,30,0.45)";
      const r = Math.random() * 1.9 + 0.5;
      ctx.beginPath();
      ctx.arc(Math.random() * c.width, Math.random() * c.height, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4 slightly varied hand-drawn "A" strokes
    const offsets = [
      { x: 95, y: 125, tilt: -0.08, w: 46, h: 78 },
      { x: 245, y: 120, tilt: 0.04, w: 44, h: 82 },
      { x: 395, y: 128, tilt: -0.03, w: 50, h: 74 },
      { x: 540, y: 122, tilt: 0.07, w: 42, h: 80 },
    ];

    ctx.strokeStyle = "#1A1412";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    offsets.forEach((o) => {
      ctx.save();
      ctx.translate(o.x, o.y);
      ctx.rotate(o.tilt);
      ctx.lineWidth = 10 + (Math.random() * 2 - 1);
      ctx.beginPath();
      ctx.moveTo(-o.w * 0.55, o.h * 0.5);
      ctx.lineTo(0, -o.h * 0.5);
      ctx.lineTo(o.w * 0.55, o.h * 0.5);
      ctx.moveTo(-o.w * 0.34, o.h * 0.12);
      ctx.lineTo(o.w * 0.34, o.h * 0.08);
      ctx.stroke();
      ctx.restore();
    });

    c.toBlob((blob) => {
      if (blob) loadImageFromBlob(blob);
    });
  });

  /* =========================================================
   * 2. Real-time Thresholding & Connected Component Labeling
   * ========================================================= */
  el.thresholdSlider.addEventListener("input", () => {
    state.threshold = Number(el.thresholdSlider.value);
    el.thresholdVal.textContent = String(state.threshold);
    if (state.sourceImage) processSourceImage();
  });

  el.noiseSlider.addEventListener("input", () => {
    state.minNoiseArea = Number(el.noiseSlider.value);
    el.noiseVal.textContent = `${state.minNoiseArea} px`;
    if (state.sourceImage) processSourceImage();
  });

  function processSourceImage() {
    const img = state.sourceImage;
    if (!img) return;

    // Limit working resolution for instant interactive slider response
    const maxDim = 760;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const workCanvas = document.createElement("canvas");
    workCanvas.width = w;
    workCanvas.height = h;
    const wctx = workCanvas.getContext("2d", { willReadFrequently: true });
    wctx.drawImage(img, 0, 0, w, h);

    const imgData = wctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const binary = new Uint8Array(w * h);

    const thr = state.threshold;
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const isInk = data[idx + 3] > 20 && lum < thr ? 1 : 0;
      binary[i] = isInk;

      // Render clean binarized preview onto imgData
      if (isInk) {
        data[idx] = 247;
        data[idx + 1] = 244;
        data[idx + 2] = 238;
        data[idx + 3] = 255;
      } else {
        data[idx] = 16;
        data[idx + 1] = 10;
        data[idx + 2] = 9;
        data[idx + 3] = 255;
      }
    }

    // Connected components (4-neighborhood BFS)
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const boxes = [];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const start = y * w + x;
        if (binary[start] === 0 || visited[start] === 1) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let minX = x, maxX = x, minY = y, maxY = y, area = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cy = Math.floor(cur / w);
          const cx = cur - cy * w;
          area++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          if (cx > 0 && binary[cur - 1] && !visited[cur - 1]) {
            visited[cur - 1] = 1;
            queue[tail++] = cur - 1;
          }
          if (cx + 1 < w && binary[cur + 1] && !visited[cur + 1]) {
            visited[cur + 1] = 1;
            queue[tail++] = cur + 1;
          }
          if (cy > 0 && binary[cur - w] && !visited[cur - w]) {
            visited[cur - w] = 1;
            queue[tail++] = cur - w;
          }
          if (cy + 1 < h && binary[cur + w] && !visited[cur + w]) {
            visited[cur + w] = 1;
            queue[tail++] = cur + w;
          }
        }

        if (area >= state.minNoiseArea) {
          boxes.push({
            x: minX,
            y: minY,
            w: maxX - minX + 1,
            h: maxY - minY + 1,
            area,
          });
        }
      }
    }

    // Sort boxes in reading order (row bands then left-to-right)
    boxes.sort((a, b) => {
      const cyA = a.y + a.h * 0.5;
      const cyB = b.y + b.h * 0.5;
      const rowTol = Math.min(a.h, b.h) * 0.55;
      if (Math.abs(cyA - cyB) > rowTol) return cyA - cyB;
      return a.x - b.x;
    });

    // Extract tightly cropped masks
    state.detectedGlyphs = boxes.map((box) => {
      const mask = new Uint8Array(box.w * box.h);
      for (let py = 0; py < box.h; py++) {
        for (let px = 0; px < box.w; px++) {
          mask[py * box.w + px] = binary[(box.y + py) * w + (box.x + px)];
        }
      }
      return { w: box.w, h: box.h, mask, box };
    });

    // Draw processed preview with pistachio bounding boxes
    el.sourceCanvas.width = w;
    el.sourceCanvas.height = h;
    const sctx = el.sourceCanvas.getContext("2d");
    sctx.putImageData(imgData, 0, 0);

    sctx.strokeStyle = "#B5C99A";
    sctx.lineWidth = 1.5;
    boxes.forEach((b) => {
      sctx.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
    });

    el.detectedCount.textContent = `${state.detectedGlyphs.length} 個字元`;
    renderDetectedStrip();
  }

  function createMaskCanvas(mask, w, h, size = 44) {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    const tmp = document.createElement("canvas");
    tmp.width = w;
    tmp.height = h;
    const tctx = tmp.getContext("2d");
    const id = tctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      if (mask[i]) {
        id.data[idx] = 20;
        id.data[idx + 1] = 14;
        id.data[idx + 2] = 12;
        id.data[idx + 3] = 255;
      }
    }
    tctx.putImageData(id, 0, 0);

    const scale = Math.min((size - 6) / w, (size - 6) / h);
    const dw = w * scale;
    const dh = h * scale;
    ctx.drawImage(tmp, (size - dw) * 0.5, (size - dh) * 0.5, dw, dh);
    return c;
  }

  function renderDetectedStrip() {
    el.detectedStrip.innerHTML = "";
    if (state.detectedGlyphs.length === 0) {
      el.detectedStrip.innerHTML = '<span class="muted-note">未偵測到字元，請調整門檻或雜訊濾除滑桿。</span>';
      return;
    }

    state.detectedGlyphs.forEach((g) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "glyph-chip";
      chip.title = `點擊加入「${state.activeChar}」的變體`;
      chip.appendChild(createMaskCanvas(g.mask, g.w, g.h));
      chip.addEventListener("click", () => {
        addVariant(state.activeChar, g);
      });
      el.detectedStrip.appendChild(chip);
    });
  }

  el.btnAddAllDetected.addEventListener("click", () => {
    if (state.detectedGlyphs.length === 0) return;
    state.detectedGlyphs.forEach((g) => addVariant(state.activeChar, g, false));
    recomputeCharacterSDF(state.activeChar);
    renderCharGrid();
    renderVariantStrip();
    renderPreview();
    setStatus(`已將 ${state.detectedGlyphs.length} 個變體加入「${state.activeChar}」`);
  });

  /* =========================================================
   * 3. Character Selection & Multi-Variant SDF Averaging
   * ========================================================= */
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.activeGroup = btn.dataset.group;
      renderCharGrid();
    });
  });

  function renderCharGrid() {
    el.charGrid.innerHTML = "";
    const list = CHAR_GROUPS[state.activeGroup] || [];
    list.forEach((ch) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "char-btn";
      btn.textContent = ch;
      if (ch === state.activeChar) btn.classList.add("active");
      if ((state.variants.get(ch) || []).length > 0) btn.classList.add("has-data");
      btn.addEventListener("click", () => {
        state.activeChar = ch;
        el.activeCharLabel.textContent = ch;
        renderCharGrid();
        renderVariantStrip();
        renderActiveSDFViews();
      });
      el.charGrid.appendChild(btn);
    });
  }

  function addVariant(ch, glyph, updateUI = true) {
    const aligned = window.MyHandSDF.alignAndNormalizeMask(glyph.mask, glyph.w, glyph.h, GRID_SIZE);
    const sdf = window.MyHandSDF.computeSDF(aligned, GRID_SIZE, GRID_SIZE);
    const arr = state.variants.get(ch) || [];
    arr.push({ w: glyph.w, h: glyph.h, mask: glyph.mask, aligned, sdf });
    state.variants.set(ch, arr);

    if (updateUI) {
      recomputeCharacterSDF(ch);
      renderCharGrid();
      renderVariantStrip();
      renderPreview();
      setStatus(`「${ch}」已收集 ${arr.length} 個變體`);
    }
  }

  function recomputeCharacterSDF(ch) {
    const arr = state.variants.get(ch) || [];
    if (arr.length === 0) {
      state.averaged.delete(ch);
    } else {
      const combined = window.MyHandSDF.combineSDFs(
        arr.map((v) => v.sdf),
        state.sdfMode
      );
      const off = document.createElement("canvas");
      off.width = GRID_SIZE;
      off.height = GRID_SIZE;
      const ctx = off.getContext("2d");
      ctx.putImageData(
        window.MyHandSDF.sdfToImageData(combined, GRID_SIZE, [20, 14, 12], [247, 244, 238], true),
        0,
        0
      );
      state.averaged.set(ch, { sdf: combined, canvas: off });
    }
    el.mappedCount.textContent = `已建立 ${state.averaged.size} 字`;
    if (ch === state.activeChar) {
      renderActiveSDFViews();
    }
  }

  function renderActiveSDFViews() {
    const avg = state.averaged.get(state.activeChar);
    const arr = state.variants.get(state.activeChar) || [];
    el.variantCountLabel.textContent = `${arr.length} 個變體`;

    const actx = el.avgCanvas.getContext("2d");
    const fctx = el.sdfFieldCanvas.getContext("2d");

    actx.fillStyle = "#F7F4EE";
    actx.fillRect(0, 0, el.avgCanvas.width, el.avgCanvas.height);
    fctx.fillStyle = "#140D0B";
    fctx.fillRect(0, 0, el.sdfFieldCanvas.width, el.sdfFieldCanvas.height);

    if (!avg) {
      actx.fillStyle = "rgba(62, 39, 35, 0.35)";
      actx.font = "600 64px sans-serif";
      actx.textAlign = "center";
      actx.textBaseline = "middle";
      actx.fillText(state.activeChar, el.avgCanvas.width * 0.5, el.avgCanvas.height * 0.52);
      return;
    }

    const tmpAvg = document.createElement("canvas");
    tmpAvg.width = GRID_SIZE;
    tmpAvg.height = GRID_SIZE;
    tmpAvg.getContext("2d").putImageData(
      window.MyHandSDF.sdfToImageData(avg.sdf, GRID_SIZE, [20, 14, 12], [247, 244, 238], false),
      0,
      0
    );
    actx.drawImage(tmpAvg, 0, 0, el.avgCanvas.width, el.avgCanvas.height);

    const tmpField = document.createElement("canvas");
    tmpField.width = GRID_SIZE;
    tmpField.height = GRID_SIZE;
    tmpField.getContext("2d").putImageData(
      window.MyHandSDF.sdfToHeatmapImageData(avg.sdf, GRID_SIZE),
      0,
      0
    );
    fctx.drawImage(tmpField, 0, 0, el.sdfFieldCanvas.width, el.sdfFieldCanvas.height);
  }

  function renderVariantStrip() {
    const arr = state.variants.get(state.activeChar) || [];
    el.variantStrip.innerHTML = "";
    if (arr.length === 0) {
      el.variantStrip.innerHTML = '<span class="muted-note">點選左側偵測到的字元，收集多個版本以計算平均字形。</span>';
      return;
    }

    arr.forEach((v, idx) => {
      const chip = document.createElement("div");
      chip.className = "glyph-chip";
      chip.appendChild(createMaskCanvas(v.mask, v.w, v.h));

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "chip-remove";
      rm.textContent = "×";
      rm.title = "移除此變體";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        arr.splice(idx, 1);
        state.variants.set(state.activeChar, arr);
        recomputeCharacterSDF(state.activeChar);
        renderCharGrid();
        renderVariantStrip();
        renderPreview();
      });

      chip.appendChild(rm);
      el.variantStrip.appendChild(chip);
    });
  }

  el.btnClearVariants.addEventListener("click", () => {
    state.variants.delete(state.activeChar);
    recomputeCharacterSDF(state.activeChar);
    renderCharGrid();
    renderVariantStrip();
    renderPreview();
    setStatus(`已清空「${state.activeChar}」`);
  });

  [el.modeMedian, el.modeMean].forEach((btn) => {
    btn.addEventListener("click", () => {
      el.modeMedian.classList.remove("active");
      el.modeMean.classList.remove("active");
      btn.classList.add("active");
      state.sdfMode = btn.dataset.mode;
      for (const ch of state.variants.keys()) {
        recomputeCharacterSDF(ch);
      }
      renderPreview();
      setStatus(`SDF 模式：${state.sdfMode === "median" ? "中位數" : "平均值"}`);
    });
  });

  /* =========================================================
   * 4. Live Preview Canvas
   * ========================================================= */
  el.previewInput.addEventListener("input", renderPreview);
  el.previewSizeSlider.addEventListener("input", () => {
    el.previewSizeVal.textContent = `${el.previewSizeSlider.value} px`;
    renderPreview();
  });

  document.querySelectorAll(".pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      el.previewInput.value = btn.dataset.insert;
      renderPreview();
    });
  });

  function renderPreview() {
    const canvas = el.previewCanvas;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(200, Math.floor(rect.width || 420));
    const cssH = Math.max(160, Math.floor(rect.height || 240));
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Cream paper background
    ctx.fillStyle = "#F7F4EE";
    ctx.fillRect(0, 0, cssW, cssH);

    // Subtle baseline guides
    const fontSize = Number(el.previewSizeSlider.value);
    const lineHeight = fontSize * 1.42;
    ctx.strokeStyle = "rgba(62, 39, 35, 0.08)";
    ctx.lineWidth = 1;
    for (let y = fontSize + 14; y < cssH; y += lineHeight) {
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(cssW - 14, y);
      ctx.stroke();
    }

    const text = el.previewInput.value || "";
    const chars = Array.from(text);
    const padX = 18;
    let x = padX;
    let y = 18;

    ctx.font = `500 ${Math.round(fontSize * 0.72)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    for (const ch of chars) {
      if (ch === "\n") {
        x = padX;
        y += lineHeight;
        continue;
      }
      const advance = ch === " " ? fontSize * 0.42 : fontSize * 0.86;
      if (x + advance > cssW - padX) {
        x = padX;
        y += lineHeight;
      }

      const avg = state.averaged.get(ch);
      if (avg) {
        ctx.drawImage(avg.canvas, x, y, fontSize, fontSize);
      } else if (ch !== " ") {
        ctx.fillStyle = "rgba(62, 39, 35, 0.34)";
        ctx.fillText(ch, x + fontSize * 0.42, y + fontSize * 0.54);
      }
      x += advance;
    }
  }

  /* =========================================================
   * 5. Export PNG / JSON / Python Builder Script
   * ========================================================= */
  el.btnExportGlyph.addEventListener("click", () => {
    const avg = state.averaged.get(state.activeChar);
    if (!avg) {
      setStatus(`「${state.activeChar}」尚未建立變體`);
      return;
    }

    const out = document.createElement("canvas");
    out.width = EXPORT_SIZE;
    out.height = EXPORT_SIZE;
    const octx = out.getContext("2d");

    const tmp = document.createElement("canvas");
    tmp.width = GRID_SIZE;
    tmp.height = GRID_SIZE;
    tmp.getContext("2d").putImageData(
      window.MyHandSDF.sdfToImageData(avg.sdf, GRID_SIZE, [0, 0, 0], [255, 255, 255], false),
      0,
      0
    );
    octx.drawImage(tmp, 0, 0, EXPORT_SIZE, EXPORT_SIZE);

    const a = document.createElement("a");
    const safeCode = state.activeChar.codePointAt(0).toString(16).toUpperCase();
    a.download = `myhand_U+${safeCode}.png`;
    a.href = out.toDataURL("image/png");
    a.click();
    setStatus(`已匯出「${state.activeChar}」PNG`);
  });

  el.btnExportAllJson.addEventListener("click", () => {
    if (state.averaged.size === 0) {
      setStatus("請先建立至少一個字元變體");
      return;
    }
    const payload = {
      fontName: "MyHandAverage",
      gridSize: GRID_SIZE,
      sdfMode: state.sdfMode,
      glyphs: {},
    };
    state.averaged.forEach((val, ch) => {
      const c = document.createElement("canvas");
      c.width = GRID_SIZE;
      c.height = GRID_SIZE;
      c.getContext("2d").putImageData(
        window.MyHandSDF.sdfToImageData(val.sdf, GRID_SIZE, [0, 0, 0], [255, 255, 255], false),
        0,
        0
      );
      payload.glyphs[ch] = {
        codepoint: ch.codePointAt(0),
        variants: (state.variants.get(ch) || []).length,
        dataUrl: c.toDataURL("image/png"),
      };
    });

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.download = "myhand_glyphs.json";
    a.href = url;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`已匯出 ${state.averaged.size} 個字元 JSON`);
  });

  el.btnDownloadPy.addEventListener("click", async () => {
    try {
      const res = await fetch("./build_myhand_average.py");
      const text = await res.text();
      const blob = new Blob([text], { type: "text/x-python" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.download = "build_myhand_average.py";
      a.href = url;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("已下載 build_myhand_average.py");
    } catch (err) {
      setStatus("無法讀取 build_myhand_average.py");
    }
  });

  window.addEventListener("resize", renderPreview);

  // Initial render
  renderCharGrid();
  renderActiveSDFViews();
  renderPreview();
})();
