/* Поиск общих интересов детей для механики «Созвездия совпадений» */
(function (global) {
  'use strict';

  var CATEGORIES = [
    { key: 'game', label: 'Игры' },
    { key: 'movie', label: 'Фильмы и мультфильмы' },
    { key: 'music', label: 'Музыка' },
    { key: 'hobby', label: 'Увлечения' },
    { key: 'dream', label: 'Мечты о путешествиях' },
    { key: 'talent', label: 'Таланты' }
  ];

  var STOP_WORDS = new Set([
    'и', 'в', 'во', 'на', 'по', 'с', 'со', 'к', 'ко', 'о', 'об', 'от', 'до', 'из', 'за',
    'для', 'или', 'но', 'а', 'не', 'ни', 'я', 'мы', 'он', 'она', 'мой', 'моя', 'мое', 'мои',
    'очень', 'люблю', 'нравится', 'смотреть', 'играть', 'слушать', 'делать', 'ходить', 'умею',
    'хорошо', 'получается', 'свободное', 'время', 'разное', 'всё', 'все', 'много', 'нет',
    'фильм', 'мультфильм', 'мультик', 'игра', 'игры', 'песни', 'музыка', 'музыку', 'книги',
    'хочу', 'поехать', 'полететь', 'отправиться', 'мечтаю', 'быть', 'стать', 'разные'
  ]);

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[«»"“”'()[\]{}?!.:;—–]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Лёгкий стемминг: приводим длинные русские слова к основе, чтобы «рисование» и «рисовать» совпали
  function tokenKey(word) {
    if (word.length <= 4) return word;
    if (/^[a-z0-9]+$/.test(word)) return word;
    return word.slice(0, Math.min(word.length, 6));
  }

  function extractPhrases(raw) {
    var parts = String(raw || '').split(/[,;/\n]+|\s+и\s+/i);
    var out = [];
    parts.forEach(function (part) {
      var clean = normalizeText(part);
      if (!clean || clean.length < 2) return;
      var words = clean.split(' ').filter(function (w) {
        return w.length >= 2 && !STOP_WORDS.has(w);
      });
      if (!words.length) return;
      var key = words.map(tokenKey).sort().join(' ');
      if (!key) return;
      out.push({
        key: key,
        display: part.trim().replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, ''),
        words: words
      });
    });
    return out;
  }

  // Строим список созвездий совпадений (интересов, которые есть хотя бы у 2 детей)
  function findConstellations(stars) {
    var clusters = new Map();

    stars.forEach(function (star) {
      if (!star || !star.answers) return;
      var seenInStar = new Set();

      CATEGORIES.forEach(function (cat) {
        var val = star.answers[cat.key];
        if (!val) return;
        var phrases = extractPhrases(val);

        phrases.forEach(function (ph) {
          var clusterId = cat.key + ':' + ph.key;
          if (seenInStar.has(clusterId)) return;
          seenInStar.add(clusterId);

          if (!clusters.has(clusterId)) {
            clusters.set(clusterId, {
              id: clusterId,
              categoryKey: cat.key,
              categoryLabel: cat.label,
              label: ph.display,
              starIds: [],
              starNames: []
            });
          }
          var c = clusters.get(clusterId);
          c.starIds.push(star.id);
          c.starNames.push(star.name);
          if (ph.display.length < c.label.length && ph.display.length >= 3) {
            c.label = ph.display;
          }
        });

        // Также проверяем совпадение отдельных ключевых слов (если фразы сложные)
        phrases.forEach(function (ph) {
          if (ph.words.length <= 1) return;
          ph.words.forEach(function (w) {
            if (w.length < 4) return;
            var wId = cat.key + ':' + tokenKey(w);
            if (seenInStar.has(wId)) return;
            seenInStar.add(wId);

            if (!clusters.has(wId)) {
              clusters.set(wId, {
                id: wId,
                categoryKey: cat.key,
                categoryLabel: cat.label,
                label: w.charAt(0).toUpperCase() + w.slice(1),
                starIds: [],
                starNames: []
              });
            }
            var c = clusters.get(wId);
            c.starIds.push(star.id);
            c.starNames.push(star.name);
          });
        });
      });
    });

    // Фильтруем: >= 2 участников, убираем точные дубли наборов звёзд
    var list = [];
    var seenSets = new Set();
    clusters.forEach(function (c) {
      if (c.starIds.length < 2) return;
      var sig = c.categoryKey + '|' + c.starIds.slice().sort().join(',');
      if (seenSets.has(sig)) return;
      seenSets.add(sig);
      list.push(c);
    });

    list.sort(function (a, b) {
      return b.starIds.length - a.starIds.length || a.label.localeCompare(b.label, 'ru');
    });

    return list;
  }

  global.NebosvodInterests = {
    CATEGORIES: CATEGORIES,
    findConstellations: findConstellations
  };
})(window);
