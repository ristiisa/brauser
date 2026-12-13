// Minimal WebSocket server side (RFC 6455): text frames, ping/pong, close, fragmentation.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class WsConn extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this.frag = null;
    this.closed = false;
    socket.setNoDelay(true);
    socket.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this._parse(); });
    socket.on('close', () => this._closed('socket closed'));
    socket.on('error', (e) => this._closed('socket error ' + e.code));
    if (this.buf.length) setImmediate(() => this._parse());
  }

  _closed(why = '') {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', why);
  }

  _parse() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      const maskOff = off;
      if (masked) off += 4;
      if (b.length < off + len) return;
      let payload = b.subarray(off, off + len);
      if (masked) {
        const m = b.subarray(maskOff, maskOff + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
      }
      this.buf = b.subarray(off + len);
      if (op === 0x8) { const code = payload.length >= 2 ? payload.readUInt16BE(0) : ''; this._send(0x8, Buffer.alloc(0)); this.socket.end(); this._closed('close frame ' + code + ' ' + payload.subarray(2).toString()); return; }
      if (op === 0x9) { this._send(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2) this.frag = [payload];
      else if (op === 0x0 && this.frag) this.frag.push(payload);
      else continue;
      if (fin) {
        const msg = Buffer.concat(this.frag).toString('utf8');
        this.frag = null;
        this.emit('message', msg);
      }
    }
  }

  _send(op, data) {
    if (this.closed) return;
    const len = data.length;
    let hdr;
    if (len < 126) { hdr = Buffer.from([0x80 | op, len]); }
    else if (len < 65536) { hdr = Buffer.alloc(4); hdr[0] = 0x80 | op; hdr[1] = 126; hdr.writeUInt16BE(len, 2); }
    else { hdr = Buffer.alloc(10); hdr[0] = 0x80 | op; hdr[1] = 127; hdr.writeBigUInt64BE(BigInt(len), 2); }
    this.socket.write(Buffer.concat([hdr, data]));
  }

  send(text) { this._send(0x1, Buffer.from(text, 'utf8')); }
  close() { this._send(0x8, Buffer.alloc(0)); this.socket.end(); this._closed('closed by server'); }
}

export function acceptUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  return new WsConn(socket, head);
}
