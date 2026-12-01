import * as THREE from 'three';
import { GLTFLoader }      from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';


const CONFIG = {
  model:       '/models/scene.glb',   // файл лежит в public/models/scene.glb
  exposure:    1.05,
  envIntensity: 0.9,    // сила окружения (отражения, блики)
  idleTilt:    26,      // наклон камеры над тарелкой в ожидании, градусы (как на рендере в Blender)

  // --- материалы (как в Blender: глянцевые оранжевые бауырсаки и сиреневая тарелка)
  bauyrsakColor:  0xe07a1f,
  bauyrsakRough:  0.38,
  plateColor:     0xb7b0f2,
  plateRough:     0.22,
  debugMaterials: false,   // true — выведет в консоль имена мешей и их цвета (для настройки)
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


// ---------- вспомогательные функции (те же, что в Blender-скрипте)
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eo  = (t) => 1 - Math.pow(1 - t, 3);
const eio = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;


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
  renderer.toneMapping         = THREE.NeutralToneMapping;   // AgX обесцвечивал картинку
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
    const el = THREE.MathUtils.degToRad(CONFIG.idleTilt + (CONFIG.mapTilt - CONFIG.idleTilt) * u);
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

    // центр сцены (раньше переменная c0 не была объявлена — отсюда была ошибка)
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

    // ---------- материалы тарелки и бауырсаков (под вид из Blender)
    const cache = new Map();
    const hsl = {};
    function stylize(mat, mesh) {
      if (cache.has(mat.uuid)) return cache.get(mat.uuid);
      mat.color.getHSL(hsl);
      const byName = /plate|dish|tarel|тарел/i.test(mesh.name + ' ' + (mat.name || ''));
      const isPlate = byName || (hsl.s < 0.25 && hsl.l > 0.6);
      const m = new THREE.MeshPhysicalMaterial({
        map: mat.map || null,
        color: isPlate ? CONFIG.plateColor : CONFIG.bauyrsakColor,
        roughness: isPlate ? CONFIG.plateRough : CONFIG.bauyrsakRough,
        metalness: 0,
        clearcoat: isPlate ? 0.5 : 0.6,
        clearcoatRoughness: 0.25,
        side: mat.side
      });
      if (m.map) m.color.set(0xffffff);   // если есть текстура — цвет не искажаем
      cache.set(mat.uuid, m);
      return m;
    }
    spin.traverse((o) => {
      if (!o.isMesh || o.name.startsWith('AST_')) return;
      if (CONFIG.debugMaterials) console.log('mesh:', o.name, o.material.name, o.material.color && o.material.color.getHexString());
      o.material = stylize(o.material, o);
      // сглаживание: если модель с рёбрами (flat shading), пересчитываем нормали
      if (o.material.flatShading) o.material.flatShading = false;
    });

    // ---------- свет: основной (с тенью), заполняющий и контровой
    const target = new THREE.Object3D();
    target.position.copy(c0);
    scene.add(target);

    const key = new THREE.DirectionalLight(0xfff1e0, 2.6);
    key.position.set(c0.x - 4, c0.y + 8, c0.z - 4);
    key.target = target;
    key.castShadow = CONFIG.shadows;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -6; key.shadow.camera.right = 6;
    key.shadow.camera.top = 6;   key.shadow.camera.bottom = -6;
    key.shadow.camera.near = 1;  key.shadow.camera.far = 30;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xcfd8ff, 0.7);
    fill.position.set(c0.x + 5, c0.y + 3, c0.z - 3);
    fill.target = target;
    scene.add(fill);

    const rim = new THREE.DirectionalLight(0xa9b8ff, 1.2);
    rim.position.set(c0.x, c0.y + 4, c0.z + 6);
    rim.target = target;
    scene.add(rim);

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

    if (CONFIG.environment)
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = CONFIG.envIntensity;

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

    updateCamera(u);
    renderer.render(scene, camera);
  });
}


// ---------- запуск (в конце файла, чтобы все функции и константы уже были объявлены)
const box = document.getElementById('scene3d');   // блок на странице

window.__scene3d = { module: true, box: !!box };

if (box) { window.__scene3d.started = true; start(box); }
else console.error('Не найден блок с id="scene3d" — проверьте разметку в index.ejs');