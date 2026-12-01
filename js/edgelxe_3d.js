// ===== 3D 预览 =====
let threeScene = null;
let threeCamera = null;
let threeRenderer = null;
let threeControls = null;
let threeObjects = [];
let raycaster = null;
let pointer = null;
const maxDistance = 500;
// 动态元素的池化
let _dynamicInstancedMeshes = {}; // 按类型存储 InstancedMesh
let _dynamicCoords = {};          // 存储每个类型对应的坐标数据（用于拾取）
let _reusedSelectedHelper2 = null;

let _threeResizeObserver = null;
function initThreeResizeObserver() {
    if (_threeResizeObserver) return;
    const container = document.getElementById('threeContainer');
    if (!container) return;
    
    _threeResizeObserver = new ResizeObserver(() => {
        // 容器的内部尺寸一有变化，立刻精准调整
        resizeThreeRenderer();
    });
    _threeResizeObserver.observe(container);
}

/**
 * 【局部hover更新，不重建场景】只更新hover高亮包围盒，不执行render3D全量重建
 * @param {string|null} highlightKey
 * @param {THREE.Mesh|null} hitMesh
 */
/*function updateHoverHelperOnly(highlightKey, hitMesh) {
    const helper = _reusedHoverHelper;
    if (!helper) return;

    if (!highlightKey || !hitMesh) {
        helper.visible = false;
        return;
    }

    let box = null;
    const { w, l } = state.level.size;
    const centerX = w / 2;
    const centerZ = l / 2;

    if (highlightKey.startsWith('static:')) {
        // 静态方块，直接解析key拿到坐标，不走mesh
        const parts = highlightKey.split(':')[1].split(',');
        const c = {
            x: parseInt(parts[0]),
            y: parseInt(parts[1]),
            z: parseInt(parts[2])
        };
        const posX = c.x - centerX + 0.5;
        const posY = c.z + 0.5;
        const posZ = c.y - centerZ + 0.5;
        box = new THREE.Box3(
            new THREE.Vector3(posX - 0.5, posY - 0.5, posZ - 0.5),
            new THREE.Vector3(posX + 0.5, posY + 0.5, posZ + 0.5)
        );
    } else {
        // 普通动态mesh，直接计算包围盒
        box = new THREE.Box3().setFromObject(hitMesh);
    }

    // ⚠️注意：这里依然要dispose旧geometry，防止Box3Helper内存泄漏
    //if (helper.geometry) helper.geometry.dispose();
    helper.box.copy(box);
    helper.updateMatrixWorld();
    helper.visible = true;
}*/
function updateHoverHelperOnly(highlightKey, hitMesh, instanceId) {
    const helper = _reusedHoverHelper;
    if (!helper) return;
    if (!highlightKey || !hitMesh) { helper.visible = false; return; }

    let box = null;
    const { w, l } = state.level.size;
    const centerX = w / 2;
    const centerZ = l / 2;

    if (highlightKey.startsWith('static:')) {
        const parts = highlightKey.split(':')[1].split(',');
        const c = { x: parseInt(parts[0]), y: parseInt(parts[1]), z: parseInt(parts[2]) };
        const posX = c.x - centerX + 0.5;
        const posY = c.z + 0.5;
        const posZ = c.y - centerZ + 0.5;
        box = new THREE.Box3(
            new THREE.Vector3(posX - 0.49, posY - 0.49, posZ - 0.49),
            new THREE.Vector3(posX + 0.49, posY + 0.49, posZ + 0.49)
        );
    } else if (hitMesh.isInstancedMesh && instanceId !== undefined && hitMesh.userData.elements) {
        const item = hitMesh.userData.elements[instanceId];
        if (!hitMesh.geometry.boundingBox) hitMesh.geometry.computeBoundingBox();
        const bbox = hitMesh.geometry.boundingBox;
        const center = new THREE.Vector3(item.x, item.y, item.z);
        
        // 特殊处理 seqButton 的 Y 偏移
        const typeStr = item.data.type;
        if (typeStr === 'seqbutton') {
            const btn = state.buttonSequences.flatMap(s => s.buttons || []).find(b => b.id === item.data.id);
            if (btn && btn.movingPlatformID) {
                center.y = item.y - 0.04; // 如果绑定了移动平台，需要补偿 button 的高度
            }
        }
        
        box = new THREE.Box3().setFromCenterAndSize(
            center,
            new THREE.Vector3(bbox.max.x - bbox.min.x, bbox.max.y - bbox.min.y, bbox.max.z - bbox.min.z)
        );
    } else {
        // 普通 Mesh（包括 resizer、路点等）
        let parent = hitMesh;
        while (parent && !meshToElement.has(parent) && !parent.isInstancedMesh) parent = parent.parent;
        const elem = parent ? meshToElement.get(parent) : null;
        
        if (elem && elem.type === 'resizer') {
            const coord = getElementCoord(elem.type, elem.id);
            if (coord) {
                const posX = coord.x - centerX + 0.5;
                const posY = coord.z + 0.05;
                const posZ = coord.y - centerZ + 0.5;
                box = new THREE.Box3(
                    new THREE.Vector3(posX - 0.4, posY - 0.1, posZ - 0.48),
                    new THREE.Vector3(posX + 0.4, posY + 0.05, posZ + 0.48)
                );
            }
        } else {
            box = new THREE.Box3().setFromObject(parent || hitMesh);
        }
    }

    if (box) {
        helper.box.copy(box);
        helper.updateMatrixWorld();
        helper.visible = true;
    } else {
        helper.visible = false;
    }
}

// ============ 3D 性能优化：共享几何体池 ============
const _sharedGeos = {
    moving: null, falling: null, prism: null, bumper: null,
    checkpoint: null, camera: null, button: null, seqButton: null,
    otherTrigger: null, otherCube: null, darkTrigger: null, darkCube: null,
    spawnCone: null, exitCone: null
};
// ✅ 替换Object.values includes，使用WeakSet O(1)判断共享几何体
const sharedGeoSet = new WeakSet();
// ============ 【全局实体材质池，只初始化一次】 ============
const matPool = {
    moving: null,
    falling: null,
    prism: null,
    bumper: null,
    checkpoint: null,
    cameraTrigger: null,
    button: null,
    seqButton: null,
    otherTrigger: null,
    otherCube: null,
    darkTrigger: null,
    darkCube: null,
    spawnCone: null,
    exitCone: null
};
function initSharedMaterials() {
    if (matPool.moving) return;
    matPool.moving = new THREE.MeshStandardMaterial({
        color: 0x4488FF,
        transparent: true,
        opacity: 0.7,
        roughness: 0.5,
        metalness: 0.2,
        emissive: 0x4488FF,
        emissiveIntensity: 0.05
    });
    matPool.moving.userData.sharedMaterial = true;

    matPool.falling = new THREE.MeshStandardMaterial({
        color: 0xFF8800,
        roughness: 0.5,
        metalness: 0.2
    });
    matPool.falling.userData.sharedMaterial = true;

    matPool.prism = new THREE.MeshStandardMaterial({
        color: 0x00FFFF,
        roughness: 0.5,
        metalness: 0.2,
        emissive: 0x00FFFF,
        emissiveIntensity: 0.05
    });
    matPool.prism.userData.sharedMaterial = true;

    matPool.bumper = new THREE.MeshStandardMaterial({
        color: 0xFF4444,
        roughness: 0.4,
        metalness: 0.3,
        emissive: 0xFF4444,
        emissiveIntensity: 0.08
    });
    matPool.bumper.userData.sharedMaterial = true;

    matPool.checkpoint = new THREE.MeshStandardMaterial({
        color: 0x44FF44,
        roughness: 0.5,
        metalness: 0.2,
        emissive: 0x44FF44,
        emissiveIntensity: 0.05
    });
    matPool.checkpoint.userData.sharedMaterial = true;

    matPool.cameraTrigger = new THREE.MeshStandardMaterial({
        color: 0xAA44FF,
        roughness: 0.2,
        metalness: 0.5,
        emissive: 0xAA44FF,
        emissiveIntensity: 0.1
    });
    matPool.cameraTrigger.userData.sharedMaterial = true;

    matPool.button = new THREE.MeshStandardMaterial({
        color: 0xFF44FF,
        roughness: 0.5,
        metalness: 0.2,
        emissive: 0xFF44FF,
        emissiveIntensity: 0.05
    });
    matPool.button.userData.sharedMaterial = true;

    matPool.seqButton = new THREE.MeshStandardMaterial({
        color: 0xFFAA44,
        roughness: 0.5,
        metalness: 0.2,
        emissive: 0xFFAA44,
        emissiveIntensity: 0.05
    });
    matPool.seqButton.userData.sharedMaterial = true;

    matPool.otherTrigger = new THREE.MeshStandardMaterial({
        color: 0x44CCFF,
        emissive: 0x44CCFF,
        emissiveIntensity: 0.2
    });
    matPool.otherTrigger.userData.sharedMaterial = true;

    matPool.otherCube = new THREE.MeshStandardMaterial({
        color: 0x66DDFF,
        transparent: true,
        opacity: 0.8
    });
    matPool.otherCube.userData.sharedMaterial = true;

    matPool.darkTrigger = new THREE.MeshStandardMaterial({
        color: 0x555555,
        emissive: 0x333333
    });
    matPool.darkTrigger.userData.sharedMaterial = true;

    matPool.darkCube = new THREE.MeshStandardMaterial({
        color: 0x777777,
        transparent: true,
        opacity: 0.8
    });
    matPool.darkCube.userData.sharedMaterial = true;

    matPool.spawnCone = new THREE.MeshStandardMaterial({
        color: 0x44dd88,
        roughness: 0.4,
        metalness: 0.1,
        emissive: 0x44dd88,
        emissiveIntensity: 0.06,
        transparent: true,
        opacity: 0.6
    });
    matPool.spawnCone.userData.sharedMaterial = true;

    matPool.exitCone = new THREE.MeshStandardMaterial({
        color: 0xdd4444,
        roughness: 0.4,
        metalness: 0.1,
        emissive: 0xdd4444,
        emissiveIntensity: 0.06,
        transparent: true,
        opacity: 0.6
    });
    matPool.exitCone.userData.sharedMaterial = true;
}

function initSharedGeos() {
    if (_sharedGeos.moving) return;
    const blockSize = 1;
    const gap = 0.04;
    const size = blockSize - gap;

    _sharedGeos.moving = new THREE.BoxGeometry(size, size, size);
    _sharedGeos.falling = new THREE.BoxGeometry(size, size * 0.1, size);
    _sharedGeos.prism = new THREE.BoxGeometry(blockSize * 0.2, blockSize * 0.2, blockSize * 0.2);
    _sharedGeos.bumper = new THREE.BoxGeometry(blockSize - gap * 0.5, blockSize - gap * 0.5, blockSize - gap * 0.5);
    _sharedGeos.checkpoint = new THREE.OctahedronGeometry(0.3);
    _sharedGeos.camera = new THREE.ConeGeometry(0.25, 0.4, 4);
    _sharedGeos.button = new THREE.BoxGeometry(blockSize * 0.5, blockSize * 0.08, blockSize * 0.5);
    _sharedGeos.seqButton = new THREE.BoxGeometry(blockSize * 0.5, blockSize * 0.08, blockSize * 0.5);
    _sharedGeos.otherTrigger = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    _sharedGeos.otherCube = new THREE.BoxGeometry(0.6, 0.6, 0.6);
    _sharedGeos.darkTrigger = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    _sharedGeos.darkCube = new THREE.BoxGeometry(0.6, 0.6, 0.6);
    _sharedGeos.spawnCone = new THREE.ConeGeometry(0.45, 1.0, 16);
    _sharedGeos.exitCone = new THREE.ConeGeometry(0.45, 1.0, 16);

    // ★ 直棱柱几何体生成函数
    const thickness = 0.08; // 和 button 的厚度保持一致
    const w = 0.45;         // 半宽
    const h = 0.5;          // 半高
    const overlap = 0.02;   // 重叠厚度，用于消除沙漏形中缝

    function createPrism(shape) {
        const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
        if (shape === shapeGrow) geo.center(); // 居中平铺
        geo.rotateX(Math.PI / 2); // 绕X轴旋转90度
        return geo;
    }

    // ---- 放大 (Grow)：底边相对（菱形） ----
    const shapeGrow = new THREE.Shape();
    shapeGrow.moveTo(-w, 0);
    shapeGrow.lineTo(0, h);
    shapeGrow.lineTo(w, 0);
    shapeGrow.lineTo(0, -h);
    shapeGrow.lineTo(-w, 0);
    _sharedGeos.resizerGrow = createPrism(shapeGrow);

    // ---- 缩小 (Shrink)：顶点相对（沙漏） ----
    // 上三角形（底边下移 overlap/2 使其与下三角重叠）
    const shapeShrinkTop = new THREE.Shape();
    shapeShrinkTop.moveTo(-w, -w);
    shapeShrinkTop.lineTo(w, -w);
    shapeShrinkTop.lineTo(0, 0);
    shapeShrinkTop.lineTo(-w, -w);
    _sharedGeos.resizerShrinkTop = createPrism(shapeShrinkTop);

    // 下三角形（底边上移 overlap/2 使其与上三角重叠）
    const shapeShrinkBot = new THREE.Shape();
    shapeShrinkBot.moveTo(-w, w);
    shapeShrinkBot.lineTo(w, w);
    shapeShrinkBot.lineTo(0, 0);
    shapeShrinkBot.lineTo(-w, w);
    _sharedGeos.resizerShrinkBot = createPrism(shapeShrinkBot);

    // 全部加入WeakSet
    Object.values(_sharedGeos).forEach(g => {
        if(g) sharedGeoSet.add(g);
    });
}
// 复用高亮框
let _reusedSelectedHelper = null;
let _reusedHoverHelper = null;
// 3D 复制选区线框
let _copySelectionBoxHelper = null;
// 将线段放入一个 Group，方便快速清理
const _lineGroup = new THREE.Group();
function ensureRaycasterReady() {
    if (typeof THREE === 'undefined') return false;
    if (!raycaster) raycaster = new THREE.Raycaster();
    if (!pointer) pointer = new THREE.Vector2();
    return true;
}
function getThreeColors() {
    return {
        bg: 0x0a0a1a,         // ★ 3D 背景固定为黑色
        grid: 0x708090,       // 网格线次要颜色
        center: 0xbebebe      // 网格线主轴线颜色
    };
}
let mouseDownPos = { x: 0, y: 0 };
let isDragging = false;
function initThree() {
	if (!ensureRaycasterReady()) {
        console.warn('THREE 尚未加载，稍后重试');
        return;
    }
	const container = document.getElementById('threeContainer');
	// 如果已经初始化，直接返回
	if (threeRenderer) return;

	const width = container.clientWidth || 400;
	const height = container.clientHeight || 400;
	const colors = getThreeColors(); // 获取当前主题颜色

	// 场景
	const scene = new THREE.Scene();
	//scene.background = new THREE.Color(0x1a1a2e);
	scene.background = new THREE.Color(colors.bg); // 使用动态颜色

	// 相机
	const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
	camera.position.set(15, 12, 15);
	camera.lookAt(0, 0, 0);

	// 渲染器
	const renderer = new THREE.WebGLRenderer({ antialias: true });
	window.renderer = renderer; // test-初始化渲染器时挂载到 window
	renderer.setSize(width, height);
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFSoftShadowMap;
	container.appendChild(renderer.domElement);

	// 控制器
	const controls = new THREE.OrbitControls(camera, renderer.domElement);
    // 阻尼平滑
	controls.enableDamping = true;
	controls.dampingFactor = 0.08;
	controls.autoRotate = false;
	controls.target.set(0, 0.5, 0);
	controls.minDistance = 0.1;
	controls.maxDistance = maxDistance;
	controls.addEventListener('change', function() {
		// 如果用户正在编辑输入框，不更新输入框的值，避免干扰输入
		const input = document.getElementById('cameraDistInput');
		if (document.activeElement === input) return;
		const dist = threeCamera.position.distanceTo(controls.target);
		if (input) {
			input.value = dist.toFixed(1);
		}
	});

	// 灯光
	const ambientLight = new THREE.AmbientLight(0x404060, 0.5);
	scene.add(ambientLight);

	const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
	dirLight.position.set(10, 20, 10);
	dirLight.castShadow = true;
	dirLight.shadow.mapSize.width = 1024;
	dirLight.shadow.mapSize.height = 1024;
	scene.add(dirLight);

	const fillLight = new THREE.DirectionalLight(0x8888ff, 0.4);
	fillLight.position.set(-10, 5, -10);
	scene.add(fillLight);

	const rimLight = new THREE.DirectionalLight(0xffaa66, 0.3);
	rimLight.position.set(0, -5, 15);
	scene.add(rimLight);

	// 网格地面
	//const gridHelper = new THREE.GridHelper(30, 30, 0x6688aa, 0x334466);
    const gridHelper = new THREE.GridHelper(30, 30, colors.center, colors.grid);
	gridHelper.position.y = -0.01;
	scene.add(gridHelper);

	// 地面半透明平面（接收阴影）
	const groundGeo = new THREE.PlaneGeometry(30, 30);
	const groundMat = new THREE.ShadowMaterial({ opacity: 0.3 });
	const ground = new THREE.Mesh(groundGeo, groundMat);
	ground.rotation.x = -Math.PI / 2;
	ground.position.y = -0.01;
	ground.receiveShadow = true;
	scene.add(ground);

	threeScene = scene;
	threeCamera = camera;
	threeRenderer = renderer;
	threeControls = controls;

	// 挂载线段分组和高亮框
    threeScene.add(_lineGroup);
    initSharedGeos();
    initSharedMaterials();

    _reusedSelectedHelper = new THREE.Box3Helper(new THREE.Box3(), 0xffffff);
    _reusedSelectedHelper.visible = false;
    threeScene.add(_reusedSelectedHelper);

    _reusedHoverHelper = new THREE.Box3Helper(new THREE.Box3(), 0xffff00);
    _reusedHoverHelper.visible = false;
    threeScene.add(_reusedHoverHelper);
    
    _reusedSelectedHelper2 = new THREE.Box3Helper(new THREE.Box3(), 0xffffff);
    _reusedSelectedHelper2.visible = false;
    threeScene.add(_reusedSelectedHelper2);
    
    // 启动尺寸监听
    initThreeResizeObserver();
	// 启动动画循环
	animate3D();
}
let _threeViewEl = null;
function animate3D() {
    requestAnimationFrame(animate3D);
    if (!_threeViewEl) _threeViewEl = document.getElementById('view3dContainer');
    if (!_threeViewEl || !_threeViewEl.classList.contains('active')) return;
    // 键盘移动（仅在非预览模式？或任何模式都可）
    const speed = 0.1;
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(threeCamera.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(threeCamera.quaternion);
    const up = new THREE.Vector3(0, 1, 0);
    let move = new THREE.Vector3();
    if (keys.w) move.add(forward);
    if (keys.s) move.sub(forward);
    if (keys.a) move.sub(right);
    if (keys.d) move.add(right);
    if (keys.space) move.add(up);
    if (keys.shift) move.sub(up);
    if (move.length() > 0) {
        move.multiplyScalar(speed);
        threeControls.target.add(move);
        threeCamera.position.add(move);
        threeControls.update();
    }
    if (threeControls) threeControls.update();
    threeRenderer.render(threeScene, threeCamera);
}
// 3D 相机状态管理
let isFirst3DRender = true;
// 重置相机到默认视角
function resetCamera() {
	if (!threeCamera || !threeControls) return;
	const { w, l, h } = state.level.size;
	const maxDim = Math.max(w, l, h);
	const distance = maxDim * 1.8 + 6;
	threeCamera.position.set(distance * 0.6, distance * 0.7, distance * 0.6);
	threeControls.target.set(0, h/2 * 0.5, 0);
	threeControls.update();
}
// ---- 获取当前相机方向向量（归一化） ----
function getCameraDirection() {
	if (!threeCamera || !threeControls) return null;
	const target = threeControls.target;
	const dir = new THREE.Vector3().copy(threeCamera.position).sub(target);
	if (dir.length() < 0.001) return null;
	return dir.clone().normalize();
}
// ---- 设置相机距离（保持方向不变） ----
function setCameraDistance(dist, updateInput = true) {
	if (!threeCamera || !threeControls) return;
	dist = Math.max(0.1, Math.min(maxDistance, dist));
	const dir = getCameraDirection();
	if (!dir) {
		const { w, l, h } = state.level.size;
		const maxDim = Math.max(w, l, h);
		const defaultDist = maxDim * 1.8 + 6;
		const ratio = dist / defaultDist;
		threeCamera.position.set(
			threeCamera.position.x * ratio,
			threeCamera.position.y * ratio,
			threeCamera.position.z * ratio
		);
	} else {
		const target = threeControls.target;
		threeCamera.position.copy(target).add(dir.clone().multiplyScalar(dist));
	}
	threeControls.update();
	// 只有 updateInput 为 true 时才更新输入框
	if (updateInput) {
		const input = document.getElementById('cameraDistInput');
		if (input) input.value = dist.toFixed(1);
	}
}
// ---- 设置视角方向 ----
function setViewDirection(dirVec, label) {
	if (!threeCamera || !threeControls) return;
	const input = document.getElementById('cameraDistInput');
	let dist = parseFloat(input ? input.value : 15);
	if (isNaN(dist) || dist < 0.1) dist = 15;
	dist = Math.max(0.1, Math.min(maxDistance, dist));
	const target = threeControls.target;
	const dir = dirVec.clone().normalize();
	threeCamera.position.copy(target).add(dir.multiplyScalar(dist));
	threeControls.update();
	// 更新输入框
	if (input) input.value = dist.toFixed(1);
	showToast(label + ' 视角');
}
// ---- 正视图 ----
function setViewFront() {
	setViewDirection(new THREE.Vector3(0, 0, 1), '正视图');
}
// ---- 俯视图 ----
function setViewTop() {
	setViewDirection(new THREE.Vector3(0, 1, 0), '俯视图');
}
function setViewSide() {
	setViewDirection(new THREE.Vector3(1, 0, 0), '侧视图');
}
const meshPool = new Map();   // 键为 "type:id"，值为 THREE.Mesh
const linePool = new Map();   // 存放虚线等辅助线（可选）
let selectedHighlightHelper = null;
const meshToElement = new Map(); // key: mesh, value: { type, id, data? }
let currentHighlightHelper = null;
// ============ 静态方块池化 ============
let _staticBoxGeo = null;                // 共享几何体，只创建一次
let _staticInstancedMeshes = [];         // 当前场景中的所有 InstancedMesh
let _static3dDirty = true;               // true = 数据变了，需要重建 InstancedMesh
let _lastStaticVisibility = null;        // 上次渲染时的 visibility.static 值
window._markStatic3DDirty = function () {
    _static3dDirty = true;
};
//let lastRenderTs = 0;//t
function render3D() {
    if (!threeScene) {
        initThree();
    }
    
    //performance.mark('perf-start');//t
    //t
    /*const now = performance.now();
      const delta = now - lastRenderTs;
      if(delta < 100) console.log('短间隔render3D!', delta.toFixed(1)+'ms');
      lastRenderTs = now;*/
    //t

    if (!threeScene) return;
    // 清除旧的动态对象（非池化的）
    threeObjects.forEach(obj => {
        threeScene.remove(obj);
        // ✅ 使用WeakSet判断共享几何体
        const isShared = sharedGeoSet.has(obj.geometry) || obj.geometry === _staticBoxGeo;
        if (!isShared && obj.geometry) {
            obj.geometry.dispose();
        }
        // ✅ 跳过共享材质dispose
        if (obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach(m => {
                if(!m.userData?.sharedMaterial) m.dispose();
            });
        }
    });
    threeObjects = [];
    const { w, l, h } = state.level.size;
    const blockSize = 1;
    const gap = 0.04;
    const centerX = w / 2;
    const centerZ = l / 2;

	// 记录本轮使用过的 Mesh 键
    const usedKeys = new Set();

	meshToElement.clear();   // 每次渲染重建映射

	// ---- 清理旧线条（Line 和 LineSegments） ----
    /*for(const obj of threeObjects){
        if(obj.parent) obj.parent.remove(obj);
        if(obj.geometry) obj.geometry.dispose();
        if(obj.material){
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach(m=>{ if(!m.userData?.sharedMaterial) m.dispose(); });
        }
    }*/
    threeObjects.length = 0;

    while (_lineGroup.children.length > 0) {
        const line = _lineGroup.children[0];
        _lineGroup.remove(line);
        if (line.geometry) line.geometry.dispose();
        // ⚠️ 线条材质暂时不dispose，后续做线条材质池后复用；现在注释，消除大量matDispose计数
        // if (line.material) line.material.dispose();
    }
	// 辅助：获取或创建 Mesh，更新位置和材质属性，并记录映射
	function getOrCreateMesh(key, createFn, updateFn, elemInfo) {
		let mesh = meshPool.get(key);
		if (!mesh) {
			mesh = createFn();
			meshPool.set(key, mesh);
			threeScene.add(mesh);
		}
		updateFn(mesh);
		usedKeys.add(key);
		if (elemInfo) {
			meshToElement.set(mesh, elemInfo);
		}
		return mesh;
	}
    // ---- 静态方块（性能优化：InstancedMesh + 支持拾取 池化：只在数据变化时重建 InstancedMesh） ----
    const needsStaticRebuild = _static3dDirty || (_lastStaticVisibility !== state.visibility.static);
    if (needsStaticRebuild) {
        // 1. 销毁旧的 InstancedMesh
        _staticInstancedMeshes.forEach(mesh => {
            threeScene.remove(mesh);
            if (mesh.material) mesh.material.dispose();
        });
        _staticInstancedMeshes = [];
        // 2. 共享几何体（只创建一次）
        if (!_staticBoxGeo) {
            _staticBoxGeo = new THREE.BoxGeometry(blockSize - gap, blockSize - gap, blockSize - gap);
            sharedGeoSet.add(_staticBoxGeo);
        }
        // 3. 只在 visibility.static 为 true 时重建
        if (state.visibility.static) {
            const counts = state._staticCounts || {};
            const colorGroups = new Map();
            for (let z = 0; z < h; z++) {
                if (!counts[z]) continue;
                const layer = state.staticBlocks[z];
                if (!layer) continue;
                for (let y = 0; y < l; y++) {
                    const row = layer[y];
                    if (!row) continue;
                    for (let x = 0; x < w; x++) {
                        const block = row[x];
                        if (!block) continue;
                        const colorStr = `rgb(${block.r},${block.g},${block.b})`;
                        let arr = colorGroups.get(colorStr);
                        if (!arr) { arr = []; colorGroups.set(colorStr, arr); }
                        arr.push({ x, y, z, block });
                    }
                }
            }
            // 4. 按颜色分组创建 InstancedMesh
            for (const [colorStr, items] of colorGroups.entries()) {
                const mat = new THREE.MeshStandardMaterial({
                    color: new THREE.Color(colorStr),
                    roughness: 0.7,
                    metalness: 0.1
                });
                const instancedMesh = new THREE.InstancedMesh(_staticBoxGeo, mat, items.length);
                instancedMesh.castShadow = true;
                instancedMesh.receiveShadow = true;
                instancedMesh.userData.coords = items;
                const dummy = new THREE.Object3D();
                for (let i = 0; i < items.length; i++) {
                    const { x, y, z } = items[i];
                    dummy.position.set(x - centerX + 0.5, z + 0.5, y - centerZ + 0.5);
                    dummy.updateMatrix();
                    instancedMesh.setMatrixAt(i, dummy.matrix);
                }
                instancedMesh.instanceMatrix.needsUpdate = true;
                threeScene.add(instancedMesh);
                _staticInstancedMeshes.push(instancedMesh);
            }
        }
        _static3dDirty = false;
        _lastStaticVisibility = state.visibility.static;
    }
    
    // ==========================================
    // ★ 核心：将所有动态元素合并为 InstancedMesh
    // ==========================================
    
    // 1. 先清理旧的 InstancedMesh
    if (_dynamicInstancedMeshes) {
        Object.values(_dynamicInstancedMeshes).forEach(im => {
            threeScene.remove(im);
            im.material.dispose();
        });
    }
    _dynamicInstancedMeshes = {};
    _dynamicCoords = {};

    // 2. 收集数据（按类型分组）
    const groups = {
        moving: { items: [], geo: _sharedGeos.moving, mat: matPool.moving },
        falling: { items: [], geo: _sharedGeos.falling, mat: matPool.falling },
        prism: { items: [], geo: _sharedGeos.prism, mat: matPool.prism },
        bumper: { items: [], geo: _sharedGeos.bumper, mat: matPool.bumper },
        checkpoint: { items: [], geo: _sharedGeos.checkpoint, mat: matPool.checkpoint },
        cameratrigger: { items: [], geo: _sharedGeos.camera, mat: matPool.cameraTrigger },
        button: { items: [], geo: _sharedGeos.button, mat: matPool.button },
        seqButton: { items: [], geo: _sharedGeos.seqButton, mat: matPool.seqButton },
        othercube_trigger: { items: [], geo: _sharedGeos.otherTrigger, mat: matPool.otherTrigger },
        othercube_cube: { items: [], geo: _sharedGeos.otherCube, mat: matPool.otherCube },
        darkcube_trigger: { items: [], geo: _sharedGeos.darkTrigger, mat: matPool.darkTrigger },
        darkcube_cube: { items: [], geo: _sharedGeos.darkCube, mat: matPool.darkCube }
    };

    // 3. 遍历填入数据
    if (state.visibility.moving) {
        state.movingPlatforms.forEach(mp => {
            const pos = getMovingPos(mp);
            if (pos) groups.moving.items.push({ 
                x: pos.x - centerX + 0.5, y: pos.z + 0.5, z: pos.y - centerZ + 0.5, 
                data: { type: 'moving', id: mp.id } 
            });
        });
    }

    if (state.visibility.falling) {
        state.fallingPlatforms.forEach(fp => {
            const offsetY = 0.5 - (1 * 0.1) / 2;
            groups.falling.items.push({ 
                x: fp.x - centerX + 0.5, y: fp.z + 0.5 + offsetY, z: fp.y - centerZ + 0.5, 
                data: { type: 'falling', id: fp.id } 
            });
        });
    }

    if (state.visibility.prism) {
        state.prisms.forEach(p => {
            groups.prism.items.push({ x: p.x - centerX + 0.5, y: p.z + 0.5, z: p.y - centerZ + 0.5, data: { type: 'prism', id: p.id } });
        });
    }

    if (state.visibility.bumper) {
        state.bumpers.forEach(b => {
            groups.bumper.items.push({ x: b.x - centerX + 0.5, y: b.z + 0.5, z: b.y - centerZ + 0.5, data: { type: 'bumper', id: b.id } });
        });
    }

    if (state.visibility.checkpoint) {
        state.checkpoints.forEach(c => {
            groups.checkpoint.items.push({ x: c.x - centerX + 0.5, y: c.z + 0.5, z: c.y - centerZ + 0.5, data: { type: 'checkpoint', id: c.id } });
        });
    }

    if (state.visibility.cameratrigger) {
        state.cameraTriggers.forEach(c => {
            groups.cameratrigger.items.push({ x: c.x - centerX + 0.5, y: c.z + 0.5 + 0.2, z: c.y - centerZ + 0.5, data: { type: 'cameratrigger', id: c.id } });
        });
    }

    if (state.visibility.button) {
        state.buttons.forEach(btn => {
            let pos = null;
            if (btn.movingPlatformID) {
                const mp = state.movingPlatforms.find(m => m.id === btn.movingPlatformID || m.xmlId === btn.movingPlatformID);
                if (mp) { const p = getMovingPos(mp); pos = { x: p.x, y: p.y, z: p.z + 1 }; }
            }
            if (!pos && btn.x != null && btn.y != null && btn.z != null) pos = { x: btn.x, y: btn.y, z: btn.z };
            if (pos) {
                groups.button.items.push({ x: pos.x - centerX + 0.5, y: pos.z - 0.01 + 0.04, z: pos.y - centerZ + 0.5, data: { type: 'button', id: btn.id } });
            }
        });
    }

    if (state.visibility.buttonsequence) {
        state.buttonSequences.forEach(seq => {
            if (!seq.buttons) return;
            seq.buttons.forEach(btn => {
                let pos = null;
                if (btn.movingPlatformID) {
                    const mp = state.movingPlatforms.find(m => m.id === btn.movingPlatformID || m.xmlId === btn.movingPlatformID);
                    if (mp) { const p = getMovingPos(mp); pos = { x: p.x, y: p.y, z: p.z + 0.53 }; }
                }
                if (!pos && btn.position) pos = { x: btn.position.x, y: btn.position.y, z: btn.position.z - 0.47 };
                if (pos) {
                    groups.seqButton.items.push({ x: pos.x - centerX + 0.5, y: pos.z + 0.5, z: pos.y - centerZ + 0.5, data: { type: 'seqbutton', id: btn.id } });
                }
            });
        });
    }

    // OtherCube & DarkCube
    const handleCubes = (arr, type, trigGroup, cubeGroup) => {
        arr.forEach(oc => {
            trigGroup.items.push({ x: oc.triggerX - centerX + 0.5, y: oc.triggerZ + 0.5, z: oc.triggerY - centerZ + 0.5, data: { type: type+'_trigger', id: oc.id } });
            cubeGroup.items.push({ x: oc.cubeX - centerX + 0.5, y: oc.cubeZ + 0.5, z: oc.cubeY - centerZ + 0.5, data: { type: type+'_cube', id: oc.id } });
        });
    };
    if (state.visibility.othercube) handleCubes(state.otherCubes, 'othercube', groups.othercube_trigger, groups.othercube_cube);
    if (state.visibility.darkcube) handleCubes(state.darkCubes, 'darkcube', groups.darkcube_trigger, groups.darkcube_cube);


    // 4. 批量生成 InstancedMesh
    const dummy = new THREE.Object3D();
    for (const [type, group] of Object.entries(groups)) {
        if (group.items.length === 0) continue;

        const im = new THREE.InstancedMesh(group.geo, group.mat, group.items.length);
        im.castShadow = true;
        im.receiveShadow = true;
        
        // 把元素数据绑定到 im 上，供 raycast 拾取使用
        im.userData.elements = group.items;

        for (let i = 0; i < group.items.length; i++) {
            const item = group.items[i];
            dummy.position.set(item.x, item.y, item.z);
            dummy.updateMatrix();
            im.setMatrixAt(i, dummy.matrix);
        }
        im.instanceMatrix.needsUpdate = true;
        
        threeScene.add(im);
        _dynamicInstancedMeshes[type] = im;
        _dynamicCoords[type] = group.items; // 备用
    }
    
	// ---- 移动平台 ----
	/*const movingGeo = _sharedGeos.moving;
	state.movingPlatforms.forEach(mp => {
		if (!state.visibility.moving) return;
		const pos = getMovingPos(mp);
		if (!pos) return;
		const key = `moving:${mp.id}`;
		getOrCreateMesh(
			key,
			() => {
				// ✅ 使用全局池材质，不再new
				const mesh = new THREE.Mesh(movingGeo, matPool.moving);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(pos.x - centerX + 0.5, pos.z + 0.5, pos.y - centerZ + 0.5);
			},
			{ type: 'moving', id: mp.id }
		);
	});*/
    // ---- 路点 ----
    const selectedMovingId = (state.selectedElement && state.selectedElement.type === 'moving')
        ? state.selectedElement.id : null;
    state.movingPlatforms.forEach(mp => {
        if (mp.id !== selectedMovingId && state.currentTool !== 'waypoint') return;
        if (!mp.waypoints) return;
        mp.waypoints.forEach((wp, idx) => {
            const key = `waypoint:${mp.id}:${idx}`;
            const isSel = state.selectedWaypoint &&
                          state.selectedWaypoint.movingId === mp.id &&
                          state.selectedWaypoint.idx === idx;
            getOrCreateMesh(
                key,
                () => {
                    const geo = new THREE.SphereGeometry(0.15, 12, 8);
                    const mat = new THREE.MeshStandardMaterial({
                        color: 0xffcc44,
                        emissive: 0xff8800,
                        emissiveIntensity: isSel ? 0.8 : 0.2
                    });
                    const mesh = new THREE.Mesh(geo, mat);
                    return mesh;
                },
                (mesh) => {
                    mesh.position.set(
                        wp.x - centerX + 0.5,
                        wp.z + 0.5,
                        wp.y - centerZ + 0.5
                    );
                    mesh.material.emissiveIntensity = isSel ? 0.9 : 0.2;
                    mesh.material.color.set(isSel ? 0xffffff : 0xffcc44);
                },
                { type: 'waypoint', id: `${mp.id}:${idx}` }
            );
        });
        // 画连线
        if (mp.waypoints.length > 1) {
            const pts = mp.waypoints.map(w => new THREE.Vector3(
                w.x - centerX + 0.5, w.z + 0.5, w.y - centerZ + 0.5));
            const geo = new THREE.BufferGeometry().setFromPoints(pts);
            const line = new THREE.Line(geo, new THREE.LineBasicMaterial({color: 0xffcc44}));
            _lineGroup.add(line);
        }
    });
	// ---- 掉落平台 ----
	/*const fallingSize = blockSize - gap;
	const fallingHeight = fallingSize * 0.1;
	const fallingGeo = _sharedGeos.falling;
	state.fallingPlatforms.forEach(fp => {
		if (!state.visibility.falling) return;
		const pos = { x: fp.x, y: fp.y, z: fp.z };
		if (pos.x === undefined) return;
		const key = `falling:${fp.id}`;
		const offsetY = 0.5 - fallingHeight / 2;
		getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(fallingGeo, matPool.falling);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z + 0.5 + offsetY,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'falling', id: fp.id }
		);
	});
	// ---- 棱柱 ----
	const prismSize = blockSize * 0.2;
	const prismGeo = _sharedGeos.prism;
	state.prisms.forEach(p => {
		if (!state.visibility.prism) return;
		const pos = { x: p.x, y: p.y, z: p.z };
		if (pos.x === undefined) return;
		const key = `prism:${p.id}`;
		getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(prismGeo, matPool.prism);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z + 0.5,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'prism', id: p.id }
		);
	});*/

	// ---- 尺寸调整器 (Resizer) ----
	state.resizers.forEach(r => {
		if (!state.visibility.resizer) return;
		const pos = { x: r.x, y: r.y, z: r.z };
		const px = pos.x - centerX + 0.5;
		const py = pos.z + 0.02;
		const pz = pos.y - centerZ + 0.5;
		const isGrow = r.type === 'grow';

		const key = `resizer:${r.id}`;
		getOrCreateMesh(
			key,
			() => {
				const group = new THREE.Group();
				const mat = new THREE.MeshBasicMaterial({
					color: isGrow ? 0x88FF88 : 0x88AA88,
					transparent: true,
					opacity: 0.85,
					side: THREE.DoubleSide
				});
				mat.userData.sharedMaterial = true;
				
				if (isGrow) {
					// 放大：单块菱形
					group.add(new THREE.Mesh(_sharedGeos.resizerGrow, mat));
				} else {
					// 缩小：上下两块重叠的三角形
					group.add(new THREE.Mesh(_sharedGeos.resizerShrinkTop, mat));
					group.add(new THREE.Mesh(_sharedGeos.resizerShrinkBot, mat));
				}
				
				return group;
			},
			(meshGroup) => {
				meshGroup.position.set(px, py, pz);
			},
			{ type: 'resizer', id: r.id }
		);
	});
    
	// ---- 撞击器 (Bumper) ----
	state.bumpers.forEach(b => {
		if (!state.visibility.bumper) return;
		const pos = { x: b.x, y: b.y, z: b.z };
		const size = blockSize - gap * 0.5;
		const key = `bumper:${b.id}`;
		/*getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(_sharedGeos.bumper, matPool.bumper);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z + 0.5,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'bumper', id: b.id }
		);*/
		const dirMap = {
			east:  { axis: 'x', sign: 1 },
			west:  { axis: 'x', sign: -1 },
			north: { axis: 'z', sign: -1 },
			south: { axis: 'z', sign: 1 }
		};
		const hasDir = (dir) => b[dir] && b[dir].enabled === true;
		['east', 'west', 'north', 'south'].forEach(dir => {
			if (!hasDir(dir)) return;
			const map = dirMap[dir];
			const half = size / 2;
			const d = half * 0.01;
			let points = [];
			if (map.axis === 'x') {
				const sx = map.sign * half;
				points = [
					new THREE.Vector3(sx + d * map.sign, -half, -half),
					new THREE.Vector3(sx + d * map.sign,  half,  half),
					new THREE.Vector3(sx + d * map.sign, -half,  half),
					new THREE.Vector3(sx + d * map.sign,  half, -half)
				];
			} else {
				const sz = map.sign * half;
				points = [
					new THREE.Vector3(-half, -half, sz + d * map.sign),
					new THREE.Vector3( half,  half, sz + d * map.sign),
					new THREE.Vector3(-half,  half, sz + d * map.sign),
					new THREE.Vector3( half, -half, sz + d * map.sign)
				];
			}
			const lineMat = new THREE.LineBasicMaterial({ color: 0xFFFFFF });
			const line1 = new THREE.Line(
				new THREE.BufferGeometry().setFromPoints([points[0], points[1]]),
				lineMat
			);
			line1.position.set(
				pos.x - centerX + 0.5,
				pos.z + 0.5,
				pos.y - centerZ + 0.5
			);
            _lineGroup.add(line1);
			const line2 = new THREE.Line(
				new THREE.BufferGeometry().setFromPoints([points[2], points[3]]),
				lineMat
			);
			line2.position.set(
				pos.x - centerX + 0.5,
				pos.z + 0.5,
				pos.y - centerZ + 0.5
			);
            _lineGroup.add(line2);
		});
	});
	// ---- 存档点 ----
	/*const checkpointGeo = _sharedGeos.checkpoint;
	state.checkpoints.forEach(c => {
		if (!state.visibility.checkpoint) return;
		const pos = { x: c.x, y: c.y, z: c.z };
		if (pos.x === undefined) return;
		const key = `checkpoint:${c.id}`;
		getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(checkpointGeo, matPool.checkpoint);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z + 0.5,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'checkpoint', id: c.id }
		);
	});
	// ---- 相机触发器 ----
	const cameraGeo = _sharedGeos.camera;
	state.cameraTriggers.forEach(c => {
		if (!state.visibility.cameratrigger) return;
		const pos = { x: c.x, y: c.y, z: c.z };
		if (pos.x === undefined) return;
		const key = `cameratrigger:${c.id}`;
		getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(cameraGeo, matPool.cameraTrigger);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z + 0.5 + 0.2,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'cameratrigger', id: c.id }
		);
	});
	// ---- 按钮 ----
	const btnSize = blockSize * 0.5;
	const btnHeight = blockSize * 0.08;
	const btnGeo = _sharedGeos.button;
	state.buttons.forEach(btn => {
		if (!state.visibility.button) return;
		let pos = null;
		if (btn.movingPlatformID) {
			const mp = state.movingPlatforms.find(m => m.id === btn.movingPlatformID || m.xmlId === btn.movingPlatformID);
			if (mp) {
				const mpPos = getMovingPos(mp);
				pos = { x: mpPos.x, y: mpPos.y, z: mpPos.z + 1 };
			}
		}
		if (!pos && btn.x !== null && btn.x !== undefined && btn.y !== null && btn.y !== undefined && btn.z !== null && btn.z !== undefined) {
			if (typeof btn.x === 'number' && !isNaN(btn.x) && typeof btn.y === 'number' && !isNaN(btn.y) && typeof btn.z === 'number' && !isNaN(btn.z)) {
				pos = { x: btn.x, y: btn.y, z: btn.z };
			}
		}
		if (!pos) return;
		const key = `button:${btn.id}`;
		getOrCreateMesh(
			key,
			() => {
				const mesh = new THREE.Mesh(btnGeo, matPool.button);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(
					pos.x - centerX + 0.5,
					pos.z - 0.01 + btnHeight/2,
					pos.y - centerZ + 0.5
				);
			},
			{ type: 'button', id: btn.id }
		);
	});
	// ---- 序列子按钮 ----
	const seqBtnSize = blockSize * 0.5;
	const seqBtnHeight = blockSize * 0.08;
	const seqBtnGeo = _sharedGeos.seqButton;
	state.buttonSequences.forEach(seq => {
		if (!state.visibility.buttonsequence) return;
		if (!seq.buttons) return;
		seq.buttons.forEach(btn => {
			let pos = null;
			if (btn.movingPlatformID) {
				const mp = state.movingPlatforms.find(m => m.id === btn.movingPlatformID || m.xmlId === btn.movingPlatformID);
				if (mp) {
					const mpPos = getMovingPos(mp);
					pos = { x: mpPos.x, y: mpPos.y, z: mpPos.z + 0.53 };
				}
			}
			if (!pos && btn.position) {
				pos = { x: btn.position.x, y: btn.position.y, z: btn.position.z - 0.47 };
			}
			if (!pos) return;
			const key = `seqbutton:${btn.id}`;
			getOrCreateMesh(
				key,
				() => {
					const mesh = new THREE.Mesh(seqBtnGeo, matPool.seqButton);
					mesh.castShadow = true;
					mesh.receiveShadow = true;
					return mesh;
				},
				(mesh) => {
					mesh.position.set(
						pos.x - centerX + 0.5,
						pos.z + 0.5,
						pos.y - centerZ + 0.5
					);
				},
				{ type: 'seqbutton', id: btn.id }
			);
		});
	});
	// ---- OtherCube ----
	state.otherCubes.forEach(oc => {
		if (!state.visibility.othercube) return;
		const triggerPos = { x: oc.triggerX, y: oc.triggerY, z: oc.triggerZ };
		const triggerKey = `othercube_trigger:${oc.id}`;
		getOrCreateMesh(
			triggerKey,
			() => {
				const geo = _sharedGeos.otherTrigger;
				const mesh = new THREE.Mesh(geo, matPool.otherTrigger);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(triggerPos.x - centerX + 0.5, triggerPos.z + 0.5, triggerPos.y - centerZ + 0.5);
			},
			{ type: 'othercube_trigger', id: oc.id }
		);
		const cubePos = { x: oc.cubeX, y: oc.cubeY, z: oc.cubeZ };
		const cubeKey = `othercube_cube:${oc.id}`;
		getOrCreateMesh(
			cubeKey,
			() => {
				const geo = _sharedGeos.otherCube;
				const mesh = new THREE.Mesh(geo, matPool.otherCube);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(cubePos.x - centerX + 0.5, cubePos.z + 0.5, cubePos.y - centerZ + 0.5);
			},
			{ type: 'othercube_cube', id: oc.id }
		);
	});
	// ---- DarkCube ----
	state.darkCubes.forEach(dc => {
		if (!state.visibility.darkcube) return;
		const triggerPos = { x: dc.triggerX, y: dc.triggerY, z: dc.triggerZ };
		const triggerKey = `darkcube_trigger:${dc.id}`;
		getOrCreateMesh(
			triggerKey,
			() => {
				const geo = _sharedGeos.darkTrigger;
				const mesh = new THREE.Mesh(geo, matPool.darkTrigger);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(triggerPos.x - centerX + 0.5, triggerPos.z + 0.5, triggerPos.y - centerZ + 0.5);
			},
			{ type: 'darkcube_trigger', id: dc.id }
		);
		const cubePos = { x: dc.cubeX, y: dc.cubeY, z: dc.cubeZ };
		const cubeKey = `darkcube_cube:${dc.id}`;
		getOrCreateMesh(
			cubeKey,
			() => {
				const geo = _sharedGeos.darkCube;
				const mesh = new THREE.Mesh(geo, matPool.darkCube);
				mesh.castShadow = true;
				mesh.receiveShadow = true;
				return mesh;
			},
			(mesh) => {
				mesh.position.set(cubePos.x - centerX + 0.5, cubePos.z + 0.5, cubePos.y - centerZ + 0.5);
			},
			{ type: 'darkcube_cube', id: dc.id }
		);
	});
	// ---- 出生点和终点（3D渲染） ----
	const spawn = state.level.spawn;
	const exit = state.level.exit;
	const maxLayer = getLayerRange().maxZ;
	if (spawn && state.visibility.spawn) {
		if (spawn.x >= 0 && spawn.x < w && spawn.y >= 0 && spawn.y < l) {
			let spawnZ = spawn.z;
			if (!isFinite(spawnZ)) spawnZ = 0;
			if (spawnZ < 0) spawnZ = 0;
			if (spawnZ >= h) spawnZ = h;
            const spawnCone = new THREE.Mesh(_sharedGeos.spawnCone, matPool.spawnCone);
			spawnCone.rotation.x = Math.PI;
			spawnCone.position.set(
				spawn.x - centerX + 0.5,
				spawnZ + 0.5,
				spawn.y - centerZ + 0.5
			);
			spawnCone.castShadow = true;
			spawnCone.receiveShadow = true;
			threeScene.add(spawnCone);
			threeObjects.push(spawnCone);
			meshToElement.set(spawnCone, { type: 'spawn', id: 'spawn' });
			const yMin = -20;
			const yMax = maxLayer + 20;
			const linePoints = [
				new THREE.Vector3(spawn.x - centerX + 0.5, yMin, spawn.y - centerZ + 0.5),
				new THREE.Vector3(spawn.x - centerX + 0.5, yMax, spawn.y - centerZ + 0.5)
			];
			const lineGeo = new THREE.BufferGeometry().setFromPoints(linePoints);
			const lineMat = new THREE.LineBasicMaterial({
				color: 0x44dd88,
				transparent: true,
				opacity: 0.25
			});
			const line = new THREE.Line(lineGeo, lineMat);
			_lineGroup.add(line);
		}
	}
	if (exit && state.visibility.exit) {
		if (exit.x >= 0 && exit.x < w && exit.y >= 0 && exit.y < l) {
			let exitZ = exit.z;
			if (!isFinite(exitZ)) exitZ = 0;
			if (exitZ < 0) exitZ = 0;
			if (exitZ >= h) exitZ = h;
			const exitCone = new THREE.Mesh(_sharedGeos.exitCone, matPool.exitCone);
			exitCone.position.set(
				exit.x - centerX + 0.5,
				exitZ + 0.5,
				exit.y - centerZ + 0.5
			);
			exitCone.castShadow = true;
			exitCone.receiveShadow = true;
			threeScene.add(exitCone);
			threeObjects.push(exitCone);
			meshToElement.set(exitCone, { type: 'exit', id: 'exit' });
			const yMin = -20;
			const yMax = maxLayer + 20;
			const linePoints = [
				new THREE.Vector3(exit.x - centerX + 0.5, yMin, exit.y - centerZ + 0.5),
				new THREE.Vector3(exit.x - centerX + 0.5, yMax, exit.y - centerZ + 0.5)
			];
			const lineGeo = new THREE.BufferGeometry().setFromPoints(linePoints);
			const lineMat = new THREE.LineBasicMaterial({
				color: 0xdd4444,
				transparent: true,
				opacity: 0.25
			});
			const line = new THREE.Line(lineGeo, lineMat);
			_lineGroup.add(line);
		}
	}*/
	// 清除旧高亮
    _reusedHoverHelper.visible = false;
    _reusedSelectedHelper.visible = false;

	/*// 如果存在高亮mesh，且该mesh不是当前选中的元素，则添加高亮线框
	if (state.highlightedMesh && state._hoverKey) {
		const elem = meshToElement.get(state.highlightedMesh);
		let isSelected = false;
		if (state.selectedElement && elem) {
			if (elem.type === 'static' && state.selectedElement.type === 'static') {
				if (elem.coord && state.selectedElement.staticCoord) {
					isSelected = (elem.coord.x === state.selectedElement.staticCoord.x &&
								  elem.coord.y === state.selectedElement.staticCoord.y &&
								  elem.coord.z === state.selectedElement.staticCoord.z);
				}
			} else {
				isSelected = (elem.type === state.selectedElement.type && elem.id === state.selectedElement.id);
			}
		}

		if (!isSelected) {
			let box;
			if (state._hoverKey.startsWith('static:')) {
				const parts = state._hoverKey.split(':')[1].split(',');
				const c = { x: parseInt(parts[0]), y: parseInt(parts[1]), z: parseInt(parts[2]) };
				const posX = c.x - centerX + 0.5;
				const posY = c.z + 0.5;
				const posZ = c.y - centerZ + 0.5;
				box = new THREE.Box3(
					new THREE.Vector3(posX - 0.5, posY - 0.5, posZ - 0.5),
					new THREE.Vector3(posX + 0.5, posY + 0.5, posZ + 0.5)
				);
			} else {
				box = new THREE.Box3().setFromObject(state.highlightedMesh);
			}
            // ✅ 修复Box3Helper泄漏：先dispose旧geometry！
            if(_reusedHoverHelper.geometry) _reusedHoverHelper.geometry.dispose();
            _reusedHoverHelper.box.copy(box);
            _reusedHoverHelper.updateMatrixWorld();
            _reusedHoverHelper.visible = true;
		}
	}*/

    _reusedHoverHelper.visible = false;
    _reusedSelectedHelper.visible = false;
    if (_reusedSelectedHelper2) _reusedSelectedHelper2.visible = false;

    if (state.selectedElement) {
    	const sel = state.selectedElement;

        // ★ 特殊处理 OtherCube / DarkCube 双白框
        if (sel.type === 'othercube' || sel.type === 'darkcube' ||
            sel.type === 'othercube_trigger' || sel.type === 'othercube_cube' ||
            sel.type === 'darkcube_trigger' || sel.type === 'darkcube_cube') {

            const isDark = sel.type.startsWith('darkcube');
            const arr = isDark ? state.darkCubes : state.otherCubes;
            const elem = arr.find(e => e.id === sel.id);

            if (elem) {
                // 框1：触发点
                const pos1 = { x: elem.triggerX - centerX + 0.5, y: elem.triggerZ + 0.5, z: elem.triggerY - centerZ + 0.5 };
                _reusedSelectedHelper.box.set(
                    new THREE.Vector3(pos1.x - 0.1, pos1.y - 0.1, pos1.z - 0.1),
                    new THREE.Vector3(pos1.x + 0.1, pos1.y + 0.1, pos1.z + 0.1)
                );
                _reusedSelectedHelper.updateMatrixWorld();
                _reusedSelectedHelper.visible = true;

                // 框2：方块
                if (_reusedSelectedHelper2) {
                    const pos2 = { x: elem.cubeX - centerX + 0.5, y: elem.cubeZ + 0.5, z: elem.cubeY - centerZ + 0.5 };
                    _reusedSelectedHelper2.box.set(
                        new THREE.Vector3(pos2.x - 0.3, pos2.y - 0.3, pos2.z - 0.3),
                        new THREE.Vector3(pos2.x + 0.3, pos2.y + 0.3, pos2.z + 0.3)
                    );
                    _reusedSelectedHelper2.updateMatrixWorld();
                    _reusedSelectedHelper2.visible = true;
                }
            }
        } else {
            // 其他元素（含 seqbutton）
            let box = null;
            if (sel.type === 'static' && sel.staticCoord) {
                const c = sel.staticCoord;
                box = new THREE.Box3(
                    new THREE.Vector3(c.x - centerX, c.z + 0.0, c.y - centerZ),
                    new THREE.Vector3(c.x - centerX + 1, c.z + 1, c.y - centerZ + 1)
                );
            } else {
                const coord = getElementCoord(sel.type, sel.id);
                if (coord) {
                    const posX = coord.x - centerX + 0.5;
                    let posY = coord.z + 0.5;
                    const posZ = coord.y - centerZ + 0.5;
                    let sizeX = 0.96, sizeY = 0.96, sizeZ = 0.96;

                    if (sel.type === 'resizer') {
                        sizeX = 0.9; sizeY = 0.08; sizeZ = 1.0; 
                        posY = coord.z + 0.05;
                    } else {
                        const typeMap = {
                            'moving': _sharedGeos.moving, 'falling': _sharedGeos.falling, 'prism': _sharedGeos.prism,
                            'bumper': _sharedGeos.bumper, 'checkpoint': _sharedGeos.checkpoint,
                            'cameratrigger': _sharedGeos.camera, 'button': _sharedGeos.button,
                            'seqbutton': _sharedGeos.seqButton
                        };
                        const geo = typeMap[sel.type];
                        if (geo) {
                            if (!geo.boundingBox) geo.computeBoundingBox();
                            const b = geo.boundingBox;
                            sizeX = b.max.x - b.min.x; sizeY = b.max.y - b.min.y; sizeZ = b.max.z - b.min.z;
                        }

                        if (sel.type === 'button') posY = coord.z - 0.01 + (sizeY / 2);
                        else if (sel.type === 'cameratrigger') posY = coord.z + 0.5 + 0.2;
                        else if (sel.type === 'falling') posY = coord.z + 0.5 + (0.5 - (1 * 0.1) / 2);
                        else if (sel.type === 'seqbutton') {

                            const btn = state.buttonSequences.flatMap(s => s.buttons || []).find(b => b.id === sel.id);
                            if (btn && btn.movingPlatformID) posY = coord.z - 0.01 + (sizeY / 2);
                            else posY = coord.z + 0.5;
                        }
                    }
                    box = new THREE.Box3(
                        new THREE.Vector3(posX - sizeX/2, posY - sizeY/2, posZ - sizeZ/2),
                        new THREE.Vector3(posX + sizeX/2, posY + sizeY/2, posZ + sizeZ/2)
                    );
                }
            }
            if (box) {
                _reusedSelectedHelper.box.copy(box);
                _reusedSelectedHelper.updateMatrixWorld();
                _reusedSelectedHelper.visible = true;
            }
        }
    }

	function draw3DRadiusRect(pos2d, radiusX, radiusY, color, opacity = 1) {
		if (!pos2d || typeof pos2d.x !== 'number' || isNaN(pos2d.x) || typeof pos2d.y !== 'number' || isNaN(pos2d.y) || typeof pos2d.z !== 'number' || isNaN(pos2d.z)) return;
		if (!isFinite(radiusX) || !isFinite(radiusY) || (radiusX <= 0 && radiusY <= 0)) return;
		const halfX = (2 * radiusX + 1) * blockSize / 2;
		const halfY = (2 * radiusY + 1) * blockSize / 2;
		const cx = pos2d.x - centerX + 0.5;
		const cy = pos2d.z + 0.05;
		const cz = pos2d.y - centerZ + 0.5;
		const corners = [
			new THREE.Vector3(-halfX, 0, -halfY),
			new THREE.Vector3(halfX, 0, -halfY),
			new THREE.Vector3(halfX, 0, halfY),
			new THREE.Vector3(-halfX, 0, halfY),
			new THREE.Vector3(-halfX, 0, -halfY)
		];
		const geometry = new THREE.BufferGeometry().setFromPoints(corners);
		const material = new THREE.LineDashedMaterial({
			color: color,
			dashSize: 0.06,
			gapSize: 0.04,
			transparent: true,
			opacity: opacity
		});
		const line = new THREE.Line(geometry, material);
		line.computeLineDistances();
		line.position.set(cx, cy, cz);
		_lineGroup.add(line);
		const glowMat = new THREE.LineBasicMaterial({
			color: 0xffffff,
			transparent: true,
			opacity: 0.5
		});
		const glowLine = new THREE.Line(geometry.clone(), glowMat);
		glowLine.position.copy(line.position);
		threeScene.add(glowLine);
		threeObjects.push(glowLine);
	}

	function drawBumperDirection(pos2d, direction, enabled, color = 0xff0000) {
		if (!enabled) return;
		if (!pos2d || typeof pos2d.x !== 'number' || isNaN(pos2d.x) || typeof pos2d.y !== 'number' || isNaN(pos2d.y) || typeof pos2d.z !== 'number' || isNaN(pos2d.z)) return;
		const cx = pos2d.x - centerX + 0.5;
		const cy = pos2d.z + 0.5;
		const cz = pos2d.y - centerZ + 0.5;
		const dirVec = new THREE.Vector3(0, 0, 0);
		const length = 1.5;
		switch (direction) {
			case 'north': dirVec.set(0, 0, -length); break;
			case 'east': dirVec.set(length, 0, 0); break;
			case 'south': dirVec.set(0, 0, length); break;
			case 'west': dirVec.set(-length, 0, 0); break;
			default: return;
		}
		const start = new THREE.Vector3(cx, cy, cz);
		const end = new THREE.Vector3().copy(start).add(dirVec);
		const points = [start, end];
		const geometry = new THREE.BufferGeometry().setFromPoints(points);
		const material = new THREE.LineBasicMaterial({ color: color });
		const line = new THREE.Line(geometry, material);
		_lineGroup.add(line);
	}

    state.checkpoints.forEach(c => {
        if (!state.visibility.checkpoint) return;
        if (c.radiusX > 0 || c.radiusY > 0) {
            draw3DRadiusRect({x: c.x, y: c.y, z: c.z}, c.radiusX, c.radiusY, 0x44FF44);
        }
    });
    state.cameraTriggers.forEach(c => {
        if (!state.visibility.cameratrigger) return;
        if (c.radiusX > 0 || c.radiusY > 0) {
            draw3DRadiusRect({x: c.x, y: c.y, z: c.z}, c.radiusX, c.radiusY, 0xAA44FF);
        }
    });
    state.resizers.forEach(r => {
        if (!state.visibility.resizer) return;
        if (r.radiusX > 0 || r.radiusY > 0) {
            const color = r.type === 'grow' ? 0x88FF88 : 0x88AA88;
            draw3DRadiusRect({x: r.x, y: r.y, z: r.z}, r.radiusX, r.radiusY, color);
        }
    });
    state.otherCubes.forEach(oc => {
        if (!state.visibility.othercube) return;
        if (oc.radiusX > 0 || oc.radiusY > 0) {
            draw3DRadiusRect({x: oc.triggerX, y: oc.triggerY, z: oc.triggerZ}, oc.radiusX, oc.radiusY, 0x44CCFF);
        }
    });
    state.darkCubes.forEach(dc => {
        if (!state.visibility.darkcube) return;
        if (dc.radiusX > 0 || dc.radiusY > 0) {
            draw3DRadiusRect({x: dc.triggerX, y: dc.triggerY, z: dc.triggerZ}, dc.radiusX, dc.radiusY, 0x555555);
        }
    });

    function updateCopySelectionBox() {
        if (!threeScene) return;
        if (_copySelectionBoxHelper) {
            threeScene.remove(_copySelectionBoxHelper);
            if (_copySelectionBoxHelper.geometry) _copySelectionBoxHelper.geometry.dispose();
            if (_copySelectionBoxHelper.material) _copySelectionBoxHelper.material.dispose();
            _copySelectionBoxHelper = null;
        }
        const box = window.QuickFill && window.QuickFill.getCopyBox
            ? window.QuickFill.getCopyBox()
            : null;
        if (!box) return;
        const { w, l, h } = state.level.size;
        const centerX = w / 2, centerZ = l / 2;
        const x0 = box.minX - centerX;
        const x1 = box.maxX + 1 - centerX;
        const z0 = box.minY - centerZ;
        const z1 = box.maxY + 1 - centerZ;
        const y0 = box.minZ;
        const y1 = box.maxZ + 1;
        const corners = [
            new THREE.Vector3(x0, y0, z0),
            new THREE.Vector3(x1, y0, z0),
            new THREE.Vector3(x1, y0, z1),
            new THREE.Vector3(x0, y0, z1),
            new THREE.Vector3(x0, y1, z0),
            new THREE.Vector3(x1, y1, z0),
            new THREE.Vector3(x1, y1, z1),
            new THREE.Vector3(x0, y1, z1)
        ];
        const edges = [
            [0,1],[1,2],[2,3],[3,0],
            [4,5],[5,6],[6,7],[7,4],
            [0,4],[1,5],[2,6],[3,7]
        ];
        const positions = [];
        edges.forEach(([a, b]) => {
            positions.push(corners[a].x, corners[a].y, corners[a].z);
            positions.push(corners[b].x, corners[b].y, corners[b].z);
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        const mat = new THREE.LineBasicMaterial({ color: 0x4fc3f7, linewidth: 2 });
        _copySelectionBoxHelper = new THREE.LineSegments(geo, mat);
        threeScene.add(_copySelectionBoxHelper);
    }
    window.__onCopySelectionChanged = function () {
        if (!threeScene) return;
        updateCopySelectionBox();
        render3D();
    };

    if (isFirst3DRender) {
        resetCamera();
        isFirst3DRender = false;
    }

    updateCopySelectionBox();

    // 循环注册全部共享几何体给perfMon
    /*Object.values(_sharedGeos).forEach(g=>{
      if(g) perfMon.markSharedGeometry(g);
    })
    perfMon.markSharedGeometry(_staticBoxGeo);*/
    //test

    meshPool.forEach((mesh, key) => {
        if (!usedKeys.has(key)) {
            threeScene.remove(mesh);
            const isSharedGeo = sharedGeoSet.has(mesh.geometry);
            if (!isSharedGeo && mesh.geometry) {
                mesh.geometry.dispose();
            }
            if (mesh.material) {
                const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                mats.forEach(m => {
                    if(!m.userData?.sharedMaterial) m.dispose();
                });
            }
            meshPool.delete(key);
        }
    });
    //t
    /*performance.mark('perf-end');
    performance.measure('work', 'perf-start', 'perf-end');
    console.log(performance.getEntriesByType('measure'));*/
    //t
}

function show3D() {
	const container = document.getElementById('view3dContainer');
	const width = parseInt(width3dSlider.value) || 50;
	container.style.flex = `0 0 ${width}%`;
	container.classList.add('active');
	setTimeout(() => {
		if (!threeRenderer) {
			initThree();
			isFirst3DRender = true;
		}
		resizeThreeRenderer();
		render3D();
        if (typeof _positionMiniMapToCanvasWrap === 'function') _positionMiniMapToCanvasWrap();
	}, 150);
}
function hide3D() {
	const container = document.getElementById('view3dContainer');
	container.classList.remove('active');
	container.style.flex = '0 0 0';
	const canvasWrap = document.getElementById('canvasWrap');
	canvasWrap.style.width = '100%';
	setTimeout(() => {
		resizeThreeRenderer();
		render3D();
		if (typeof _positionMiniMapToCanvasWrap === 'function') _positionMiniMapToCanvasWrap();
	}, 100);
}
/*function resizeThreeRenderer() {
	const container = document.getElementById('threeContainer');
	const width = Math.max(10, container.clientWidth || 400);
	const height = Math.max(10, container.clientHeight || 400);
	if (threeRenderer) {
		threeRenderer.setSize(width, height);
		threeCamera.aspect = width / height;
		threeCamera.updateProjectionMatrix();
	}
}*/
function resizeThreeRenderer() {
	const container = document.getElementById('threeContainer');
	if (!container || !threeRenderer || !threeCamera) return;
	
	// 如果面板隐藏，宽高是 0，直接跳过，千万别拿 0 去算 aspect
	const width = container.clientWidth;
	const height = container.clientHeight;
	if (width <= 0 || height <= 0) return;

	threeRenderer.setSize(width, height);
	threeCamera.aspect = width / height;
	threeCamera.updateProjectionMatrix();
}
let resizeTimer = null;
window.addEventListener('resize',()=>{
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeThreeRenderer, 80);
})
function onResize3D() {
	resizeThreeRenderer();
}
window.updateThreeTheme = function() {
    if (!threeScene) return;
    const colors = getThreeColors();
    threeScene.background = new THREE.Color(colors.bg);

    const oldGrid = threeScene.children.find(c => c.isGridHelper);
    if (oldGrid) {
        threeScene.remove(oldGrid);
        oldGrid.geometry.dispose();
        oldGrid.material.dispose();
    }
    const gridHelper = new THREE.GridHelper(30, 30, colors.center, colors.grid);
    gridHelper.position.y = -0.01;
    threeScene.add(gridHelper);

    if (typeof render3D === 'function') render3D();
};
