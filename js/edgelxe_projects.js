// ============================================================
//  多项目管理：弹窗界面 + 切换/删除/副本/导出..
// ============================================================
(function () {
'use strict';

const PROJECTS_KEY = 'edge_xml_editor_projects';
const CURRENT_PID_KEY = 'edge_xml_editor_current_pid';
const PROJECT_DATA_PREFIX = 'edge_proj_data_';

// ============ 项目存储策略：localStorage / IndexedDB ============
// proj.storage = 'localStorage' | 'idb'（元数据里记录）
const IDB_PROJECT_STORE = 'projects';
let _projectIdbPromise = null;

function _openProjectIdb() {
    if (_projectIdbPromise) return _projectIdbPromise;
    _projectIdbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') return reject(new Error('no idb'));
        const req = indexedDB.open('edge_editor_projects', 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_PROJECT_STORE)) {
                db.createObjectStore(IDB_PROJECT_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return _projectIdbPromise;
}

function _projectIdbGet(pid) {
    return _openProjectIdb().then(db => new Promise((res, rej) => {
        const tx = db.transaction(IDB_PROJECT_STORE, 'readonly');
        const req = tx.objectStore(IDB_PROJECT_STORE).get(pid);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    }));
}

function _projectIdbSet(pid, data) {
    return _openProjectIdb().then(db => new Promise((res, rej) => {
        const tx = db.transaction(IDB_PROJECT_STORE, 'readwrite');
        tx.objectStore(IDB_PROJECT_STORE).put(data, pid);
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
    }));
}

function _projectIdbDelete(pid) {
    return _openProjectIdb().then(db => new Promise((res, rej) => {
        const tx = db.transaction(IDB_PROJECT_STORE, 'readwrite');
        tx.objectStore(IDB_PROJECT_STORE).delete(pid);
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
    }));
}

// 计算某个项目的 localStorage 大小（字节近似）
function _getProjectLsSize(pid) {
    const raw = localStorage.getItem(PROJECT_DATA_PREFIX + pid);
    return raw ? raw.length : 0;
}

// 列出所有在 LS 里的项目，按大小降序
function _listLsProjectsBySize() {
    const store = loadProjectStore();
    const result = [];
    for (const proj of store.projects) {
        const size = _getProjectLsSize(proj.id);
        if (size > 0) result.push({ pid: proj.id, size, name: proj.name || '(未命名)' });
    }
    result.sort((a, b) => b.size - a.size);
    return result;
}

// 同步写 LS，返回是否成功（不抛异常）
function _tryWriteLs(pid, json) {
    try {
        localStorage.setItem(PROJECT_DATA_PREFIX + pid, json);
        return true;
    } catch (e) {
        if (e.name === 'QuotaExceededError' || e.code === 22) return false;
        throw e;
    }
}

// 把一个项目从 LS 移到 IDB（同步移出 LS，异步写 IDB）
function _moveProjectToIdb(pid) {
    try {
        const raw = localStorage.getItem(PROJECT_DATA_PREFIX + pid);
        if (!raw) return false;
        const compressed = JSON.parse(raw);
        // 先立即从 LS 移除（同步，腾出空间）
        localStorage.removeItem(PROJECT_DATA_PREFIX + pid);
        // 异步写 IDB
        _projectIdbSet(pid, compressed)
            .then(() => {
                const store = loadProjectStore();
                const proj = store.projects.find(p => p.id === pid);
                if (proj) { proj.storage = 'idb'; saveProjectStore(store); }
            })
            .catch(e => {
                console.error('[项目] IDB 写失败，尝试回滚 LS', e);
                try {
                    localStorage.setItem(PROJECT_DATA_PREFIX + pid, raw);
                } catch (_) {
                    showToast(`❌ 项目「${pid}」迁移失败，请手动备份`);
                }
            });
        return true;
    } catch (e) {
        console.error('[项目] 移出 LS 失败', e);
        return false;
    }
}

// ---------- 存储层 ----------
function loadProjectStore() {
    try {
        const raw = localStorage.getItem(PROJECTS_KEY);
        if (!raw) return { projects: [] };
        const store = JSON.parse(raw);
        
        // 兼容旧版：如果项目列表里带有 data，将其独立迁移
        if (store.projects) {
            let migrated = false;
            store.projects.forEach(p => {
                if (p.data) {
                    try {
                        localStorage.setItem(PROJECT_DATA_PREFIX + p.id, JSON.stringify(p.data));
                    } catch (e) {
                        console.error('迁移项目数据失败', e);
                    }
                    delete p.data;
                    migrated = true;
                }
            });
            if (migrated) saveProjectStore(store);
        }
        return store;
    } catch { return { projects: [] }; }
}

// 确保当前关卡归属于一个项目
function ensureCurrentProject() {
    let pid = getCurrentProjectId();
    const store = loadProjectStore();
    
    // 如果当前有 pid，但列表里找不到，说明数据损坏，重新建
    if (pid && !store.projects.some(p => p.id === pid)) {
        pid = null;
    }
    
    // 如果没有 pid，立刻用当前编辑器状态创建一个
    if (!pid) {
        const data = captureCurrentData();
        const name = (data && data.level && data.level.name) || '新建项目';
        pid = createProject(name, data);
        setCurrentProjectId(pid);
        console.log(`[ProjectManager] 自动为当前关卡创建项目：${name}`);
    }
    return pid;
}
window.ensureCurrentProject = ensureCurrentProject;

function saveProjectStore(store) {
    try {
        localStorage.setItem(PROJECTS_KEY, JSON.stringify(store));
    } catch (e) {
        if (e.name === 'QuotaExceededError' || e.code === 22) {
            showToast('⚠️ 存储空间已满！请打开项目管理删除不需要的旧项目。');
        } else {
            console.error(e);
        }
    }
}

function saveProjectData(pid, data) {
    if (!pid) return false;
    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === pid);
    const storage = (proj && proj.storage) || 'localStorage';

    try {
        const compressed = compressDataForStorage(data);
        const json = JSON.stringify(compressed);

        // 已在 IDB：异步写 IDB，同步返回
        if (storage === 'idb') {
            _projectIdbSet(pid, compressed)
                .catch(e => console.error('[项目] IDB 写失败', e));
            return true;
        }

        // 默认写 LS
        try {
            localStorage.setItem(PROJECT_DATA_PREFIX + pid, json);
            if (proj && proj.storage !== 'localStorage') {
                proj.storage = 'localStorage';
                saveProjectStore(store);
            }
            return true;
        } catch (e) {
            if (e.name === 'QuotaExceededError' || e.code === 22) {
                // LS 满 → 自动转 IDB
                _projectIdbSet(pid, compressed)
                    .then(() => {
                        if (proj) { proj.storage = 'idb'; saveProjectStore(store); }
                        showToast(`⚠️ localStorage 已满，「${proj?.name || pid}」已转存到 IDB`);
                    })
                    .catch(err => console.error('[项目] 转 IDB 失败', err));
                return true;
            }
            throw e;
        }
    } catch (e) {
        console.error('saveProjectData 失败', e);
        return false;
    }
}

// 同步读（只读 LS）
function loadProjectData(pid) {
    if (!pid) return null;
    try {
        const raw = localStorage.getItem(PROJECT_DATA_PREFIX + pid);
        if (!raw) return null;
        let data = JSON.parse(raw);
        return decompressDataFromStorage(data);
    } catch { return null; }
}

// 异步读（LS 优先，IDB 兜底）
async function loadProjectDataAsync(pid) {
    if (!pid) return null;
    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === pid);

    // 标记 idb → 优先 IDB
    if (proj && proj.storage === 'idb') {
        try {
            const compressed = await _projectIdbGet(pid);
            if (compressed) return decompressDataFromStorage(compressed);
        } catch (e) { console.warn('[项目] IDB 读取失败', e); }
    }

    // LS
    const data = loadProjectData(pid);
    if (data) return data;

    // IDB 兜底
    try {
        const compressed = await _projectIdbGet(pid);
        if (compressed) return decompressDataFromStorage(compressed);
    } catch (e) { /* ignore */ }

    return null;
}

function deleteProjectData(pid) {
    if (!pid) return;
    localStorage.removeItem(PROJECT_DATA_PREFIX + pid);
    _projectIdbDelete(pid).catch(() => {});
}

function getCurrentProjectId() {
    return localStorage.getItem(CURRENT_PID_KEY) || null;
}

function setCurrentProjectId(id) {
    if (id) localStorage.setItem(CURRENT_PID_KEY, id);
    else localStorage.removeItem(CURRENT_PID_KEY);
}

function nextSeq(store) {
    return (store.projects.reduce((m, p) => Math.max(m, p.seq || 0), 0)) + 1;
}

// 项目标识码：MMDD-序数
function getProjectTag(proj) {
    const d = new Date(proj.createdAt || Date.now());
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}-${proj.seq || 0}`;
}

// ---------- 序列化 / 反序列化 ----------
function captureCurrentData() {
    try {
        return _cloneDeep({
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
            outputFileName: state.outputFileName,
            levelUseModelTheme: state.levelUseModelTheme,
            //settings: state.settings,
        });
    } catch (e) {
        console.warn('captureCurrentData 失败', e);
        return null;
    }
}

function restoreData(data) {
    if (!data) return;

    // 只复制业务字段，避免内部字段被意外覆盖
    if (data.level) state.level = data.level;
    if (data.currentLayer !== undefined) state.currentLayer = data.currentLayer;
    if (data.staticBlocks) state.staticBlocks = data.staticBlocks;
    state.movingPlatforms   = data.movingPlatforms   || [];
    state.fallingPlatforms  = data.fallingPlatforms  || [];
    state.prisms            = data.prisms            || [];
    state.resizers          = data.resizers          || [];
    state.bumpers           = data.bumpers           || [];
    state.checkpoints       = data.checkpoints       || [];
    state.cameraTriggers    = data.cameraTriggers    || [];
    state.buttons           = data.buttons           || [];
    state.buttonSequences   = data.buttonSequences   || [];
    state.otherCubes        = data.otherCubes        || [];
    state.darkCubes         = data.darkCubes         || [];
    state.unknownElements   = data.unknownElements   || [];
    if (data.nextIdCounter !== undefined) state.nextIdCounter = data.nextIdCounter;
    if (data._idCounters)                 state._idCounters   = data._idCounters;
    if (data.drawMode !== undefined)      state.drawMode      = data.drawMode;
    if (data.staticColor !== undefined)   state.staticColor   = data.staticColor;
    if (data.visibility)                  state.visibility    = data.visibility;
    if (data.levelUseAngle !== undefined) state.levelUseAngle = data.levelUseAngle;
    if (data.autoName !== undefined)      state.autoName      = data.autoName;
    if (data.keepPrevProps !== undefined) state.keepPrevProps = data.keepPrevProps;
    if (data.canvasEditMode !== undefined) state.canvasEditMode= data.canvasEditMode;
    if (data.outputFileName !== undefined) state.outputFileName = data.outputFileName;
    if (data.levelUseModelTheme !== undefined) state.levelUseModelTheme = data.levelUseModelTheme;
    //if (data.settings)                    state.settings      = data.settings;

    // 索引全量重建（数组引用都换了）
    rebuildSpatialIndex();
    _recalcStaticCounts();

    // 切换项目后同步复选框 UI （restoreData 里，rebuildSpatialIndex() 之后)
    if (typeof syncVisibilityUI === 'function') syncVisibilityUI();
    if (typeof _syncToolbarCheckboxes === 'function') _syncToolbarCheckboxes();

    // 画布范围
    updateCanvasRangeFromSize();
    const z = state.currentLayer;
    if (typeof z === 'number' && !isNaN(z)) {
        if (z < state.canvasRange.minZ) state.canvasRange.minZ = z;
        if (z > state.canvasRange.maxZ) state.canvasRange.maxZ = z;
    }
    updateLayerMax();

    // 3D / 选中态清理
    state.highlightedMesh = null;
    state.selected3D = null;
    //if (typeof threeScene !== 'undefined' && threeScene) clear3DScene();
    _validateSelectedElement();

    // ★ 数据全变了：撤销栈清空、session 标记清空
    state._undoStack = [];
    state._redoStack = [];
    state._sessionMarker = null;

    // ★ 缓存全量标脏
    //if (typeof _markAllDirty === 'function') _markAllDirty();

    if (typeof _syncToolbarCheckboxes === 'function') _syncToolbarCheckboxes();

    if (typeof window._markStatic3DDirty === 'function') window._markStatic3DDirty();
    if (typeof _markAllDirty === 'function') _markAllDirty();
    if (typeof threeScene !== 'undefined' && threeScene) {
        if (typeof clear3DScene === 'function') clear3DScene();
    }

    // 界面刷新
    _markMiniMapStale();
    syncLevelUI();
    requestRender();
    updatePanel();
    updateElemList();
    updateStatus();
}

// 把某个项目的 data 转成 XML 字符串（临时替换 state）
function dataToXml(data) {
    if (!data) return '';
    const keys = Object.keys(data);
    const backup = {};
    keys.forEach(k => { backup[k] = state[k]; state[k] = data[k]; });
    let xml = '';
    try {
        xml = generateXMLString();
    } finally {
        keys.forEach(k => { state[k] = backup[k]; });
    }
    return xml;
}

// ---------- 核心操作 ----------
function saveCurrentToProject() {
    // ★ 大项目不参与多项目管理，避免爆内存
    if (state._isLargeProject) return;
    if (state._idbRestorePending) return;

    const pid = getCurrentProjectId();
    if (!pid) return;
    const data = captureCurrentData();
    if (!data) return;
    
    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === pid);
    if (!proj) return;
    
    // 保存独立的完整项目数据
    const ok = saveProjectData(pid, data);
    if (!ok) return; // 失败就不更新元数据了，避免进度不一致

    // 更新元数据
    proj.name = (data.level && data.level.name) || proj.name;
    proj.updatedAt = Date.now();
    saveProjectStore(store);
}

function createProject(name, data) {
    const store = loadProjectStore();
    const id = 'p' + Date.now() + Math.random().toString(36).slice(2, 6);
    const proj = {
        id,
        seq: nextSeq(store),
        name: name || ('项目' + (store.projects.length + 1)),
        createdAt: Date.now(),
        updatedAt: Date.now()
    };
    store.projects.push(proj);
    saveProjectStore(store);
    
    if (data) {
        saveProjectData(id, data);
    }
    return id;
}

// 实时保存模式下，把项目从 IDB 迁回 LS；满了就把 LS 里最大的项目挤到 IDB
async function _tryMigrateToLs(pid, data) {
    if (!pid || !data) return false;
    // 只在实时保存模式下自动迁移
    if (state.settings.autoSave === false) return false;
    if ((state.settings.autoSaveInterval || 0) !== 0) return false;

    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === pid);
    if (!proj) return false;

    const compressed = compressDataForStorage(data);
    const json = JSON.stringify(compressed);

    // ① 直接写
    if (_tryWriteLs(pid, json)) {
        proj.storage = 'localStorage';
        saveProjectStore(store);
        _projectIdbDelete(pid).catch(() => {});
        showToast(`✅ 已把「${proj.name || '(未命名)'}」迁回 localStorage`);
        return true;
    }

    // ② 腾空间：把 LS 里最大的项目挤到 IDB
    const lsProjects = _listLsProjectsBySize().filter(x => x.pid !== pid);
    if (lsProjects.length === 0) return false;

    let succeeded = false;
    let evicted = [];
    for (let i = 0; i < Math.min(3, lsProjects.length); i++) {
        const victim = lsProjects[i];
        if (!_moveProjectToIdb(victim.pid)) continue;
        evicted.push(victim.name);
        // 再次尝试
        if (_tryWriteLs(pid, json)) {
            proj.storage = 'localStorage';
            saveProjectStore(store);
            _projectIdbDelete(pid).catch(() => {});
            succeeded = true;
            break;
        }
    }

    if (succeeded) {
        showToast(`✅ 已把「${proj.name}」迁回 LS；移出：${evicted.join('、')}`);
        return true;
    }

    // ③ 全部失败 → 留在 IDB
    showToast(`⚠️ localStorage 空间不足，「${proj.name}」保留在 IDB`);
    return false;
}

async function switchProject(id) {
    if (!id) return;
    if (id === getCurrentProjectId()) return;

    const wasLarge = state._isLargeProject;
    state._isLargeProject = false;
    saveCurrentToProject();

    state._suppressUndo = true;
    state._undoStack = [];
    state._redoStack = [];

    setCurrentProjectId(id);
    state._isLargeProject = false;

    // ★ 用 async 读取（LS 优先，IDB 兜底）
    const data = await loadProjectDataAsync(id);

    if (typeof newProject === 'function') newProject();
    if (data) restoreData(data);

    state._suppressUndo = false;
    if (typeof saveCache === 'function') saveCache();

    // ★ 新增：如果是 IDB 项目且当前是实时保存模式，尝试迁回 LS
    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === id);
    if (proj && proj.storage === 'idb' && data) {
        await _tryMigrateToLs(id, data);
    }

    if (typeof _cleanupLocalStorageGarbage === 'function') {
        _cleanupLocalStorageGarbage();
    }

    showToast(`已切换到项目：${proj ? (proj.name || '(未命名)') : '(未命名)'}`);
}

async function exportProjectZip(id) {
    if (id === getCurrentProjectId()) saveCurrentToProject();
    const data = loadProjectData(id);
    if (!data) { showToast('项目为空，无可导出内容'); return; }

    if (typeof JSZip === 'undefined') { showToast('JSZip 未加载'); return; }

    const store = loadProjectStore();
    const proj = store.projects.find(p => p.id === id);
    const baseName = data.outputFileName || (data.level && data.level.name) || (proj && proj.name) || 'project';
    const zip = new JSZip();

    // XML
    const xmlString = dataToXml(data);
    zip.file(`${baseName}.xml`, xmlString);

    // PNG
    const { w, l, h } = data.level.size;
    for (let z = 0; z < h; z++) {
        const layer = data.staticBlocks && data.staticBlocks[z];
        if (!layer) continue;
        let hasBlock = false;
        for (let y = 0; y < l && !hasBlock; y++)
            for (let x = 0; x < w; x++)
                if (layer[y] && layer[y][x]) { hasBlock = true; break; }
        if (!hasBlock) continue;

        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = l;
        const ctx = canvas.getContext('2d');
        const img = ctx.createImageData(w, l);
        for (let y = 0; y < l; y++) {
            for (let x = 0; x < w; x++) {
                const idx = (y * w + x) * 4;
                const b = layer[y] && layer[y][x];
                if (b) {
                    img.data[idx] = b.r; img.data[idx + 1] = b.g; img.data[idx + 2] = b.b; img.data[idx + 3] = 255;
                } else {
                    img.data[idx] = 0; img.data[idx + 1] = 0; img.data[idx + 2] = 0; img.data[idx + 3] = 255;
                }
            }
        }
        ctx.putImageData(img, 0, 0);
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
        zip.file(`${baseName}.${z}.png`, blob);
    }

    const content = await zip.generateAsync({ type: 'blob' });
    downloadFile(content, `${baseName}.zip`);
    showToast(`已导出：${baseName}.zip`);
}

function deleteProject(id) {
    const store = loadProjectStore();
    const idx = store.projects.findIndex(p => p.id === id);
    if (idx < 0) return;
    if (!confirm(`确定删除项目「${store.projects[idx].name || '(未命名)'}」？`)) return;
    
    // 删除数据和元数据
    deleteProjectData(id);
    store.projects.splice(idx, 1);
    saveProjectStore(store);
    
    if (getCurrentProjectId() === id) {
        const next = store.projects[0];
        if (next) {
            switchProject(next.id);
        } else {
            setCurrentProjectId(null);
            if (typeof newProject === 'function') newProject();
        }
    }
    showToast('已删除项目');
}

// ---------- 弹窗 UI ----------
function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderProjectList() {
    const list = document.getElementById('pmList');
    if (!list) return;
    const store = loadProjectStore();
    const curId = getCurrentProjectId();

    if (store.projects.length === 0) {
        list.innerHTML = '<div style="color:var(--text-faint); padding:30px; text-align:center;">暂无项目，点击右上角「+ 新建项目」</div>';
        return;
    }

    let html = '';
    store.projects.forEach(p => {
        const isCur = p.id === curId;
        const tag = getProjectTag(p);
        
        let lvName = p.name || '(未命名)';
        let lvId = '-';
        if (!isCur) {
            const d = loadProjectData(p.id);
            if (d && d.level) {
                lvName = d.level.name || lvName;
                lvId = d.level.id || '-';
            }
        } else {
            lvName = state.level.name || lvName;
            lvId = state.level.id || '-';
        }

        // ★ 按钮加上 width:auto 防止被全局样式撑满
        html += `
            <div class="pm-item" style="
                display:flex; align-items:center; gap:12px;
                padding:10px 12px; margin-bottom:6px;
                background:${isCur ? 'var(--accent-soft)' : 'var(--bg-panel)'};
                border:1px solid ${isCur ? 'var(--accent)' : 'var(--border-strong)'};
                border-radius:0; cursor:pointer;
            " onclick="PM.switch('${p.id}')">
                <div style="flex:1; min-width:0;">
                    <div style="font-weight:bold; color:${isCur ? 'var(--accent)' : 'var(--text)'};">
                        ${escapeHtml(lvName)} ${isCur ? '（当前）' : ''}
                    </div>
                    <div style="font-size:11px; color:var(--text-dim); margin-top:2px;">
                        ID: ${escapeHtml(String(lvId))} · 标识: ${tag}
                    </div>
                </div>
                <div style="display:flex; gap:6px;" onclick="event.stopPropagation();">
                    ${p.storage === 'idb' 
                        ? `<span class="pm-badge" style="font-size:11px;color:#b45309;padding:1px 6px;border:1px solid #b45309;">🗄 IDB</span>` 
                        : `<span class="pm-badge" style="font-size:11px;color:#0067c0;padding:1px 6px;border:1px solid #0067c0;">💾 本地</span>`}
                    ${p.storage === 'idb' 
                        ? `<button onclick="event.stopPropagation(); PM.migrate('${p.id}')" title="尝试迁回 localStorage" class="btn-sm" style="width:auto; flex-shrink:0;">⬆ 迁回</button>` 
                        : ''}
                    <button onclick="PM.duplicate('${p.id}')" title="创建副本" class="btn-sm" style="width: auto; display: inline-block; flex-shrink: 0;">📋 副本</button>
                    <button onclick="PM.exportZip('${p.id}')" title="导出 ZIP" class="btn-sm" style="width: auto; display: inline-block; flex-shrink: 0;">⬇ ZIP</button>
                    <button onclick="PM.remove('${p.id}')" title="删除" class="btn-sm btn-danger" style="width: auto; display: inline-block; flex-shrink: 0;">🗑 删除</button>
                </div>
            </div>
        `;
    });
    list.innerHTML = html;
}

function openProjectManager() {
    //if (window.PM && window.PM.sync) window.PM.sync();

    let dlg = document.getElementById('projectManagerDialog');
    if (!dlg) {
        dlg = document.createElement('div');
        dlg.id = 'projectManagerDialog';
        dlg.className = 'select-dialog';
        dlg.style.display = 'none';
        dlg.innerHTML = `
            <div class="dialog-box" style="width: 90vw; max-width: 800px; max-height: 85vh; display: flex; flex-direction: column; padding: 16px;">
                <div style="display:flex; justify-content:space-between; align-items:center;
                            margin-bottom:12px; gap:8px;">
                    <h4 style="margin:0; white-space:nowrap; flex-shrink:0;">📁 项目管理</h4>
                    <button id="pmCreateBtn" class="primary" style="width: auto; display: inline-block; flex-shrink: 0; padding:4px 14px;">
                        + 新建项目
                    </button>
                </div>
                <div id="pmList" style="flex: 1; overflow-y: auto; min-height: 200px;"></div>
                <div style="text-align:right; margin-top:12px; flex-shrink: 0;">
                    <button class="cancel-btn" onclick="PM.close()" style="width:auto; display:inline-block; margin:0; flex-shrink: 0;">
                        关闭
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(dlg);
        dlg.addEventListener('click', e => { if (e.target === dlg) closeProjectManager(); });
        document.getElementById('pmCreateBtn').addEventListener('click', createNewProjectFromUI);
        if (typeof fixFormFieldAssociations === 'function') fixFormFieldAssociations(dlg);
    }
    dlg.style.display = 'flex';
    dlg.classList.add('active');
    renderProjectList();
}

function closeProjectManager() {
    const dlg = document.getElementById('projectManagerDialog');
    if (dlg) { dlg.style.display = 'none'; dlg.classList.remove('active'); }
}

async function createNewProjectFromUI() {
    // ★ 替换原来的 prompt
    const n = await window.showCustomPrompt('新项目名：', '新项目');
    if (n === null) return;
    
    ensureCurrentProject(); // 先把当前零散关卡塞进一个项目
    saveCurrentToProject(); // 保存旧的
    const id = createProject(n);
    setCurrentProjectId(id); // 切过去
    if (typeof newProject === 'function') newProject();
    
    showToast(`已创建项目：${n}`);
    renderProjectList();
}

function duplicateProjectFromUI(id) {
    if (id === getCurrentProjectId()) saveCurrentToProject();
    
    const store = loadProjectStore();
    const src = store.projects.find(p => p.id === id);
    if (!src) return;
    
    const data = loadProjectData(id);
    const copyId = createProject((src.name || '项目') + ' - 副本', data);
    
    if (copyId) {
        showToast('已创建副本');
        renderProjectList();
    }
}

// 监听页面关闭，确保数据落盘
window.addEventListener('beforeunload', (e) => {
    // 如果是大项目，弹出浏览器原生提示，防止用户直接关掉网页
    if (state._isLargeProject) {
        e.preventDefault();
        e.returnValue = '当前关卡过大，尚未保存到本地。确定要离开并丢失数据吗？';
        return e.returnValue;
    }
    
    // ★ 如果有未保存的改动，且关闭了实时保存，拦截提示
    if (state.settings.autoSave === false && state._hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = '有未保存的修改，确定要关闭页面吗？';
        return e.returnValue;
    }
    
    if (typeof require === 'undefined') {
        if (window.PM && window.PM.sync) window.PM.sync();
    }
});
// ---------- 对外接口 ----------
window.PM = {
    open: openProjectManager,
    close: closeProjectManager,
    switch(id) { switchProject(id).then(() => renderProjectList()); },
    remove(id) { deleteProject(id); renderProjectList(); },
    duplicate(id) { duplicateProjectFromUI(id); },
    exportZip(id) { exportProjectZip(id); },
    sync() { saveCurrentToProject(); },
    
    async migrate(id) {
        const data = await loadProjectDataAsync(id);
        if (!data) { showToast('项目数据为空'); return; }
        const ok = await _tryMigrateToLs(id, data);
        if (!ok) showToast('迁移失败：localStorage 空间不足');
        renderProjectList();
    },
    
    captureCurrentData,
    createProject,
    setCurrentProjectId,
    getCurrentProjectId,
    saveCurrentToProject,
    switchProject,
    deleteProject,
    restoreData,
    loadProjectDataAsync,
    loadStore: loadProjectStore,
    saveStore: saveProjectStore,
};
/*window.PM = {
    open: openProjectManager,
    close: closeProjectManager,
    switch(id) {
        if (state._idbRestorePending) { showToast('正在从 IDB 恢复，请稍候'); return; }
        switchProject(id); renderProjectList();
    },
    remove(id) {
        if (state._idbRestorePending) { showToast('正在从 IDB 恢复，请稍候'); return; }
        deleteProject(id); renderProjectList();
    },
    duplicate(id) {
        if (state._idbRestorePending) { showToast('正在从 IDB 恢复，请稍候'); return; }
        duplicateProjectFromUI(id);
    },
    exportZip(id) { exportProjectZip(id); },
    sync() {
        if (state._idbRestorePending) return;   // ★ 恢复期间不写项目，防止空 state 覆盖
        saveCurrentToProject();
    },
    
    captureCurrentData,
    createProject,
    setCurrentProjectId,
    getCurrentProjectId,
    saveCurrentToProject,
    switchProject,
    deleteProject,
    restoreData,
    loadStore: loadProjectStore,
    saveStore: saveProjectStore,
};*/

})();