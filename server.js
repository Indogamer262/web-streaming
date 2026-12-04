const crypto = require('crypto');
const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const dotenv = require('dotenv');

const envPath = process.env.ENV_FILE
  ? path.resolve(process.env.ENV_FILE)
  : path.join(__dirname, '.env');
dotenv.config({ path: envPath });

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SHARE_PASSWORD = process.env.SHARE_PASSWORD || '';

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    port: PORT,
    hasActiveSharer: Boolean(activeSharer && activeSharer.readyState === WebSocket.OPEN),
    clientCount: clients.size
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/** @type {Map<string, WebSocket & { id: string, role: string | null, authorizedSharer: boolean, isAlive: boolean }>} */
const peers = new Map();
/** @type {Map<string, WebSocket & { id: string, role: string | null, authorizedSharer: boolean, isAlive: boolean }>} */
const clients = new Map();
/** @type {(WebSocket & { id: string, role: string | null, authorizedSharer: boolean, isAlive: boolean }) | null} */
let activeSharer = null;

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function verifyPassword(input) {
  if (!SHARE_PASSWORD) {
    return false;
  }
  if (typeof input !== 'string') {
    return false;
  }
  const expectedHash = crypto.createHash('sha256').update(SHARE_PASSWORD).digest();
  const actualHash = crypto.createHash('sha256').update(input).digest();
  return crypto.timingSafeEqual(expectedHash, actualHash);
}

function broadcastToClients(payload) {
  for (const clientWs of clients.values()) {
    sendJson(clientWs, payload);
  }
}

function hasLiveSharer() {
  return Boolean(activeSharer && activeSharer.readyState === WebSocket.OPEN);
}

function clearActiveSharer(notifyClients = true) {
  if (activeSharer) {
    activeSharer.role = null;
    activeSharer.authorizedSharer = false;
    activeSharer = null;
  }
  if (notifyClients) {
    broadcastToClients({ type: 'no-signal' });
  }
}

wss.on('connection', (ws) => {
  ws.id = crypto.randomUUID();
  ws.role = null;
  ws.authorizedSharer = false;
  ws.isAlive = true;
  peers.set(ws.id, ws);

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  sendJson(ws, {
    type: 'welcome',
    id: ws.id,
    hasActiveSharer: hasLiveSharer()
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') {
      return;
    }

    switch (msg.type) {
      case 'check-sharer-status': {
        sendJson(ws, {
          type: 'sharer-status',
          hasActiveSharer: hasLiveSharer(),
          passwordConfigured: Boolean(SHARE_PASSWORD)
        });
        break;
      }

      case 'join-client': {
        if (activeSharer && activeSharer.id === ws.id) {
          clearActiveSharer(true);
        }
        ws.authorizedSharer = false;
        ws.role = 'client';
        clients.set(ws.id, ws);

        if (hasLiveSharer()) {
          sendJson(ws, { type: 'sharer-available', sharerId: activeSharer.id });
          sendJson(activeSharer, { type: 'client-joined', clientId: ws.id });
        } else {
          sendJson(ws, { type: 'no-signal' });
        }
        break;
      }

      case 'leave-role': {
        clients.delete(ws.id);
        if (activeSharer && activeSharer.id === ws.id) {
          clearActiveSharer(true);
        } else if (ws.role === 'client' && hasLiveSharer()) {
          sendJson(activeSharer, { type: 'client-left', clientId: ws.id });
        }
        ws.role = null;
        ws.authorizedSharer = false;
        break;
      }

      case 'authorize-sharer': {
        if (!SHARE_PASSWORD) {
          sendJson(ws, {
            type: 'sharer-auth-result',
            ok: false,
            reason: 'no-password-configured',
            message: 'SHARE_PASSWORD belum diatur di file .env server.'
          });
          break;
        }

        if (!verifyPassword(msg.password)) {
          sendJson(ws, {
            type: 'sharer-auth-result',
            ok: false,
            reason: 'invalid-password',
            message: 'Password salah.'
          });
          break;
        }

        const conflict = hasLiveSharer() && activeSharer.id !== ws.id;
        if (conflict && !msg.takeover) {
          sendJson(ws, {
            type: 'sharer-auth-result',
            ok: false,
            reason: 'sharer-exists',
            message: 'Sudah ada perangkat lain yang sedang melakukan share screen.'
          });
          break;
        }

        if (conflict && msg.takeover) {
          const previousSharer = activeSharer;
          sendJson(previousSharer, {
            type: 'taken-over',
            message: 'Stream anda telah diambil alih oleh perangkat lain'
          });
          clearActiveSharer(true);
        }

        ws.authorizedSharer = true;
        sendJson(ws, { type: 'sharer-auth-result', ok: true });
        break;
      }

      case 'start-sharer': {
        if (!ws.authorizedSharer) {
          sendJson(ws, {
            type: 'sharer-error',
            message: 'Otorisasi sharer diperlukan.'
          });
          break;
        }

        if (hasLiveSharer() && activeSharer.id !== ws.id) {
          sendJson(ws, {
            type: 'sharer-conflict',
            message: 'Sudah ada perangkat lain yang sedang melakukan share screen.'
          });
          break;
        }

        clients.delete(ws.id);
        ws.role = 'sharer';
        activeSharer = ws;

        sendJson(ws, {
          type: 'sharer-started',
          clients: Array.from(clients.keys())
        });
        break;
      }

      case 'stop-sharer': {
        if (activeSharer && activeSharer.id === ws.id) {
          clearActiveSharer(true);
        }
        ws.authorizedSharer = false;
        break;
      }

      case 'signal': {
        if (typeof msg.targetId !== 'string' || !msg.data) {
          return;
        }
        const target = peers.get(msg.targetId);
        if (target && target.readyState === WebSocket.OPEN) {
          sendJson(target, {
            type: 'signal',
            senderId: ws.id,
            data: msg.data
          });
        }
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    peers.delete(ws.id);
    const wasClient = clients.delete(ws.id);

    if (activeSharer && activeSharer.id === ws.id) {
      clearActiveSharer(true);
    } else if (wasClient && hasLiveSharer()) {
      sendJson(activeSharer, { type: 'client-left', clientId: ws.id });
    }
  });
});

// Terminate stale/unresponsive WebSocket connections every 30s
const heartbeatInterval = setInterval(() => {
  for (const ws of peers.values()) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

wss.on('close', () => {
  clearInterval(heartbeatInterval);
});

server.listen(PORT, HOST, () => {
  console.log(`[web-streaming] Server berjalan di http://${HOST}:${PORT}`);
  if (!SHARE_PASSWORD) {
    console.warn('[web-streaming] PERINGATAN: SHARE_PASSWORD kosong di .env! Fitur share screen dinonaktifkan sampai SHARE_PASSWORD diisi.');
  }
});
