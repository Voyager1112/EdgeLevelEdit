const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, MenuItem } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
// 允许 V8 使用最多 4GB 的堆内存
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096');
let win = null;

// 强制把数据存到 exe 所在目录的 Data 文件夹
const exeDir = path.dirname(app.getPath('exe'));
const portableDataPath = path.join(exeDir, 'Editor_Data');
//process.env.ELECTRON_USER_DATA_PATH = portableDataPath;
const portableUserDataPath = path.join(exeDir, 'EdgeEditor_Data');
process.env.ELECTRON_USER_DATA_PATH = portableUserDataPath;
// 如果目录不存在则创建
if (!fs.existsSync(portableDataPath)) {
    fs.mkdirSync(portableDataPath, { recursive: true });
}
if (!fs.existsSync(portableUserDataPath)) {
    fs.mkdirSync(portableUserDataPath, { recursive: true });
}
// 覆盖 Electron 的默认数据路径（必须在 app.whenReady() 之前调用）
app.setPath('userData', portableDataPath);

// ============ 管理器配置路径（独立文件，不与主编辑器 WAL 混用） ============
const MANAGER_DATA_PATH = path.join(portableUserDataPath, 'manager_data.json');

// 首次继承主编辑器的夜间模式（只读快照，不碰 WAL 写入流程）
function _readMainEditorDarkMode() {
    try {
        const mainSnap = path.join(portableUserDataPath, 'localStorage.json');
        if (fs.existsSync(mainSnap)) {
            const snap = JSON.parse(fs.readFileSync(mainSnap, 'utf-8'));
            return snap['edgeEditorDarkMode'] === '1';
        }
    } catch (_) {}
    return false;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  
  win.setMenuBarVisibility(false);
  win.loadFile('index.html');

// 拦截 target="_blank" 打开的新窗口，给它放行 Node 环境
  win.webContents.setWindowOpenHandler(({ url }) => {
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: {
          nodeIntegration: true,
          contextIsolation: false
        }
      }
    };
  });

  // ★ 新增：处理右键菜单
  win.webContents.on('context-menu', (event, params) => {
    // 如果在输入框、文本域或可编辑区域，显示完整菜单
    if (params.isEditable) {
      const menu = new Menu();
      menu.append(new MenuItem({ label: '撤销', role: 'undo', enabled: params.editFlags.canUndo }));
      menu.append(new MenuItem({ label: '重做', role: 'redo', enabled: params.editFlags.canRedo }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut }));
      menu.append(new MenuItem({ label: '复制', role: 'copy', enabled: params.editFlags.canCopy }));
      menu.append(new MenuItem({ label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({ label: '全选', role: 'selectAll' }));
      
      menu.popup({ window: win });
      return;
    }
    
    // 如果只是选中了普通文本（非输入框），只提供复制功能
    if (params.selectionText && params.selectionText.trim() !== '') {
      const menu = new Menu();
      menu.append(new MenuItem({ label: '复制', role: 'copy' }));
      menu.popup({ window: win });
      return;
    }

    // 其他情况（右键点在空白处）可以不弹菜单，或者加个“检查”之类的调试项
  });

  win.on('closed', () => {
    win = null;
  });

}

// 用于记录管理器窗口
let managerWin = null;

// 打开管理器
ipcMain.on('open-manager', () => {
    if (managerWin) { managerWin.focus(); return; }
    managerWin = new BrowserWindow({
        width: 900, height: 750, title: 'EDGE 关卡管理器',
        webPreferences: { nodeIntegration: true, contextIsolation: false }
    });
    
    // 管理器窗口的右键菜单
    managerWin.webContents.on('context-menu', (event, params) => {
        if (params.isEditable) {
            const menu = new Menu();
            menu.append(new MenuItem({ label: '剪切', role: 'cut', enabled: params.editFlags.canCut }));
            menu.append(new MenuItem({ label: '复制', role: 'copy', enabled: params.editFlags.canCopy }));
            menu.append(new MenuItem({ label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste }));
            menu.append(new MenuItem({ type: 'separator' }));
            menu.append(new MenuItem({ label: '全选', role: 'selectAll' }));
            menu.popup({ window: managerWin });
        } else if (params.selectionText) {
            const menu = new Menu();
            menu.append(new MenuItem({ label: '复制', role: 'copy' }));
            menu.popup({ window: managerWin });
        }
    });
    
    managerWin.setMenuBarVisibility(false);
    managerWin.loadFile('./misc/level_manager.html');
    managerWin.on('closed', () => { managerWin = null; });
});

// 检查游戏目录合法性并返回 mapping 内容
ipcMain.handle('read-mapping', async (e, gameDir) => {
    const mappingPath = path.join(gameDir, 'levels', 'mapping.xml');
    if (!fs.existsSync(mappingPath)) return { success: false, msg: '未找到 mapping.xml' };
    try {
        return { success: true, content: fs.readFileSync(mappingPath, 'utf-8') };
    } catch (err) { return { success: false, msg: err.message }; }
});

// 保存 mapping 并清理/复制文件
ipcMain.handle('save-mapping', async (e, gameDir, content) => {
    const mappingPath = path.join(gameDir, 'levels', 'mapping.xml');
    try {
        fs.writeFileSync(mappingPath, content, 'utf-8');
        return { success: true };
    } catch (err) { return { success: false, msg: err.message }; }
});

// 在 main.js 的顶部引入 Buffer
// 之前已有的引用不需要动，把下面的 IPC 替换/新增进去

// 计算 ESO 文件名（与编译器完全一致的 CRC 算法）
const _CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    const poly = 0xEDB88320;
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? ((c >>> 1) ^ poly) : (c >>> 1);
        t[i] = c;
    }
    return t;
})();

function generateEsoName(filename) {
    let pureName = filename.replace(/\.(bin|eso)$/i, '');
    const bytes = Buffer.from(pureName, 'utf-8');
    let crc = 0;
    for (let i = bytes.length - 1; i >= 0; i--) {
        crc = (crc >>> 8) ^ _CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc >>> 0).toString(16).toUpperCase().padStart(8, '0') + '050DB82A' + '.eso';
}

// 读取 BIN 文件头部的关卡名和 ID（极快，仅读前几十字节）
ipcMain.handle('read-bin-metadata', async (e, binPath) => {
    try {
        if (!fs.existsSync(binPath)) return null;
        const fd = fs.openSync(binPath, 'r');
        const buf = Buffer.alloc(8);
        fs.readSync(fd, buf, 0, 8, 0);
        const levelId = buf.readInt32LE(0);
        const nameLen = buf.readInt32LE(4);
        
        // 防止长度异常
        if (nameLen < 0 || nameLen > 1024) {
            fs.closeSync(fd);
            return { levelId, name: '未知(解析异常)' };
        }

        const nameBuf = Buffer.alloc(nameLen);
        fs.readSync(fd, nameBuf, 0, nameLen, 8);
        fs.closeSync(fd);
        return { levelId, name: nameBuf.toString('utf-8') };
    } catch (err) {
        return null;
    }
});

// ★ 修改：删除物理文件（自动处理对应的 ESO 文件名）
ipcMain.handle('delete-level-files', async (e, gameDir, filename) => {
    try {
        const binPath = path.join(gameDir, 'levels', filename + '.bin');
        const esoName = generateEsoName(filename);
        const esoPath = path.join(gameDir, 'models', esoName);
        
        if (fs.existsSync(binPath)) fs.unlinkSync(binPath);
        if (fs.existsSync(esoPath)) fs.unlinkSync(esoPath);
        return { success: true };
    } catch (err) { return { success: false, msg: err.message }; }
});

// 从编辑器/管理器接收编译好的文件并保存到游戏目录
ipcMain.handle('install-level-to-game', async (e, gameDir, filename, binData, esoData) => {
    try {
        // 新增：拒绝路径穿越
        if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
            return { success: false, msg: '非法文件名' };
        }
        
        const binPath = path.join(gameDir, 'levels', filename + '.bin');
        const binDir = path.dirname(binPath);
        if (!fs.existsSync(binDir)) fs.mkdirSync(binDir, { recursive: true });
        fs.writeFileSync(binPath, Buffer.from(binData));
        
        if (esoData && esoData.length > 0) {
            // 使用计算出的正确 CRC 文件名
            const esoName = generateEsoName(filename);
            const esoPath = path.join(gameDir, 'models', esoName);
            const esoDir = path.dirname(esoPath);
            if (!fs.existsSync(esoDir)) fs.mkdirSync(esoDir, { recursive: true });
            fs.writeFileSync(esoPath, Buffer.from(esoData));
        }
        return { success: true };
    } catch (err) { return { success: false, msg: err.message }; }
});

// 读取 bin 文件并发送给主编辑器
ipcMain.handle('read-bin-file', async (e, gameDir, filename) => {
    try {
        const binPath = path.join(gameDir, 'levels', filename + '.bin');
        return { success: true, buffer: fs.readFileSync(binPath) };
    } catch (err) { return { success: false, msg: err.message }; }
});

// ============ 管理器配置读写（独立文件 manager_data.json） ============
ipcMain.handle('read-manager-data', async () => {
    try {
        if (fs.existsSync(MANAGER_DATA_PATH)) {
            const raw = fs.readFileSync(MANAGER_DATA_PATH, 'utf-8');
            const data = JSON.parse(raw);
            // 如果没设过夜间模式，从主编辑器快照继承
            if (data.darkMode === undefined) {
                data.darkMode = _readMainEditorDarkMode();
            }
            return data;
        }
        // 首次没有配置文件时，继承主编辑器的夜间模式
        return { darkMode: _readMainEditorDarkMode() };
    } catch (err) {
        console.error('[manager-data] 读取失败', err);
        return null;
    }
});

ipcMain.handle('write-manager-data', async (e, content) => {
    try {
        const dir = path.dirname(MANAGER_DATA_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(MANAGER_DATA_PATH, content, 'utf-8');
        return { success: true };
    } catch (err) {
        console.error('[manager-data] 写入失败', err);
        return { success: false, msg: err.message };
    }
});

// ============ 列出 levels 目录下所有 .bin 文件（用于"未列出"分组） ============
ipcMain.handle('list-level-files', async (e, gameDir) => {
    try {
        const levelsDir = path.join(gameDir, 'levels');
        if (!fs.existsSync(levelsDir)) return [];
        return fs.readdirSync(levelsDir)
            .filter(f => f.toLowerCase().endsWith('.bin'))
            .map(f => f.replace(/\.bin$/i, ''));
    } catch (err) {
        console.error('[list-level-files] 失败', err);
        return [];
    }
});

app.whenReady().then(() => {
  createWindow();
  
  // 拦截所有浏览器默认下载
  session.defaultSession.on('will-download', (event, item, webContents) => {
    const fs = require('fs');
    const path = require('path');
    
    // 获取当前 exe 所在目录
    const exeDir = path.dirname(app.getPath('exe'));
    const exportDir = path.join(exeDir, 'Export_Data');
    
    if (!fs.existsSync(exportDir)) {
      fs.mkdirSync(exportDir, { recursive: true });
    }

    const filename = item.getFilename();
    const savePath = path.join(exportDir, filename);
    
    // 强制设置保存路径
    item.setSavePath(savePath);
    
    item.once('done', (event, state) => {
      if (state === 'completed') {
        console.log(`✅ 文件已自动保存至: ${savePath}`);
        // ★ 新增：通知前端下载完成
        if (win && !win.isDestroyed()) {
          win.webContents.send('download-finished', filename, savePath);
        }
      }
    });
  });
  
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// 文件选择与保存 IPC
ipcMain.handle('select-directory', async (event) => {
  // ★ 修复：动态获取当前弹出请求的窗口作为父窗口
  const focusedWin = BrowserWindow.fromWebContents(event.sender) || win;
  const result = await dialog.showOpenDialog(focusedWin, { properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('select-file', async (event) => {
  const focusedWin = BrowserWindow.fromWebContents(event.sender) || win;
  const result = await dialog.showOpenDialog(focusedWin, { properties: ['openFile'] });
  return result.canceled ? null : result.filePaths[0];
});

// ★ 新增：打开本地文件夹
ipcMain.handle('open-folder', async (event, dirPath) => {
  if (!dirPath) return { success: false, msg: '路径为空' };
  const err = await shell.openPath(dirPath);
  return err ? { success: false, msg: err } : { success: true };
});
ipcMain.handle('save-file', async (event, { defaultName, customDir, buffer }) => {
  try {
    let filePath;
    if (customDir && fs.existsSync(customDir)) {
      filePath = path.join(customDir, path.basename(defaultName));
    } else {
      const parentWin = BrowserWindow.fromWebContents(event.sender) || win;
      const result = await dialog.showSaveDialog(parentWin, { defaultPath: defaultName });
      if (result.canceled) return { success: false, error: 'canceled' };
      filePath = result.filePath;
    }
    fs.writeFileSync(filePath, Buffer.from(buffer));
    return { success: true, path: filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.on('launch-game', async (event, exePath) => {
  shell.openPath(exePath);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});


// ★ 新增：启动外部 Python 录制器的 IPC
ipcMain.on('launch-python-recorder', (event) => {
    try {
        // 判断是否为打包环境，正确获取 exe 路径
        const isPackaged = app.isPackaged;
        // 开发环境在根目录，打包后一般放在 resources 里
        const exePath = isPackaged 
            ? path.join(process.resourcesPath, './misc/KeyEvent_recorder.exe') 
            : path.join(__dirname, './misc/KeyEvent_recorder.exe');

        // 启动外部程序
        spawn(exePath, [], { 
            detached: true, 
            stdio: 'ignore',
            cwd: path.dirname(exePath) // 确保它能在自己目录下找到所需文件
        }).unref();
        
        console.log('✅ Python 录制器已启动');
    } catch (err) {
        console.error('启动 Python 录制器失败:', err);
    }
});

// 编辑器 -> 管理器
ipcMain.on('push-level-to-manager', (e, filename, binData, esoData) => {
    if (!managerWin) ipcMain.emit('open-manager');

    const send = () => {
        // 每次发送前都做完整检查：对象存在、未被销毁、且 webContents 未被销毁
        if (managerWin && !managerWin.isDestroyed() && managerWin.webContents && !managerWin.webContents.isDestroyed()) {
            managerWin.focus();
            managerWin.webContents.send('install-from-editor', filename, binData, esoData);
        }
    };

    // ★ 核心修复：在访问 webContents 前，先确认 managerWin 依然有效
    if (managerWin && !managerWin.isDestroyed() && managerWin.webContents) {
        if (managerWin.webContents.isLoading()) {
            managerWin.webContents.once('did-finish-load', send);
        } else {
            send();
        }
    }
});

// 管理器 -> 编辑器 (反编译)
ipcMain.on('trigger-decompile-in-editor', (e, buffer, filename) => {
    if (win && !win.isDestroyed()) {
        win.focus();
        win.webContents.send('receive-decompile-request', Array.from(new Uint8Array(buffer)), filename);
    }
});