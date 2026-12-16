// Servidor local sin dependencias. Uso: node server.js  (o npm start)
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 8000, ROOT = __dirname;
const AUDIO = /\.(mp3|wav|ogg|m4a|aac|flac|webm|opus)$/i;
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.json':'application/json',
  '.mp3':'audio/mpeg', '.wav':'audio/wav', '.ogg':'audio/ogg', '.m4a':'audio/mp4', '.aac':'audio/aac', '.flac':'audio/flac',
  '.webm':'audio/webm', '.opus':'audio/ogg', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon' };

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

http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/sounds.json') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(scan(path.join(ROOT, 'sounds'))));
  }
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(ROOT, url));
  if (!file.startsWith(ROOT + path.sep) || /(^|[\\/])(server\.js|build-manifest\.js|\.)/.test(path.relative(ROOT, file)) && !file.includes(path.sep + 'sounds' + path.sep)) {
    res.writeHead(403); return res.end('403');
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('404'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const [a, b] = range.replace('bytes=', '').split('-'); const start = +a, end = b ? +b : st.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
}).listen(PORT, () => console.log(`Botonera en http://localhost:${PORT}`));
