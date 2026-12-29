const { ipcRenderer } = require('electron');

// 首次从旧版 file:// 来源升级时，把旧来源的待办与同步配置写入 app:// 来源
function migrateLegacyData(){
  try{
    const data = ipcRenderer.sendSync('get-migration-data');
    if(!data || typeof data !== 'object') return;
    Object.keys(data).forEach(function(k){
      if(typeof data[k] === 'string' && localStorage.getItem(k) === null){
        localStorage.setItem(k, data[k]);
      }
    });
    ipcRenderer.send('migration-applied');
  }catch(e){}
}

if(location.protocol === 'app:'){
  migrateLegacyData();
}

function injectDesktopChrome(){
  if(document.getElementById('desktopChromeStyle')) return;

  const style = document.createElement('style');
  style.id = 'desktopChromeStyle';
  style.textContent = [
    'header{-webkit-app-region:drag;cursor:default;}',
    'button,input,.tabs,.viewbar,footer,.add{-webkit-app-region:no-drag;}',
    '#desktopCollapseBtn{position:fixed;top:6px;right:8px;z-index:99999;-webkit-app-region:no-drag;border:1px solid var(--line,#e8eaee);background:#fff;color:#8b919c;font-size:11px;line-height:1;padding:4px 8px;border-radius:6px;cursor:pointer;font-family:inherit;}',
    '#desktopCollapseBtn:hover{border-color:var(--accent,#3b6ef5);color:var(--accent,#3b6ef5);}',
    'body.collapsed .wrap{display:none !important;}',
    'body.collapsed #desktopCollapseBtn{display:none !important;}',
    '#desktopEdgeHandle{display:none;position:fixed;inset:0;background:#3b6ef5;color:#fff;font-size:12px;letter-spacing:2px;writing-mode:vertical-rl;text-orientation:upright;align-items:center;justify-content:center;cursor:pointer;user-select:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}',
    'body.collapsed #desktopEdgeHandle{display:flex;}',
    'body.collapsed{background:#3b6ef5 !important;overflow:hidden;}'
  ].join('\n');
  document.head.appendChild(style);

  const btn = document.createElement('button');
  btn.id = 'desktopCollapseBtn';
  btn.type = 'button';
  btn.textContent = '收起 ›';
  btn.title = '收起为侧边窄条';
  btn.addEventListener('click', function(){ ipcRenderer.send('toggle-collapse'); });
  document.body.appendChild(btn);

  const handle = document.createElement('div');
  handle.id = 'desktopEdgeHandle';
  handle.textContent = '待办';
  handle.title = '点击展开待办清单';
  handle.addEventListener('click', function(){ ipcRenderer.send('toggle-collapse'); });
  document.body.appendChild(handle);

  ipcRenderer.on('set-collapsed', function(ev, collapsed){
    document.body.classList.toggle('collapsed', !!collapsed);
  });
  document.body.classList.toggle('collapsed', document.body.dataset.collapsed === '1');

  ipcRenderer.send('renderer-ready');
}

if(document.readyState === 'loading'){
  document.addEventListener('DOMContentLoaded', injectDesktopChrome);
}else{
  injectDesktopChrome();
}
