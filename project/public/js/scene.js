import * as THREE from 'three';
import { GLTFLoader }      from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';


const CONFIG = {
  model:       '/models/scene.glb',   // файл лежит в public/models/scene.glb
  exposure:    1.15,                  // общая яркость (было 1.0)
  envIntensity: 1.0,                  // сила окружающего света (было 0.6)
  worldColor:  0x0d0f12,
  shadows:     true,
  environment: true,

  // --- анимация по клику (значения совпадают со скриптом Blender) ---
  clickTime:   1.5,     // секунда в клипе, где происходит "нажатие" (кадр 36 при 24 fps)
  idleSpeed:   0.35,    // скорость вращения тарелки в ожидании, рад/с
  mapTilt:     45,      // наклон камеры над картой, градусы
  textIdle:    'Нажмите на тарелку',
  textDone:    'Астана · нажмите, чтобы повторить'
};


// ---------- НЕОНОВЫЙ СВЕТ (падает на бауырсаки и тарелку) ----------
// x, z — смещение от центра тарелки; y — высота; intensity — сила; pulse — глубина пульсации
const NEON = [
  { color: 0xff3d9a, x:  3.2, y: 2.2, z:  1.5, intensity: 38, pulse: 0.18 },   // розовый
  { color: 0x6a5cff, x: -3.2, y: 2.0, z: -1.0, intensity: 38, pulse: 0.18 },   // фиолетовый
  { color: 0x2f7dff, x:  0.0, y: 1.2, z: -3.4, intensity: 26, pulse: 0.12 }    // синий контровой
];


// ---------- ЦВЕТА (меняйте здесь) ----------
const COLORS = {
  // бауырсаки: базовый тон и три оттенка пятен (светлый, средний, тёмный)
  baursakBase:  '#d9741a',
  baursakTones: ['255,190,90', '240,150,50', '190,90,15'],
  baursakRoughness: 0.45,

  // тарелка
  plate:          0xe4def8,
  plateRoughness: 0.3,

  // здания: имя группы в Blender -> цвет
  // emissive + emissiveIntensity — лёгкое неоновое свечение под стиль сайта
  buildings: {
    AST_baiterek: { color: 0xff6fb5, roughness: 0.35, emissive: 0xff3d9a, emissiveIntensity: 0.18 },  // розово-малиновый
    AST_shatyr:   { color: 0xc3adff, roughness: 0.3,  emissive: 0x9b7bff, emissiveIntensity: 0.15 },  // лавандовый
    AST_palace:   { color: 0x4a6bff, roughness: 0.3,  emissive: 0x2f4cff, emissiveIntensity: 0.2  }   // индиго-синий
  }
};


// ---------- вспомогательные функции (те же, что в Blender-скрипте)
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eo  = (t) => 1 - Math.pow(1 - t, 3);
const eio = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;


// ---------- текстура бауырсака: пятна от тёмно-оранжевого к золотистому
function makeBaursakTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = COLORS.baursakBase;
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * 512, y = Math.random() * 512;
    const r = 15 + Math.random() * 55;
    const tone = COLORS.baursakTones[i % COLORS.baursakTones.length];
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${tone},0.35)`);
    grad.addColorStop(1, `rgba(${tone},0)`);
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}


function start(box) {
  const canvas = box.querySelector('canvas');
  const loadEl = box.querySelector('.scene3d-load');
  const barEl  = box.querySelector('.scene3d-bar i');
  const errEl  = box.querySelector('.scene3d-err');
  const textEl = box.querySelector('.scene3d-text');
  const setText = (s) => { if (textEl) textEl.textContent = s; };

  function showError(message, e) {
    console.error(message, e);
    if (loadEl) loadEl.classList.add('hidden');
    if (errEl) {
      errEl.style.display = 'block';
      errEl.textContent = message + (e && e.message ? ' (' + e.message + ')' : '');
    }
  }

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);          // прозрачный фон
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace    = THREE.SRGBColorSpace;
  renderer.toneMapping         = THREE.NeutralToneMapping;   // сохраняет насыщенность (AgX её гасил)
  renderer.toneMappingExposure = CONFIG.exposure;
  if (CONFIG.shadows) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
  }

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);

  // В scene.glb камеры нет, поэтому камеру ведём сами (вертикальный угол 40°, как в Blender)
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 500);
  camera.position.set(6.6, 2.5, -7.5);
  camera.lookAt(6.6, 0.65, 0);

  let mixer = null, loaded = false;
  let actions = [], ref = null, duration = 12.5;
  let spin = null, idle = null, camTarget = null, dot = null, rings = [];
  let mapMesh = null, maskTex = null, maskCtx = null, lastMaskE = -1;
  let neonLights = [];
  let state = 'idle', t0 = 0;                          // idle | run | done
  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();

  function resize() {
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(box);

  // ---------- маска карты: круг (размер тарелки) -> прямоугольник
  function makeMask() {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 364;
    maskCtx = c.getContext('2d');
    maskTex = new THREE.CanvasTexture(c);
    drawMask(0);
  }
  function drawMask(e) {
    if (Math.abs(e - lastMaskE) < 0.002) return;
    lastMaskE = e;
    const n = 2 + e * 12, w = 256, h = 182, g = maskCtx;
    g.fillStyle = '#000'; g.fillRect(0, 0, 512, 364);
    g.fillStyle = '#fff'; g.beginPath();
    for (let i = 0; i <= 160; i++) {
      const a = i / 160 * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const r = Math.pow(Math.pow(Math.abs(ca), n) + Math.pow(Math.abs(sa), n), -1 / n);
      g.lineTo(w + ca * r * w * .995, h + sa * r * h * .995);
    }
    g.fill();
    maskTex.needsUpdate = true;
  }

  // ---------- прогресс анимации u (0..1): превращение тарелки в карту
  function progress() {
    if (state === 'idle' || !ref) return 0;
    const t = ref.time - CONFIG.clickTime;
    return eio(clamp((t - 4.4) / 2.9));
  }

  // ---------- камера: 15° -> mapTilt, смотрит на AST_CamTarget
  function updateCamera(u) {
    const asp = camera.aspect;
    const dIdle = Math.max(7.6, 6.2 / (.728 * asp));
    const dMap  = Math.max(8.4, 9.8 / (.728 * asp));
    const d  = dIdle + (dMap - dIdle) * u;
    const el = THREE.MathUtils.degToRad(15 + (CONFIG.mapTilt - 15) * u);
    camTarget.getWorldPosition(tmp);
    camera.position.set(tmp.x, tmp.y + d * Math.sin(el), tmp.z - d * Math.cos(el));
    camera.lookAt(tmp);
  }

  // ---------- клик по тарелке
  const ray = new THREE.Raycaster(), mp = new THREE.Vector2();
  function hit(ev) {
    const r = canvas.getBoundingClientRect();
    mp.set((ev.clientX - r.left) / r.width * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mp, camera);
    return ray.intersectObjects(spin.children, true).length > 0;     // тарелка и бауырсаки
  }
  function play() {
    state = 'run'; t0 = clock.elapsedTime;
    for (const a of actions) { a.paused = false; a.time = CONFIG.clickTime; }
    box.classList.add('is-playing');
    setText('');
  }
  function reset() {
    for (const a of actions) { a.reset(); a.play(); a.paused = true; }
    mixer.update(0);
    lastMaskE = -1; state = 'idle';
    box.classList.remove('is-playing', 'is-done');
    setText(CONFIG.textIdle);
  }
  canvas.style.touchAction = 'manipulation';
  canvas.addEventListener('pointermove', (ev) => {
    if (!loaded) return;
    canvas.style.cursor = (state === 'idle' && hit(ev)) || state === 'done' ? 'pointer' : 'default';
  });
  canvas.addEventListener('pointerdown', (ev) => {
    if (!loaded) return;
    if (state === 'idle' && hit(ev)) play();
    else if (state === 'done') reset();
  });

  // ---------- обработка загруженной модели
  function onModelLoaded(gltf) {
    scene.add(gltf.scene);

    const byName = (n) => gltf.scene.getObjectByName(n);
    spin = byName('AST_Spin'); idle = byName('AST_Idle'); camTarget = byName('AST_CamTarget');
    dot = byName('AST_Dot'); mapMesh = byName('AST_Map');
    rings = [byName('AST_Ring0'), byName('AST_Ring1')];
    if (!spin || !idle || !camTarget) throw new Error('В сцене нет AST_Spin / AST_Idle / AST_CamTarget');
    if (!mapMesh) throw new Error('В сцене нет AST_Map');

    // карта: берём картинку из экспорта и вешаем анимируемую маску
    makeMask();
    const oldMap = mapMesh.material;
    mapMesh.material = new THREE.MeshBasicMaterial({
      map: oldMap.emissiveMap || oldMap.map, alphaMap: maskTex,
      transparent: true, side: THREE.DoubleSide, toneMapped: false
    });

    // красная точка и кольца: яркий красный, без тонмаппинга; кольца плавно гаснут
    const red = () => new THREE.MeshBasicMaterial({ color: 0xe5322d, transparent: true,
      side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
    if (dot) dot.material = red();
    rings.forEach((r) => { if (r) r.material = red(); });

    // подписи на карте: тёмные, без освещения
    gltf.scene.traverse((o) => {
      if (o.isMesh && o.name.startsWith('AST_T_'))
        o.material = new THREE.MeshBasicMaterial({ color: 0x262421, toneMapped: false, side: THREE.DoubleSide });
    });

    // ---------- СВОИ МАТЕРИАЛЫ: бауырсаки, тарелка, здания ----------
    const baursakMat = new THREE.MeshStandardMaterial({
      map: makeBaursakTexture(), roughness: COLORS.baursakRoughness, metalness: 0
    });
    const plateMat = new THREE.MeshStandardMaterial({
      color: COLORS.plate, roughness: COLORS.plateRoughness, metalness: 0.05
    });

    // имя ближайшей родительской группы из списка зданий (или null)
    const buildingKey = (o) => {
      for (let p = o; p; p = p.parent)
        if (COLORS.buildings[p.name]) return p.name;
      return null;
    };

    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (o.name.startsWith('AST_T_') || o === dot || o === mapMesh || rings.includes(o)) return;

      if (o.name.startsWith('baursak')) {
        o.material = baursakMat;
      } else if (o.name === 'plate') {
        o.material = plateMat;
      } else {
        const key = buildingKey(o);
        if (key) o.material = new THREE.MeshStandardMaterial({ ...COLORS.buildings[key], metalness: 0 });
      }
    });

    // центр сцены
    const c0 = new THREE.Vector3();
    camTarget.getWorldPosition(c0);

    // невидимый пол: показывает только тень от тарелки на прозрачном фоне
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      new THREE.ShadowMaterial({ opacity: 0.35 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(c0.x, 0.001, c0.z);
    ground.receiveShadow = true;
    scene.add(ground);

    if (CONFIG.shadows) {
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        const noShadow = o === dot || o === mapMesh || rings.includes(o) || o.name.startsWith('AST_T_');
        o.castShadow = !noShadow; o.receiveShadow = !noShadow;
      });
    }

    // анимации: все клипы ставим на паузу в начальной позе, играем после клика
    mixer = new THREE.AnimationMixer(gltf.scene);
    for (const clip of gltf.animations || []) {
      const a = mixer.clipAction(clip);
      a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true;
      a.play(); a.paused = true; actions.push(a);
      duration = Math.max(duration, clip.duration);
    }
    ref = actions[0] || null;
    mixer.update(0);

    // свет: окружение + тёплый направленный источник (блики и тень)
    if (CONFIG.environment)
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = CONFIG.envIntensity;

    const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
    sun.position.set(c0.x + 4, c0.y + 8, c0.z - 3);
    sun.target.position.copy(c0);
    sun.castShadow = CONFIG.shadows;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = sun.shadow.camera.bottom = -6;
    sun.shadow.camera.right = sun.shadow.camera.top = 6;
    sun.shadow.bias = -0.0005;
    scene.add(sun, sun.target);

    // неоновые лампы вокруг тарелки
    NEON.forEach((n) => {
      const l = new THREE.PointLight(n.color, n.intensity, 0, 2);
      l.position.set(c0.x + n.x, c0.y + n.y, c0.z + n.z);
      l.userData = { base: n.intensity, pulse: n.pulse, phase: Math.random() * 6.28 };
      scene.add(l);
      neonLights.push(l);
    });

    resize();
    updateCamera(0);
    setText(CONFIG.textIdle);
    loaded = true;
    box.classList.add('is-ready');
    if (loadEl) loadEl.classList.add('hidden');
  }

  new GLTFLoader().load(
    CONFIG.model,
    (gltf) => {
      // ошибки внутри обработки модели показываем как есть, а не как "файл не найден"
      try {
        onModelLoaded(gltf);
      } catch (e) {
        showError('Ошибка при построении сцены', e);
      }
    },
    (e) => { if (e.total && barEl) barEl.style.width = (e.loaded / e.total * 100).toFixed(0) + '%'; },
    (e) => {
      showError('Сцена не загрузилась. Проверьте, что файл лежит в public' +
                CONFIG.model + ' и что в server.js включена раздача папки public.', e);
    }
  );

  let visible = true;
  new IntersectionObserver(
    ([entry]) => { visible = entry.isIntersecting; },
    { threshold: 0.01 }
  ).observe(box);

  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    if (!loaded || !visible) return;

    // вращение тарелки: в ожидании крутится, после клика плавно тормозит
    if (state === 'idle') idle.rotation.y += CONFIG.idleSpeed * dt;
    else if (state === 'run') {
      const k = 1 - eio(clamp((clock.elapsedTime - t0) / 1.2));
      idle.rotation.y += CONFIG.idleSpeed * k * dt;
    }

    if (state === 'run') {
      mixer.update(dt);
      if (ref && ref.time >= duration - 0.03) {
        state = 'done';
        box.classList.remove('is-playing'); box.classList.add('is-done');
        setText(CONFIG.textDone);
      }
    }

    const u = state === 'done' ? 1 : progress();
    if (u > 0) drawMask(eo(u));                         // круг -> прямоугольник

    // кольца вокруг точки пульсируют и гаснут
    const kd = clamp((u - .78) / .22);
    const tr = state === 'done' ? clock.elapsedTime : (ref ? ref.time : 0);
    const ph = (tr % 1.6) / 1.6;
    rings.forEach((r, i) => {
      if (!r) return;
      const q = (ph + i * .5) % 1;
      r.material.opacity = kd > 0 ? .8 * (1 - q) : 0;
    });

    // мягкая пульсация неона
    const te = clock.elapsedTime;
    neonLights.forEach((l) => {
      l.intensity = l.userData.base * (1 + l.userData.pulse * Math.sin(te * 1.6 + l.userData.phase));
    });

    updateCamera(u);
    renderer.render(scene, camera);
  });
}


// ---------- запуск (в конце файла, чтобы все функции и константы уже были объявлены)
const box = document.getElementById('scene3d');   // блок на странице

window.__scene3d = { module: true, box: !!box };

if (box) { window.__scene3d.started = true; start(box); }
else console.error('Не найден блок с id="scene3d" — проверьте разметку в index.ejs');