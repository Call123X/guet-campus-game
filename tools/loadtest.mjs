// 用一个假客户端压测联机服务：验证握手、二进制协议、AOI、广播带宽
// 用法: node tools/loadtest.mjs [人数] [服务器地址]
const COUNT = Number(process.argv[2] || 20);
const URL = process.argv[3] || 'ws://127.0.0.1:8124/ws';

const sleep = ms => new Promise(r => setTimeout(r, ms));

let connected = 0, snapshots = 0, bytesIn = 0, errors = 0;
const seen = new Set();

function spawn(i) {
  return new Promise(resolve => {
    const ws = new WebSocket(URL);
    ws.binaryType = 'arraybuffer';
    let started = false;
    const t0 = Date.now();

    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', name: 'bot' + i }));
    };
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') {
        const m = JSON.parse(ev.data);
        if (m.t === 'welcome' && !started) {
          started = true;
          connected++;
          const id = m.id;
          // 每个 bot 站在校门附近，稍微散开
          const ox = 95 + (i % 20) * 3, oz = -480 + Math.floor(i / 20) * 3;
          const timer = setInterval(() => {
            const buf = new ArrayBuffer(18);
            const dv = new DataView(buf);
            dv.setUint8(0, 0x03);
            dv.setFloat32(1, ox + Math.sin(Date.now() / 900 + i) * 12, true);
            dv.setFloat32(5, 0, true);
            dv.setFloat32(9, oz + Math.cos(Date.now() / 900 + i) * 12, true);
            dv.setFloat32(13, Date.now() / 900 + i, true);
            dv.setUint8(17, 0);
            if (ws.readyState === 1) ws.send(buf);
          }, 66);
          setTimeout(() => { clearInterval(timer); ws.close(); resolve(); }, 5000);
        }
      } else {
        snapshots++;
        bytesIn += ev.data.byteLength;
        const dv = new DataView(ev.data);
        if (dv.getUint8(0) === 0x02) {
          const n = dv.getUint8(1);
          for (let k = 0; k < n; k++) seen.add(dv.getUint16(2 + k * 19, true));
        }
      }
    };
    ws.onerror = () => { errors++; resolve(); };
    ws.onclose = () => { if (!started) { errors++; resolve(); } };
    setTimeout(() => { try { ws.close(); } catch (e) {} resolve(); }, 14000);
  });
}

const t0 = Date.now();
await Promise.all(Array.from({ length: COUNT }, (_, i) => spawn(i)));
const secs = (Date.now() - t0) / 1000;

console.log(`客户端      ${COUNT} 个，连接成功 ${connected}，失败 ${errors}`);
console.log(`状态包      ${snapshots} 个，收了 ${(bytesIn / 1024 / 1024).toFixed(2)} MB`);
console.log(`服务端出口  ${(bytesIn / secs / 1024).toFixed(0)} KB/s ≈ ${(bytesIn * 8 / secs / 1e6).toFixed(2)} Mbps`);
console.log(`每个客户端  ${(bytesIn / Math.max(1, connected) / secs / 1024).toFixed(1)} KB/s`);
console.log(`看到过的人  ${seen.size} 个不同 id`);