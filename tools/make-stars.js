/* Генератор печатных шаблонов звёзд для проекта «НЕБОСВОД».
 *
 *   node tools/make-stars.js
 *
 * Создаёт:
 *   assets/templates/<id>.svg        — листы A4 (портрет) с 4 угловыми метками 6×6
 *   assets/templates/manifest.json   — геометрия листа, коды меток и контуры звёзд
 *
 * Лицевые листы (5 форм звёзд) и 1 общий оборотный лист «Обратная сторона»
 * с полем для имени и 6 вопросами анкеты.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'assets', 'templates');

// Лист A4 (портрет, мм). Одинаковый размер для лицевой и обратной сторон,
// чтобы можно было печатать как по отдельности, так и двусторонне.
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

const STROKE = 1.1; // мм — тонкий нейтральный контур звезды
const STROKE_COLOR = '#94a3b8';

// ── генераторы контуров звёзд в нормализованных координатах [-1..1] ──────────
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

// Сглаживание полигона (Chaikin) для мягких детских форм, сохраняя замкнутость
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
  // 8 лучей: главные длинные + диагональные средние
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
  // Пятиконечная звезда в левой/верхней части + летящий шлейф вправо-вниз
  // Строим единый замкнутый контур для корректного вырезания по маске.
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

const TEMPLATES = [
  {
    id: 'classic5',
    side: 'front',
    title: 'Классическая звезда',
    subtitle: 'Ровные 5 лучей — простор для рисунка и имени',
    points: () => smoothPolygon(radialStar(5, 1.0, 0.44), 2, 0.16)
  },
  {
    id: 'chubby',
    side: 'front',
    title: 'Уютная звезда',
    subtitle: 'Мягкие округлые лучи',
    points: () => smoothPolygon(radialStar(5, 0.98, 0.56), 3, 0.24)
  },
  {
    id: 'polar',
    side: 'front',
    title: 'Полярная звезда',
    subtitle: '8 сияющих лучей',
    points: () => polarStar()
  },
  {
    id: 'crystal6',
    side: 'front',
    title: 'Звезда-кристалл',
    subtitle: 'Шесть лучей созвездия',
    points: () => smoothPolygon(radialStar(6, 1.0, 0.5), 1, 0.14)
  },
  {
    id: 'comet',
    side: 'front',
    title: 'Звезда-комета',
    subtitle: 'Звезда со звёздным шлейфом',
    points: () => cometStar()
  },
  {
    id: 'back-answers',
    side: 'back',
    title: 'Обратная сторона — анкета',
    subtitle: 'Лист для рукописных ответов на 6 вопросов',
    points: null
  }
];

// ── коды угловых меток (6×6, внутренние 4×4, расстояние Хэмминга ≥ 4) ──────────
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
    // Несимметричный при повороте на 90°/180° код, чтобы однозначно знать угол
    const b0 = bitsOf(n);
    const b1 = rotateBits(b0);
    const b2 = rotateBits(b1);
    const b3 = rotateBits(b2);
    const s = new Set([numOf(b0), numOf(b1), numOf(b2), numOf(b3)]);
    if (s.size === 4) candidates.push(b0);
  }

  // Детерминированный шаг выбора для стабильных кодов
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

  if (chosen.length < count) {
    throw new Error(`Не удалось подобрать ${count} кодов меток (нашли ${chosen.length})`);
  }
  return chosen;
}

function renderMarkerSVG(bits, x, y, size) {
  const cell = size / 6;
  const parts = [];
  // Сплошная чёрная рамка 6x6 и внутренние 4x4 клетки (0 = чёрная, 1 = белая)
  parts.push(`<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#000"/>`);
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

function mapContourToSheet(normPts) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of normPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const gw = maxX - minX;
  const gh = maxY - minY;
  const wW = SHEET.work.x1 - SHEET.work.x0;
  const wH = SHEET.work.y1 - SHEET.work.y0 - 24; // оставляем место под заголовок и подсказку снизу
  const scale = Math.min((wW * 0.96) / gw, (wH * 0.96) / gh);
  const cx = (SHEET.work.x0 + SHEET.work.x1) / 2;
  const cy = SHEET.work.y0 + 14 + wH / 2;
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
  return {
    x0: Number(x0.toFixed(2)),
    y0: Number(y0.toFixed(2)),
    x1: Number(x1.toFixed(2)),
    y1: Number(y1.toFixed(2))
  };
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
    const line1 = yTop + 17;
    const line2 = yTop + 26;
    return `
  <g>
    <rect x="24" y="${yTop}" width="162" height="29.5" rx="3" fill="none" stroke="#cbd5e1" stroke-width="0.45"/>
    <text x="28" y="${yTop + 6.5}" font-family="Segoe UI, Arial, sans-serif" font-size="3.7" font-weight="600" fill="#1e293b">${q}</text>
    <line x1="28" y1="${line1}" x2="182" y2="${line1}" stroke="#e2e8f0" stroke-width="0.35" stroke-dasharray="1.2,1.2"/>
    <line x1="28" y1="${line2}" x2="182" y2="${line2}" stroke="#e2e8f0" stroke-width="0.35" stroke-dasharray="1.2,1.2"/>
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

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  // 4 уникальных кода на каждый шаблон (tl, tr, bl, br)
  const codes = generateCodes(TEMPLATES.length * 4);
  const manifest = {
    sheet: SHEET,
    questions: QUESTIONS,
    templates: []
  };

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
      contourMM = mapContourToSheet(tpl.points());
      bboxMM = bboxOf(contourMM);
      svg = buildFrontSVG(tpl, markers, contourMM);
    } else {
      svg = buildBackSVG(markers);
    }

    const fileName = `${tpl.id}.svg`;
    fs.writeFileSync(path.join(OUT, fileName), svg, 'utf8');

    manifest.templates.push({
      id: tpl.id,
      side: tpl.side,
      title: tpl.title,
      subtitle: tpl.subtitle,
      svgUrl: `/assets/templates/${fileName}`,
      markers,
      contourMM,
      bboxMM
    });
  });

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`Сгенерировано шаблонов: ${TEMPLATES.length} → ${OUT}`);
}

main();
