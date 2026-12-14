/* Генератор печатных шаблонов звёзд для проекта «НЕБОСВОД».
 *
 *   node tools/make-stars.js
 *
 * Вариант 1: 5 форм звёзд с угловыми метками + прямоугольная анкета (back-answers.svg)
 * Вариант 2: Большая толстая двусторонняя звезда для вырезания ножницами:
 *            fat-star-front.svg (лицо) + fat-star-back.svg (анкета внутри той же звезды)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'assets', 'templates');

const SHEET = {
  w: 210,
  h: 297,
  marker: { size: 16, margin: 10, cells: 6 },
  markerPositions: {
    tl: [10, 10],
    tr: [184, 10],
    bl: [10, 271],
    br: [184, 271]
  },
  work: { x0: 26, x1: 184, y0: 34, y1: 262 }
};

const STROKE = 1.1;
const STROKE_COLOR = '#94a3b8';

function radialStar(points, rOuter, rInner, rotDeg = -90) {
  const pts = [];
  const total = points * 2;
  const rot = (rotDeg * Math.PI) / 180;
  for (let i = 0; i < total; i++) {
    const a = rot + (i * Math.PI) / points;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

function smoothPolygon(pts, iterations = 2, ratio = 0.22) {
  let cur = pts.slice();
  for (let it = 0; it < iterations; it++) {
    const next = [];
    for (let i = 0; i < cur.length; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % cur.length];
      next.push([a[0] * (1 - ratio) + b[0] * ratio, a[1] * (1 - ratio) + b[1] * ratio]);
      next.push([a[0] * ratio + b[0] * (1 - ratio), a[1] * ratio + b[1] * (1 - ratio)]);
    }
    cur = next;
  }
  return cur;
}

function polarStar() {
  const pts = [];
  const total = 16;
  const rot = -Math.PI / 2;
  for (let i = 0; i < total; i++) {
    const a = rot + (i * 2 * Math.PI) / total;
    let r;
    if (i % 4 === 0) r = 1.0;
    else if (i % 2 === 0) r = 0.7;
    else r = 0.34;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return smoothPolygon(pts, 1, 0.14);
}

function cometStar() {
  const pts = [
    [-0.18, -0.96],
    [0.02, -0.44],
    [0.58, -0.46],
    [0.18, -0.10],
    [0.88, 0.42],
    [0.54, 0.34],
    [0.94, 0.78],
    [0.36, 0.56],
    [0.64, 0.96],
    [-0.08, 0.38],
    [-0.48, 0.72],
    [-0.36, 0.18],
    [-0.94, -0.06],
    [-0.38, -0.28]
  ];
  return smoothPolygon(pts, 2, 0.2);
}

// Большая толстая симметричная звезда (rInner = 0.62 — широкое тело для анкеты сзади)
function fatStarNorm() {
  return smoothPolygon(radialStar(5, 1.0, 0.62), 3, 0.24);
}

const TEMPLATES = [
  {
    id: 'classic5',
    variant: 1,
    side: 'front',
    title: 'Классическая звезда',
    subtitle: 'Ровные 5 лучей (лист А4 с метками)',
    points: () => smoothPolygon(radialStar(5, 1.0, 0.44), 2, 0.16)
  },
  {
    id: 'chubby',
    variant: 1,
    side: 'front',
    title: 'Уютная звезда',
    subtitle: 'Мягкие округлые лучи (лист А4 с метками)',
    points: () => smoothPolygon(radialStar(5, 0.98, 0.56), 3, 0.24)
  },
  {
    id: 'polar',
    variant: 1,
    side: 'front',
    title: 'Полярная звезда',
    subtitle: '8 сияющих лучей (лист А4 с метками)',
    points: () => polarStar()
  },
  {
    id: 'crystal6',
    variant: 1,
    side: 'front',
    title: 'Звезда-кристалл',
    subtitle: 'Шесть лучей созвездия (лист А4 с метками)',
    points: () => smoothPolygon(radialStar(6, 1.0, 0.5), 1, 0.14)
  },
  {
    id: 'comet',
    variant: 1,
    side: 'front',
    title: 'Звезда-комета',
    subtitle: 'Звезда со звёздным шлейфом (лист А4 с метками)',
    points: () => cometStar()
  },
  {
    id: 'back-answers',
    variant: 1,
    side: 'back',
    title: 'Обратная сторона — анкета',
    subtitle: 'Прямоугольный лист А4 с 6 вопросами и угловыми метками',
    points: null
  }
];

const MIN_DIST = 4;

function rotateBits(bits) {
  const o = new Array(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) o[c * 4 + (3 - r)] = bits[r * 4 + c];
  }
  return o;
}
function popcount(n) {
  let c = 0;
  while (n) { n &= n - 1; c++; }
  return c;
}
function bitsOf(n) {
  const b = new Array(16);
  for (let i = 0; i < 16; i++) b[i] = (n >> (15 - i)) & 1;
  return b;
}
function numOf(bits) {
  return bits.reduce((a, b) => (a << 1) | b, 0);
}

function generateCodes(count) {
  const candidates = [];
  for (let n = 0; n < 65536; n++) {
    const p = popcount(n);
    if (p < 5 || p > 11) continue;
    const b0 = bitsOf(n);
    const b1 = rotateBits(b0);
    const b2 = rotateBits(b1);
    const b3 = rotateBits(b2);
    if (new Set([numOf(b0), numOf(b1), numOf(b2), numOf(b3)]).size === 4) candidates.push(b0);
  }
  const chosen = [];
  const usedRotations = [];
  const step = Math.max(1, Math.floor(candidates.length / (count * 60)));
  for (let i = 17; i < candidates.length && chosen.length < count; i += step) {
    const cand = candidates[i];
    const rots = [cand];
    for (let r = 0; r < 3; r++) rots.push(rotateBits(rots[rots.length - 1]));
    let ok = true;
    for (const prev of usedRotations) {
      for (const rc of rots) {
        let dist = 0;
        for (let k = 0; k < 16; k++) if (prev[k] !== rc[k]) dist++;
        if (dist < MIN_DIST) { ok = false; break; }
      }
      if (!ok) break;
    }
    if (ok) {
      chosen.push(cand);
      for (const rc of rots) usedRotations.push(rc);
    }
  }
  return chosen;
}

function renderMarkerSVG(bits, x, y, size) {
  const cell = size / 6;
  const parts = [`<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#000"/>`];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (bits[r * 4 + c] === 1) {
        const cx = (x + (c + 1) * cell).toFixed(3);
        const cy = (y + (r + 1) * cell).toFixed(3);
        parts.push(`<rect x="${cx}" y="${cy}" width="${cell.toFixed(3)}" height="${cell.toFixed(3)}" fill="#fff"/>`);
      }
    }
  }
  return parts.join('\n  ');
}

function mapContourToBox(normPts, box, padY = 0) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of normPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const gw = maxX - minX;
  const gh = maxY - minY;
  const wW = box.x1 - box.x0;
  const wH = box.y1 - box.y0 - padY;
  const scale = Math.min((wW * 0.96) / gw, (wH * 0.96) / gh);
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const gxMid = (minX + maxX) / 2;
  const gyMid = (minY + maxY) / 2;
  return normPts.map(([x, y]) => [
    Number((cx + (x - gxMid) * scale).toFixed(2)),
    Number((cy + (y - gyMid) * scale).toFixed(2))
  ]);
}

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0: Number(x0.toFixed(2)), y0: Number(y0.toFixed(2)), x1: Number(x1.toFixed(2)), y1: Number(y1.toFixed(2)) };
}

const QUESTIONS = [
  '1. Какая моя любимая игра?',
  '2. Какой мой любимый фильм или мультфильм?',
  '3. Какую музыку я люблю слушать?',
  '4. Чем я люблю заниматься в свободное время?',
  '5. Куда я мечтаю отправиться?',
  '6. Что у меня получается особенно хорошо?'
];

function buildFrontSVG(tpl, markers, contourMM) {
  const d = contourMM.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ') + ' Z';
  const corners = Object.entries(SHEET.markerPositions)
    .map(([c, [mx, my]]) => renderMarkerSVG(markers[c], mx, my, SHEET.marker.size))
    .join('\n  ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm">
  <rect width="${SHEET.w}" height="${SHEET.h}" fill="#ffffff"/>
  ${corners}
  <text x="105" y="21" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="6.2" font-weight="700" fill="#334155" letter-spacing="1.2">НЕБОСВОД</text>
  <text x="105" y="27.5" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.4" fill="#64748b">${tpl.title} • Лицевая сторона</text>
  <path d="${d}" fill="none" stroke="${STROKE_COLOR}" stroke-width="${STROKE}" stroke-linejoin="round"/>
  <text x="105" y="272" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.3" fill="#64748b">Раскрась звезду, нарисуй узоры и напиши своё имя внутри звезды</text>
  <text x="105" y="278" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="2.9" fill="#94a3b8">При съёмке все 4 чёрных квадрата должны быть целиком в кадре</text>
</svg>
`;
}

function buildBackSVG(markers) {
  const corners = Object.entries(SHEET.markerPositions)
    .map(([c, [mx, my]]) => renderMarkerSVG(markers[c], mx, my, SHEET.marker.size))
    .join('\n  ');
  const qBoxes = QUESTIONS.map((q, idx) => {
    const yTop = 58 + idx * 33;
    return `
  <g>
    <rect x="24" y="${yTop}" width="162" height="29.5" rx="3" fill="none" stroke="#cbd5e1" stroke-width="0.45"/>
    <text x="28" y="${yTop + 6.5}" font-family="Segoe UI, Arial, sans-serif" font-size="3.7" font-weight="600" fill="#1e293b">${q}</text>
    <line x1="28" y1="${yTop + 17}" x2="182" y2="${yTop + 17}" stroke="#e2e8f0" stroke-width="0.35" stroke-dasharray="1.2,1.2"/>
    <line x1="28" y1="${yTop + 26}" x2="182" y2="${yTop + 26}" stroke="#e2e8f0" stroke-width="0.35" stroke-dasharray="1.2,1.2"/>
  </g>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm">
  <rect width="${SHEET.w}" height="${SHEET.h}" fill="#ffffff"/>
  ${corners}
  <text x="105" y="20" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="6.0" font-weight="700" fill="#334155" letter-spacing="1.2">НЕБОСВОД</text>
  <text x="105" y="26.5" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.4" fill="#64748b">Обратная сторона звезды • Ответь на вопросы печатными или аккуратными буквами</text>
  <rect x="24" y="34" width="162" height="19" rx="3" fill="none" stroke="#94a3b8" stroke-width="0.5"/>
  <text x="28" y="42" font-family="Segoe UI, Arial, sans-serif" font-size="3.9" font-weight="700" fill="#0f172a">Имя и фамилия:</text>
  <line x1="65" y1="48" x2="181" y2="48" stroke="#cbd5e1" stroke-width="0.4"/>
  ${qBoxes}
  <text x="105" y="274" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.0" fill="#94a3b8">Сфотографируй лист так, чтобы все 4 чёрных квадрата по углам были видны</text>
</svg>
`;
}

// ── Вариант 2: Большая толстая двусторонняя звезда (с угловыми метками: сфоткал → вырезал!) ──
function buildFatStarPair(frontMarkers, backMarkers) {
  // Строго симметрична по центру листа (x=105, y=148.5) и не задевает угловые метки (y: 34..263)
  const fatContour = mapContourToBox(fatStarNorm(), { x0: 12, x1: 198, y0: 34, y1: 263 }, 0);
  const d = fatContour.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ') + ' Z';

  const frontCorners = Object.entries(SHEET.markerPositions)
    .map(([c, [mx, my]]) => renderMarkerSVG(frontMarkers[c], mx, my, SHEET.marker.size))
    .join('\n  ');
  const backCorners = Object.entries(SHEET.markerPositions)
    .map(([c, [mx, my]]) => renderMarkerSVG(backMarkers[c], mx, my, SHEET.marker.size))
    .join('\n  ');

  const frontSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm">
  <rect width="${SHEET.w}" height="${SHEET.h}" fill="#ffffff"/>
  ${frontCorners}
  <text x="105" y="18" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="6.0" font-weight="700" fill="#334155" letter-spacing="1.2">НЕБОСВОД</text>
  <text x="105" y="24.5" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.2" fill="#64748b">Лицевая сторона</text>
  <path d="${d}" fill="none" stroke="#94a3b8" stroke-width="1.15" stroke-dasharray="3.2,2.0" stroke-linejoin="round"/>
  <text x="105" y="274" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.1" fill="#64748b">1) Раскрась и напиши имя  2) Сфотографируй лист с метками  3) Вырежи звезду</text>
  <text x="105" y="280" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="2.8" fill="#94a3b8">Для двусторонней печати включите переворот по длинному краю</text>
</svg>
`;

  const insideQuestions = [
    { q: '1. Любимая игра:', y: 112, x0: 54, x1: 156 },
    { q: '2. Любимый фильм / мультфильм:', y: 129, x0: 52, x1: 158 },
    { q: '3. Любимая музыка:', y: 146, x0: 52, x1: 158 },
    { q: '4. Чем люблю заниматься:', y: 163, x0: 55, x1: 155 },
    { q: '5. Куда мечтаю отправиться:', y: 180, x0: 58, x1: 152 },
    { q: '6. Что получается лучше всего:', y: 197, x0: 62, x1: 148 }
  ];

  const insideSvg = insideQuestions.map((item) => `
  <text x="105" y="${item.y}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.3" font-weight="600" fill="#1e293b">${item.q}</text>
  <line x1="${item.x0}" y1="${item.y + 8.5}" x2="${item.x1}" y2="${item.y + 8.5}" stroke="#cbd5e1" stroke-width="0.45"/>`).join('');

  const backSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm">
  <rect width="${SHEET.w}" height="${SHEET.h}" fill="#ffffff"/>
  ${backCorners}
  <text x="105" y="18" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="6.0" font-weight="700" fill="#334155" letter-spacing="1.2">НЕБОСВОД</text>
  <text x="105" y="24.5" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.2" fill="#64748b">Обратная сторона</text>
  <path d="${d}" fill="none" stroke="#94a3b8" stroke-width="1.15" stroke-dasharray="3.2,2.0" stroke-linejoin="round"/>
  <text x="105" y="92" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.8" font-weight="700" fill="#0f172a">Имя:</text>
  <line x1="76" y1="100" x2="134" y2="100" stroke="#94a3b8" stroke-width="0.45"/>
  ${insideSvg}
  <text x="105" y="274" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.1" fill="#64748b">Заполни ответы внутри, сфотографируй лист с 4 метками, потом вырежи звезду</text>
  <text x="105" y="280" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="2.8" fill="#94a3b8">Все 4 чёрных квадрата должны быть целиком в кадре</text>
</svg>
`;

  const backBlankSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm">
  <rect width="${SHEET.w}" height="${SHEET.h}" fill="#ffffff"/>
  ${backCorners}
  <text x="105" y="18" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="6.0" font-weight="700" fill="#334155" letter-spacing="1.2">НЕБОСВОД</text>
  <text x="105" y="24.5" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.2" fill="#64748b">Обратная сторона</text>
  <path d="${d}" fill="none" stroke="#94a3b8" stroke-width="1.15" stroke-dasharray="3.2,2.0" stroke-linejoin="round"/>
  <text x="105" y="274" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="3.1" fill="#64748b">1) Заполни или раскрась оборот  2) Сфотографируй лист с 4 метками  3) Вырежи звезду</text>
  <text x="105" y="280" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="2.8" fill="#94a3b8">Все 4 чёрных квадрата должны быть целиком в кадре</text>
</svg>
`;

  return { fatContour, frontSvg, backSvg, backBlankSvg };
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const codes = generateCodes((TEMPLATES.length + 2) * 4);
  const manifest = { sheet: SHEET, questions: QUESTIONS, templates: [] };

  TEMPLATES.forEach((tpl, idx) => {
    const markers = {
      tl: codes[idx * 4],
      tr: codes[idx * 4 + 1],
      bl: codes[idx * 4 + 2],
      br: codes[idx * 4 + 3]
    };
    let svg;
    let contourMM = null;
    let bboxMM = { x0: 22, y0: 32, x1: 188, y1: 260 };
    if (tpl.side === 'front') {
      contourMM = mapContourToBox(tpl.points(), SHEET.work, 24);
      bboxMM = bboxOf(contourMM);
      svg = buildFrontSVG(tpl, markers, contourMM);
    } else {
      svg = buildBackSVG(markers);
    }
    const fileName = `${tpl.id}.svg`;
    fs.writeFileSync(path.join(OUT, fileName), svg, 'utf8');
    manifest.templates.push({
      id: tpl.id,
      variant: tpl.variant,
      side: tpl.side,
      title: tpl.title,
      subtitle: tpl.subtitle,
      svgUrl: `/assets/templates/${fileName}`,
      markers,
      contourMM,
      bboxMM
    });
  });

  // Вариант 2: Двусторонняя толстая звезда с угловыми метками
  const baseIdx = TEMPLATES.length * 4;
  const fatFrontMarkers = {
    tl: codes[baseIdx],
    tr: codes[baseIdx + 1],
    bl: codes[baseIdx + 2],
    br: codes[baseIdx + 3]
  };
  const fatBackMarkers = {
    tl: codes[baseIdx + 4],
    tr: codes[baseIdx + 5],
    bl: codes[baseIdx + 6],
    br: codes[baseIdx + 7]
  };
  const fat = buildFatStarPair(fatFrontMarkers, fatBackMarkers);
  fs.writeFileSync(path.join(OUT, 'fat-star-front.svg'), fat.frontSvg, 'utf8');
  fs.writeFileSync(path.join(OUT, 'fat-star-back-blank.svg'), fat.backBlankSvg, 'utf8');
  fs.writeFileSync(path.join(OUT, 'fat-star-back.svg'), fat.backSvg, 'utf8');
  const fatBbox = bboxOf(fat.fatContour);
  manifest.templates.push(
    {
      id: 'fat-star-front',
      variant: 2,
      side: 'front',
      title: 'Лицо (с метками)',
      subtitle: 'Раскрась и сфотографируй по меткам, затем вырежи ножницами по пунктиру',
      svgUrl: '/assets/templates/fat-star-front.svg',
      markers: fatFrontMarkers,
      contourMM: fat.fatContour,
      bboxMM: fatBbox
    },
    {
      id: 'fat-star-back-blank',
      variant: 2,
      side: 'back',
      title: 'Оборот — без анкеты (с метками)',
      subtitle: 'Чистая обратная сторона звезды для свободного рисования или записей',
      svgUrl: '/assets/templates/fat-star-back-blank.svg',
      markers: fatBackMarkers,
      contourMM: fat.fatContour,
      bboxMM: fatBbox
    },
    {
      id: 'fat-star-back',
      variant: 2,
      side: 'back',
      title: 'Оборот — с анкетой (с метками)',
      subtitle: 'Совмещается с лицевой стороной при двусторонней печати',
      svgUrl: '/assets/templates/fat-star-back.svg',
      markers: fatBackMarkers,
      contourMM: fat.fatContour,
      bboxMM: fatBbox
    }
  );

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`Сгенерировано шаблонов: ${manifest.templates.length} → ${OUT}`);
}

main();
