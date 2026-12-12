/* 3D-небосвод на Three.js: глубокий космос, мерцание звёзд, созвездия и парящие работы детей */
(function (global) {
  'use strict';

  function hashStr(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function makeGlowTexture(innerRgba, midRgba) {
    var cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 128;
    var ctx = cv.getContext('2d');
    var g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    g.addColorStop(0, innerRgba);
    g.addColorStop(0.35, midRgba);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    var tex = new THREE.CanvasTexture(cv);
    tex.needsUpdate = true;
    return tex;
  }

  function makeLabelTexture(text, isGold) {
    var cv = document.createElement('canvas');
    var dpr = 2;
    var ctx = cv.getContext('2d');
    ctx.font = '600 28px "Segoe UI", system-ui, -apple-system, sans-serif';
    var w = Math.min(460, Math.max(140, Math.ceil(ctx.measureText(text).width) + 44));
    var h = 52;
    cv.width = w * dpr;
    cv.height = h * dpr;
    ctx.scale(dpr, dpr);

    // Мягкая подложка-капсула
    var r = 24;
    ctx.beginPath();
    ctx.moveTo(r, 4);
    ctx.lineTo(w - r, 4);
    ctx.quadraticCurveTo(w - 2, 4, w - 2, h / 2);
    ctx.quadraticCurveTo(w - 2, h - 4, w - r, h - 4);
    ctx.lineTo(r, h - 4);
    ctx.quadraticCurveTo(2, h - 4, 2, h / 2);
    ctx.quadraticCurveTo(2, 4, r, 4);
    ctx.closePath();

    ctx.fillStyle = isGold ? 'rgba(42, 30, 8, 0.82)' : 'rgba(6, 13, 34, 0.74)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = isGold ? 'rgba(252, 211, 77, 0.7)' : 'rgba(125, 211, 252, 0.28)';
    ctx.stroke();

    ctx.font = '600 24px "Segoe UI", system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isGold ? '#fef08a' : '#eef4ff';
    var label = text.length > 22 ? text.slice(0, 21) + '…' : text;
    ctx.fillText(label, w / 2, h / 2 + 1);

    var tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return { tex: tex, aspect: w / h };
  }

  function createCosmos(container, opts) {
    opts = opts || {};
    var scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x030714, 0.0042);

    var camera = new THREE.PerspectiveCamera(54, container.clientWidth / container.clientHeight, 0.1, 450);
    camera.position.set(0, 1.5, 36);

    var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    var controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.rotateSpeed = 0.65;
    controls.zoomSpeed = 0.9;
    controls.panSpeed = 0.7;
    controls.minDistance = 8;
    controls.maxDistance = 82;

    // ── Фоновые туманности ──────────────────────────────────────────────────
    var nebulaGroup = new THREE.Group();
    scene.add(nebulaGroup);
    var nebulaSpecs = [
      { pos: [-26, 18, -75], scale: 85, c1: 'rgba(56, 189, 248, 0.16)', c2: 'rgba(30, 58, 138, 0.06)' },
      { pos: [34, -14, -85], scale: 95, c1: 'rgba(167, 139, 250, 0.15)', c2: 'rgba(49, 46, 129, 0.05)' },
      { pos: [4, 24, -110], scale: 110, c1: 'rgba(251, 191, 36, 0.08)', c2: 'rgba(15, 23, 42, 0.03)' },
      { pos: [-38, -22, -65], scale: 72, c1: 'rgba(34, 211, 238, 0.10)', c2: 'rgba(12, 74, 110, 0.03)' }
    ];
    nebulaSpecs.forEach(function (ns) {
      var mat = new THREE.SpriteMaterial({
        map: makeGlowTexture(ns.c1, ns.c2),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      var sp = new THREE.Sprite(mat);
      sp.position.set(ns.pos[0], ns.pos[1], ns.pos[2]);
      sp.scale.set(ns.scale, ns.scale, 1);
      nebulaGroup.add(sp);
    });

    // ── Фоновые мерцающие звёзды ────────────────────────────────────────────
    var bgCount = 1900;
    var bgGeo = new THREE.BufferGeometry();
    var bgPos = new Float32Array(bgCount * 3);
    var bgCol = new Float32Array(bgCount * 3);
    var bgPhases = new Float32Array(bgCount);
    var bgPalette = [
      new THREE.Color(0xeef6ff),
      new THREE.Color(0xbae6fd),
      new THREE.Color(0xddd6fe),
      new THREE.Color(0xfef08a)
    ];

    for (var i = 0; i < bgCount; i++) {
      var r = 45 + Math.random() * 145;
      var theta = Math.random() * Math.PI * 2;
      var phi = Math.acos(2 * Math.random() - 1);
      bgPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      bgPos[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      bgPos[i * 3 + 2] = r * Math.cos(phi);
      var c = bgPalette[i % bgPalette.length];
      bgCol[i * 3] = c.r;
      bgCol[i * 3 + 1] = c.g;
      bgCol[i * 3 + 2] = c.b;
      bgPhases[i] = Math.random() * Math.PI * 2;
    }
    bgGeo.setAttribute('position', new THREE.BufferAttribute(bgPos, 3));
    bgGeo.setAttribute('color', new THREE.BufferAttribute(bgCol, 3));

    var bgTex = makeGlowTexture('rgba(255,255,255,1)', 'rgba(186,230,253,0.45)');
    var bgMat = new THREE.PointsMaterial({
      size: 0.9,
      map: bgTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    var bgStars = new THREE.Points(bgGeo, bgMat);
    scene.add(bgStars);

    // Рассеянный звёздный пояс добавляет глубину, не закрывая детские работы.
    var beltCount = 1300;
    var beltPos = new Float32Array(beltCount * 3);
    var beltCol = new Float32Array(beltCount * 3);
    for (var bi = 0; bi < beltCount; bi++) {
      var angle = Math.random() * Math.PI * 2;
      var radius = 48 + Math.random() * 62;
      var height = (Math.random() + Math.random() + Math.random() - 1.5) * 13;
      beltPos[bi * 3] = Math.cos(angle) * radius;
      beltPos[bi * 3 + 1] = height + Math.sin(angle) * radius * 0.28;
      beltPos[bi * 3 + 2] = Math.sin(angle) * radius - 45;
      var tint = bgPalette[bi % bgPalette.length];
      beltCol[bi * 3] = tint.r; beltCol[bi * 3 + 1] = tint.g; beltCol[bi * 3 + 2] = tint.b;
    }
    var beltGeo = new THREE.BufferGeometry();
    beltGeo.setAttribute('position', new THREE.BufferAttribute(beltPos, 3));
    beltGeo.setAttribute('color', new THREE.BufferAttribute(beltCol, 3));
    var beltMat = new THREE.PointsMaterial({ size: 0.8, map: bgTex, vertexColors: true, transparent: true, opacity: 0.65, depthWrite: false, blending: THREE.AdditiveBlending });
    var belt = new THREE.Points(beltGeo, beltMat);
    scene.add(belt);
    var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    // ── Падающая звезда (лёгкий живой эффект) ───────────────────────────────
    var shootGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-4.5, 1.8, 0)
    ]);
    var shootMat = new THREE.LineBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending
    });
    var shootingStar = new THREE.Line(shootGeo, shootMat);
    scene.add(shootingStar);
    var shootState = { active: false, nextAt: 2.5, t: 0, start: new THREE.Vector3(), dir: new THREE.Vector3() };

    // ── Группы для детских звёзд и линий созвездий ─────────────────────────
    var starsGroup = new THREE.Group();
    scene.add(starsGroup);

    var linesGroup = new THREE.Group();
    scene.add(linesGroup);

    var auraBlueTex = makeGlowTexture('rgba(125,211,252,0.75)', 'rgba(196,181,253,0.22)');
    var auraGoldTex = makeGlowTexture('rgba(253,224,71,0.9)', 'rgba(251,191,36,0.32)');
    var texLoader = new THREE.TextureLoader();

    var starNodes = new Map(); // id -> { star, group, mesh, aura, label, basePos, phase }
    var clickableMeshes = [];
    var highlightedIds = null; // null = все обычные; Set = созвездие
    var starOfWeekId = null;

    var flyAnim = null;
    var hoveredId = null;

    function layoutPositions(stars) {
      var n = stars.length;
      var positions = [];
      var goldenAngle = Math.PI * (3 - Math.sqrt(5));
      for (var i = 0; i < n; i++) {
        var s = stars[i];
        var h = hashStr(s.id);
        var jx = ((h & 0xff) / 255 - 0.5) * 2.2;
        var jy = (((h >> 8) & 0xff) / 255 - 0.5) * 2.0;
        var jz = (((h >> 16) & 0xff) / 255 - 0.5) * 3.4;

        if (n === 1) {
          positions.push(new THREE.Vector3(0, 0.5, 0));
          continue;
        }
        // Распределение по широкому эллипсоиду/галактике перед камерой
        var frac = (i + 0.5) / n;
        var radius = 5.5 + Math.sqrt(frac) * (12 + Math.min(n, 40) * 0.25);
        var angle = i * goldenAngle + (h % 100) * 0.008;
        var x = Math.cos(angle) * radius * 1.25 + jx;
        var y = Math.sin(angle) * radius * 0.78 + jy;
        var z = (((h >> 4) & 0xff) / 255 - 0.5) * 16 + jz;
        positions.push(new THREE.Vector3(x, y, z));
      }
      return positions;
    }

    function clearGroup(grp) {
      while (grp.children.length) {
        var ch = grp.children[0];
        grp.remove(ch);
        ch.traverse(function (obj) {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (obj.material.map) obj.material.map.dispose();
            obj.material.dispose();
          }
        });
      }
    }

    function setStars(stars, weekStarId) {
      starOfWeekId = weekStarId || null;
      clearGroup(starsGroup);
      clearGroup(linesGroup);
      starNodes.clear();
      clickableMeshes = [];

      var positions = layoutPositions(stars);
      stars.forEach(function (star, idx) {
        var g = new THREE.Group();
        var basePos = positions[idx];
        g.position.copy(basePos);

        var isGold = Boolean(starOfWeekId && starOfWeekId === star.id);

        // Ореол позади звезды
        var auraMat = new THREE.SpriteMaterial({
          map: isGold ? auraGoldTex : auraBlueTex,
          transparent: true,
          opacity: isGold ? 0.92 : 0.55,
          depthWrite: false,
          blending: THREE.AdditiveBlending
        });
        var aura = new THREE.Sprite(auraMat);
        aura.scale.set(isGold ? 6.8 : 5.6, isGold ? 6.8 : 5.6, 1);
        aura.position.set(0, 0, -0.2);
        g.add(aura);

        // Сама вырезанная бумажная звезда ребёнка
        var starMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          alphaTest: 0.08,
          side: THREE.DoubleSide
        });
        var starGeo = new THREE.PlaneGeometry(3.8, 3.8);
        var mesh = new THREE.Mesh(starGeo, starMat);
        mesh.userData.starId = star.id;
        g.add(mesh);
        clickableMeshes.push(mesh);

        if (star.frontCutoutUrl) {
          texLoader.load(star.frontCutoutUrl, function (tex) {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.minFilter = THREE.LinearFilter;
            starMat.map = tex;
            starMat.needsUpdate = true;
            if (tex.image && tex.image.width && tex.image.height) {
              var ratio = tex.image.width / tex.image.height;
              var baseH = 3.9;
              mesh.scale.set(ratio >= 1 ? 1 : ratio, ratio >= 1 ? 1 / ratio : 1, 1);
              if (ratio < 1) mesh.scale.set(ratio * (baseH / 3.8), baseH / 3.8, 1);
              else mesh.scale.set(baseH / 3.8, (baseH / ratio) / 3.8, 1);
            }
          });
        }

        // Подпись с именем ребёнка
        var lbl = makeLabelTexture(star.name || 'Звезда', isGold);
        var lblMat = new THREE.SpriteMaterial({
          map: lbl.tex,
          transparent: true,
          opacity: 0.94,
          depthWrite: false
        });
        var lblSprite = new THREE.Sprite(lblMat);
        var lh = 0.62;
        lblSprite.scale.set(lh * lbl.aspect, lh, 1);
        lblSprite.position.set(0, -2.55, 0.15);
        g.add(lblSprite);

        starsGroup.add(g);
        starNodes.set(star.id, {
          star: star,
          group: g,
          mesh: mesh,
          aura: aura,
          label: lblSprite,
          basePos: basePos.clone(),
          phase: (hashStr(star.id) % 628) / 100
        });
      });

      rebuildConstellationLines();
    }

    function rebuildConstellationLines() {
      clearGroup(linesGroup);

      // Если выбрано конкретное созвездие совпадений — соединяем его яркой золотисто-голубой нитью
      if (highlightedIds && highlightedIds.size >= 2) {
        var pts = [];
        highlightedIds.forEach(function (id) {
          var node = starNodes.get(id);
          if (node) pts.push({ id: id, pos: node.basePos });
        });
        if (pts.length >= 2) {
          // Упорядочиваем по ближайшему соседу, чтобы получилась красивая ломаная созвездия
          var ordered = [pts[0]];
          var used = new Set([pts[0].id]);
          while (ordered.length < pts.length) {
            var cur = ordered[ordered.length - 1];
            var best = null;
            var bestD = Infinity;
            for (var i = 0; i < pts.length; i++) {
              if (used.has(pts[i].id)) continue;
              var d = cur.pos.distanceTo(pts[i].pos);
              if (d < bestD) { bestD = d; best = pts[i]; }
            }
            if (!best) break;
            used.add(best.id);
            ordered.push(best);
          }

          var lineGeo = new THREE.BufferGeometry().setFromPoints(ordered.map(function (o) { return o.pos; }));
          var lineMat = new THREE.LineBasicMaterial({
            color: 0x7dd3fc,
            transparent: true,
            opacity: 0.85,
            blending: THREE.AdditiveBlending
          });
          linesGroup.add(new THREE.Line(lineGeo, lineMat));
        }
      } else if (starNodes.size >= 2) {
        // Тончайшие декоративные линии созвездия класса (ближайшие соседи)
        var arr = Array.from(starNodes.values());
        var segPts = [];
        arr.forEach(function (a, i) {
          var nearest = null;
          var bestDist = Infinity;
          arr.forEach(function (b, j) {
            if (i === j) return;
            var d = a.basePos.distanceTo(b.basePos);
            if (d < bestDist && d < 16) { bestDist = d; nearest = b; }
          });
          if (nearest) {
            segPts.push(a.basePos, nearest.basePos);
          }
        });
        if (segPts.length) {
          var baseGeo = new THREE.BufferGeometry().setFromPoints(segPts);
          var baseMat = new THREE.LineBasicMaterial({
            color: 0x60a5fa,
            transparent: true,
            opacity: 0.16,
            blending: THREE.AdditiveBlending
          });
          linesGroup.add(new THREE.LineSegments(baseGeo, baseMat));
        }
      }

      // Применяем мягкое приглушение к звёздам вне выбранного созвездия
      starNodes.forEach(function (node, id) {
        var active = !highlightedIds || highlightedIds.has(id);
        node.mesh.material.opacity = active ? 1.0 : 0.22;
        node.label.material.opacity = active ? 0.95 : 0.25;
        node.aura.material.opacity = active ? (id === starOfWeekId ? 0.95 : 0.62) : 0.08;
      });
    }

    function setHighlightedCluster(starIds) {
      if (!starIds || !starIds.length) {
        highlightedIds = null;
      } else {
        highlightedIds = new Set(starIds);
      }
      rebuildConstellationLines();
    }

    function flyToStar(starId, onComplete) {
      var node = starNodes.get(starId);
      if (!node) return false;
      if (reducedMotion.matches) { if (onComplete) onComplete(); return true; }
      var target = node.group.position.clone();
      var offset = new THREE.Vector3(0, 0.4, 11.5);
      var destPos = target.clone().add(offset);
      flyAnim = {
        startAt: performance.now(),
        dur: 1050,
        onComplete: onComplete,
        fromPos: camera.position.clone(),
        toPos: destPos,
        fromTarget: controls.target.clone(),
        toTarget: target
      };
      return true;
    }

    function resetCamera() {
      if (reducedMotion.matches) {
        flyAnim = null;
        camera.position.set(0, 1.5, 36);
        controls.target.set(0, 0, 0);
        controls.update();
        return;
      }
      flyAnim = {
        startAt: performance.now(),
        dur: 800,
        fromPos: camera.position.clone(),
        toPos: new THREE.Vector3(0, 1.5, 36),
        fromTarget: controls.target.clone(),
        toTarget: new THREE.Vector3(0, 0, 0)
      };
    }

    // ── Raycasting: клик по звезде и hover ──────────────────────────────────
    var raycaster = new THREE.Raycaster();
    var pointer = new THREE.Vector2();
    var downPt = null;

    function updatePointer(ev) {
      var rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    }

    renderer.domElement.addEventListener('pointerdown', function (ev) {
      downPt = { x: ev.clientX, y: ev.clientY };
    });

    renderer.domElement.addEventListener('pointermove', function (ev) {
      updatePointer(ev);
      raycaster.setFromCamera(pointer, camera);
      var hits = raycaster.intersectObjects(clickableMeshes, false);
      hoveredId = hits.length ? hits[0].object.userData.starId : null;
      renderer.domElement.style.cursor = hoveredId ? 'pointer' : 'grab';
    });

    renderer.domElement.addEventListener('pointerup', function (ev) {
      if (!downPt) return;
      var dist = Math.hypot(ev.clientX - downPt.x, ev.clientY - downPt.y);
      downPt = null;
      if (dist > 6) return; // это было вращение камеры, а не клик
      updatePointer(ev);
      raycaster.setFromCamera(pointer, camera);
      var hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length && opts.onSelectStar) {
        opts.onSelectStar(hits[0].object.userData.starId);
      }
    });

    // ── Resize ──────────────────────────────────────────────────────────────
    function onResize() {
      if (!container.clientWidth || !container.clientHeight) return;
      camera.aspect = container.clientWidth / container.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    }
    window.addEventListener('resize', onResize);

    // ── Цикл анимации ───────────────────────────────────────────────────────
    var clock = new THREE.Clock();
    var rafId = 0;

    function animate() {
      rafId = requestAnimationFrame(animate);
      var elapsed = clock.getElapsedTime();
      var t = reducedMotion.matches ? 0 : elapsed;

      // Лёгкое вращение фона космоса и мерцание
      bgStars.rotation.y = t * 0.008;
      belt.rotation.y = -t * 0.003;
      bgMat.opacity = 0.84 + Math.sin(t * 1.4) * 0.08;

      // Падающая звезда раз в ~7-11 секунд
      if (!shootState.active && t > shootState.nextAt) {
        shootState.active = true;
        shootState.t = 0;
        shootState.start.set((Math.random() - 0.2) * 55, 18 + Math.random() * 18, -38 - Math.random() * 25);
        shootState.dir.set(1.0, -0.4, 0.15).normalize().multiplyScalar(42);
        shootState.nextAt = t + 7 + Math.random() * 6;
      }
      if (shootState.active) {
        shootState.t += 0.016;
        if (shootState.t > 0.75) {
          shootState.active = false;
          shootMat.opacity = 0;
        } else {
          shootingStar.position.copy(shootState.start).addScaledVector(shootState.dir, shootState.t);
          shootMat.opacity = Math.sin((shootState.t / 0.75) * Math.PI) * 0.85;
        }
      }

      // Плавный полёт камеры
      var completedFly = null;
      if (flyAnim) {
        var u = Math.min(1, (performance.now() - flyAnim.startAt) / flyAnim.dur);
        var ease = 1 - Math.pow(1 - u, 3);
        camera.position.lerpVectors(flyAnim.fromPos, flyAnim.toPos, ease);
        controls.target.lerpVectors(flyAnim.fromTarget, flyAnim.toTarget, ease);
        if (u >= 1) { completedFly = flyAnim.onComplete; flyAnim = null; }
      }

      // Парение детских звёзд и поворот к камере
      starNodes.forEach(function (node, id) {
        var bob = Math.sin(t * 1.2 + node.phase) * 0.22;
        node.group.position.set(node.basePos.x, node.basePos.y + bob, node.basePos.z);
        node.mesh.quaternion.copy(camera.quaternion);
        node.mesh.rotateZ(Math.sin(t * 0.7 + node.phase) * 0.045);

        var isHover = hoveredId === id;
        var isFocused = highlightedIds && highlightedIds.has(id);
        var targetScale = isHover ? 1.18 : (isFocused ? 1.09 : 1.0);
        node.group.scale.lerp(new THREE.Vector3(targetScale, targetScale, 1), 0.12);

        var pulse = 1 + Math.sin(t * 2.2 + node.phase) * 0.09;
        var baseAura = id === starOfWeekId ? 7.0 : 5.6;
        node.aura.scale.set(baseAura * pulse, baseAura * pulse, 1);
      });

      controls.update();
      renderer.render(scene, camera);
      if (completedFly) completedFly();
    }
    animate();

    return {
      setStars: setStars,
      setHighlightedCluster: setHighlightedCluster,
      flyToStar: flyToStar,
      resetCamera: resetCamera,
      destroy: function () {
        cancelAnimationFrame(rafId);
        window.removeEventListener('resize', onResize);
        clearGroup(starsGroup);
        clearGroup(linesGroup);
        clearGroup(nebulaGroup);
        beltGeo.dispose();
        beltMat.dispose();
        bgGeo.dispose();
        bgMat.dispose();
        bgTex.dispose();
        shootGeo.dispose();
        shootMat.dispose();
        auraBlueTex.dispose();
        auraGoldTex.dispose();
        controls.dispose();
        renderer.dispose();
      }
    };
  }

  global.NebosvodCosmos = {
    create: createCosmos
  };
})(window);
