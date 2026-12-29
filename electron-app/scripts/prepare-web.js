const fs = require('fs');
const path = require('path');

const rootIndex = path.join(__dirname, '..', '..', 'index.html');
const targetIndex = path.join(__dirname, '..', 'index.html');

if (fs.existsSync(rootIndex)) {
  fs.copyFileSync(rootIndex, targetIndex);
  console.log('synced index.html from project root');
} else if (!fs.existsSync(targetIndex)) {
  console.warn('root index.html not found and electron-app/index.html missing');
}
