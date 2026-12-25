/**
 * Pure-JS Exact 2D Euclidean Signed Distance Field (SDF) & Centroid Alignment Engine
 * Used by MyHand Font Studio to align multiple handwriting variants and compute
 * the median/mean SDF glyph shape.
 */
(function (global) {
  const INF = 1e20;

  function edt1d(f, n, v, z, d) {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;

    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }

    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const dx = q - v[k];
      d[q] = dx * dx + f[v[k]];
    }
  }

  function edt2d(grid, width, height) {
    const size = Math.max(width, height);
    const f = new Float64Array(size);
    const d = new Float64Array(size);
    const v = new Int32Array(size);
    const z = new Float64Array(size + 1);

    const temp = new Float64Array(width * height);

    // Transform along columns
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        f[y] = grid[y * width + x];
      }
      edt1d(f, height, v, z, d);
      for (let y = 0; y < height; y++) {
        temp[y * width + x] = d[y];
      }
    }

    // Transform along rows
    const out = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        f[x] = temp[rowOffset + x];
      }
      edt1d(f, width, v, z, d);
      for (let x = 0; x < width; x++) {
        out[rowOffset + x] = Math.sqrt(d[x]);
      }
    }

    return out;
  }

  /**
   * Compute Signed Distance Field from a binary mask (1 = ink, 0 = background).
   * Convention: negative inside ink, positive outside ink, 0 on boundary.
   */
  function computeSDF(mask, width, height) {
    const total = width * height;
    const outerInput = new Float64Array(total);
    const innerInput = new Float64Array(total);

    for (let i = 0; i < total; i++) {
      if (mask[i] > 0) {
        outerInput[i] = 0;
        innerInput[i] = INF;
      } else {
        outerInput[i] = INF;
        innerInput[i] = 0;
      }
    }

    const outerDist = edt2d(outerInput, width, height);
    const innerDist = edt2d(innerInput, width, height);
    const sdf = new Float32Array(total);

    for (let i = 0; i < total; i++) {
      sdf[i] = outerDist[i] - innerDist[i];
    }
    return sdf;
  }

  /**
   * Align a tightly cropped binary mask (ink=1, bg=0) onto a canonical square grid
   * by scaling to fit with padding and centering on the ink centroid (center of mass).
   */
  function alignAndNormalizeMask(srcMask, srcW, srcH, targetSize = 128, padRatio = 0.16) {
    // Compute centroid of foreground pixels
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        if (srcMask[y * srcW + x] > 0) {
          sumX += x;
          sumY += y;
          count++;
        }
      }
    }

    const dst = new Uint8Array(targetSize * targetSize);
    if (count === 0) return dst;

    const cx = sumX / count;
    const cy = sumY / count;

    const maxInner = targetSize * (1 - padRatio * 2);
    const scale = maxInner / Math.max(srcW, srcH, 1);
    const targetCenter = targetSize * 0.5;

    for (let y = 0; y < targetSize; y++) {
      const sy = Math.round((y - targetCenter) / scale + cy);
      if (sy < 0 || sy >= srcH) continue;
      for (let x = 0; x < targetSize; x++) {
        const sx = Math.round((x - targetCenter) / scale + cx);
        if (sx < 0 || sx >= srcW) continue;
        if (srcMask[sy * srcW + sx] > 0) {
          dst[y * targetSize + x] = 1;
        }
      }
    }
    return dst;
  }

  /**
   * Combine multiple SDF Float32Arrays using pixel-wise median or mean.
   */
  function combineSDFs(sdfList, mode = "median") {
    const n = sdfList.length;
    if (n === 0) return null;
    if (n === 1) return new Float32Array(sdfList[0]);

    const len = sdfList[0].length;
    const result = new Float32Array(len);

    if (mode === "mean") {
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let k = 0; k < n; k++) sum += sdfList[k][i];
        result[i] = sum / n;
      }
      return result;
    }

    // Median
    const samples = new Float32Array(n);
    const mid = n >> 1;
    const isEven = (n & 1) === 0;

    for (let i = 0; i < len; i++) {
      for (let k = 0; k < n; k++) {
        samples[k] = sdfList[k][i];
      }
      samples.sort();
      result[i] = isEven ? (samples[mid - 1] + samples[mid]) * 0.5 : samples[mid];
    }
    return result;
  }

  /**
   * Convert an averaged SDF into an anti-aliased RGBA ImageData for display/export.
   */
  function sdfToImageData(sdf, size, inkRGB = [20, 14, 12], bgRGB = [247, 244, 238], transparentBg = false) {
    const img = new ImageData(size, size);
    const data = img.data;
    const edge = 0.85;

    for (let i = 0; i < size * size; i++) {
      const d = sdf[i];
      // coverage = 1 inside ink (d < -edge), 0 outside (d > edge)
      let cov = 0.5 - d / (2 * edge);
      if (cov < 0) cov = 0;
      if (cov > 1) cov = 1;

      const idx = i * 4;
      if (transparentBg) {
        data[idx] = inkRGB[0];
        data[idx + 1] = inkRGB[1];
        data[idx + 2] = inkRGB[2];
        data[idx + 3] = Math.round(cov * 255);
      } else {
        data[idx] = Math.round(bgRGB[0] + (inkRGB[0] - bgRGB[0]) * cov);
        data[idx + 1] = Math.round(bgRGB[1] + (inkRGB[1] - bgRGB[1]) * cov);
        data[idx + 2] = Math.round(bgRGB[2] + (inkRGB[2] - bgRGB[2]) * cov);
        data[idx + 3] = 255;
      }
    }
    return img;
  }

  /**
   * Visualize an SDF field as a sleek OLED heatmap using the studio palette.
   * Highlights the d=0 contour line in pistachio green.
   */
  function sdfToHeatmapImageData(sdf, size) {
    const img = new ImageData(size, size);
    const data = img.data;
    const range = 18;

    for (let i = 0; i < size * size; i++) {
      const d = sdf[i];
      const idx = i * 4;

      if (Math.abs(d) < 0.75) {
        // Contour line (d = 0) in pistachio green (#B5C99A)
        data[idx] = 181;
        data[idx + 1] = 201;
        data[idx + 2] = 154;
        data[idx + 3] = 255;
      } else if (d < 0) {
        // Inside ink: muted burgundy (#913D48 -> #3E2723)
        const t = Math.min(1, Math.abs(d) / range);
        data[idx] = Math.round(145 + (247 - 145) * t * 0.35);
        data[idx + 1] = Math.round(61 + (83 - 61) * t * 0.45);
        data[idx + 2] = Math.round(72 + (98 - 72) * t * 0.45);
        data[idx + 3] = 255;
      } else {
        // Outside ink: dark chocolate fading to OLED black
        const t = Math.min(1, d / range);
        data[idx] = Math.round(62 * (1 - t));
        data[idx + 1] = Math.round(39 * (1 - t));
        data[idx + 2] = Math.round(35 * (1 - t));
        data[idx + 3] = 255;
      }
    }
    return img;
  }

  global.MyHandSDF = {
    computeSDF,
    alignAndNormalizeMask,
    combineSDFs,
    sdfToImageData,
    sdfToHeatmapImageData,
  };
})(window);
