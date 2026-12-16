// Genera sounds.json (para deploy estático). En local no hace falta: server.js lo arma solo.
const fs = require('fs'), path = require('path');
const AUDIO = /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i;
function scan(dir, rel = '') {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out = out.concat(scan(path.join(dir, e.name), r));
    else if (AUDIO.test(e.name)) out.push(r);
  }
  return out.sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
}
const files = scan('sounds');
fs.writeFileSync('sounds.json', JSON.stringify(files, null, 2));
console.log(files.length + ' audios en sounds.json');
