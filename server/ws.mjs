// 极简 WebSocket 服务端实现（RFC 6455），不依赖任何第三方包。
// 只实现这个项目需要的部分：文本帧、二进制帧、ping/pong、close。
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class Socket extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.fragOp = 0;
    this.fragBufs = [];

    sock.on('data', d => this._onData(d));
    sock.on('close', () => this._dead());
    sock.on('error', () => this._dead());
  }

  _dead() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    // 一个 TCP 包里可能有好几帧，循环解
    for (;;) {
      const f = this._readFrame();
      if (!f) break;
      this._onFrame(f);
    }
  }

  _readFrame() {
    const b = this.buf;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const op = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;

    if (len === 126) {
      if (b.length < off + 2) return null;
      len = b.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (b.length < off + 8) return null;
      const big = b.readBigUInt64BE(off);
      if (big > 8n * 1024n * 1024n) { this.close(1009, 'too big'); return null; }
      len = Number(big);
      off += 8;
    }
    if (len > 8 * 1024 * 1024) { this.close(1009, 'too big'); return null; }

    let mask = null;
    if (masked) {
      if (b.length < off + 4) return null;
      mask = b.subarray(off, off + 4);
      off += 4;
    }
    if (b.length < off + len) return null;

    let payload = b.subarray(off, off + len);
    if (masked) {
      const p = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) p[i] = payload[i] ^ mask[i & 3];
      payload = p;
    } else {
      payload = Buffer.from(payload);
    }
    this.buf = b.subarray(off + len);
    return { fin, op, payload };
  }

  _onFrame({ fin, op, payload }) {
    if (op === 0x8) { this.close(1000); return; }
    if (op === 0x9) { this._send(0xa, payload); return; }   // ping → pong
    if (op === 0xa) { this.emit('pong'); return; }

    if (op === 0x0) {
      // 续帧
      this.fragBufs.push(payload);
      if (fin) {
        const all = Buffer.concat(this.fragBufs);
        this.fragBufs = [];
        this.emit(this.fragOp === 0x2 ? 'binary' : 'message', all);
      }
      return;
    }
    if (!fin) {
      this.fragOp = op;
      this.fragBufs = [payload];
      return;
    }
    this.emit(op === 0x2 ? 'binary' : 'message', payload);
  }

  _send(op, payload) {
    if (this.closed || !this.sock.writable) return;
    const len = payload.length;
    let head;
    if (len < 126) {
      head = Buffer.allocUnsafe(2);
      head[0] = 0x80 | op;
      head[1] = len;
    } else if (len < 65536) {
      head = Buffer.allocUnsafe(4);
      head[0] = 0x80 | op;
      head[1] = 126;
      head.writeUInt16BE(len, 2);
    } else {
      head = Buffer.allocUnsafe(10);
      head[0] = 0x80 | op;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.sock.write(Buffer.concat([head, payload]));
    } catch (e) {
      this._dead();
    }
  }

  send(data) {
    if (typeof data === 'string') this._send(0x1, Buffer.from(data, 'utf8'));
    else this._send(0x2, data);
  }

  /** 主动发一个 ping（浏览器会自动回 pong） */
  ping(payload = Buffer.alloc(0)) {
    if (this.closed) return;
    this._send(0x9, payload);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const b = Buffer.allocUnsafe(2 + Buffer.byteLength(reason));
    b.writeUInt16BE(code, 0);
    b.write(reason, 2);
    this._send(0x8, b);
    this.closed = true;
    try { this.sock.end(); } catch (e) { /* 忽略 */ }
    this.emit('close');
  }
}

/** 把一个 http upgrade 请求升级成 WebSocket */
export function attach(httpServer, onConnection) {
  httpServer.on('upgrade', (req, sock) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { sock.destroy(); return; }

    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sock.setNoDelay(true);
    onConnection(new Socket(sock), req);
  });
}