// Loopback test of the dial-out liveness deadline against a fake gateway. Starts no agent bundle and needs no permission.
//   node agent/macos/test/dialer-liveness.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'rdg-liveness-'));
const binary = join(work, 'harness');
let child, server;
const sockets = [];
const connections = [];
let output = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition, ms, what) {
  const end = Date.now() + ms;
  while (!condition()) { if (Date.now() > end) throw new Error(`timed out: ${what}\n${output}`); await sleep(20); }
}
function check(condition, what) { if (!condition) throw new Error(`failed: ${what}\n${output}`); console.log(`ok - ${what}`); }

function frame(opcode, payload) { return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]); }
const text = value => frame(1, Buffer.from(JSON.stringify(value)));

function accept(request, socket) {
  const key = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${key}\r\nSec-WebSocket-Protocol: rdg-device.v1\r\n\r\n`);
  const state = { socket, silent: false, holdPongs: false, pings: 0, messages: [] };
  connections.push(state); sockets.push(socket);
  let buffer = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', chunk => {
    if (state.silent) return; // a silent network drop: nothing is answered and the connection is never closed
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 6) {
      const opcode = buffer[0] & 15, length = buffer[1] & 127;
      if (length > 125 || buffer.length < 6 + length) break; // every message in this test is small
      const mask = buffer.subarray(2, 6);
      const payload = Buffer.from(buffer.subarray(6, 6 + length).map((byte, i) => byte ^ mask[i % 4]));
      buffer = buffer.subarray(6 + length);
      if (opcode === 9) { state.pings++; if (!state.holdPongs) socket.write(frame(10, payload)); continue; }
      if (opcode !== 1) continue;
      const message = JSON.parse(payload);
      state.messages.push(message.t);
      if (message.t === 'hello') socket.write(text({ t: 'challenge', nonce: randomBytes(24).toString('base64') }));
      if (message.t === 'proof') socket.write(text({ t: 'ready' }));
    }
  });
}

try {
  execFileSync('swiftc', ['-swift-version', '5', '-parse-as-library', join(here, '../Sources/Dialer.swift'), join(here, '../Sources/Liveness.swift'), join(here, '../Sources/Metrics.swift'),
    join(here, 'dialer-harness.swift'), '-o', binary], { stdio: 'inherit' });
  execFileSync(binary, [], { stdio: 'inherit' });
  server = createServer();
  server.on('upgrade', accept);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  child = spawn(binary, [`http://127.0.0.1:${server.address().port}`]);
  child.stderr.on('data', data => { output += data; });

  await until(() => connections[0]?.messages.includes('proof'), 5000, 'handshake');
  const first = connections[0];
  await sleep(5000); // more than three deadlines with nothing but pongs from the gateway
  check(first.pings >= 8 && connections.length === 1 && !output.includes('link down'), `healthy idle link stays up (${first.pings} pings answered)`);

  first.socket.write(text({ t: 'hello', v: 1, control: true, clipboard: false }));
  await until(() => output.includes('stub session started'), 2000, 'session start');
  await sleep(3000);
  check(!output.includes('released'), 'healthy quiet session stays up');

  // A slow viewer: pings wait behind undelivered video, and the gateway says on the free direction that it is reading.
  first.holdPongs = true;
  const held = first.pings;
  for (let n = 0; n < 8; n++) { first.socket.write(text({ t: 'alive' })); await sleep(500); }
  check(first.pings > held && connections.length === 1 && !output.includes('released'), 'delayed pongs with receipts from the gateway keep the session');

  first.silent = true;
  const dropped = Date.now();
  await until(() => output.includes('stub session released: LIVENESS_TIMEOUT'), 5000, 'release after silent drop');
  const took = Date.now() - dropped;
  check(took >= 900 && took <= 3000, `silent drop releases the session after ${took} ms (interval 500, timeout 1500)`);

  await until(() => connections[1]?.messages.includes('proof'), 8000, 'reconnect');
  await sleep(1000);
  check(connections[1].messages.join() === 'hello,proof', 'reconnects with backoff and replays nothing');
  check(output.split('stub session started').length === 2, 'no session is recreated');
} finally {
  child?.kill();
  sockets.forEach(socket => socket.destroy());
  server?.close();
  rmSync(work, { recursive: true, force: true });
}
