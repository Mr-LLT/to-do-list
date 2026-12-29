const { app, BrowserWindow, Tray, Menu, nativeImage, screen, ipcMain, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');

const COLLAPSED_WIDTH = 18;
const MIN_WIDTH = 260;
const MAX_WIDTH = 620;
const DEFAULT_WIDTH = 360;
const APP_URL = 'app://todo/index.html';
const UPDATE_URLS = [
  'https://mr-llt.github.io/to-do-list/index.html',
  'https://raw.githubusercontent.com/Mr-LLT/to-do-list/main/index.html'
];

// 固定使用 app:// 协议作为页面来源：同一来源下 localStorage 不随页面文件路径变化，
// 后台拉取到新的 index.html 后直接替换内容并刷新即可，无需重新打包安装。
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

let win = null;
let tray = null;
let snapping = false;
let isQuitting = false;
let saveTimer = null;
let servedHtml = '';
let pendingMigration = null;
let updateChecking = false;

let settings = {
  side: 'right',
  width: DEFAULT_WIDTH,
  collapsed: false,
  alwaysOnTop: true,
  startAtLogin: false,
  visible: true
};

function settingsPath(){
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadSettings(){
  try{
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const saved = JSON.parse(raw);
    if(saved && typeof saved === 'object'){
      if(saved.side === 'left' || saved.side === 'right') settings.side = saved.side;
      if(typeof saved.width === 'number' && isFinite(saved.width)) settings.width = saved.width;
      if(typeof saved.collapsed === 'boolean') settings.collapsed = saved.collapsed;
      if(typeof saved.alwaysOnTop === 'boolean') settings.alwaysOnTop = saved.alwaysOnTop;
      if(typeof saved.startAtLogin === 'boolean') settings.startAtLogin = saved.startAtLogin;
      if(typeof saved.visible === 'boolean') settings.visible = saved.visible;
    }
  }catch(e){}
}

function saveSettings(){
  if(saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(function(){
    try{
      fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
    }catch(e){}
  }, 200);
}

function cacheFilePath(){
  return path.join(app.getPath('userData'), 'web-cache', 'index.html');
}

function migrationMarkerPath(){
  return path.join(app.getPath('userData'), 'web-migration-v1.done');
}

function isValidPage(html){
  return typeof html === 'string' &&
    html.length > 12000 &&
    html.length < 3 * 1024 * 1024 &&
    html.indexOf('<title>待办清单</title>') !== -1 &&
    html.indexOf('workbuddy-todo-v1') !== -1 &&
    html.indexOf('id="new"') !== -1 &&
    html.trim().endsWith('</html>');
}

function preparePageContent(){
  let cached = '';
  try{
    cached = fs.readFileSync(cacheFilePath(), 'utf8');
  }catch(e){}
  if(isValidPage(cached)){
    servedHtml = cached;
    return;
  }
  try{
    servedHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  }catch(e){
    servedHtml = '';
  }
}

function saveCachedHtml(html){
  try{
    const file = cacheFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html, 'utf8');
  }catch(e){}
}

async function fetchLatestHtml(){
  for(let i = 0; i < UPDATE_URLS.length; i++){
    const ctrl = new AbortController();
    const timer = setTimeout(function(){ ctrl.abort(); }, i === 0 ? 6000 : 5000);
    try{
      const url = UPDATE_URLS[i] + (UPDATE_URLS[i].indexOf('?') === -1 ? '?' : '&') + 't=' + Date.now();
      const res = await net.fetch(url, {
        signal: ctrl.signal,
        headers: { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }
      });
      clearTimeout(timer);
      if(!res.ok) continue;
      const html = await res.text();
      if(isValidPage(html)) return html;
    }catch(e){
      clearTimeout(timer);
    }
  }
  return null;
}

async function checkForUpdates(){
  if(updateChecking) return;
  updateChecking = true;
  try{
    const latest = await fetchLatestHtml();
    if(!latest) return;
    if(latest.trim() === String(servedHtml || '').trim()) return;
    servedHtml = latest;
    saveCachedHtml(latest);
    if(win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()){
      win.webContents.reload();
    }
  }finally{
    updateChecking = false;
  }
}

function setupAppProtocol(){
  protocol.handle('app', function(request){
    try{
      const u = new URL(request.url);
      if(u.hostname === 'todo' && (u.pathname === '/' || u.pathname === '/index.html')){
        const html = isValidPage(servedHtml) ? servedHtml : '';
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
        });
      }
    }catch(e){}
    return new Response('Not found', { status: 404 });
  });
}

// 旧版桌面端使用 file:// 加载页面，localStorage 按文件路径隔离；
// 升级到 app:// 后首次启动时把旧来源的数据（待办、同步 Token 等）迁移过来。
async function collectLegacyStorage(){
  try{
    if(fs.existsSync(migrationMarkerPath())) return null;
  }catch(e){}
  const legacy = new BrowserWindow({
    show: false,
    width: 400,
    height: 300,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  try{
    await legacy.loadFile(path.join(__dirname, 'index.html'));
    const data = await legacy.webContents.executeJavaScript(
      '(function(){var out={};for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);out[k]=localStorage.getItem(k);}return out;})()'
    );
    return (data && typeof data === 'object') ? data : null;
  }catch(e){
    return null;
  }finally{
    if(!legacy.isDestroyed()) legacy.destroy();
  }
}

function clampWidth(value){
  const n = Math.round(Number(value) || DEFAULT_WIDTH);
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n));
}

function getArea(){
  if(win && !win.isDestroyed()){
    return screen.getDisplayMatching(win.getBounds()).workArea;
  }
  return screen.getPrimaryDisplay().workArea;
}

function boundsFor(side, width, collapsed, area){
  const a = area || getArea();
  const w = collapsed ? COLLAPSED_WIDTH : clampWidth(width);
  const x = side === 'left' ? a.x : a.x + a.width - w;
  return {
    x: Math.round(x),
    y: Math.round(a.y),
    width: Math.round(w),
    height: Math.round(a.height)
  };
}

function applyBounds(){
  if(!win || win.isDestroyed()) return;
  const target = boundsFor(settings.side, settings.width, settings.collapsed);
  const current = win.getBounds();
  if(current.x === target.x && current.y === target.y &&
     current.width === target.width && current.height === target.height){
    return;
  }
  snapping = true;
  win.setBounds(target, false);
  setTimeout(function(){ snapping = false; }, 300);
}

function sendCollapsedState(){
  if(win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()){
    win.webContents.send('set-collapsed', !!settings.collapsed);
  }
}

function updateTrayMenu(){
  if(!tray) return;
  const visible = win && !win.isDestroyed() && win.isVisible();
  const template = [
    { label: visible ? '隐藏窗口' : '显示窗口', click: toggleVisible },
    { label: settings.collapsed ? '展开待办栏' : '收起为侧边窄条', click: toggleCollapse },
    { type: 'separator' },
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: !!settings.alwaysOnTop,
      click: function(item){ setAlwaysOnTop(item.checked); }
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: !!settings.startAtLogin,
      click: function(item){ setStartAtLogin(item.checked); }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: function(){
        isQuitting = true;
        app.quit();
      }
    }
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function toggleVisible(){
  if(!win || win.isDestroyed()) return;
  if(win.isVisible()){
    win.hide();
  }else{
    win.show();
    if(!settings.collapsed) win.focus();
  }
  saveSettings();
  updateTrayMenu();
}

function toggleCollapse(){
  if(!win || win.isDestroyed()) return;
  if(!win.isVisible()) win.show();
  if(!settings.collapsed){
    settings.width = clampWidth(win.getBounds().width);
  }
  settings.collapsed = !settings.collapsed;
  if(settings.collapsed){
    applyBounds();
    win.setResizable(false);
    win.setMovable(false);
  }else{
    win.setResizable(true);
    win.setMovable(true);
    applyBounds();
    win.focus();
  }
  sendCollapsedState();
  saveSettings();
  updateTrayMenu();
}

function setAlwaysOnTop(enabled){
  settings.alwaysOnTop = !!enabled;
  if(win && !win.isDestroyed()){
    win.setAlwaysOnTop(settings.alwaysOnTop, 'floating');
  }
  saveSettings();
  updateTrayMenu();
}

function setStartAtLogin(enabled){
  settings.startAtLogin = !!enabled;
  try{
    if(app.isPackaged){
      app.setLoginItemSettings({ openAtLogin: settings.startAtLogin });
    }else{
      app.setLoginItemSettings({
        openAtLogin: settings.startAtLogin,
        path: process.execPath,
        args: [path.resolve(__dirname)]
      });
    }
  }catch(e){}
  saveSettings();
  updateTrayMenu();
}

function onMoved(){
  if(!win || win.isDestroyed() || snapping || settings.collapsed) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const center = b.x + b.width / 2;
  settings.side = center < area.x + area.width / 2 ? 'left' : 'right';
  settings.width = clampWidth(b.width);
  saveSettings();
  applyBounds();
}

function onResized(){
  if(!win || win.isDestroyed() || snapping || settings.collapsed) return;
  const b = win.getBounds();
  settings.width = clampWidth(b.width);
  saveSettings();
  applyBounds();
}

function createWindow(){
  const area = screen.getPrimaryDisplay().workArea;
  const initial = boundsFor(settings.side, settings.width, settings.collapsed, area);
  win = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    frame: false,
    title: '待办清单',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#f7f8fa',
    resizable: !settings.collapsed,
    movable: !settings.collapsed,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: settings.alwaysOnTop,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  win.setAlwaysOnTop(settings.alwaysOnTop, 'floating');
  win.loadURL(APP_URL);

  win.on('moved', onMoved);
  win.on('resized', onResized);
  win.on('show', updateTrayMenu);
  win.on('hide', updateTrayMenu);
  win.on('close', function(e){
    if(!isQuitting){
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', function(){ win = null; });

  if(settings.collapsed){
    win.setResizable(false);
    win.setMovable(false);
  }
}

function createTray(){
  const trayIconPath = path.join(__dirname, 'assets', 'tray.png');
  let image = nativeImage.createFromPath(trayIconPath);
  if(image.isEmpty()){
    image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  }
  tray = new Tray(image);
  tray.setToolTip('待办清单');
  tray.on('click', toggleVisible);
  tray.on('double-click', function(){
    if(!win || win.isDestroyed()) return;
    win.show();
    if(!settings.collapsed) win.focus();
  });
  updateTrayMenu();
}

const gotLock = app.requestSingleInstanceLock();
if(!gotLock){
  app.quit();
}else{
  app.on('second-instance', function(){
    if(!win || win.isDestroyed()) return;
    win.show();
    if(!settings.collapsed) win.focus();
  });

  app.whenReady().then(async function(){
    app.setAppUserModelId('com.mrllt.todo.sidebar');
    Menu.setApplicationMenu(null);
    loadSettings();

    preparePageContent();
    setupAppProtocol();

    ipcMain.on('toggle-collapse', function(){ toggleCollapse(); });
    ipcMain.on('renderer-ready', function(){ sendCollapsedState(); });
    ipcMain.on('get-migration-data', function(e){ e.returnValue = pendingMigration || null; });
    ipcMain.on('migration-applied', function(){
      pendingMigration = null;
      try{ fs.writeFileSync(migrationMarkerPath(), new Date().toISOString(), 'utf8'); }catch(e){}
    });

    pendingMigration = await collectLegacyStorage();

    createWindow();
    createTray();
    checkForUpdates();

    if(app.isPackaged){
      try{
        app.setLoginItemSettings({ openAtLogin: !!settings.startAtLogin });
      }catch(e){}
    }

    screen.on('display-metrics-changed', function(){
      if(settings.collapsed) applyBounds();
      else if(!snapping) applyBounds();
    });
    screen.on('display-added', function(){ if(!settings.collapsed) applyBounds(); });
    screen.on('display-removed', function(){ if(!settings.collapsed) applyBounds(); });
  });

  app.on('activate', function(){
    if(win && !win.isDestroyed()){
      win.show();
      if(!settings.collapsed) win.focus();
    }
  });

  app.on('before-quit', function(){
    isQuitting = true;
    if(saveTimer) clearTimeout(saveTimer);
    try{ fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8'); }catch(e){}
  });

  app.on('window-all-closed', function(e){
    // 窗口关闭后保留托盘常驻；通过托盘菜单「退出」才真正退出
    if(e && typeof e.preventDefault === 'function') e.preventDefault();
  });
}
