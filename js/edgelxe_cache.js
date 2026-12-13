let _saveTimer = null;
let _isLoadingCache = false;

const CACHE_V3_META = 'edge_xml_editor_v3_meta';
const CACHE_V3_LAYER = 'edge_xml_editor_v3_layer_';
const CACHE_V3_ARR = 'edge_xml_editor_v3_';

function saveCache() {
  if (state._suppressUI || state._isLargeProject) return;
  
  // IDB 模式：走异步 IDB 保存
  if (state._idbMode) {
    if (state.settings.autoSave === false) {
        state._hasUnsavedChanges = true;
        return;
    }
    state._hasUnsavedChanges = true;
    _scheduleIdbSave();
    return;
  }
  
  if (state.settings.autoSave === false) { 
      state._hasUnsavedChanges = true; 
      return; 
  }
  const interval = state.settings.autoSaveInterval || 0;
  // 即使是实时模式，也强制最小防抖200ms
  const effectiveDelay = interval > 0 ? interval*1000 : 200;

  if (_saveTimer) clearTimeout(_saveTimer);
  state._hasUnsavedChanges = true;
  _saveTimer = setTimeout(() => { 
      doRealSaveCache(); 
      state._hasUnsavedChanges = false; 
  }, effectiveDelay);
}

let _idbExiting = false;

function doRealSaveCache() {
  try {
    const dirty = new Set(_dirtyKeys);
    _dirtyKeys.clear();
    if (dirty.size === 0) return true;

    if (dirty.has('meta')) {
      const meta = {
        _v: 3,
        currentPid: (window.PM && typeof window.PM.getCurrentProjectId === 'function')
            ? window.PM.getCurrentProjectId()
            : null,   // 新增
        level: state.level, currentLayer: state.currentLayer,
        settings: state.settings, visibility: state.visibility,
        drawMode: state.drawMode, staticColor: state.staticColor,
        autoName: state.autoName, keepPrevProps: state.keepPrevProps,
        canvasEditMode: state.canvasEditMode, levelUseAngle: state.levelUseAngle,
        levelUseModelTheme: state.levelUseModelTheme,
        outputFileName: state.outputFileName,
        _idCounters: state._idCounters, nextIdCounter: state.nextIdCounter,
        unknownElements: state.unknownElements
        // ★ 不写 _idbMode → 写入即代表退出 IDB
      };
      localStorage.setItem(CACHE_V3_META, JSON.stringify(meta));
    }

    for (const key of dirty) {
        if (!key.startsWith('layer_')) continue;
        const z = key.slice(6);
        const layer = state.staticBlocks[z];
        if (!layer) { localStorage.removeItem(CACHE_V3_LAYER + z); continue; }
        const packed = compressLayerForStorage(layer, state.level.size.w, state.level.size.l);
        if (packed.entries.length === 0) localStorage.removeItem(CACHE_V3_LAYER + z);
        else localStorage.setItem(CACHE_V3_LAYER + z, JSON.stringify(packed));
    }

    const arrMap = {
        moving: 'movingPlatforms', falling: 'fallingPlatforms', prism: 'prisms',
        resizer: 'resizers', bumper: 'bumpers', checkpoint: 'checkpoints',
        cameratrigger: 'cameraTriggers', button: 'buttons',
        buttonSequence: 'buttonSequences', othercube: 'otherCubes',
        darkcube: 'darkCubes', unknown: 'unknownElements'
    };
    for (const [dirtyName, stateKey] of Object.entries(arrMap)) {
        if (!dirty.has(dirtyName)) continue;
        const arr = state[stateKey] || [];
        const idsKey = CACHE_V3_ARR + dirtyName + '_ids';
        const itemPrefix = CACHE_V3_ARR + dirtyName + '_';
        let prevIds = [];
        try {
            const raw = localStorage.getItem(idsKey);
            if (raw) prevIds = JSON.parse(raw) || [];
        } catch (_) {}
        const currIds = arr.map(x => x.id).filter(id => id !== undefined && id !== null);
        const currIdSet = new Set(currIds);
        for (const prevId of prevIds) {
            if (!currIdSet.has(prevId)) localStorage.removeItem(itemPrefix + prevId);
        }
        for (const item of arr) {
            if (item.id === undefined || item.id === null) continue;
            localStorage.setItem(itemPrefix + item.id, JSON.stringify(item));
        }
        localStorage.setItem(idsKey, JSON.stringify(currIds));
        localStorage.removeItem(CACHE_V3_ARR + dirtyName);
    }
    return true;
  } catch (e) {
    if (e.name === 'QuotaExceededError' || e.code === 22) {
        if (_isLoadingCache) {
            // 加载期溢出：延后，不立刻切 IDB
            console.warn('[cache] 加载期 QuotaExceeded，标记延后切换');
            state._idbOverflowDeferred = true;
            return false;
        }
        if (_idbExiting) {
            // 正在退出 IDB 时失败，不要又切回 IDB
            return false;
        }
        triggerIdbOverflowMode();
    } else {
        console.warn('保存失败', e);
    }
    return false;
  }
}
// 触发大项目模式的函数
function triggerLargeProjectMode() {
    if (state._isLargeProject) return;
    state._isLargeProject = true;

    // 尝试清理旧版大 key，腾一点空间
    if (localStorage.getItem(CACHE_V3_META)) {
        try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
    }

    // 红条提示
    if (!document.getElementById('largeProjectWarning')) {
        const warnEl = document.createElement('div');
        warnEl.id = 'largeProjectWarning';
        warnEl.style.cssText = `
            position: fixed; bottom: 0; left: 0; width: 100%; z-index: 99999;
            background: #a03030; color: #fff; text-align: center;
            padding: 8px; font-weight: bold; font-size: 13px;
            box-shadow: 0 -2px 10px rgba(0,0,0,0.5);
            display: flex; justify-content: center; align-items: center; gap: 12px;
        `;
        warnEl.innerHTML = `
            <span>⚠️ 当前关卡过大，超出浏览器存储上限。请导出备份，否则刷新将丢失数据！</span>
            <button onclick="document.getElementById('largeProjectWarning').remove()" style="background:#fff; color:#a03030; border:none; padding:2px 8px; border-radius:3px; cursor:pointer; font-size:12px; font-weight:bold;">关闭</button>
        `;
        document.body.appendChild(warnEl);
    }
    showToast('⚠️ 关卡超出浏览器存储上限，本次编辑将不会自动保存！');

    // ★ 核心保护：延迟 500ms 后弹窗引导用户安全着陆
    setTimeout(() => {
        if (confirm('⚠️ 存储空间已满，继续编辑可能丢失！\n\n是否立即新建一个「空项目」并切过去？\n（同时当前大项目数据会被保留在内存中，你可以等会再切回来导出）')) {
            if (window.PM && window.PM.createProject && window.PM.setCurrentProjectId) {
                // 1. 强行把当前数据存进旧项目（虽然会失败，但内存里的引用还在）
                if (window.PM.sync) window.PM.sync();
                
                // 2. 新建一个空项目并切过去（空项目极小，可以正常保存，能释放 localStorage 空间）
                const n = '大项目备份_' + Date.now();
                const pid = window.PM.createProject(n);
                window.PM.setCurrentProjectId(pid);
                
                // 3. 清空当前编辑器状态（释放内存）
                if (typeof newProject === 'function') newProject();
                
                // 4. 清空标志位并保存空项目
                state._isLargeProject = false;
                const warn = document.getElementById('largeProjectWarning');
                if (warn) warn.remove();
                if (typeof saveCache === 'function') saveCache();
                if (window.PM.sync) window.PM.sync();
                
                showToast('✅ 已切换至空项目，原大项目已安全释放。刷新后你将丢失原大项目，但空项目完好。');
                
                // 5. 引导导出
                setTimeout(() => {
                    if (confirm('原大项目已无法自动保存。如果你想保留它，请在切回它之后手动点击「导出ZIP」。')) {
                        // 这里可以留空，用户知道怎么做了。
                    }
                }, 100);
            }
        }
    }, 500);
}
/*function refreshElemList() {
    if (!window._pendingElemListRefresh) {
        window._pendingElemListRefresh = true;
        requestAnimationFrame(() => {
            window._pendingElemListRefresh = false;
            if (typeof updateElemList === 'function') updateElemList();
        });
    }
}*/

function refreshElemList() {
    // session 期间不刷新，session 结束统一刷
    if (state._brushSessionActive || state._addSessionActive) {
        window._elemListDirty = true;
        return;
    }
    if (!window._pendingElemListRefresh) {
        window._pendingElemListRefresh = true;
        requestAnimationFrame(() => {
            window._pendingElemListRefresh = false;
            window._elemListDirty = false;
            if (typeof updateElemList === 'function') updateElemList();
        });
    }
}

// 统一的"存+刷新"入口
function uniInterface() {
    saveCache();
    refreshElemList();
    // ★ 核心修复：无论是否自动保存，每次修改后必须重建空间索引，否则画布无法实时显示新元素
    //if (typeof rebuildSpatialIndex === 'function') rebuildSpatialIndex();
}

// 内部辅助：v3 / 旧格式加载后共用的"补默认值 + 尺寸校正 + 重建索引 + 撤销基线"
function _finishLoadCache() {
    // ---- settings 默认值 ----
    if (!state.settings) state.settings = {};
    if (state.settings.useShareDownload === undefined) state.settings.useShareDownload = false;
    if (state.settings.msIncludeEmpty === undefined) state.settings.msIncludeEmpty = false;
    if (state.settings.pasteOverwrite === undefined) state.settings.pasteOverwrite = false;
    if (state.settings.importNewProject === undefined) state.settings.importNewProject = false;
    if (state.settings.gamePath === undefined) state.settings.gamePath = '';
    if (state.settings.binPath === undefined) state.settings.binPath = '';
    if (state.settings.esoPath === undefined) state.settings.esoPath = '';
    if (state.settings.autoSave === undefined) state.settings.autoSave = true;
    if (state.settings.autoSaveInterval === undefined) state.settings.autoSaveInterval = 0;
    if (state.settings.enableCompression === undefined) state.settings.enableCompression = true;
    if (!state.settings.chunkSize) state.settings.chunkSize = 100;
    if (!state.settings.chunkThreshold) state.settings.chunkThreshold = 100;

    // ---- 其他默认值 ----
    if (!state._idCounters) state._idCounters = {};
    if (state.drawMode === undefined) state.drawMode = 'single';
    if (state.autoName === undefined) state.autoName = true;
    if (state.keepPrevProps === undefined) state.keepPrevProps = true;
    if (state.canvasEditMode === undefined) state.canvasEditMode = 'select';
    if (state.staticColor === undefined) state.staticColor = null;
    if (state.levelUseAngle === undefined) state.levelUseAngle = false;
    if (state.levelUseModelTheme === undefined) state.levelUseModelTheme = false;
    if (state.outputFileName === undefined) state.outputFileName = '';
    if (!state.currentChunk) state.currentChunk = { x: 0, y: 0 };
    if (!state.unknownElements) state.unknownElements = [];
    if (state.nextIdCounter === undefined) state.nextIdCounter = 1;
    if (!state.movingPlatforms) state.movingPlatforms = [];
    if (!state.fallingPlatforms) state.fallingPlatforms = [];
    if (!state.prisms) state.prisms = [];
    if (!state.resizers) state.resizers = [];
    if (!state.bumpers) state.bumpers = [];
    if (!state.checkpoints) state.checkpoints = [];
    if (!state.cameraTriggers) state.cameraTriggers = [];
    if (!state.buttons) state.buttons = [];
    if (!state.buttonSequences) state.buttonSequences = [];
    if (!state.otherCubes) state.otherCubes = [];
    if (!state.darkCubes) state.darkCubes = [];
    if (!state.staticBlocks) state.staticBlocks = {};

    if (state.visibility === undefined) {
        state.visibility = {
            static: true, moving: true, falling: true, prism: true, resizer: true,
            bumper: true, checkpoint: true, cameratrigger: true, button: true,
            othercube: true, darkcube: true, buttonsequence: true,
            waypoint: true, spawn: true, exit: true
        };
    }

    // ---- 层尺寸校正（删除超界层，补齐行列） ----
    const { w, l, h } = state.level.size;
    for (let z in state.staticBlocks) {
        const zNum = parseInt(z, 10);
        if (isNaN(zNum) || zNum >= h) { delete state.staticBlocks[z]; continue; }
        const layer = state.staticBlocks[z];
        if (!layer) continue;
        for (let y = 0; y < l; y++) {
            if (!layer[y]) layer[y] = Array(w).fill(null);
            else if (layer[y].length < w) {
                for (let x = layer[y].length; x < w; x++) layer[y][x] = null;
            }
        }
        while (layer.length < l) layer.push(Array(w).fill(null));
    }

    // ---- 移动平台 waypoints 兜底 ----
    state.movingPlatforms.forEach(m => {
        if (!m.waypoints || m.waypoints.length === 0) {
            m.waypoints = [{ x: 0, y: 0, z: 0, travelTime: 0, pauseTime: 0 }];
        }
    });

    // OtherCube 子元素合并到主数组
    if (state.otherCubes) {
        for (const oc of state.otherCubes) {
            for (const sub of (oc.subMovingPlatforms || [])) {
                if (!sub.id) sub.id = generateInternalId('OCM');
                sub._parentOtcube = oc.id;
                state.movingPlatforms.push(sub);
            }
            for (const sub of (oc.subButtons || [])) {
                if (!sub.id) sub.id = generateInternalId('OCB');
                sub._parentOtcube = oc.id;
                // 子 Button 的 position 统一成 x/y/z（普通按钮用 x/y/z）
                if (sub.position) {
                    if (sub.x === undefined) sub.x = sub.position.x;
                    if (sub.y === undefined) sub.y = sub.position.y;
                    if (sub.z === undefined) sub.z = sub.position.z;
                    delete sub.position;
                }
                state.buttons.push(sub);
            }
            oc.subMovingPlatforms = [];
            oc.subButtons = [];
        }
    }

    // ---- 重建空间索引（同时填充 _spatialEntries） ----
    rebuildSpatialIndex();
    _recalcStaticCounts();
    // 根据加载的数据重新推算内部 ID 计数器，防止刷新后从 1 开始
    if (typeof _recalcIdCounters === 'function') _recalcIdCounters();
    // ---- 撤销基线：清空栈 ----
    state._undoStack = [];
    state._redoStack = [];
    state._lastSavedSnapshot = null;    // 旧字段，保留以兼容，已不再使用
    state._hasUnsavedChanges = false;
    
    if (typeof _syncToolbarCheckboxes === 'function') _syncToolbarCheckboxes();
    if (typeof syncVisibilityUI === 'function') syncVisibilityUI();
    // 数据全换了：3D 静态池化必须重建
    if (typeof window._markStatic3DDirty === 'function') window._markStatic3DDirty();
    if (typeof _markAllDirty === 'function') _markAllDirty();

    // 如果 3D 正开着，立刻重绘一次
    if (typeof threeScene !== 'undefined' && threeScene) {
        if (typeof clear3DScene === 'function') clear3DScene();
    }
    _markMiniMapStale();
    // 调用清理
    if (typeof _cleanupLocalStorageGarbage === 'function') {
        _cleanupLocalStorageGarbage();
    }
}

function loadCache() {
    _isLoadingCache = true;
    try {
        // ================= v3 多 key 格式 =================
        const metaRaw = localStorage.getItem(CACHE_V3_META);
        if (metaRaw) {
            let meta = null;
            try { meta = JSON.parse(metaRaw); } catch (e) { meta = null; }
            if (meta && meta._v === 3) {
                // ---- meta ----
                if (meta.currentPid !== undefined) {
                    if (window.PM && typeof window.PM.setCurrentProjectId === 'function') {
                        window.PM.setCurrentProjectId(meta.currentPid);   // ★ 覆盖旧版留下的 B
                    }
                }
                
                if (meta.level) state.level = meta.level;
                state.currentLayer = (meta.currentLayer !== undefined) ? meta.currentLayer : 0;
                if (meta.settings) state.settings = meta.settings;
                if (meta.visibility) state.visibility = meta.visibility;
                if (meta.drawMode !== undefined) state.drawMode = meta.drawMode;
                if (meta.staticColor !== undefined) state.staticColor = meta.staticColor;
                if (meta.autoName !== undefined) state.autoName = meta.autoName;
                if (meta.keepPrevProps !== undefined) state.keepPrevProps = meta.keepPrevProps;
                if (meta.canvasEditMode !== undefined) state.canvasEditMode = meta.canvasEditMode;
                if (meta.levelUseAngle !== undefined) state.levelUseAngle = meta.levelUseAngle;
                if (meta.levelUseModelTheme !== undefined) state.levelUseModelTheme = meta.levelUseModelTheme;
                if (meta.outputFileName !== undefined) state.outputFileName = meta.outputFileName;
                if (meta._idCounters) state._idCounters = meta._idCounters;
                if (meta.nextIdCounter !== undefined) state.nextIdCounter = meta.nextIdCounter;
                if (meta.unknownElements) state.unknownElements = meta.unknownElements;
                // 标记 IDB 模式
                if (meta._idbMode) {
                    state._idbMode = true;
                }
                // ---- 每层静态方块（兼容新调色板格式和旧稀疏格式） ----
                const staticBlocks = {};
                const { w, l } = state.level.size;
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (!k || !k.startsWith(CACHE_V3_LAYER)) continue;
                    const z = parseInt(k.slice(CACHE_V3_LAYER.length), 10);
                    if (isNaN(z) || z < 0) continue;

                    let raw = null;
                    try { raw = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { raw = null; }
                    if (!raw) continue;

                    let layer = null;

                    // ① 新调色板格式：{ palette: [[r,g,b],...], entries: [x,y,cIdx,...] }
                    if (raw && Array.isArray(raw.palette) && Array.isArray(raw.entries)) {
                        layer = decompressLayerFromStorage(raw, w, l);
                    }
                    // ② 旧稀疏格式：[[x,y,r,g,b],...]
                    else if (Array.isArray(raw) && raw.length > 0) {
                        layer = Array.from({ length: l }, () => Array(w).fill(null));
                        for (const entry of raw) {
                            if (!Array.isArray(entry) || entry.length < 5) continue;
                            const [x, y, r, g, b] = entry;
                            if (layer[y] && x >= 0 && x < w) layer[y][x] = { r, g, b };
                        }
                    }

                    if (layer) staticBlocks[z] = layer;
                }
                state.staticBlocks = staticBlocks;

                // ---- 各类型数组 ----
                const arrMap = {
                    moving: 'movingPlatforms', falling: 'fallingPlatforms', prism: 'prisms',
                    resizer: 'resizers', bumper: 'bumpers', checkpoint: 'checkpoints',
                    cameratrigger: 'cameraTriggers', button: 'buttons',
                    buttonSequence: 'buttonSequences', othercube: 'otherCubes',
                    darkcube: 'darkCubes', unknown: 'unknownElements'
                };
                for (const [dirtyName, stateKey] of Object.entries(arrMap)) {
                    const idsKey = CACHE_V3_ARR + dirtyName + '_ids';
                    const itemPrefix = CACHE_V3_ARR + dirtyName + '_';

                    // ① 新格式：逐项
                    const idsRaw = localStorage.getItem(idsKey);
                    if (idsRaw !== null) {
                        let ids = [];
                        try { ids = JSON.parse(idsRaw) || []; } catch (_) {}
                        const arr = [];
                        for (const id of ids) {
                            const itemRaw = localStorage.getItem(itemPrefix + id);
                            if (itemRaw) {
                                try { arr.push(JSON.parse(itemRaw)); } catch (_) {}
                            }
                        }
                        state[stateKey] = arr;
                        continue;
                    }

                    // ② 旧格式：整数组（首次加载旧缓存时走这里，下次保存会自动迁移到新格式）
                    const raw = localStorage.getItem(CACHE_V3_ARR + dirtyName);
                    if (raw !== null) {
                        try { state[stateKey] = JSON.parse(raw) || []; }
                        catch (e) { state[stateKey] = []; }
                    } else if (!state[stateKey]) {
                        state[stateKey] = [];
                    }
                }

                _finishLoadCache();
                _markAllDirty();   // 下次 saveCache 会把这些全部重写一遍（首次迁移/兜底）
                // 启动异步 IDB 恢复
                if (state._idbMode) {
                    state._idbRestorePending = true;
                    window._idbRestorePromise = _restoreFromIdbAsync();
                    _showIdbModeBanner();
                }

                return true;
            }
        }

        // ================= 旧格式迁移 =================
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return false;

        let data = JSON.parse(raw);
        // 无论设置如何，都尝试解压（内部会识别稀疏 v2 / 旧 base64 / 未压缩 三种）
        data = decompressDataFromStorage(data);

        Object.assign(state, data);

        _finishLoadCache();

        // 写入 v3（旧 key 不删，保留作回滚兜底；用户以后可以手动清）
        _markAllDirty();
        doRealSaveCache();
        //return true;
        return true / false;
    } catch (e) {
        console.error('加载缓存失败', e);
        return false;
    } finally {
        _isLoadingCache = false;
    }
}



// 只保存设置，不保存关卡数据（解决关闭自动保存后设置存不上的问题）
function saveSettingsOnly() {
  try {
    const raw = localStorage.getItem(CACHE_V3_META);
    const meta = raw ? JSON.parse(raw) : { _v: 3 };
    meta.settings = state.settings;
    meta.drawMode = state.drawMode;//
    localStorage.setItem(CACHE_V3_META, JSON.stringify(meta));
  } catch (e) { console.warn('保存设置失败', e); }
}

// 清理无用的历史垃圾数据（在加载/切换时调用）
function _cleanupLocalStorageGarbage() {
    try {
        const keysToRemove = [];
        
        const metaRaw = localStorage.getItem('edge_xml_editor_v3_meta');
        let maxH = 0;
        if (metaRaw) {
            try {
                const meta = JSON.parse(metaRaw);
                if (meta.level && meta.level.size) maxH = meta.level.size.h;
            } catch (_) {}
        }

        // 判断旧版数据是否已经迁移成功
        const isMigrated = !!metaRaw; 

        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k) continue;

            // --- 规则 A：旧版唯一大 Key ---
            // 修复：只有在确认新版 meta 存在（即已成功迁移）时，才清理旧版大包
            /*if (k === 'edge_xml_editor' && isMigrated) {
                keysToRemove.push(k);
                continue;
            }*/
            // 更保守
            /*if (k === 'edge_xml_editor' && isMigrated) {
                // 只在 v3 layer 数据确实存在时才删（防止迁移半途失败）
                const hasV3Layer = Array.from({ length: localStorage.length }).some((_, i) => {
                    const kk = localStorage.key(i);
                    return kk && kk.startsWith('edge_xml_editor_v3_layer_');
                });
                if (hasV3Layer) keysToRemove.push(k);
            }*/

            // --- 规则 B：超高层 ---
            // 已移除，尊重用户修改尺寸的容错性

            // --- 规则 C：已经被删除的项目的独立数据 ---
            if (k.startsWith('edge_proj_data_')) {
                const pid = k.replace('edge_proj_data_', '');
                const currentPid = localStorage.getItem('edge_xml_editor_current_pid');
                // 如果不是当前正在打开的项目，去项目列表里查一下
                if (pid !== currentPid) {
                    const projectsRaw = localStorage.getItem('edge_xml_editor_projects');
                    let projectExists = false;
                    if (projectsRaw) {
                        try {
                            const store = JSON.parse(projectsRaw);
                            if (store.projects && store.projects.some(p => p.id === pid)) {
                                projectExists = true;
                            }
                        } catch (_) {}
                    }
                    // 只有列表里确实没它了，才清理
                    if (!projectExists) {
                        keysToRemove.push(k);
                    }
                }
            }
        }

        if (keysToRemove.length > 0) {
            keysToRemove.forEach(k => localStorage.removeItem(k));
            console.log(`[Storage] 已清理 ${keysToRemove.length} 个无用垃圾数据`);
        }
    } catch (e) {
        console.warn('清理垃圾数据失败:', e);
    }
}
window._cleanupLocalStorageGarbage = _cleanupLocalStorageGarbage;


// ============================================================
// IndexedDB 溢出备份
// 触发：localStorage 配额满（QuotaExceededError）
// 行为：全量数据写入 IDB → 清理 localStorage 大 key → 后续保存走 IDB
// ============================================================

const IDB_NAME = 'edge_editor_backup';
const IDB_VERSION = 1;
const IDB_STORE = 'cache';
const IDB_KEY_EDITOR = '__editor_cache__';

let _idbPromise = null;
function _openIdb() {
    if (_idbPromise) return _idbPromise;
    _idbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('indexedDB 不可用'));
            return;
        }
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
                db.createObjectStore(IDB_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('IDB blocked'));
    });
    return _idbPromise;
}

function idbGet(key) {
    return _openIdb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    }));
}

function idbSet(key, value) {
    return _openIdb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IDB tx aborted'));
    }));
}

function idbDelete(key) {
    return _openIdb().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    }));
}

// ---- 全量抓取（优先复用 PM.captureCurrentData，避免字段脱节） ----
function _collectFullBackup() {
    if (window.PM && typeof window.PM.captureCurrentData === 'function') {
        const d = window.PM.captureCurrentData();
        if (d) {
            d.v = 1;
            d.savedAt = Date.now();
            return d;
        }
    }
    // fallback：手动抓（与 projects.js captureCurrentData 保持一致）
    return {
        v: 1,
        savedAt: Date.now(),
        level: state.level,
        currentLayer: state.currentLayer,
        staticBlocks: state.staticBlocks,
        movingPlatforms: state.movingPlatforms,
        fallingPlatforms: state.fallingPlatforms,
        prisms: state.prisms,
        resizers: state.resizers,
        bumpers: state.bumpers,
        checkpoints: state.checkpoints,
        cameraTriggers: state.cameraTriggers,
        buttons: state.buttons,
        buttonSequences: state.buttonSequences,
        otherCubes: state.otherCubes,
        darkCubes: state.darkCubes,
        unknownElements: state.unknownElements,
        nextIdCounter: state.nextIdCounter,
        _idCounters: state._idCounters,
        drawMode: state.drawMode,
        staticColor: state.staticColor,
        visibility: state.visibility,
        levelUseAngle: state.levelUseAngle,
        autoName: state.autoName,
        keepPrevProps: state.keepPrevProps,
        canvasEditMode: state.canvasEditMode,
    };
}

// ---- 手动恢复（projects.js 未暴露 restoreData 时的 fallback） ----
function _manualRestoreBackup(data) {
    if (!data) return;
    if (data.level) state.level = data.level;
    if (data.currentLayer !== undefined) state.currentLayer = data.currentLayer;
    if (data.staticBlocks) state.staticBlocks = data.staticBlocks;
    state.movingPlatforms = data.movingPlatforms || [];
    state.fallingPlatforms = data.fallingPlatforms || [];
    state.prisms = data.prisms || [];
    state.resizers = data.resizers || [];
    state.bumpers = data.bumpers || [];
    state.checkpoints = data.checkpoints || [];
    state.cameraTriggers = data.cameraTriggers || [];
    state.buttons = data.buttons || [];
    state.buttonSequences = data.buttonSequences || [];
    state.otherCubes = data.otherCubes || [];
    state.darkCubes = data.darkCubes || [];
    state.unknownElements = data.unknownElements || [];
    if (data.nextIdCounter !== undefined) state.nextIdCounter = data.nextIdCounter;
    if (data._idCounters) state._idCounters = data._idCounters;
    if (data.drawMode !== undefined) state.drawMode = data.drawMode;
    if (data.staticColor !== undefined) state.staticColor = data.staticColor;
    if (data.visibility) state.visibility = data.visibility;
    if (data.levelUseAngle !== undefined) state.levelUseAngle = data.levelUseAngle;
    if (data.autoName !== undefined) state.autoName = data.autoName;
    if (data.keepPrevProps !== undefined) state.keepPrevProps = data.keepPrevProps;
    if (data.canvasEditMode !== undefined) state.canvasEditMode = data.canvasEditMode;

    if (typeof rebuildSpatialIndex === 'function') rebuildSpatialIndex();
    if (typeof _recalcStaticCounts === 'function') _recalcStaticCounts();
    if (typeof updateCanvasRangeFromSize === 'function') updateCanvasRangeFromSize();
    if (typeof updateLayerMax === 'function') updateLayerMax();
    if (typeof syncVisibilityUI === 'function') syncVisibilityUI();
    if (typeof _syncToolbarCheckboxes === 'function') _syncToolbarCheckboxes();
    if (typeof syncLevelUI === 'function') syncLevelUI();
    if (typeof requestRender === 'function') requestRender();
    if (typeof updatePanel === 'function') updatePanel();
    if (typeof updateElemList === 'function') updateElemList();
    if (typeof updateStatus === 'function') updateStatus();
    if (typeof _markMiniMapStale === 'function') _markMiniMapStale();
    if (typeof window._markStatic3DDirty === 'function') window._markStatic3DDirty();
    if (typeof threeScene !== 'undefined' && threeScene
        && typeof clear3DScene === 'function') clear3DScene();

    state._undoStack = [];
    state._redoStack = [];
    state._sessionMarker = null;
    state.highlightedMesh = null;
    state.selected3D = null;
    if (typeof _validateSelectedElement === 'function') _validateSelectedElement();
}

// ---- 异步恢复入口 ----
async function _restoreFromIdbAsync() {
    try {
        const backup = await idbGet(IDB_KEY_EDITOR);
        if (!backup) {
            state._idbRestorePending = false;
            showToast('⚠️ IndexedDB 备份不存在，关卡为空');
            // ★ 没备份了，也可以尝试自动退出
            await _tryAutoExitIdbMode();
            return false;
        }
        // ... 原有恢复逻辑 ...
        if (window.PM && typeof window.PM.restoreData === 'function') {
            window.PM.restoreData(backup);
        } else {
            _manualRestoreBackup(backup);
        }
        // 补 restoreData / fallback 都可能漏掉的
        if (typeof _recalcIdCounters === 'function') _recalcIdCounters();
        if (typeof _syncToolbarCheckboxes === 'function') _syncToolbarCheckboxes();
        if (typeof _markAllDirty === 'function') _markAllDirty();

        state._idbRestorePending = false;
        state._hasUnsavedChanges = false;
        _showIdbModeBanner();
        showToast('✅ 已从 IndexedDB 备份恢复关卡');

        // ★ 延迟一点，等 UI 稳定后尝试自动退出
        setTimeout(() => { _tryAutoExitIdbMode(); }, 300);

        window.dispatchEvent(new CustomEvent('editor-cache-restored', {
            detail: { source: 'idb' }
        }));
        return true;
    } catch (e) {
        console.error('[IDB] 恢复失败:', e);
        state._idbRestorePending = false;
        showToast('❌ IndexedDB 恢复失败');
        return false;
    }
}

// ---- 清理 localStorage 大 key（保留 meta） ----
function _purgeLocalStorageBigKeys() {
    const toRemove = [];
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k) continue;
            if (k === CACHE_V3_META) continue;          // 保留 meta
            if (k === CACHE_KEY) { toRemove.push(k); continue; }  // 旧大包
            if (k.startsWith(CACHE_V3_ARR)) toRemove.push(k);      // layer_* / *_ids / 旧整数组
        }
        toRemove.forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
        console.log(`[IDB模式] 已清理 localStorage 大 key: ${toRemove.length} 个`);
    } catch (e) {
        console.warn('[IDB模式] 清理失败:', e);
    }
}

// ---- 写极简 meta（带 _idbMode 标记） ----
function _writeMinimalMeta() {
    try {
        let oldMeta = {};
        try {
            const raw = localStorage.getItem(CACHE_V3_META);
            if (raw) oldMeta = JSON.parse(raw) || {};
        } catch (_) {}

        const meta = {
            ...oldMeta,                 // ★ 先继承原 meta（保住 settings 等）
            _v: 3,
            _idbMode: true,
            _idbSavedAt: Date.now(),
            level: state.level,
            currentLayer: state.currentLayer,
            settings: state.settings || oldMeta.settings,   // ★ 显式兜底
            visibility: state.visibility,
            drawMode: state.drawMode,
            staticColor: state.staticColor,
            autoName: state.autoName,
            keepPrevProps: state.keepPrevProps,
            canvasEditMode: state.canvasEditMode,
            levelUseAngle: state.levelUseAngle,
            _idCounters: state._idCounters,
            nextIdCounter: state.nextIdCounter,
        };
        localStorage.setItem(CACHE_V3_META, JSON.stringify(meta));
    } catch (e) {
        console.error('[IDB模式] 写 meta 失败:', e);
    }
}

// ---- 橙色提示条（比大项目红条弱） ----
function _showIdbModeBanner() {
    if (document.getElementById('idbModeBanner')) return;
    const el = document.createElement('div');
    el.id = 'idbModeBanner';
    el.style.cssText = `
        position: fixed; bottom: 0; left: 0; width: 100%; z-index: 99998;
        background: #b45309; color: #fff; text-align: center;
        padding: 6px; font-weight: bold; font-size: 12px;
        box-shadow: 0 -2px 10px rgba(0,0,0,0.5);
        display: flex; justify-content: center; align-items: center; gap: 12px;
    `;
    el.innerHTML = `
        <span>ℹ️ 浏览器存储已满，当前使用 IndexedDB 备份模式（数据安全）。</span>
        <button onclick="idbExitMode()" style="background:#fff;color:#b45309;border:none;padding:2px 10px;border-radius:3px;cursor:pointer;font-size:12px;font-weight:bold;">退出 IDB 模式</button>
        <button onclick="this.parentElement.remove()" style="background:transparent;color:#fff;border:1px solid #fff;padding:2px 8px;border-radius:3px;cursor:pointer;font-size:12px;">知道了</button>
    `;
    document.body.appendChild(el);
}

// ---- 进入 IDB 溢出模式 ----
async function triggerIdbOverflowMode() {
    if (state._idbMode) return;
    if (state._idbOverflowing) return;
    state._idbOverflowing = true;

    try {
        const backup = _collectFullBackup();
        await idbSet(IDB_KEY_EDITOR, backup);

        state._idbMode = true;
        state._isLargeProject = false;
        state._idbRestorePending = false;

        _purgeLocalStorageBigKeys();
        _writeMinimalMeta();
        _showIdbModeBanner();
        showToast('⚠️ localStorage 已满，已自动切换到 IndexedDB 备份模式（数据安全）');
        console.log('[IDB模式] 已启用，备份大小:', JSON.stringify(backup).length, '字符');
    } catch (e) {
        console.error('[IDB模式] 启用失败，退回大项目模式:', e);
        state._idbOverflowing = false;
        triggerLargeProjectMode();
        return;
    }
    state._idbOverflowing = false;
}

// ---- IDB 增量保存（防抖 + 全量写） ----
let _idbSaveTimer = null;

function _scheduleIdbSave() {
    // ★ 恢复完成前绝不写 IDB，否则空 state 会覆盖真实备份
    if (state._idbRestorePending) return;
    if (!state._idbMode) return;
    if (_idbSaveTimer) clearTimeout(_idbSaveTimer);
    _idbSaveTimer = setTimeout(() => {
        _idbSaveTimer = null;
        _doIdbSave();
    }, 800);
}

async function _doIdbSave() {
    if (state._idbRestorePending) return;
    if (!state._idbMode) return;
    try {
        const backup = _collectFullBackup();
        await idbSet(IDB_KEY_EDITOR, backup);
        state._hasUnsavedChanges = false;
        _writeMinimalMeta();
    } catch (e) {
        console.warn('[IDB模式] 保存失败:', e);
    }
}

// ---- 页面隐藏 / 关闭时尽量落盘（IDB 异步不保证完成，但 hidden 通常可靠） ----
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state._idbMode && _idbSaveTimer) {
        clearTimeout(_idbSaveTimer);
        _idbSaveTimer = null;
        _doIdbSave();
    }
});
window.addEventListener('beforeunload', () => {
    if (state._idbMode && _idbSaveTimer) {
        clearTimeout(_idbSaveTimer);
        _idbSaveTimer = null;
        _doIdbSave();   // 尽人事，不保证完成
    }
});

// ---- 对外：退出 IDB 模式（可选，用户手动清理后想切回 localStorage） ----
window.idbExitMode = async function () {
    if (!state._idbMode) { showToast('当前不在 IDB 模式'); return; }
    if (_idbExiting) return;
    if (state._idbRestorePending) { showToast('正在恢复，请稍候'); return; }

    if (!confirm('退出 IDB 模式？将把当前数据写回 localStorage。')) return;

    _idbExiting = true;
    try {
        // 1. 清空旧脏标记，全部重写
        _dirtyKeys.clear();
        _markAllDirty();

        // 2. 临时切回 localStorage 模式，同步写一次
        const wasIdbMode = state._idbMode;
        state._idbMode = false;

        const ok = doRealSaveCache();   // 同步执行 + 返回成败

        if (!ok) {
            state._idbMode = wasIdbMode;   // 回滚
            showToast('❌ localStorage 空间仍不足，无法退出。请清理浏览器存储或删除更多内容。');
            return;
        }

        // 3. 成功：删 IDB 备份 + 移除 banner
        try { await idbDelete(IDB_KEY_EDITOR); } catch (e) {
            console.warn('[IDB] 删除备份失败（不影响退出）:', e);
        }
        const b = document.getElementById('idbModeBanner');
        if (b) b.remove();
        state._hasUnsavedChanges = false;
        showToast('✅ 已退出 IDB 模式，数据已写回 localStorage');
    } catch (e) {
        console.error('[IDB] 退出失败:', e);
        state._idbMode = true;   // 保守回滚
        showToast('退出失败: ' + e.message);
    } finally {
        _idbExiting = false;
    }
};

// ★ 自动退出：IDB 恢复完成后，若关卡够小且能写成功，自动退出
async function _tryAutoExitIdbMode() {
    if (!state._idbMode) return false;
    if (state._idbRestorePending) return false;
    if (_idbExiting) return false;

    // 直接试写，失败成本极低（一次 try/catch）
    _dirtyKeys.clear();
    _markAllDirty();

    const wasIdbMode = state._idbMode;
    state._idbMode = false;
    const ok = doRealSaveCache();

    if (!ok) {
        state._idbMode = wasIdbMode;
        return false;   // 空间还是不够，继续留在 IDB 模式
    }

    try { await idbDelete(IDB_KEY_EDITOR); } catch (_) {}
    const b = document.getElementById('idbModeBanner');
    if (b) b.remove();
    showToast('ℹ️ 关卡已足够小，已自动退出 IndexedDB 备份模式');
    console.log('[IDB模式] 自动退出');
    return true;
}