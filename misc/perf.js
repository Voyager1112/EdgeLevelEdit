// 性能监测工具 —— 专门给你的 edgelxe_3d 用
const perfMon = (() => {
  const stats = {
    fps: 0,
    frameTime: 0,
    jsTime: 0,
    sceneObjects: 0,
    geometries: 0,
    materials: 0,

    meshCreated: 0,
    lineCreated: 0,
    lineSegmentsCreated: 0,
    helperCreated: 0,

    geoDispose: 0,
    matDispose: 0,

    meshWithSharedGeo: 0,
    meshWithOwnGeo: 0,

    version: "unknown"
  };

  let lastTime = performance.now();
  let frameCount = 0;
  let fpsUpdateTime = performance.now();

  const sharedGeoMarker = new WeakSet();

  function bytes(n) {
    return (n / 1024 / 1024).toFixed(2) + " MB";
  }

  function countThree(scene) {
    let objects = 0;
    const geos = new Set();
    const mats = new Set();
    scene.traverse(o => {
      objects++;
      if (o.geometry) geos.add(o.geometry);
      if (o.material) {
        if (Array.isArray(o.material)) o.material.forEach(m => mats.add(m));
        else mats.add(o.material);
      }
    });
    return { objects, geometries: geos.size, materials: mats.size };
  }

  function hookDispose() {
    const geoProto = THREE.BufferGeometry.prototype;
    const matProto = THREE.Material.prototype;

    const origGeo = geoProto.dispose;
    geoProto.dispose = function () {
      stats.geoDispose++;
      return origGeo.call(this);
    };

    const origMat = matProto.dispose;
    matProto.dispose = function () {
      stats.matDispose++;
      return origMat.call(this);
    };
  }

  function hookCreations() {
    const origMesh = THREE.Mesh;
    THREE.Mesh = function (geometry, ...rest) {
      const mesh = new origMesh(geometry, ...rest);
      stats.meshCreated++;
      if (sharedGeoMarker.has(geometry)) {
        stats.meshWithSharedGeo++;
      } else {
        stats.meshWithOwnGeo++;
      }
      return mesh;
    };

    const origLine = THREE.Line;
    THREE.Line = function (...args) {
      stats.lineCreated++;
      return new origLine(...args);
    };

    const origLS = THREE.LineSegments;
    THREE.LineSegments = function (...args) {
      stats.lineSegmentsCreated++;
      return new origLS(...args);
    };

    const origBox3Helper = THREE.Box3Helper;
    THREE.Box3Helper = function (...args) {
      stats.helperCreated++;
      return new origBox3Helper(...args);
    };
  }

  /*function markSharedGeometry(geo) {
    sharedGeoMarker.add(geo);
  }*/
  function markSharedGeometry(geo) {
    // 判断：必须是对象，且不是null
    if (geo && typeof geo === 'object') {
      sharedGeoMarker.add(geo);
    }
  }

  function updateUI() {
    const panel = document.getElementById("perfPanel");
    if (!panel || panel.style.display === "none") return;

    const el = id => document.getElementById(id);

    el("perfVersion").textContent = stats.version;
    el("perfFps").textContent = stats.fps;
    el("perfFrameTime").textContent = stats.frameTime.toFixed(2) + " ms";
    el("perfJsTime").textContent = stats.jsTime.toFixed(2) + " ms";
    el("perfMeshShared").textContent = stats.meshWithSharedGeo;
    el("perfMeshOwn").textContent = stats.meshWithOwnGeo;
    el("perfLine").textContent = stats.lineCreated;
    el("perfLineSeg").textContent = stats.lineSegmentsCreated;
    el("perfHelper").textContent = stats.helperCreated;
    el("perfGeoDispose").textContent = stats.geoDispose;
    el("perfMatDispose").textContent = stats.matDispose;
    el("perfSceneObjs").textContent = stats.sceneObjects;
    el("perfGeos").textContent = stats.geometries;
    el("perfMats").textContent = stats.materials;

    if (performance.memory) {
      el("perfMemory").textContent =
        bytes(performance.memory.usedJSHeapSize) +
        " / " +
        bytes(performance.memory.totalJSHeapSize);
    } else {
      el("perfMemory").textContent = "—";
    }
    if (rendererRef) {
      el("rendererRefInfo").textContent =
        rendererRef.info;
    } else {
      el("rendererRefInfo").textContent = "—";
    }
  }

  // 在perfMon内部，增加一个setRenderer方法
  let rendererRef = null;
  function setRenderer(r) {
    rendererRef = r;
  }


  function update(scene = window.threeScene || window.scene) {
    const now = performance.now();
    frameCount++;

    if (now - fpsUpdateTime >= 1000) {
      stats.fps = frameCount;
      frameCount = 0;
      fpsUpdateTime = now;
    }

    stats.frameTime = now - lastTime;
    lastTime = now;

    if (scene) {
      const c = countThree(scene);
      stats.sceneObjects = c.objects;
      stats.geometries = c.geometries;
      stats.materials = c.materials;
    }

    updateUI();
  }

  function print() {
    console.log(`===== EDGELXE 3D PERF [${stats.version}] =====`);
    console.log(`FPS: ${stats.fps} | 帧耗时: ${stats.frameTime.toFixed(2)} ms | JS: ${stats.jsTime.toFixed(2)} ms`);
    console.log(`Mesh(共享几何): ${stats.meshWithSharedGeo} | Mesh(自有几何): ${stats.meshWithOwnGeo}`);
    console.log(`Line: ${stats.lineCreated} | LineSegments: ${stats.lineSegmentsCreated} | Helper: ${stats.helperCreated}`);
    console.log(`geo dispose: ${stats.geoDispose} | mat dispose: ${stats.matDispose}`);
    console.log(`Scene 对象: ${stats.sceneObjects} | Geos: ${stats.geometries} | Mats: ${stats.materials}`);
    if (performance.memory) {
      console.log(`堆内存: ${bytes(performance.memory.usedJSHeapSize)} / ${bytes(performance.memory.totalJSHeapSize)}`);
    }
    if(rendererRef){
      console.log('renderer.info', rendererRef.info);
    }
    console.log(`=============================================`);
  }

  function setVersion(v) {
    stats.version = v;
  }

  function resetCounters() {
    stats.meshCreated = 0;
    stats.lineCreated = 0;
    stats.lineSegmentsCreated = 0;
    stats.helperCreated = 0;
    stats.geoDispose = 0;
    stats.matDispose = 0;
    stats.meshWithSharedGeo = 0;
    stats.meshWithOwnGeo = 0;
  }

  function wrapFrame(fn) {
    return function (...args) {
      const t0 = performance.now();
      const r = fn.apply(this, args);
      stats.jsTime = performance.now() - t0;
      return r;
    };
  }

  function bindToggle() {
    const btn = document.getElementById("perfToggleBtn");
    const panel = document.getElementById("perfPanel");
    if (!btn || !panel) return;

    btn.addEventListener("click", () => {
      panel.style.display = panel.style.display === "none" ? "block" : "none";
    });
  }

  function start() {
    hookDispose();
    hookCreations();
    bindToggle();

    function loop() {
      update();
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  return {
    start,
    print,
    resetCounters,
    setVersion,
    wrapFrame,
    markSharedGeometry,
    setRenderer,
    stats
  };
})();
perfMon.start();


