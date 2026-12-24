// Optional: a local server that answers a POST with a streamed body (one line a second, ten lines), with CORS, no dependencies.
//   node stream-server.mjs        (listens on http://127.0.0.1:8787/stream)
import http from 'node:http';

http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Private-Network': 'true' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
  if (req.method !== 'POST' || req.url !== '/stream') { res.writeHead(404, cors).end('POST /stream only'); return; }
  req.resume();
  res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  let n = 0;
  const timer = setInterval(() => {
    res.write(`data: line ${++n}\n\n`);
    if (n === 10) { clearInterval(timer); res.end(); }
  }, 1000);
  res.on('close', () => clearInterval(timer));
}).listen(8787, '127.0.0.1', () => console.log('listening on http://127.0.0.1:8787/stream'));
