/**
 * 纯 Node 24 零依赖 RFC 6455 WebSocket 服务端实现。
 * 支持：握手验证、7/16/64-bit 帧长度、client mask 解码、分片重组、
 * 粘包/半包安全、ping/pong/close 控制帧与大包（上限 64MB）。
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

/** 编码服务端发出的 WebSocket 帧（服务端按 RFC 6455 不加 mask） */
export function encodeFrame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let header;

  if (len <= 125) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, data]);
}

/** 单个 WebSocket 连接封装 */
export class WsConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragChunks = [];
    this.fragSize = 0;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', (hadError) => this._markClosed(hadError ? 1006 : 1000, 'socket-close'));
    socket.on('end', () => this._markClosed(1000, 'socket-end'));
    socket.on('error', (err) => {
      if (!this.closed) {
        this.emit('error', err);
      }
      this._markClosed(1006, err?.message || 'socket-error');
    });
  }

  get readyState() {
    return this.closed ? 3 : 1;
  }

  sendText(text) {
    if (this.closed) return false;
    const payload = Buffer.from(String(text), 'utf8');
    return this._writeFrame(0x1, payload);
  }

  sendJson(obj) {
    return this.sendText(JSON.stringify(obj));
  }

  sendPing(payload = Buffer.alloc(0)) {
    if (this.closed) return false;
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    return this._writeFrame(0x9, buf);
  }

  sendPong(payload = Buffer.alloc(0)) {
    if (this.closed) return false;
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    return this._writeFrame(0xa, buf);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    try {
      const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this.socket.write(encodeFrame(0x8, payload));
    } catch {
      // 忽略关闭写入异常
    }
    try {
      this.socket.end();
    } catch {
      // 忽略
    }
    this._markClosed(code, reason);
  }

  terminate() {
    if (this.closed) return;
    try {
      this.socket.destroy();
    } catch {
      // 忽略
    }
    this._markClosed(1006, 'terminated');
  }

  _writeFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(opcode, payload));
      return true;
    } catch (err) {
      this.emit('error', err);
      this._markClosed(1006, err?.message || 'write-error');
      return false;
    }
  }

  _markClosed(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.fragSize = 0;
    this.emit('close', code, reason);
  }

  _onData(chunk) {
    if (this.closed || !chunk?.length) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (!this.closed && this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          this.close(1009, 'frame-too-large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.close(1009, 'frame-too-large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      // 拷贝 payload 避免持有大缓冲区引用
      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      this.buffer = this.buffer.subarray(totalLen);

      if (!masked) {
        // RFC 6455 规定客户端帧必须掩码
        this.close(1002, 'client-frame-must-be-masked');
        return;
      }

      for (let i = 0; i < payload.length; i += 1) {
        payload[i] ^= maskKey[i & 3];
      }

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    // 控制帧（0x8 close, 0x9 ping, 0xA pong）
    if (opcode === 0x8) {
      let code = 1000;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf8');
      }
      if (!this.closed) {
        try {
          const ack = Buffer.allocUnsafe(2);
          ack.writeUInt16BE(code, 0);
          this.socket.write(encodeFrame(0x8, ack));
          this.socket.end();
        } catch {
          // 忽略
        }
      }
      this._markClosed(code, reason);
      return;
    }

    if (opcode === 0x9) {
      this.sendPong(payload);
      this.emit('ping', payload);
      return;
    }

    if (opcode === 0xa) {
      this.emit('pong', payload);
      return;
    }

    // 数据帧与分片重组
    if (opcode === 0x0) {
      if (this.fragOpcode === null) {
        this.close(1002, 'unexpected-continuation');
        return;
      }
      this.fragSize += payload.length;
      if (this.fragSize > MAX_MESSAGE_BYTES) {
        this.close(1009, 'message-too-large');
        return;
      }
      this.fragChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragChunks, this.fragSize);
        const op = this.fragOpcode;
        this.fragOpcode = null;
        this.fragChunks = [];
        this.fragSize = 0;
        this._emitDataMessage(op, full);
      }
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragSize = payload.length;
        if (this.fragSize > MAX_MESSAGE_BYTES) {
          this.close(1009, 'message-too-large');
        }
        return;
      }
      this._emitDataMessage(opcode, payload);
      return;
    }

    this.close(1003, `unsupported-opcode-${opcode}`);
  }

  _emitDataMessage(opcode, buf) {
    if (opcode === 0x1) {
      this.emit('message', buf.toString('utf8'), false);
    } else {
      this.emit('message', buf, true);
    }
  }
}

/** 验证并执行 HTTP -> WebSocket Upgrade 握手 */
export function acceptWebSocketUpgrade(req, socket, head) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = String(req.headers['sec-websocket-key'] || '').trim();
  const version = String(req.headers['sec-websocket-version'] || '').trim();

  if (upgrade !== 'websocket' || !key || version !== '13') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }

  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n',
  ];
  socket.write(headers.join('\r\n'));

  const conn = new WsConnection(socket, req);
  if (head && head.length > 0) {
    conn._onData(head);
  }
  return conn;
}
