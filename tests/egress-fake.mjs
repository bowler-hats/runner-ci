// Stand-in of tests/egress-test.sh for the two services that give a connection its public address: one HTTPS server for both
// names. What each one answers is read at every request from /work/<name> (missing: the connection is cut without an answer;
// "hang": kept open, silent). The plain HTTP port plays a service of the local network behind the public address.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const tls = { key: fs.readFileSync('/work/key.pem'), cert: fs.readFileSync('/work/cert.pem') };
const answers = { cloudflare: '/work/www.cloudflare.com', amazon: '/work/checkip.amazonaws.com' };
https.createServer(tls, (req, res) => {
  let body;
  try { body = fs.readFileSync(req.headers.host === 'www.cloudflare.com' ? answers.cloudflare : answers.amazon, 'utf8'); } catch { req.socket.destroy(); return; }
  if (body.trim() === 'hang') return;
  res.writeHead(body.startsWith('500') ? 500 : 200, { 'content-type': 'text/plain' });
  res.end(body);
}).listen(443);
http.createServer((req, res) => {
  if (req.url === '/slow') { res.write('first\n'); setTimeout(() => res.end('last\n'), 12000); } else res.end('home\n');
}).listen(80);
