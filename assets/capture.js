/* Обработка фотографий звезды для «НЕБОСВОД»:
 * - Конвертация HEIC/HEIF -> JPEG через лениво загружаемый vendor/heic2any.min.js
 * - Поиск 4 угловых меток 6×6, выравнивание перспективы (homography)
 * - Вырезание лицевой звезды по контуру шаблона + поддержка ручной обрезки (сдвиг, масштаб, поворот)
 * - Выравнивание обратной стороны для точного OCR + парсер для бесплатного клиентского fallback
 */
(function (global) {
  'use strict';

  var WORK_MAX = 1600;
  var PX_PER_MM = 6; // A4 (210×297) → 1260×1782
  var CUTOUT_SIZE = 720;

  var heicLoaderPromise = null;
  function ensureHeicLib() {
    if (global.heic2any) return Promise.resolve(global.heic2any);
    if (heicLoaderPromise) return heicLoaderPromise;
    heicLoaderPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = '/vendor/heic2any.min.js';
      s.onload = function () { resolve(global.heic2any); };
      s.onerror = function () { reject(new Error('Не удалось загрузить конвертер HEIC')); };
      document.head.appendChild(s);
    });
    return heicLoaderPromise;
  }

  function isHeicFile(file) {
    var name = (file.name || '').toLowerCase();
    var type = (file.type || '').toLowerCase();
    return type === 'image/heic' || type === 'image/heif' || /\.heic$|\.heif$/.test(name);
  }

  async function fileToImage(file) {
    var blob = file;
    if (isHeicFile(file)) {
      var heic2any = await ensureHeicLib();
      var converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
      blob = Array.isArray(converted) ? converted[0] : converted;
    }
    var url = URL.createObjectURL(blob);
    try {
      var img = await new Promise(function (resolve, reject) {
        var el = new Image();
        el.onload = function () { resolve(el); };
        el.onerror = function () { reject(new Error('Не удалось прочитать изображение')); };
        el.src = url;
      });
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function imageToDataUrl(img, maxDim, mime, quality) {
    var sw = img.naturalWidth || img.width;
    var sh = img.naturalHeight || img.height;
    var k = Math.min(1, (maxDim || 1800) / Math.max(sw, sh));
    var w = Math.round(sw * k);
    var h = Math.round(sh * k);
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    cv.getContext('2d').drawImage(img, 0, 0, w, h);
    return cv.toDataURL(mime || 'image/jpeg', quality || 0.9);
  }

  function rotateCanvas(srcCanvas, deg) {
    var rad = (deg * Math.PI) / 180;
    var swap = Math.abs(deg % 180) === 90;
    var w = swap ? srcCanvas.height : srcCanvas.width;
    var h = swap ? srcCanvas.width : srcCanvas.height;
    var out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    var ctx = out.getContext('2d');
    ctx.translate(w / 2, h / 2);
    ctx.rotate(rad);
    ctx.drawImage(srcCanvas, -srcCanvas.width / 2, -srcCanvas.height / 2);
    return out;
  }

  // ── Линейная алгебра (homography) ─────────────────────────────────────────
  function solve8(M, b) {
    var n = 8, A = M.map(function (row, i) { return row.concat([b[i]]); });
    for (var c = 0; c < n; c++) {
      var piv = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      var tmp = A[c]; A[c] = A[piv]; A[piv] = tmp;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === c || Math.abs(A[c][c]) < 1e-12) continue;
        var f = A[r2][c] / A[c][c];
        for (var k = c; k <= n; k++) A[r2][k] -= f * A[c][k];
      }
    }
    return A.map(function (row, i) { return row[n] / row[i]; });
  }

  function homography(src, dst) {
    var M = [], b = [];
    for (var i = 0; i < 4; i++) {
      var x = src[i][0], y = src[i][1], X = dst[i][0], Y = dst[i][1];
      M.push([x, y, 1, 0, 0, 0, -X * x, -X * y]); b.push(X);
      M.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]); b.push(Y);
    }
    return solve8(M, b).concat([1]);
  }

  function applyH(h, x, y) {
    var d = h[6] * x + h[7] * y + h[8];
    return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d];
  }

  function hull(pts) {
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lo = [], hi = [], i;
    for (i = 0; i < pts.length; i++) {
      while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], pts[i]) <= 0) lo.pop();
      lo.push(pts[i]);
    }
    for (i = pts.length - 1; i >= 0; i--) {
      while (hi.length > 1 && cross(hi[hi.length - 2], hi[hi.length - 1], pts[i]) <= 0) hi.pop();
      hi.push(pts[i]);
    }
    return lo.slice(0, -1).concat(hi.slice(0, -1));
  }

  function quadOf(pts) {
    var h = hull(pts);
    if (h.length < 4) return null;
    var best = null, bestArea = 0;
    for (var a = 0; a < h.length; a++) {
      for (var b = a + 1; b < h.length; b++) {
        var dx = h[b][0] - h[a][0], dy = h[b][1] - h[a][1];
        var cMax = 0, cPt = null, dMax = 0, dPt = null;
        for (var k = 0; k < h.length; k++) {
          var cr = (h[k][0] - h[a][0]) * dy - (h[k][1] - h[a][1]) * dx;
          if (cr > cMax) { cMax = cr; cPt = h[k]; }
          if (-cr > dMax) { dMax = -cr; dPt = h[k]; }
        }
        if (cPt && dPt) {
          var area = (cMax + dMax) / 2;
          if (area > bestArea) { bestArea = area; best = [h[a], cPt, h[b], dPt]; }
        }
      }
    }
    return best;
  }

  function rotateBits(bits) {
    var o = new Array(16);
    for (var r = 0; r < 4; r++) for (var c = 0; c < 4; c++) o[c * 4 + (3 - r)] = bits[r * 4 + c];
    return o;
  }

  function buildLookup(manifest, sideFilter) {
    var lookup = {};
    manifest.templates.forEach(function (tpl) {
      if (!tpl.markers) return;
      if (sideFilter && tpl.side !== sideFilter) return;
      ['tl', 'tr', 'bl', 'br'].forEach(function (corner) {
        var bits = tpl.markers[corner];
        for (var r = 0; r < 4; r++) {
          lookup[bits.join('')] = { id: tpl.id, corner: corner };
          bits = rotateBits(bits);
        }
      });
    });
    return lookup;
  }

  function findMarkers(gray, W, H, thr, lookup) {
    var bin = new Uint8Array(W * H);
    for (var i = 0; i < W * H; i++) bin[i] = gray[i] < thr ? 1 : 0;

    var labels = new Int32Array(W * H), stack = [], found = [];
    var minArea = 220, maxArea = (W * H) / 28;

    for (var start = 0; start < W * H; start++) {
      if (!bin[start] || labels[start]) continue;
      var pts = [];
      stack.length = 0;
      stack.push(start);
      labels[start] = 1;
      while (stack.length) {
        var p = stack.pop();
        var x = p % W, y = (p / W) | 0;
        pts.push([x, y]);
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            var q = ny * W + nx;
            if (bin[q] && !labels[q]) { labels[q] = 1; stack.push(q); }
          }
        }
        if (pts.length > maxArea) break;
      }
      if (pts.length < minArea || pts.length > maxArea) continue;

      var quad = quadOf(pts);
      if (!quad) continue;

      var Hq = homography([[0, 0], [6, 0], [6, 6], [0, 6]], quad);
      var samples = [];
      var offs = [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]];
      for (var r = 0; r < 6; r++) {
        for (var c = 0; c < 6; c++) {
          var sum = 0, cnt = 0;
          for (var o = 0; o < offs.length; o++) {
            var pt = applyH(Hq, c + offs[o][0], r + offs[o][1]);
            var xi = Math.round(pt[0]), yi = Math.round(pt[1]);
            if (xi >= 0 && yi >= 0 && xi < W && yi < H) { sum += gray[yi * W + xi]; cnt++; }
          }
          samples.push(cnt ? sum / cnt : 255);
        }
      }
      var mn = Infinity, mx = -Infinity;
      samples.forEach(function (v) { if (v < mn) mn = v; if (v > mx) mx = v; });
      if (mx - mn < 32) continue;
      var mid = (mn + mx) / 2;
      var cells = samples.map(function (v) { return v < mid ? 0 : 1; });

      var ringBlack = 0;
      for (var rr = 0; rr < 6; rr++) {
        for (var cc = 0; cc < 6; cc++) {
          if (rr === 0 || rr === 5 || cc === 0 || cc === 5) ringBlack += cells[rr * 6 + cc] === 0 ? 1 : 0;
        }
      }
      if (ringBlack < 18) continue;

      var inner = [];
      for (var r2 = 1; r2 < 5; r2++) for (var c2 = 1; c2 < 5; c2++) inner.push(cells[r2 * 6 + c2]);
      var hit = lookup[inner.join('')];
      if (!hit) continue;

      var cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
      var cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
      found.push({ id: hit.id, corner: hit.corner, center: [cx, cy] });
    }
    return found;
  }

  // Попытка выровнять лист по 4 угловым меткам
  function rectifySheet(source, manifest, sideFilter) {
    var sw = source.width || source.naturalWidth;
    var sh = source.height || source.naturalHeight;
    var k = Math.min(1, WORK_MAX / Math.max(sw, sh));
    var W = Math.round(sw * k);
    var H = Math.round(sh * k);

    var photo = document.createElement('canvas');
    photo.width = W;
    photo.height = H;
    var pctx = photo.getContext('2d', { willReadFrequently: true });
    pctx.drawImage(source, 0, 0, W, H);
    var data = pctx.getImageData(0, 0, W, H).data;

    var gray = new Float32Array(W * H), mean = 0;
    for (var i = 0; i < W * H; i++) {
      gray[i] = data[i * 4] * 0.35 + data[i * 4 + 1] * 0.5 + data[i * 4 + 2] * 0.15;
      mean += gray[i];
    }
    mean /= W * H;

    var lookup = buildLookup(manifest, sideFilter);
    var matchedTpl = null, cornersMap = null, bestCount = 0;
    var tries = [0.55, 0.45, 0.65, 0.72, 0.38];

    for (var t = 0; t < tries.length && !matchedTpl; t++) {
      var found = findMarkers(gray, W, H, mean * tries[t], lookup);
      bestCount = Math.max(bestCount, found.length);
      var groups = {};
      found.forEach(function (f) {
        groups[f.id] = groups[f.id] || {};
        groups[f.id][f.corner] = f.center;
      });
      for (var id in groups) {
        if (['tl', 'tr', 'bl', 'br'].every(function (c) { return groups[id][c]; })) {
          matchedTpl = manifest.templates.find(function (tpl) { return tpl.id === id; });
          cornersMap = groups[id];
          break;
        }
      }
    }

    if (!matchedTpl) {
      return { detected: false, markersFound: bestCount, canvas: photo };
    }

    var mmPos = manifest.sheet.markerPositions;
    var half = manifest.sheet.marker.size / 2;
    var order = ['tl', 'tr', 'br', 'bl'];
    var srcPts = order.map(function (c) {
      return [(mmPos[c][0] + half) * PX_PER_MM, (mmPos[c][1] + half) * PX_PER_MM];
    });
    var dstPts = order.map(function (c) { return cornersMap[c]; });
    var Hrect = homography(srcPts, dstPts);

    var SW = Math.round(manifest.sheet.w * PX_PER_MM);
    var SH = Math.round(manifest.sheet.h * PX_PER_MM);
    var sheet = document.createElement('canvas');
    sheet.width = SW;
    sheet.height = SH;
    var sctx = sheet.getContext('2d', { willReadFrequently: true });
    var simg = sctx.createImageData(SW, SH);

    for (var y = 0; y < SH; y++) {
      for (var x = 0; x < SW; x++) {
        var pt = applyH(Hrect, x, y);
        var xi = Math.round(pt[0]), yi = Math.round(pt[1]);
        var o = (y * SW + x) * 4;
        if (xi >= 0 && yi >= 0 && xi < W && yi < H) {
          var si = (yi * W + xi) * 4;
          simg.data[o] = data[si];
          simg.data[o + 1] = data[si + 1];
          simg.data[o + 2] = data[si + 2];
        } else {
          simg.data[o] = simg.data[o + 1] = simg.data[o + 2] = 255;
        }
        simg.data[o + 3] = 255;
      }
    }
    sctx.putImageData(simg, 0, 0);

    return {
      detected: true,
      markersFound: 4,
      template: matchedTpl,
      canvas: sheet
    };
  }

  // Авто-выделение вырезанной ножницами звезды со стола (без угловых меток)
  function segmentCutoutStar(sourceCanvas, adjust) {
    adjust = adjust || {};
    var tol = Number(adjust.bgTol != null ? adjust.bgTol : 42);
    var sw = sourceCanvas.width;
    var sh = sourceCanvas.height;
    var k = Math.min(1, 760 / Math.max(sw, sh));
    var W = Math.max(32, Math.round(sw * k));
    var H = Math.max(32, Math.round(sh * k));

    var work = document.createElement('canvas');
    work.width = W;
    work.height = H;
    var wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(sourceCanvas, 0, 0, W, H);
    var data = wctx.getImageData(0, 0, W, H).data;

    // 1. Средний цвет фона по внешнему краю фото
    var rs = [], gs = [], bs = [];
    for (var y = 0; y < H; y += 2) {
      for (var x = 0; x < W; x += 2) {
        if (x > 8 && x < W - 9 && y > 8 && y < H - 9) continue;
        var idx = (y * W + x) * 4;
        rs.push(data[idx]);
        gs.push(data[idx + 1]);
        bs.push(data[idx + 2]);
      }
    }
    rs.sort(function (a, b) { return a - b; });
    gs.sort(function (a, b) { return a - b; });
    bs.sort(function (a, b) { return a - b; });
    var mid = (rs.length / 2) | 0;
    var bgR = rs[mid] || 0, bgG = gs[mid] || 0, bgB = bs[mid] || 0;

    function colorDist(i, r0, g0, b0) {
      var dr = data[i * 4] - r0;
      var dg = data[i * 4 + 1] - g0;
      var db = data[i * 4 + 2] - b0;
      return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11);
    }

    // 2. Flood-fill (BFS) от границ фото внутрь по цвету стола/фона
    var visited = new Uint8Array(W * H);
    var isBg = new Uint8Array(W * H);
    var queue = new Int32Array(W * H);
    var qHead = 0, qTail = 0;

    function pushIfBg(x, y, refR, refG, refB) {
      var p = y * W + x;
      if (visited[p]) return;
      visited[p] = 1;
      var dGlobal = colorDist(p, bgR, bgG, bgB);
      var dLocal = colorDist(p, refR, refG, refB);
      if (dGlobal < tol || (dLocal < 12 && dGlobal < tol * 1.45)) {
        isBg[p] = 1;
        queue[qTail++] = p;
      }
    }

    for (var bx = 0; bx < W; bx++) {
      pushIfBg(bx, 0, bgR, bgG, bgB);
      pushIfBg(bx, H - 1, bgR, bgG, bgB);
    }
    for (var by = 1; by < H - 1; by++) {
      pushIfBg(0, by, bgR, bgG, bgB);
      pushIfBg(W - 1, by, bgR, bgG, bgB);
    }

    while (qHead < qTail) {
      var cur = queue[qHead++];
      var cx = cur % W;
      var cy = (cur / W) | 0;
      var cR = data[cur * 4], cG = data[cur * 4 + 1], cB = data[cur * 4 + 2];
      if (cx > 0) pushIfBg(cx - 1, cy, cR, cG, cB);
      if (cx + 1 < W) pushIfBg(cx + 1, cy, cR, cG, cB);
      if (cy > 0) pushIfBg(cx, cy - 1, cR, cG, cB);
      if (cy + 1 < H) pushIfBg(cx, cy + 1, cR, cG, cB);
    }

    // 3. Находим bbox самой большой оставшейся компоненты (звезды)
    var minX = W, maxX = 0, minY = H, maxY = 0, fgCount = 0;
    for (var py = 0; py < H; py++) {
      for (var px = 0; px < W; px++) {
        var pi = py * W + px;
        if (!isBg[pi]) {
          fgCount++;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }

    // Применяем альфа-маску с мягким сглаживанием края (1px)
    var alphaWork = wctx.getImageData(0, 0, W, H);
    var ad = alphaWork.data;
    for (var i = 0; i < W * H; i++) {
      if (isBg[i]) {
        ad[i * 4 + 3] = 0;
      } else {
        var x0 = i % W, y0 = (i / W) | 0;
        var bgNeighbors = 0;
        if (x0 > 0 && isBg[i - 1]) bgNeighbors++;
        if (x0 + 1 < W && isBg[i + 1]) bgNeighbors++;
        if (y0 > 0 && isBg[i - W]) bgNeighbors++;
        if (y0 + 1 < H && isBg[i + W]) bgNeighbors++;
        if (bgNeighbors >= 2) ad[i * 4 + 3] = 150;
      }
    }
    wctx.putImageData(alphaWork, 0, 0);

    var out = document.createElement('canvas');
    out.width = CUTOUT_SIZE;
    out.height = CUTOUT_SIZE;
    var octx = out.getContext('2d');

    if (fgCount < (W * H) * 0.02) {
      minX = 0; minY = 0; maxX = W - 1; maxY = H - 1;
    }

    var bw = Math.max(10, maxX - minX + 1);
    var bh = Math.max(10, maxY - minY + 1);
    var scale = Number(adjust.scale || 1);
    var dx = Number(adjust.dx || 0);
    var dy = Number(adjust.dy || 0);
    var rotDeg = Number(adjust.rot || 0);
    var fit = ((CUTOUT_SIZE * 0.9) / Math.max(bw, bh)) * scale;

    octx.save();
    octx.translate(CUTOUT_SIZE / 2 + dx * CUTOUT_SIZE, CUTOUT_SIZE / 2 + dy * CUTOUT_SIZE);
    octx.rotate((rotDeg * Math.PI) / 180);
    octx.drawImage(
      work,
      minX, minY, bw, bh,
      (-bw * fit) / 2, (-bh * fit) / 2, bw * fit, bh * fit
    );
    octx.restore();

    return out;
  }

  // Вырезание звезды с поддержкой ручной подстройки:
  // mode: 'sheet' (авто по меткам), 'auto-cutout' (вырезанная звезда со стола), 'manual' (наложение шаблона)
  function renderStarCutout(sourceCanvas, template, adjust) {
    adjust = adjust || {};
    var dx = Number(adjust.dx || 0);       // доля от размера [-0.4..0.4]
    var dy = Number(adjust.dy || 0);
    var scale = Number(adjust.scale || 1); // 0.5..2.0
    var rotDeg = Number(adjust.rot || 0);
    var whiteBoost = Number(adjust.boost || 0); // 0..0.4 мягкое осветление бумаги

    if (adjust.mode === 'auto-cutout') {
      var segOut = segmentCutoutStar(sourceCanvas, adjust);
      if (whiteBoost > 0.01) {
        var sctx = segOut.getContext('2d');
        var sImg = sctx.getImageData(0, 0, CUTOUT_SIZE, CUTOUT_SIZE);
        var sd = sImg.data;
        var smul = 1 + whiteBoost * 0.45;
        for (var si = 0; si < sd.length; si += 4) {
          if (sd[si + 3] === 0) continue;
          sd[si] = Math.min(255, sd[si] * smul);
          sd[si + 1] = Math.min(255, sd[si + 1] * smul);
          sd[si + 2] = Math.min(255, sd[si + 2] * smul);
        }
        sctx.putImageData(sImg, 0, 0);
      }
      return segOut;
    }

    var out = document.createElement('canvas');
    out.width = CUTOUT_SIZE;
    out.height = CUTOUT_SIZE;
    var ctx = out.getContext('2d');

    if (template && template.contourMM && adjust.mode === 'sheet') {
      // Вырезаем точно по координатам выровненного листа А4
      var bb = template.bboxMM;
      var bw = bb.x1 - bb.x0;
      var bh = bb.y1 - bb.y0;
      var sideMM = Math.max(bw, bh);
      var cxMM = (bb.x0 + bb.x1) / 2;
      var cyMM = (bb.y0 + bb.y1) / 2;
      var pxPerMM = (CUTOUT_SIZE * 0.92) / sideMM;

      function mmToOut(p) {
        return [
          CUTOUT_SIZE / 2 + (p[0] - cxMM) * pxPerMM,
          CUTOUT_SIZE / 2 + (p[1] - cyMM) * pxPerMM
        ];
      }

      ctx.save();
      ctx.beginPath();
      template.contourMM.forEach(function (p, i) {
        var pt = mmToOut(p);
        if (i === 0) ctx.moveTo(pt[0], pt[1]);
        else ctx.lineTo(pt[0], pt[1]);
      });
      ctx.closePath();
      ctx.clip();

      // Применяем ручную микро-коррекцию пользователя поверх выровненного листа
      ctx.translate(CUTOUT_SIZE / 2 + dx * CUTOUT_SIZE, CUTOUT_SIZE / 2 + dy * CUTOUT_SIZE);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.scale(scale, scale);

      var srcW = sourceCanvas.width;
      var srcH = sourceCanvas.height;
      var sheetScale = (pxPerMM / PX_PER_MM);
      ctx.drawImage(
        sourceCanvas,
        -cxMM * PX_PER_MM * sheetScale,
        -cyMM * PX_PER_MM * sheetScale,
        srcW * sheetScale,
        srcH * sheetScale
      );
      ctx.restore();

      // Деликатно убираем серый контур шаблона по самому краю
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      template.contourMM.forEach(function (p, i) {
        var pt = mmToOut(p);
        if (i === 0) ctx.moveTo(pt[0], pt[1]);
        else ctx.lineTo(pt[0], pt[1]);
      });
      ctx.closePath();
      ctx.lineWidth = Math.max(2, 1.3 * pxPerMM);
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    } else {
      // Ручной режим: накладываем маску выбранного шаблона (или скруглённого квадрата) по центру
      ctx.save();
      if (template && template.contourMM) {
        var bb2 = template.bboxMM;
        var s2 = (CUTOUT_SIZE * 0.9) / Math.max(bb2.x1 - bb2.x0, bb2.y1 - bb2.y0);
        var cx2 = (bb2.x0 + bb2.x1) / 2;
        var cy2 = (bb2.y0 + bb2.y1) / 2;
        ctx.beginPath();
        template.contourMM.forEach(function (p, i) {
          var x = CUTOUT_SIZE / 2 + (p[0] - cx2) * s2;
          var y = CUTOUT_SIZE / 2 + (p[1] - cy2) * s2;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.clip();
      } else {
        // Если выбрано без фигурной маски — аккуратный скруглённый прямоугольник
        var pad = 40, r = 48;
        ctx.beginPath();
        ctx.moveTo(pad + r, pad);
        ctx.lineTo(CUTOUT_SIZE - pad - r, pad);
        ctx.quadraticCurveTo(CUTOUT_SIZE - pad, pad, CUTOUT_SIZE - pad, pad + r);
        ctx.lineTo(CUTOUT_SIZE - pad, CUTOUT_SIZE - pad - r);
        ctx.quadraticCurveTo(CUTOUT_SIZE - pad, CUTOUT_SIZE - pad, CUTOUT_SIZE - pad - r, CUTOUT_SIZE - pad);
        ctx.lineTo(pad + r, CUTOUT_SIZE - pad);
        ctx.quadraticCurveTo(pad, CUTOUT_SIZE - pad, pad, CUTOUT_SIZE - pad - r);
        ctx.lineTo(pad, pad + r);
        ctx.quadraticCurveTo(pad, pad, pad + r, pad);
        ctx.closePath();
        ctx.clip();
      }

      var fit = Math.max(CUTOUT_SIZE / sourceCanvas.width, CUTOUT_SIZE / sourceCanvas.height) * scale;
      ctx.translate(CUTOUT_SIZE / 2 + dx * CUTOUT_SIZE, CUTOUT_SIZE / 2 + dy * CUTOUT_SIZE);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.drawImage(
        sourceCanvas,
        (-sourceCanvas.width * fit) / 2,
        (-sourceCanvas.height * fit) / 2,
        sourceCanvas.width * fit,
        sourceCanvas.height * fit
      );
      ctx.restore();
    }

    if (whiteBoost > 0.01) {
      var imgData = ctx.getImageData(0, 0, CUTOUT_SIZE, CUTOUT_SIZE);
      var d = imgData.data;
      var mul = 1 + whiteBoost * 0.45;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) continue;
        d[i] = Math.min(255, d[i] * mul);
        d[i + 1] = Math.min(255, d[i + 1] * mul);
        d[i + 2] = Math.min(255, d[i + 2] * mul);
      }
      ctx.putImageData(imgData, 0, 0);
    }

    return out;
  }

  // Выделяем область анкеты из выровненной обратной стороны для более чёткого OCR
  function cropBackForOcr(sheetCanvas, detected) {
    if (!detected) return sheetCanvas;
    var w = sheetCanvas.width;
    var h = sheetCanvas.height;
    // Рабочая область анкеты на листе A4 (x: 20..190 мм, y: 30..268 мм)
    var x0 = Math.round((20 / 210) * w);
    var y0 = Math.round((30 / 297) * h);
    var cw = Math.round((170 / 210) * w);
    var ch = Math.round((238 / 297) * h);
    var out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    out.getContext('2d').drawImage(sheetCanvas, x0, y0, cw, ch, 0, 0, cw, ch);
    return out;
  }

  // Бесплатный клиентский OCR fallback через Tesseract.js (загружается лениво только при отказе серверного OCR)
  async function runClientFallbackOcr(dataUrl, onProgress) {
    if (!global.Tesseract) {
      await new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
        s.onload = resolve;
        s.onerror = function () { reject(new Error('Не удалось загрузить локальный OCR')); };
        document.head.appendChild(s);
      });
    }
    var res = await global.Tesseract.recognize(dataUrl, 'rus', {
      logger: function (m) {
        if (onProgress && m.status === 'recognizing text') {
          onProgress(Math.round((m.progress || 0) * 100));
        }
      }
    });
    return parseRawRussianSheet(res && res.data ? res.data.text : '');
  }

  function parseRawRussianSheet(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var name = '';
    var answers = { game: '', movie: '', music: '', hobby: '', dream: '', talent: '' };
    var keys = ['game', 'movie', 'music', 'hobby', 'dream', 'talent'];
    var curIdx = -1;

    lines.forEach(function (line) {
      if (/имя/i.test(line) && curIdx === -1) {
        var after = line.replace(/.*имя[^:]*:/i, '').trim();
        if (after) name = after;
        return;
      }
      var mQ = /^([1-6])[.)]\s*(.*)$/.exec(line);
      if (mQ) {
        curIdx = Number(mQ[1]) - 1;
        // Убираем текст самого печатного вопроса (как длинный, так и краткий вариант на звезде)
        var clean = mQ[2]
          .replace(/^(какая|какой|какую|чем|куда|что)[^?]*\?/i, '')
          .replace(/^(?:любимая игра|любимый фильм[^:]*|любимая музыка|чем люблю заниматься|куда мечтаю отправиться|что получается лучше всего)\s*:?/i, '')
          .trim();
        if (clean) answers[keys[curIdx]] = (answers[keys[curIdx]] + ' ' + clean).trim();
        return;
      }
      if (/любимая игра/i.test(line)) { curIdx = 0; return; }
      if (/фильм|мультфильм/i.test(line)) { curIdx = 1; return; }
      if (/музык/i.test(line)) { curIdx = 2; return; }
      if (/свободное время|люблю заниматься/i.test(line)) { curIdx = 3; return; }
      if (/мечтаю отправиться/i.test(line)) { curIdx = 4; return; }
      if (/особенно хорошо|получается лучше/i.test(line)) { curIdx = 5; return; }

      if (curIdx >= 0 && curIdx < 6) {
        answers[keys[curIdx]] = (answers[keys[curIdx]] + ' ' + line).trim();
      }
    });

    return { name: name, answers: answers };
  }

  function canvasToCutoutDataUrl(cv) {
    var webp = cv.toDataURL('image/webp', 0.86);
    return webp.indexOf('data:image/webp') === 0 ? webp : cv.toDataURL('image/png');
  }

  global.NebosvodCapture = {
    fileToImage: fileToImage,
    imageToDataUrl: imageToDataUrl,
    canvasToCutoutDataUrl: canvasToCutoutDataUrl,
    rotateCanvas: rotateCanvas,
    rectifySheet: rectifySheet,
    renderStarCutout: renderStarCutout,
    cropBackForOcr: cropBackForOcr,
    runClientFallbackOcr: runClientFallbackOcr
  };
})(window);
