// ============ 自定义输出文件名 ============
function getOutputBaseName() {
    const custom = (state.outputFileName || '').trim();
    if (custom) return custom;
    return (state.level && state.level.name) || 'level';
}
window.getOutputBaseName = getOutputBaseName;
// 导出PNG
async function exportPNG() {
    const { w, l, h } = state.level.size;
    const baseName = getOutputBaseName();
    let exported = 0;

    // 收集需要导出的层
    const layersToExport = [];
    for (let z = 0; z < h; z++) {
        const layer = state.staticBlocks[z];
        let hasBlock = false;
        if (layer) {
            for (let y = 0; y < l; y++) {
                for (let x = 0; x < w; x++) {
                    if (layer[y] && layer[y][x]) { hasBlock = true; break; }
                }
                if (hasBlock) break;
            }
        }
        if (hasBlock) {
            layersToExport.push({ z, layer });
        }
    }

    if (layersToExport.length === 0) {
        showToast('当前关卡没有任何静态方块，无需导出');
        return;
    }

    // ★ Electron 环境下，先确定保存目录（只弹一次窗）
    let targetDir = '';
    if (typeof require !== 'undefined') {
        if (state.settings.useCustomExportDir && state.settings.customExportPath) {
            targetDir = state.settings.customExportPath;
        } else {
            const { ipcRenderer } = require('electron');
            const dir = await ipcRenderer.invoke('select-directory');
            if (!dir) return; // 用户取消
            targetDir = dir;
        }
    }

    showToast(`正在导出 ${layersToExport.length} 个PNG...`);

    // 循环生成并保存
    for (const item of layersToExport) {
        const { z, layer } = item;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = l;
        const ctx = canvas.getContext('2d');
        const imageData = ctx.createImageData(w, l);
        const data = imageData.data;

        for (let y = 0; y < l; y++) {
            for (let x = 0; x < w; x++) {
                const idx = (y * w + x) * 4;
                const block = layer && layer[y] && layer[y][x];
                if (block) {
                    data[idx] = block.r;
                    data[idx+1] = block.g;
                    data[idx+2] = block.b;
                    data[idx+3] = 255;
                } else {
                    data[idx] = 0;
                    data[idx+1] = 0;
                    data[idx+2] = 0;
                    data[idx+3] = 255;
                }
            }
        }
        ctx.putImageData(imageData, 0, 0);

        // 提取 Blob 并保存
        await new Promise((resolve) => {
            canvas.toBlob(async function(blob) {
                const filename = `${baseName}.${z}.png`;
                
                if (typeof require !== 'undefined' && targetDir) {
                    // ★ Electron 下直接静默保存到之前选好的目录
                    const { ipcRenderer } = require('electron');
                    const arrayBuffer = await blob.arrayBuffer();
                    await ipcRenderer.invoke('save-file', {
                        defaultName: filename,
                        customDir: targetDir,
                        buffer: Array.from(new Uint8Array(arrayBuffer))
                    });
                } else {
                    // 浏览器环境下依然走默认下载
                    downloadFile(blob, filename);
                }
                exported++;
                resolve();
            }, 'image/png');
        });
    }

    showToast(`已导出 ${exported} 个PNG文件`);
}

// 导出XML（含OtherCube, DarkCube）
function generateXMLString() {
	const lv = state.level;
	// ★ 只转义"裸 &"，保留 &#10; 这类实体引用原样输出
	const safeName = String(lv.name || '')
		.replace(/&(?!(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/g, '&amp;')
		.replace(/"/g, '&quot;');
	let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
	let levelAttrs = ` ID="${lv.id}" Name="${safeName}" TimeThresholds="${lv.timeThresholds.join(',')}"\n`;
	levelAttrs += `       Size="${lv.size.w}x${lv.size.l}x${lv.size.h}" SpawnPoint="${formatCoord(lv.spawn)}" ExitPoint="${formatCoord(lv.exit)}"\n`;
	levelAttrs += `       Theme="${lv.theme}" MusicJava="${lv.musicJava}" Music="${lv.music}" Zoom="${lv.zoom}"`;

	// 根据 state.levelUseAngle 输出
	if (state.levelUseAngle) {
		if (lv.angle !== undefined && lv.angle !== null && !isNaN(lv.angle)) {
			levelAttrs += ` Angle="${lv.angle}"`;
		}
	} else {
		if (lv.fov !== undefined && lv.fov !== null && !isNaN(lv.fov)) {
			levelAttrs += ` FieldOfView="${lv.fov}"`;
		}
	}
	if (state.levelUseModelTheme && 'modelTheme' in lv && lv.modelTheme !== null && lv.modelTheme !== undefined) {
    	levelAttrs += ` ModelTheme="${lv.modelTheme}"`;
    }

	xml += `<Level${levelAttrs}>\n`;

	// ===== 移动平台 =====
	state.movingPlatforms.forEach(m => {
        if (m._parentOtcube) return;
		let attrs = '';
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		if ('autoStart' in m) attrs += ` AutoStart="${m.autoStart}"`;
		if ('loopStartIndex' in m) attrs += ` LoopStartIndex="${m.loopStartIndex}"`;
		if ('fullBlock' in m) attrs += ` FullBlock="${m.fullBlock}"`;
		if (m.relatedTo) attrs += ` RelatedTo="${m.relatedTo}"`;
		if (m.offset) attrs += ` Offset="${m.offset}"`;
        // ★ Trace 相关
        if (m.trace) {
            attrs += ` Trace="true"`;
            if (m.traceMode) {
                attrs += ` TraceMode="${m.traceMode}"`;
            }
            if (m.traceLength !== undefined && m.traceLength !== null &&
                !isNaN(m.traceLength) && m.traceLength >= 0) {
                attrs += ` TraceLength="${m.traceLength}"`;
            }
        }
		xml += `  <MovingPlatform${attrs}>\n`;
		if (m.waypoints && (!m.relatedTo || (m.relatedTo && !m.hideWaypoints))) {
			m.waypoints.forEach(wp => {
				const exportZ = wp.z + 1;
				let wpAttrs = ` Position="${wp.x},${wp.y},${exportZ}"`;
				if ('travelTime' in wp) wpAttrs += ` TravelTime="${wp.travelTime}"`;
				if ('pauseTime' in wp) wpAttrs += ` PauseTime="${wp.pauseTime}"`;
				xml += `    <Waypoint${wpAttrs} />\n`;
			});
		} 
		xml += `  </MovingPlatform>\n`;
	});

	// ===== 掉落平台 =====
	state.fallingPlatforms.forEach(m => {
		let attrs = ` Position="${m.x},${m.y},${m.z+1}"`;
		if ('floatTime' in m) attrs += ` FloatTime="${m.floatTime}"`;
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <FallingPlatform${attrs} />\n`;
	});

	// ===== 棱柱 =====
	state.prisms.forEach(m => {
		let attrs = ` Position="${m.x},${m.y},${m.z}"`;
		if ('energy' in m) attrs += ` Energy="${m.energy}"`;
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <Prism${attrs} />\n`;
	});

	// ===== 尺寸调整器 =====
	state.resizers.forEach(m => {
		const tag = m.type === 'grow' ? 'ResizerGrow' : 'ResizerShrink';
		let attrs = ` Position="${m.x},${m.y},${m.z}"`;
		if ('visible' in m) attrs += ` Visible="${m.visible}"`;
		if ('radiusX' in m || 'radiusY' in m) {
			const rx = m.radiusX || 0;
			const ry = m.radiusY || 0;
			attrs += ` Radius="${rx},${ry}"`;
		}
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <${tag}${attrs} />\n`;
	});

	// ===== 撞击器 =====
	state.bumpers.forEach(m => {
		let attrs = ` Position="${m.x},${m.y},${m.z}"`;
		if ('enabled' in m) attrs += ` Enabled="${m.enabled}"`;
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <Bumper${attrs}>\n`;
		['north','east','south','west'].forEach(dir => {
			const d = m[dir];
			if (d && d.enabled) {
				const tag = dir.charAt(0).toUpperCase() + dir.slice(1);
				let dirAttrs = '';
				if ('startDelay' in d) dirAttrs += ` StartDelay="${d.startDelay}"`;
				if ('pulseRate' in d) dirAttrs += ` PulseRate="${d.pulseRate}"`;
				xml += `    <${tag}${dirAttrs} />\n`;
			}
		});
		xml += `  </Bumper>\n`;
	});

	// ===== 存档点 =====
	state.checkpoints.forEach(m => {
		let attrs = ` Position="${m.x},${m.y},${m.z}"`;
		if ('respawnZ' in m) attrs += ` RespawnZ="${m.respawnZ}"`;
		if ('radiusX' in m || 'radiusY' in m) {
			const rx = m.radiusX || 0;
			const ry = m.radiusY || 0;
			attrs += ` Radius="${rx},${ry}"`;
		}
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <Checkpoint${attrs} />\n`;
	});

	// ===== 相机触发 =====
	state.cameraTriggers.forEach(m => {
		let attrs = ` Position="${m.x},${m.y},${m.z}"`;
		if ('radiusX' in m || 'radiusY' in m) {
			const rx = m.radiusX || 0;
			const ry = m.radiusY || 0;
			attrs += ` Radius="${rx},${ry}"`;
		}
		if ('zoom' in m) attrs += ` Zoom="${m.zoom}"`;
		if ('useAngle' in m) {
			if (m.useAngle) {
				if ('angle' in m) attrs += ` Angle="${m.angle}"`;
			} else {
				if ('fov' in m) attrs += ` FieldOfView="${m.fov}"`;
			}
		} else {
			// 默认使用Angle
			if ('angle' in m) attrs += ` Angle="${m.angle}"`;
		}
		if ('startDelay' in m) attrs += ` StartDelay="${m.startDelay}"`;
		if ('duration' in m) attrs += ` Duration="${m.duration}"`;
		if ('singleUse' in m) attrs += ` SingleUse="${m.singleUse}"`;
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		xml += `  <CameraTrigger${attrs} />\n`;
	});

	// ===== 按钮 =====
	state.buttons.forEach(m => {
        if (m._parentOtcube) return;
		let attrs = '';
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		if ('visible' in m) {
			if (m.visible === null) attrs += ' Visible="null"';
			else attrs += ` Visible="${m.visible}"`;
		}
		if ('disableCount' in m) attrs += ` DisableCount="${m.disableCount}"`;
		if ('mode' in m) attrs += ` Mode="${m.mode}"`;
        if (m.movingPlatformID) {
            attrs += ` MovingPlatformID="${m.movingPlatformID}"`;
        } else {
            const px = (m.x === null || m.x === undefined) ? 0 : m.x;
            const py = (m.y === null || m.y === undefined) ? 0 : m.y;
            const pz = (m.z === null || m.z === undefined) ? 0 : m.z;
            attrs += ` Position="${px},${py},${pz}"`;
        }
		if (m.affectMoving) attrs += ` AffectMovingPlatforms="${m.affectMoving}"`;
		if (m.affectBumpers) attrs += ` AffectBumpers="${m.affectBumpers}"`;
		if (m.triggerAchievements) attrs += ` TriggerAchievements="${m.triggerAchievements}"`;
		if (m.affectButtons) attrs += ` AffectButtons="${m.affectButtons}"`;
		xml += `  <Button${attrs} />\n`;
	});

	// ===== 按钮序列 =====
	state.buttonSequences.forEach(m => {
		let attrs = '';
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		if ('sequenceInOrder' in m) attrs += ` SequenceInOrder="${m.sequenceInOrder}"`;
		if (m.affectMoving) attrs += ` AffectMovingPlatforms="${m.affectMoving}"`;
		if (m.affectBumpers) attrs += ` AffectBumpers="${m.affectBumpers}"`;
		if (m.triggerAchievements) attrs += ` TriggerAchievements="${m.triggerAchievements}"`;
		if (m.affectButtons) attrs += ` AffectButtons="${m.affectButtons}"`;
		xml += `  <ButtonSequence${attrs}>\n`;
		if (m.buttons && m.buttons.length) {
			m.buttons.forEach(btn => {
				let btnAttrs = '';
				if (btn.xmlId) btnAttrs += ` ID="${btn.xmlId}"`;
				if ('visible' in btn) {
					if (btn.visible === null) btnAttrs += ' Visible="null"';
					else btnAttrs += ` Visible="${btn.visible}"`;
				}
                if (btn.movingPlatformID) {
                    btnAttrs += ` MovingPlatformID="${btn.movingPlatformID}"`;
                } else if (btn.position) {
                    const px = (btn.position.x === null || btn.position.x === undefined) ? 0 : btn.position.x;
                    const py = (btn.position.y === null || btn.position.y === undefined) ? 0 : btn.position.y;
                    const pz = (btn.position.z === null || btn.position.z === undefined) ? 0 : btn.position.z;
                    btnAttrs += ` Position="${px},${py},${pz}"`;
                }
				xml += `    <Button${btnAttrs} />\n`;
			});
		}
		xml += `  </ButtonSequence>\n`;
	});

	// ===== OtherCube =====
	state.otherCubes.forEach(m => {
	    // ★ Hole 模式：编辑器 triggerX/Y/Z 是实际触发位置，XML PositionTrigger 需要 + moveDir
	    let ptx = m.triggerX, pty = m.triggerY, ptz = m.triggerZ;
	    if (m.mode === 'Hole') {
	        ptx += (m.moveDirX || 0);
	        pty += (m.moveDirY || 0);
	        ptz += (m.moveDirZ || 0);
	    }
	    let attrs = ` PositionTrigger="${ptx},${pty},${ptz}" PositionCube="${m.cubeX},${m.cubeY},${m.cubeZ}"`;
	    if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
	
	    const rx = m.radiusX || 0;
	    const ry = m.radiusY || 0;
	    if (rx > 0 || ry > 0) {
	        attrs += ` Radius="${rx},${ry}"`;
	    }
	
	    if ('mode' in m && m.mode !== 'AutoHide') attrs += ` Mode="${m.mode}"`;
	
	    // ★ MoveDirection 输出：和当前模式的默认值比较，不同才输出
	    const defMD = m.mode === 'MoveAway' ? { x: 0, y: -1, z: 0 }
	                : m.mode === 'Hole' ? { x: 0, y: 0, z: 1 }
	                : { x: 0, y: 0, z: 0 };
	    const dx = m.moveDirX || 0;
	    const dy = m.moveDirY ?? defMD.y;
	    const dz = m.moveDirZ || 0;
	    if (dx !== defMD.x || dy !== defMD.y || dz !== defMD.z) {
	        attrs += ` MoveDirection="${dx},${dy},${dz}"`;
	    }
	
	    if (m.movingBlockSync) attrs += ` MovingBlockSync="${m.movingBlockSync}"`;
	    xml += `  <OtherCube${attrs}>\n`;
        
        const subMPs = getSubMPs(m.id);
        const subBtns = getSubBtns(m.id);

        if (subMPs.length) {
            subMPs.forEach(sp => {
                let spAttrs = '';
                if (sp.xmlId) spAttrs += ` ID="${sp.xmlId}"`;
                if ('autoStart' in sp) spAttrs += ` AutoStart="${sp.autoStart}"`;
                if ('loopStartIndex' in sp) spAttrs += ` LoopStartIndex="${sp.loopStartIndex}"`;
                if ('fullBlock' in sp) spAttrs += ` FullBlock="${sp.fullBlock}"`;
                if (sp.waypoints && sp.waypoints.length > 0) {
                    xml += `    <MovingPlatform${spAttrs}>\n`;
                    sp.waypoints.forEach(wp => {
                        let wpAttrs = ` Position="${wp.x},${wp.y},${wp.z}"`;
                        if ('travelTime' in wp) wpAttrs += ` TravelTime="${wp.travelTime}"`;
                        if ('pauseTime' in wp) wpAttrs += ` PauseTime="${wp.pauseTime}"`;
                        xml += `      <Waypoint${wpAttrs} />\n`;
                    });
                    xml += `    </MovingPlatform>\n`;
                } else {
                    xml += `    <MovingPlatform${spAttrs}></MovingPlatform>\n`;
                }
            });
        }
        if (subBtns.length) {
            subBtns.forEach(sb => {
                let btnAttrs = '';
                if (sb.xmlId) btnAttrs += ` ID="${sb.xmlId}"`;
                if ('visible' in sb) {
                    if (sb.visible === null) btnAttrs += ' Visible="null"';
                    else btnAttrs += ` Visible="${sb.visible}"`;
                }
                if ('disableCount' in sb) btnAttrs += ` DisableCount="${sb.disableCount}"`;
                if ('mode' in sb) btnAttrs += ` Mode="${sb.mode}"`;
                if (sb.movingPlatformID) btnAttrs += ` MovingPlatformID="${sb.movingPlatformID}"`;
                else btnAttrs += ` Position="${sb.x ?? 0},${sb.y ?? 0},${sb.z ?? 0}"`;
                if (sb.affectMoving) btnAttrs += ` AffectMovingPlatforms="${sb.affectMoving}"`;
                if (sb.affectBumpers) btnAttrs += ` AffectBumpers="${sb.affectBumpers}"`;
                if (sb.triggerAchievements) btnAttrs += ` TriggerAchievements="${sb.triggerAchievements}"`;
                if (sb.affectButtons) btnAttrs += ` AffectButtons="${sb.affectButtons}"`;
                xml += `    <Button${btnAttrs} />\n`;
            });
        }
        
		if (m.keyEvents && m.keyEvents.length) {
			m.keyEvents.forEach(ke => {
				let keAttrs = '';
				if ('timeOffset' in ke) keAttrs += ` TimeOffset="${ke.timeOffset}"`;
				xml += `    <${ke.dir}${ke.type}${keAttrs} />\n`;
			});
		}
		xml += `  </OtherCube>\n`;
	});

	// ===== DarkCube =====
	state.darkCubes.forEach(m => {
		let attrs = ` PositionTrigger="${m.triggerX},${m.triggerY},${m.triggerZ}" PositionCube="${m.cubeX},${m.cubeY},${m.cubeZ}"`;
		if (m.xmlId) attrs += ` ID="${m.xmlId}"`;
		const rx = m.radiusX || 0;
		const ry = m.radiusY || 0;
		if (rx > 0 || ry > 0) {
			attrs += ` Radius="${rx},${ry}"`;
		}
		if (m.movingBlockSync) attrs += ` MovingBlockSync="${m.movingBlockSync}"`;
		xml += `  <DarkCube${attrs}>\n`;
		if (m.keyEvents && m.keyEvents.length) {
			m.keyEvents.forEach(ke => {
				let keAttrs = '';
				if ('timeOffset' in ke) keAttrs += ` TimeOffset="${ke.timeOffset}"`;
				xml += `    <${ke.dir}${ke.type}${keAttrs} />\n`;
			});
		}
		xml += `  </DarkCube>\n`;
	});

	state.unknownElements.forEach(unk => {
		xml += `  ${unk}\n`;
	});

	xml += `</Level>`;
	return xml;
}

function exportXML() {
	const xml = generateXMLString();
	const blob = new Blob([xml], { type: 'text/xml' });
	const baseName = getOutputBaseName();
	downloadFile(blob, `${baseName}.xml`);
	showToast(`XML 导出成功: ${baseName}.xml`);
}

// 加载XML+PNG（支持新元素）
async function loadXMLAndPNG(files) {
    // 兼容 FileList / 数组，快照为真数组，避免后续被清空
    files = Array.from(files);

    // ★ 导入全过程只记一次 undo —— 新方案：导入属于 macro 操作，直接清空栈
    const importPrevSuppressUndo = state._suppressUndo;
    state._suppressUndo = true;

    function _finishImport() {
        state._suppressUndo = importPrevSuppressUndo;
        state._undoStack = [];
        state._redoStack = [];

        if (typeof rebuildSpatialIndex === 'function') rebuildSpatialIndex();
        if (typeof _recalcStaticCounts === 'function') _recalcStaticCounts();     // ★ 新增
        if (typeof _markAllDirty === 'function') _markAllDirty();
        if (typeof window._markStatic3DDirty === 'function') window._markStatic3DDirty();  // ★ 新增

        // 3D 开着就立刻重绘
        if (typeof threeScene !== 'undefined' && threeScene) {
            if (typeof render3D === 'function') render3D();
        }
    _markMiniMapStale();
        saveCache();
    }

    if (!state._idCounters) state._idCounters = {};
    state.nextIdCounter = 1;
    state._idCounters = {};

    let xmlFile = null;
    const pngFiles = [];
    for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.xml')) {
            if (!xmlFile) xmlFile = f;
        } else if (lower.endsWith('.png')) {
            pngFiles.push(f);
        }
    }
    if (!xmlFile) {
        showToast('未找到XML文件');
        return;
    }

    // ★ 导入模式处理：勾选"新建项目"时先建一个空项目，把当前 state 指过去
    if (state.settings && state.settings.importNewProject) {
        if (!window.PM || !window.PM.createProject || !window.PM.setCurrentProjectId) {
            showToast('项目管理模块未加载，改为覆盖当前项目');
        } else {
            // 先把当前编辑内容存进"当前项目"，避免丢失
            if (window.PM.sync) window.PM.sync();

            const baseName = xmlFile.name.replace(/\.xml$/i, '');
            //const projName = prompt('新项目名：', baseName);
            const projName = await window.showCustomPrompt('新项目名：', baseName);
            if (projName === null) {
                // 用户取消 → 放弃导入
                showToast('已取消导入');
                return;
            }
            const finalName = projName.trim() || baseName;
            const pid = window.PM.createProject(finalName);
            window.PM.setCurrentProjectId(pid);
            showToast(`已创建项目：${finalName}`);

            // 清空编辑器状态，让后续 reader.onload 从干净状态开始
            const prevSuppressUI = state._suppressUI;
            const prevSuppressUndo = state._suppressUndo;
            state._suppressUI = true;
            state._suppressUndo = true;
            try {
                if (typeof newProject === 'function') {
                    // newProject 内部会调 saveCache，被 suppress 拦下
                    newProject();
                }
            } finally {
                state._suppressUI = prevSuppressUI;
                state._suppressUndo = prevSuppressUndo;
            }
            // newProject 里的 saveCache 被拦了，这里手动同步一次到新项目
            if (window.PM.sync) window.PM.sync();
        }
    }

	const xmlBaseName = xmlFile.name.replace(/\.xml$/i, '');
    state.outputFileName = xmlBaseName;   // 导入时用文件名作为输出名

	// 辅助：忽略大小写获取属性值
	function getAttrCaseInsensitive(el, attrName) {
		const attrs = el.attributes;
		for (let i = 0; i < attrs.length; i++) {
			if (attrs[i].name.toLowerCase() === attrName.toLowerCase()) {
				return attrs[i].value;
			}
		}
		return null;
	}
	// 辅助：获取所有子元素中标签名忽略大小写匹配的元素数组
	function getChildrenByTagNameIgnoreCase(parent, tagName) {
		return Array.from(parent.children).filter(el => el.tagName.toLowerCase() === tagName.toLowerCase());
	}
	// 辅助：获取第一个子元素中标签名忽略大小写匹配的元素
	function getChildByTagNameIgnoreCase(parent, tagName) {
		return Array.from(parent.children).find(el => el.tagName.toLowerCase() === tagName.toLowerCase());
	}

	const reader = new FileReader();
	reader.onload = async function(e) {
		try {
			const text = e.target.result;
			const parser = new DOMParser();
			const doc = parser.parseFromString(text, 'text/xml');
			// 忽略大小写查找 Level 元素
			let levelNode = null;
			for (let el of doc.children) {
				if (el.tagName && el.tagName.toLowerCase() === 'level') {
					levelNode = el;
					break;
				}
			}
			if (!levelNode) { showToast('未找到Level元素'); return; }

			// 替换原来的 getAttr
			function getAttrIgnoreCase(name, def) {
				const val = getAttrCaseInsensitive(levelNode, name);
				return val !== null ? val : def;
			}
			// 然后所有 getAttr(...) 替换为 getAttrIgnoreCase(...)
			const id = getAttrIgnoreCase('ID', '10001');
			const name = getAttrIgnoreCase('Name', 'MyLevel');
			const timeStr = getAttrIgnoreCase('TimeThresholds', '9,25,55,85,145');
			//const times = timeStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
            const times = timeStr.split(',').map(s => {
			    let v = parseInt(s.trim());
			    if (isNaN(v)) return NaN;
			    if (v < 0) v += 65536; // 如果XML里是无符号数被当成了负数，这里转回来
			    return Math.min(65535, Math.max(0, v));
			}).filter(n => !isNaN(n));
			if (times.length !== 5) { showToast('时间阈值格式错误'); return; }
			const sizeStr = getAttrIgnoreCase('Size', '10x10x3');
			const sizeParts = sizeStr.split('x').map(s => parseInt(s.trim()));
			if (sizeParts.length !== 3) { showToast('Size格式错误'); return; }
			const [w, l, h] = sizeParts;
			const spawnStr = getAttrIgnoreCase('SpawnPoint', '3,5,1');
			const spawn = parseCoord(spawnStr);
			if (!spawn) { showToast('SpawnPoint格式错误'); return; }
			const exitStr = getAttrIgnoreCase('ExitPoint', '7,5,1');
			const exit = parseCoord(exitStr);
			if (!exit) { showToast('ExitPoint格式错误'); return; }
            const themeV = parseInt(getAttrIgnoreCase('Theme', '0'));
            const theme = isNaN(themeV) ? 0 : clamp(themeV, 0, 3);

            const musicJavaV = parseInt(getAttrIgnoreCase('MusicJava', '0'));
            const musicJava = isNaN(musicJavaV) ? 0 : clamp(musicJavaV, 0, 11);

            const musicV = parseInt(getAttrIgnoreCase('Music', '6'));
            const music = isNaN(musicV) ? 6 : clamp(musicV, 0, 24);

            const zoomV = parseInt(getAttrIgnoreCase('Zoom', '-1'));
            const zoom = isNaN(zoomV) ? -1 : zoomV;
			// 读取 Angle 和 FieldOfView，不赋默认值
			let useAngle = false;
			let angleVal = undefined, fovVal = undefined;

			const angleAttr = getAttrCaseInsensitive(levelNode, 'Angle');
			const fovAttr = getAttrCaseInsensitive(levelNode, 'FieldOfView');

			if (angleAttr !== null) {
				useAngle = true;
				let v = parseInt(angleAttr);
				if (!isNaN(v)) angleVal = clamp(v, -184, 184);
			}
			if (fovAttr !== null) {
				let v = parseInt(fovAttr);
				if (!isNaN(v)) fovVal = clamp(v, 0, 184);
			}

			state.levelUseAngle = useAngle;
			if (angleVal !== undefined) state.level.angle = angleVal;
			else delete state.level.angle;
			if (fovVal !== undefined) state.level.fov = fovVal;
			else delete state.level.fov;
            const modelThemeAttr = getAttrCaseInsensitive(levelNode, 'ModelTheme');
            let modelThemeValue = null;
            let useModelTheme = false;
            if (modelThemeAttr !== null) {
            	const v = parseInt(modelThemeAttr);
            	if (!isNaN(v) && v >= 0) {
            		modelThemeValue = v;
            		useModelTheme = true;
            	}
            }
            
            state.levelUseModelTheme = useModelTheme;
            state.level.id = id;
            state.level.name = name;
            state.level.timeThresholds = times;
            state.level.size = { w, l, h };
            state.level.spawn = spawn;
            state.level.exit = exit;
            state.level.theme = theme;
            state.level.musicJava = musicJava;
            state.level.music = music;
            state.level.zoom = zoom;
            if (useModelTheme && modelThemeValue !== null) {
            	state.level.modelTheme = modelThemeValue;
            } else {
            	delete state.level.modelTheme;
            }

			updateCanvasRangeFromSize();
            // 原来的：newStatic[z] = Array.from(...) 直接全删掉，改成 const newStatic = {};
			const newStatic = {};
			/*for (let z = 0; z < h; z++) {
				newStatic[z] = Array.from({ length: l }, () => Array(w).fill(null));
			}*/
			state.staticBlocks = newStatic;

			// 重置所有元素
			state.movingPlatforms = [];
			state.fallingPlatforms = [];
			state.prisms = [];
			state.resizers = [];
			state.bumpers = [];
			state.checkpoints = [];
			state.cameraTriggers = [];
			state.buttons = [];
			state.buttonSequences = [];
			state.otherCubes = [];
			state.darkCubes = [];
			state.unknownElements = [];

			const children = levelNode.children;
			// ===== 替换 for (let child of children) 内部的全部代码 =====
			for (let child of children) {
				const tag = child.tagName.toLowerCase();
				try {
					if (tag === 'movingplatform') {
						const m = { id: generateInternalId('M'), waypoints: [] };
						const idVal = getAttrCaseInsensitive(child, 'ID');
						if (idVal !== null) m.xmlId = idVal;
						const autoStartVal = getAttrCaseInsensitive(child, 'AutoStart');
						if (autoStartVal !== null) m.autoStart = autoStartVal.toLowerCase() !== 'false';
						const loopVal = getAttrCaseInsensitive(child, 'LoopStartIndex');
						if (loopVal !== null) {
							let v = parseInt(loopVal);
							if (!isNaN(v)) m.loopStartIndex = v;
						}
						const fullVal = getAttrCaseInsensitive(child, 'FullBlock');
						if (fullVal !== null) m.fullBlock = fullVal.toLowerCase() !== 'false';
						const relatedVal = getAttrCaseInsensitive(child, 'RelatedTo');
						if (relatedVal !== null) m.relatedTo = relatedVal;
						const offsetVal = getAttrCaseInsensitive(child, 'Offset');
						if (offsetVal !== null) m.offset = offsetVal;
                        // ★ Trace
                        const traceVal = getAttrCaseInsensitive(child, 'Trace');
                        if (traceVal !== null) {
                            m.trace = String(traceVal).toLowerCase() === 'true';
                        }
                        const traceModeVal = getAttrCaseInsensitive(child, 'TraceMode');
                        if (traceModeVal !== null && traceModeVal !== '') {
                            m.traceMode = String(traceModeVal).toLowerCase();
                        }
                        const traceLengthVal = getAttrCaseInsensitive(child, 'TraceLength');
                        if (traceLengthVal !== null && traceLengthVal !== '') {
                            const v = parseInt(traceLengthVal, 10);
                            if (!isNaN(v)) m.traceLength = v;
                        }

						const wpNodes = getChildrenByTagNameIgnoreCase(child, 'Waypoint');
						wpNodes.forEach(wp => {
							const pStr = getAttrCaseInsensitive(wp, 'Position');
							if (!pStr) return;
							const p = parseCoord(pStr);
							if (!p) return;
							const waypoint = { x: p.x, y: p.y, z: p.z - 1 };
							const travelVal = getAttrCaseInsensitive(wp, 'TravelTime');
							if (travelVal !== null) waypoint.travelTime = parseInt(travelVal);
							const pauseVal = getAttrCaseInsensitive(wp, 'PauseTime');
							if (pauseVal !== null) waypoint.pauseTime = parseInt(pauseVal);
							m.waypoints.push(waypoint);
						});
						if (m.waypoints.length === 0) {
							m.waypoints.push({ x: 0, y: 0, z: 0, travelTime: 0, pauseTime: 0 });
						}
						const pos = getMovingPos(m);
						if (pos && typeof pos.x === 'number' && typeof pos.y === 'number' && typeof pos.z === 'number' && !isNaN(pos.x) && !isNaN(pos.y) && !isNaN(pos.z)) {
							state.movingPlatforms.push(m);
						}
					}
					else if (tag === 'fallingplatform') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const m = { id: generateInternalId('F') };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const floatVal = getAttrCaseInsensitive(child, 'FloatTime');
								if (floatVal !== null) m.floatTime = parseInt(floatVal);
								m.x = pos.x; m.y = pos.y; m.z = pos.z - 1;
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.fallingPlatforms.push(m);
								}
							}
						}
					}
					else if (tag === 'prism') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const m = { id: generateInternalId('P'), x: pos.x, y: pos.y, z: pos.z };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const energyVal = getAttrCaseInsensitive(child, 'Energy');
								if (energyVal !== null) m.energy = parseInt(energyVal);
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.prisms.push(m);
								}
							}
						}
					}
					else if (tag === 'resizergrow' || tag === 'resizershrink') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const type = tag === 'resizergrow' ? 'grow' : 'shrink';
								const m = { id: generateInternalId('R'), x: pos.x, y: pos.y, z: pos.z, type };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const visibleVal = getAttrCaseInsensitive(child, 'Visible');
								if (visibleVal !== null) m.visible = visibleVal.toLowerCase() !== 'false';
								const radiusVal = getAttrCaseInsensitive(child, 'Radius');
								if (radiusVal !== null) {
									const parts = radiusVal.split(',').map(s => parseInt(s.trim()));
									if (parts.length >= 2) {
										if (!isNaN(parts[0])) m.radiusX = parts[0];
										if (!isNaN(parts[1])) m.radiusY = parts[1];
									}
								}
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.resizers.push(m);
								}
							}
						}
					}
					else if (tag === 'bumper') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const m = { id: generateInternalId('B'), x: pos.x, y: pos.y, z: pos.z };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const enabledVal = getAttrCaseInsensitive(child, 'Enabled');
								if (enabledVal !== null) m.enabled = enabledVal.toLowerCase() !== 'false';
								['north','east','south','west'].forEach(d => {
									const sub = getChildByTagNameIgnoreCase(child, d);
									if (sub) {
										const dirObj = { enabled: true };
										const startVal = getAttrCaseInsensitive(sub, 'StartDelay');
										if (startVal !== null) dirObj.startDelay = parseInt(startVal);
										const pulseVal = getAttrCaseInsensitive(sub, 'PulseRate');
										if (pulseVal !== null) dirObj.pulseRate = parseInt(pulseVal);
										m[d] = dirObj;
									}
								});
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.bumpers.push(m);
								}
							}
						}
					}
					else if (tag === 'checkpoint') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const m = { id: generateInternalId('CP'), x: pos.x, y: pos.y, z: pos.z };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const respawnVal = getAttrCaseInsensitive(child, 'RespawnZ');
								if (respawnVal !== null) {
									let v = parseInt(respawnVal);
									if (!isNaN(v)) m.respawnZ = v;
								}
								const radiusVal = getAttrCaseInsensitive(child, 'Radius');
								if (radiusVal !== null) {
									const parts = radiusVal.split(',').map(s => parseInt(s.trim()));
									if (parts.length >= 2) {
										if (!isNaN(parts[0])) m.radiusX = parts[0];
										if (!isNaN(parts[1])) m.radiusY = parts[1];
									}
								}
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.checkpoints.push(m);
								}
							}
						}
					}
					else if (tag === 'cameratrigger') {
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							const pos = parseCoord(posStr);
							if (pos) {
								const m = { id: generateInternalId('CT'), x: pos.x, y: pos.y, z: pos.z };
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const radiusVal = getAttrCaseInsensitive(child, 'Radius');
								if (radiusVal !== null) {
									const parts = radiusVal.split(',').map(s => parseInt(s.trim()));
									if (parts.length >= 2) {
										if (!isNaN(parts[0])) m.radiusX = parts[0];
										if (!isNaN(parts[1])) m.radiusY = parts[1];
									}
								}
								const zoomVal = getAttrCaseInsensitive(child, 'Zoom');
								if (zoomVal !== null) m.zoom = parseInt(zoomVal);
								const angleVal = getAttrCaseInsensitive(child, 'Angle');
								const fovVal = getAttrCaseInsensitive(child, 'FieldOfView');
								if (angleVal !== null) {
									m.angle = parseInt(angleVal);
									m.useAngle = true;
								} else if (fovVal !== null) {
									m.fov = parseInt(fovVal);
									m.useAngle = false;
								}
								const startVal = getAttrCaseInsensitive(child, 'StartDelay');
								if (startVal !== null) m.startDelay = parseInt(startVal);
								const durVal = getAttrCaseInsensitive(child, 'Duration');
								if (durVal !== null) m.duration = parseInt(durVal);
								const singleVal = getAttrCaseInsensitive(child, 'SingleUse');
								if (singleVal !== null) m.singleUse = singleVal.toLowerCase() === 'true';
								if (typeof m.x === 'number' && typeof m.y === 'number' && typeof m.z === 'number' && !isNaN(m.x) && !isNaN(m.y) && !isNaN(m.z)) {
									state.cameraTriggers.push(m);
								}
							}
						}
					}
					else if (tag === 'button') {
						const m = { id: generateInternalId('Btn') };
						const idVal = getAttrCaseInsensitive(child, 'ID');
						if (idVal !== null) m.xmlId = idVal;
						const visibleVal = getAttrCaseInsensitive(child, 'Visible');
						if (visibleVal !== null) {
							const v = visibleVal.toLowerCase();
							if (v === 'null') m.visible = null;
							else m.visible = v !== 'false';
						}
						const disableVal = getAttrCaseInsensitive(child, 'DisableCount');
						if (disableVal !== null) m.disableCount = parseInt(disableVal);
						const modeVal = getAttrCaseInsensitive(child, 'Mode');
						if (modeVal !== null) {
							const modeLower = modeVal.toLowerCase();
							if (modeLower === 'toggle') m.mode = 'Toggle';
							else if (modeLower === 'stayup') m.mode = 'StayUp';
							else m.mode = 'StayDown';  // 默认
						}
						const mpIDVal = getAttrCaseInsensitive(child, 'MovingPlatformID');
						if (mpIDVal !== null) m.movingPlatformID = mpIDVal;
						m.affectMoving = getAttrCaseInsensitive(child, 'AffectMovingPlatforms') || '';
						m.affectBumpers = getAttrCaseInsensitive(child, 'AffectBumpers') || '';
						m.triggerAchievements = getAttrCaseInsensitive(child, 'TriggerAchievements') || '';
						m.affectButtons = getAttrCaseInsensitive(child, 'AffectButtons') || '';

						let pos = null;
						const posStr = getAttrCaseInsensitive(child, 'Position');
						if (posStr) {
							pos = parseCoord(posStr);
						}
                        let posValid = false;
						if (pos) {
                            // 对象存在，校验三个坐标全部为有效数字
                            posValid = typeof pos.x === "number" && typeof pos.y === "number" && typeof pos.z === "number"
                                && !isNaN(pos.x) && !isNaN(pos.y) && !isNaN(pos.z);
                        }
                        if(posValid){
							m.x = pos.x;
							m.y = pos.y;
							m.z = pos.z;
						} else {
							if (m.movingPlatformID) {
								// 有 MovingPlatformID，坐标用 null 表示无效，渲染时会优先使用 mpID
								m.x = null;
								m.y = null;
								m.z = null;
							} else {
								// 无 mpID，必须有坐标，设为默认 0
								m.x = 0;
								m.y = 0;
								m.z = 0;
							}
						}
						state.buttons.push(m);
					}
					else if (tag === 'buttonsequence') {
						const seq = {
							id: generateInternalId('BS'),
							buttons: []
						};
						const idVal = getAttrCaseInsensitive(child, 'ID');
						if (idVal !== null) seq.xmlId = idVal;
						const orderVal = getAttrCaseInsensitive(child, 'SequenceInOrder');
						if (orderVal !== null) seq.sequenceInOrder = orderVal.toLowerCase() === 'true';
						seq.affectMoving = getAttrCaseInsensitive(child, 'AffectMovingPlatforms') || '';
						seq.affectBumpers = getAttrCaseInsensitive(child, 'AffectBumpers') || '';
						seq.triggerAchievements = getAttrCaseInsensitive(child, 'TriggerAchievements') || '';
						seq.affectButtons = getAttrCaseInsensitive(child, 'AffectButtons') || '';

						const btnNodes = getChildrenByTagNameIgnoreCase(child, 'Button');
						btnNodes.forEach(btnNode => {
							const b = { id: generateInternalId('SB') };
							const idVal2 = getAttrCaseInsensitive(btnNode, 'ID');
							if (idVal2 !== null) b.xmlId = idVal2;
							const visibleVal2 = getAttrCaseInsensitive(btnNode, 'Visible');
							if (visibleVal2 !== null) {
								const v = visibleVal2.toLowerCase();
								if (v === 'null') b.visible = null;
								else b.visible = v !== 'false';
							}
							const posStr2 = getAttrCaseInsensitive(btnNode, 'Position');
                            const mpIDVal2 = getAttrCaseInsensitive(btnNode, 'MovingPlatformID');
							if (posStr2) {
								const p = parseCoord(posStr2);
                                if (p) {
                                    const pValid = typeof p.x === "number" && typeof p.y === "number" && typeof p.z === "number"
                                        && !isNaN(p.x) && !isNaN(p.y) && !isNaN(p.z);
                                    if (pValid) {
                                        b.position = { x: p.x, y: p.y, z: p.z };
                                    } else if (mpIDVal2 !== null) {
                                        b.position = { x: null, y: null, z: null };
                                    } else {
                                        b.position = { x: 0, y: 0, z: 0 }; // 解析出来NaN，直接写0
                                    }
                                }
							}
							if (mpIDVal2 !== null) b.movingPlatformID = mpIDVal2;
							seq.buttons.push(b);
						});
						state.buttonSequences.push(seq);
					}
					else if (tag === 'othercube') {
					    const triggerStr = getAttrCaseInsensitive(child, 'PositionTrigger');
					    const cubeStr = getAttrCaseInsensitive(child, 'PositionCube');
					    if (triggerStr && cubeStr) {
					        const trigger = parseCoord(triggerStr);
					        const cube = parseCoord(cubeStr);
					        if (trigger && cube) {
					            // ★ 1. 先读 Mode
					            const modeVal = getAttrCaseInsensitive(child, 'Mode');
					            let mode = 'AutoHide';
					            if (modeVal !== null) {
					                const modeLower = modeVal.toLowerCase();
					                if (modeLower === 'autohide') mode = 'AutoHide';
					                else if (modeLower === 'moveaway') mode = 'MoveAway';
					                else if (modeLower === 'hole') mode = 'Hole';
					            }
					
					            // ★ 2. 读 MoveDirection（缺省按模式默认）
					            const moveVal = getAttrCaseInsensitive(child, 'MoveDirection');
					            let mdX = 0, mdY = 0, mdZ = 0;
					            if (moveVal !== null) {
					                const parts = moveVal.split(',').map(s => parseInt(s.trim()));
					                if (parts.length >= 3) {
					                    if (!isNaN(parts[0])) mdX = parts[0];
					                    if (!isNaN(parts[1])) mdY = parts[1];
					                    if (!isNaN(parts[2])) mdZ = parts[2];
					                }
					            } else {
					                if (mode === 'MoveAway') { mdX = 0; mdY = -1; mdZ = 0; }
					                else if (mode === 'Hole') { mdX = 0; mdY = 0; mdZ = 1; }
					            }
					
					            // ★ 3. Hole 模式：编辑器 triggerX/Y/Z = XML PositionTrigger - moveDir
					            let tx = trigger.x, ty = trigger.y, tz = trigger.z;
					            if (mode === 'Hole') {
					                tx -= mdX; ty -= mdY; tz -= mdZ;
					            }
					
					            const m = {
					                id: generateInternalId('OC'),
					                triggerX: tx, triggerY: ty, triggerZ: tz,
					                cubeX: cube.x, cubeY: cube.y, cubeZ: cube.z,
					                mode,
					                moveDirX: mdX, moveDirY: mdY, moveDirZ: mdZ,
					                subMovingPlatforms: [],
					                subButtons: [],
					                keyEvents: []
					            };
					
					            const idVal = getAttrCaseInsensitive(child, 'ID');
					            if (idVal !== null) m.xmlId = idVal;
					            const radiusVal = getAttrCaseInsensitive(child, 'Radius');
					            if (radiusVal !== null) {
					                const parts = radiusVal.split(',').map(s => parseInt(s.trim()));
					                if (parts.length >= 2) {
					                    if (!isNaN(parts[0])) m.radiusX = parts[0];
					                    if (!isNaN(parts[1])) m.radiusY = parts[1];
					                }
					            }
					            const syncVal = getAttrCaseInsensitive(child, 'MovingBlockSync');
					            if (syncVal !== null) m.movingBlockSync = syncVal;
					
					            // ... 后面 subMovingPlatforms / subButtons / keyEvents 全部保持原样 ...

								// 子 MovingPlatform
								const subMPNodes = getChildrenByTagNameIgnoreCase(child, 'MovingPlatform');
								subMPNodes.forEach(mpNode => {
									const sp = {};
									const autoStartVal = getAttrCaseInsensitive(mpNode, 'AutoStart');
									if (autoStartVal !== null) sp.autoStart = autoStartVal.toLowerCase() !== 'false';
									const loopVal = getAttrCaseInsensitive(mpNode, 'LoopStartIndex');
									if (loopVal !== null) sp.loopStartIndex = parseInt(loopVal);
									const fullVal = getAttrCaseInsensitive(mpNode, 'FullBlock');
									if (fullVal !== null) sp.fullBlock = fullVal.toLowerCase() !== 'false';
									m.subMovingPlatforms.push(sp);
								});
								// 子 Button
								const subBtnNodes = getChildrenByTagNameIgnoreCase(child, 'Button');
								subBtnNodes.forEach(btnNode => {
									const sb = {};
									const visibleVal = getAttrCaseInsensitive(btnNode, 'Visible');
									if (visibleVal !== null) sb.visible = visibleVal.toLowerCase() !== 'false';
									const disableVal = getAttrCaseInsensitive(btnNode, 'DisableCount');
									if (disableVal !== null) sb.disableCount = parseInt(disableVal);
									const modeVal = getAttrCaseInsensitive(btnNode, 'Mode');
									if (modeVal !== null) sb.mode = modeVal;
									sb.affectMoving = getAttrCaseInsensitive(btnNode, 'AffectMovingPlatforms') || '';
									sb.affectBumpers = getAttrCaseInsensitive(btnNode, 'AffectBumpers') || '';
									sb.triggerAchievements = getAttrCaseInsensitive(btnNode, 'TriggerAchievements') || '';
									sb.affectButtons = getAttrCaseInsensitive(btnNode, 'AffectButtons') || '';
									m.subButtons.push(sb);
								});
								// KeyEvents
								for (let node of child.childNodes) {
									if (node.nodeType === 1) {
										const tagName = node.tagName;
										const match = tagName.match(/^(West|East|North|South)(Up|Down)$/i);
										if (match) {
											const dir = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
											const type = match[2].charAt(0).toUpperCase() + match[2].slice(1).toLowerCase();
											const ke = { dir, type };
											const timeVal = getAttrCaseInsensitive(node, 'TimeOffset');
											if (timeVal !== null) ke.timeOffset = parseInt(timeVal);
											m.keyEvents.push(ke);
										}
									}
								}
								if (typeof m.triggerX === 'number' && typeof m.triggerY === 'number' && typeof m.triggerZ === 'number' &&
									typeof m.cubeX === 'number' && typeof m.cubeY === 'number' && typeof m.cubeZ === 'number' &&
									!isNaN(m.triggerX) && !isNaN(m.triggerY) && !isNaN(m.triggerZ) &&
									!isNaN(m.cubeX) && !isNaN(m.cubeY) && !isNaN(m.cubeZ)) {
									state.otherCubes.push(m);
								}
							}
						}
					}
					else if (tag === 'darkcube') {
						const triggerStr = getAttrCaseInsensitive(child, 'PositionTrigger');
						const cubeStr = getAttrCaseInsensitive(child, 'PositionCube');
						if (triggerStr && cubeStr) {
							const trigger = parseCoord(triggerStr);
							const cube = parseCoord(cubeStr);
							if (trigger && cube) {
								const m = {
									id: generateInternalId('DC'),
									triggerX: trigger.x, triggerY: trigger.y, triggerZ: trigger.z,
									cubeX: cube.x, cubeY: cube.y, cubeZ: cube.z,
									keyEvents: []
								};
								const idVal = getAttrCaseInsensitive(child, 'ID');
								if (idVal !== null) m.xmlId = idVal;
								const radiusVal = getAttrCaseInsensitive(child, 'Radius');
								if (radiusVal !== null) {
									const parts = radiusVal.split(',').map(s => parseInt(s.trim()));
									if (parts.length >= 2) {
										if (!isNaN(parts[0])) m.radiusX = parts[0];
										if (!isNaN(parts[1])) m.radiusY = parts[1];
									}
								}
								const syncVal = getAttrCaseInsensitive(child, 'MovingBlockSync');
								if (syncVal !== null) m.movingBlockSync = syncVal;

								for (let node of child.childNodes) {
									if (node.nodeType === 1) {
										const tagName = node.tagName;
										const match = tagName.match(/^(West|East|North|South)(Up|Down)$/i);
										if (match) {
											const dir = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
											const type = match[2].charAt(0).toUpperCase() + match[2].slice(1).toLowerCase();
											const ke = { dir, type };
											const timeVal = getAttrCaseInsensitive(node, 'TimeOffset');
											if (timeVal !== null) ke.timeOffset = parseInt(timeVal);
											m.keyEvents.push(ke);
										}
									}
								}
								if (typeof m.triggerX === 'number' && typeof m.triggerY === 'number' && typeof m.triggerZ === 'number' &&
									typeof m.cubeX === 'number' && typeof m.cubeY === 'number' && typeof m.cubeZ === 'number' &&
									!isNaN(m.triggerX) && !isNaN(m.triggerY) && !isNaN(m.triggerZ) &&
									!isNaN(m.cubeX) && !isNaN(m.cubeY) && !isNaN(m.cubeZ)) {
									state.darkCubes.push(m);
								}	
							}
						}
					}
					else {
						state.unknownElements.push(child.outerHTML);
					}
				} catch (err) {
					state.unknownElements.push(child.outerHTML);
				}
			}

			syncLevelUI();
			if (state.currentLayer > h) state.currentLayer = h;
			layerInput.value = state.currentLayer;
			
			// 在 syncLevelUI(); 之后，requestRender() 之前
			if (threeScene) {
				clear3DScene();  // 清理旧3D场景并重新渲染
			}

			requestRender();
			updatePanel();
			updateElemList();
			updateStatus();
			uniInterface();
			showToast(`XML加载成功`);

			// PNG 加载逻辑（同之前）
			if (pngFiles.length === 0) {
                _finishImport();
				showToast('未找到PNG文件，可手动导入');
				return;
			}

			const pngMap = {};
			const safeXmlBaseName = xmlBaseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            // ★ 把 forEach 改成 for...of 循环
			for (const f of pngFiles) {
				const regex = new RegExp(`^${safeXmlBaseName}\\.(\\d+)\\.png$`, 'i');
				const match = f.name.match(regex);
				let layerNum = -1;
				if (match) {
					layerNum = parseInt(match[1]);
				} else {
                    // ★ 替换原生 prompt
					const layerStr = await window.showCustomPrompt(`无法识别 "${f.name}" 的层数，请输入层数 (0~${h-1})：`, '0');
					if (layerStr !== null) {
						const ln = parseInt(layerStr);
						if (!isNaN(ln) && ln >= 0 && ln < h) layerNum = ln;
					}
				}
				if (layerNum >= 0 && layerNum < h) {
					if (!pngMap[layerNum]) pngMap[layerNum] = [];
					pngMap[layerNum].push(f);
				}
			}

			let loadedCount = 0;
			const totalLayers = Object.keys(pngMap).length;
			if (totalLayers === 0) {
                _finishImport();
				showToast('没有可导入的PNG');
				return;
			}

            function checkAllPngDone() {
                if (loadedCount === totalLayers) {
                    if (typeof _recalcStaticCounts === 'function') _recalcStaticCounts();
                    if (typeof window._markStatic3DDirty === 'function') window._markStatic3DDirty();
                    requestRender();
                    updateStatus();
                    uniInterface();
                    _finishImport();
                }
            }

			for (const layerNum in pngMap) {
				const pngFile = pngMap[layerNum][0];
				const readerPng = new FileReader();

                readerPng.onerror = function () {
                    showToast(`图层${layerNum} PNG读取失败，文件损坏或无法解析`);
                    loadedCount++;
                    checkAllPngDone();
                };

				readerPng.onload = function(ev) {
					const img = new Image();

                    img.onerror = function () {
                        showToast(`图层${layerNum} PNG解码失败，不是合法图片`);
                        loadedCount++;
                        checkAllPngDone();
                    };

					img.onload = function() {
						const canvas = document.createElement('canvas');
						canvas.width = img.width;
						canvas.height = img.height;
						const ctx = canvas.getContext('2d');
						ctx.drawImage(img, 0, 0);
						const imageData = ctx.getImageData(0, 0, img.width, img.height);
						const data = imageData.data;
						const layer = state.staticBlocks[layerNum] || Array.from({ length: l },
							() => Array(w).fill(null));
						for (let y = 0; y < Math.min(l, img.height); y++) {
							for (let x = 0; x < Math.min(w, img.width); x++) {
								const idx = (y * img.width + x) * 4;
								const r = data[idx];
								const g = data[idx + 1];
								const b = data[idx + 2];
								if (r > 10 || g > 10 || b > 10) {
									layer[y][x] = { r, g, b };
								} else {
									layer[y][x] = null;
								}
							}
						}
						state.staticBlocks[layerNum] = layer;
						loadedCount++;
                        checkAllPngDone();
						if(loadedCount === totalLayers){
							showToast(`已导入 ${totalLayers} 层PNG (匹配基准: ${xmlBaseName})`);
						}
					};
					img.src = ev.target.result;
				};
				readerPng.readAsDataURL(pngFile);
			}

		} catch (err) {
            _finishImport();
			showToast('加载失败: ' + err.message);
		}
		updateLayerMax();
	};
	reader.readAsText(xmlFile);
}

function downloadFile(blob, filename) {
	// ★ 如果是在 Electron 环境，统一走 saveFileToDisk 的逻辑（支持自定义目录）
	if (typeof require !== 'undefined') {
		if (typeof saveFileToDisk === 'function') {
			saveFileToDisk(blob, filename, 'general');
			return;
		}
	}

	// 浏览器环境正常下载
	const useShare = !!(state.settings && state.settings.useShareDownload);
	if (useShare && navigator.share && navigator.canShare) {
		try {
			const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
			if (navigator.canShare({ files: [file] })) {
				navigator.share({ files: [file] }).catch(e => {});
				return;
			}
		} catch(e) {}
	}
	// 传统下载
	const link = document.createElement('a');
	link.href = URL.createObjectURL(blob);
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function exportZip() {
	const lv = state.level;
	const baseName = getOutputBaseName();
	const { w, l, h } = lv.size;
	const promises = [];

	// XML
	const xmlString = generateXMLString();
	const xmlBlob = new Blob([xmlString], { type: 'text/xml' });
	promises.push(Promise.resolve({ name: `${baseName}.xml`, blob: xmlBlob }));

	// PNG 各层
	for (let z = 0; z < h; z++) {
		const layer = state.staticBlocks[z] || Array.from({ length: l }, () => Array(w).fill(null));
		// 在 for (let z = 0; z < h; z++) 循环内，创建 canvas 前添加检查
		let hasBlock = false;
		for (let y = 0; y < l; y++) {
			for (let x = 0; x < w; x++) {
				if (layer[y] && layer[y][x]) { hasBlock = true; break; }
			}
			if (hasBlock) break;
		}
		if (!hasBlock) continue; // 跳过无方块层
		const canvas = document.createElement('canvas');
		canvas.width = w;
		canvas.height = l;
		const ctx = canvas.getContext('2d');
		const imageData = ctx.createImageData(w, l);
		const data = imageData.data;
		for (let y = 0; y < l; y++) {
			for (let x = 0; x < w; x++) {
				const idx = (y * w + x) * 4;
				const block = layer[y] && layer[y][x];
				if (block) {
					data[idx] = block.r;
					data[idx+1] = block.g;
					data[idx+2] = block.b;
					data[idx+3] = 255;
				} else {
					data[idx] = 0;
					data[idx+1] = 0;
					data[idx+2] = 0;
					data[idx+3] = 255;
				}
			}
		}
		ctx.putImageData(imageData, 0, 0);
		const promise = new Promise((resolve) => {
			canvas.toBlob(function(blob) {
				resolve({ name: `${baseName}.${z}.png`, blob: blob });
			}, 'image/png');
		});
		promises.push(promise);
	}

	Promise.all(promises).then((results) => {
		if (typeof JSZip === 'undefined') {
			showToast('JSZip库未加载，请检查网络');
			return;
		}
		const zip = new JSZip();
		results.forEach(item => {
			zip.file(item.name, item.blob);
		});
		zip.generateAsync({ type: 'blob' }).then(function(content) {
			downloadFile(content, `${baseName}.zip`);
		});
	}).catch(err => {
		showToast('导出ZIP失败: ' + err.message);
	});
}

async function loadFromZip(zipFile) {
    if (typeof JSZip === 'undefined') {
        showToast('JSZip 未加载，无法解析 ZIP');
        return;
    }
    
    // 新增：文件本身大小限制
    if (zipFile.size > 100 * 1024 * 1024) {
        showToast(`ZIP 超过 100MB，已拒绝`);
        return;
    }
    
    try {
        const zip = await JSZip.loadAsync(zipFile);
        const entries = Object.keys(zip.files).filter(name => !zip.files[name].dir);

        // 新增：条目数和解压总大小限制
        if (entries.length > 500) {
            showToast(`ZIP 内文件数 ${entries.length} 超过 500，可能是压缩炸弹，已拒绝`);
            return;
        }
        let totalUncompressed = 0;
        for (const name of entries) {
            const entry = zip.files[name];
            if (entry._data && entry._data.uncompressedSize) {
                totalUncompressed += entry._data.uncompressedSize;
                if (totalUncompressed > 500 * 1024 * 1024) {
                    showToast(`ZIP 解压后超过 500MB，可能是压缩炸弹，已拒绝`);
                    return;
                }
            }
        }

        // 找 XML
        const xmlEntry = entries.find(n => n.toLowerCase().endsWith('.xml'));
        if (!xmlEntry) {
            showToast('ZIP 中未找到 XML 文件');
            return;
        }
        const xmlText = await zip.files[xmlEntry].async('string');
        const xmlName = xmlEntry.split('/').pop();
        const xmlFile = new File([xmlText], xmlName, { type: 'text/xml' });

        // 找 PNG
        const pngEntries = entries.filter(n => n.toLowerCase().endsWith('.png'));
        const pngFiles = [];
        for (const name of pngEntries) {
            const blob = await zip.files[name].async('blob');
            const shortName = name.split('/').pop();
            pngFiles.push(new File([blob], shortName, { type: 'image/png' }));
        }

        const files = [xmlFile, ...pngFiles];
        loadXMLAndPNG(files);
    } catch (err) {
        showToast('ZIP 解析失败: ' + err.message);
        console.error(err);
    }
}

window.loadFromZip = loadFromZip;