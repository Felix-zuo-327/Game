import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { avalonGameAdapter } from '../src/games/avalon/engine.js';
import { isCommandMessage, isHelloMessage, PROTOCOL_VERSION, parseMessage, serializeMessage } from './protocol.js';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_STATIC_BYTES = 2 * 1024 * 1024;
const CAPABILITY_TTL_MS = 24 * 60 * 60 * 1000;
const DISCONNECT_GRACE_MS = 10 * 60 * 1000;
const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const LOBBY_TTL_MS = 30 * 60 * 1000;
const ACTIVE_TTL_MS = 30 * 60 * 1000;
const PHASE_TIMEOUT_MS = 60 * 1000;
const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../dist/', import.meta.url));

const MIME_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
});

class HttpError extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function error(status, code, retryAfter) {
  return new HttpError(status, code, retryAfter);
}

function capabilityDigest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function digestMatches(left, right) {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function makeCapability() {
  return randomBytes(32).toString('base64url');
}

function displayName(value) {
  if (typeof value !== 'string') throw error(400, 'invalid_request');
  const name = value.trim();
  if (name.length < 1 || name.length > 40 || /[\u0000-\u001f\u007f]/u.test(name)) throw error(400, 'invalid_request');
  return name;
}

function isPrivateIPv4(host) {
  if (host === '0.0.0.0' || host === '127.0.0.1' || host === 'localhost') return true;
  const pieces = host.split('.').map(Number);
  if (pieces.length !== 4 || pieces.some((piece) => !Number.isInteger(piece) || piece < 0 || piece > 255)) return false;
  return pieces[0] === 10 || (pieces[0] === 172 && pieces[1] >= 16 && pieces[1] <= 31) ||
    (pieces[0] === 192 && pieces[1] === 168) || pieces[0] === 169 && pieces[1] === 254 || pieces[0] === 127;
}

function assertBindHost(host, explicit) {
  if (host === '::1' || host === 'localhost') return;
  if (host.includes(':') || !isPrivateIPv4(host)) throw new Error('HOST must be a loopback or private IPv4 address');
  if (!explicit && host !== '127.0.0.1') throw new Error('The default host is 127.0.0.1');
}

function windowRateLimit(map, key, limit, durationMs, now = Date.now()) {
  const prior = map.get(key) ?? [];
  const active = prior.filter((timestamp) => timestamp > now - durationMs);
  if (active.length >= limit) {
    map.set(key, active);
    throw error(429, 'rate_limited', Math.max(1, Math.ceil((active[0] + durationMs - now) / 1000)));
  }
  active.push(now);
  map.set(key, active);
}

function capabilityRateLimit(map, key, now = Date.now()) {
  const bucket = map.get(key) ?? { tokens: 40, updatedAt: now };
  bucket.tokens = Math.min(40, bucket.tokens + ((now - bucket.updatedAt) * 20) / 1000);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) {
    map.set(key, bucket);
    throw error(429, 'rate_limited', 1);
  }
  bucket.tokens -= 1;
  map.set(key, bucket);
}

function publicRoom(room) {
  return {
    roomId: room.data.roomId,
    roomCode: room.data.roomCode,
    gameId: room.data.gameId,
    gameVersion: room.data.gameVersion,
    targetPlayerCount: room.data.targetPlayerCount,
    status: room.data.status,
    hostPlayerId: room.data.hostPlayerId,
    seq: room.data.seq,
    stateVersion: room.data.stateVersion,
    players: room.data.players.filter((player) => !player.removed).map(({ id, name, ready, online }) => ({ id, name, ready, online })),
    game: room.data.game ? avalonGameAdapter.getPublicState(room.data.game) : null,
  };
}

function playerProjection(room, playerId) {
  const player = room.data.players.find((entry) => entry.id === playerId && !entry.removed);
  return {
    playerId,
    seat: player ? { id: player.id, name: player.name, ready: player.ready, online: player.online } : null,
    role: room.data.game && room.data.game.roles[playerId] ? avalonGameAdapter.getPlayerState(room.data.game, playerId) : null,
    publicState: publicRoom(room).game,
  };
}

function serializableRoom(data) {
  return structuredClone(data);
}

function isIncompleteJsonObject(text) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const character of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{' || character === '[') depth += 1;
    else if (character === '}' || character === ']') depth -= 1;
  }
  const last = text.trimEnd().at(-1);
  return inString || depth > 0 || last === ':' || last === ',';
}

function makeRoomRuntime(data, logHandle, logFilename, events = []) {
  return {
    data, events, logHandle, logFilename, paused: false, queue: Promise.resolve(),
    sockets: new Map(), disconnectTimers: new Map(), deadlineTimer: null, idempotency: new Map(),
  };
}

function initialRoom({ roomId, roomCode, targetPlayerCount, player, createdAt }) {
  return {
    roomId, roomCode, gameId: 'avalon', gameVersion: avalonGameAdapter.version, targetPlayerCount,
    status: 'lobby', hostPlayerId: player.id, players: [player], game: null, seq: 0, stateVersion: 0,
    createdAt, lastActivityAt: createdAt, phaseStartedAt: null, phaseDeadlineAt: null, tombstoneAt: null,
  };
}

function parseJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        if (!exceeded) {
          exceeded = true;
          reject(error(413, 'body_too_large'));
        }
        return;
      }
      if (exceeded) return;
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (exceeded) return;
      if (size === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(error(400, 'invalid_json'));
        resolve(parsed);
      } catch {
        reject(error(400, 'invalid_json'));
      }
    });
    request.on('error', () => reject(error(400, 'invalid_json')));
  });
}

function sendJson(response, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, ...headers });
  response.end(body);
}

function sendError(response, failure) {
  const status = failure instanceof HttpError ? failure.status : 500;
  const code = failure instanceof HttpError ? failure.code : 'internal_error';
  const headers = failure instanceof HttpError && failure.retryAfter ? { 'retry-after': String(failure.retryAfter) } : {};
  sendJson(response, status, { error: { code } }, headers);
}

function roomSnapshot(room) {
  return { seq: room.data.seq, stateVersion: room.data.stateVersion, publicState: publicRoom(room), paused: room.paused };
}

function toEventRecord(room, draft, action, actorId, commandId, result = {}) {
  const occurredAt = new Date().toISOString();
  if (draft.status === 'active' && draft.game?.phase === 'complete') draft.status = 'complete';
  const phaseChanged = draft.status === 'active' && (room.data.status !== 'active' ||
    room.data.game?.phase !== draft.game?.phase || room.data.game?.quest !== draft.game?.quest);
  draft.seq += 1;
  draft.stateVersion += 1;
  if (!['server_shutdown', 'recovery_complete', 'recovery_started', 'room.player_offline', 'room.player_online'].includes(action)) {
    draft.lastActivityAt = occurredAt;
  }
  if (phaseChanged) {
    draft.phaseStartedAt = occurredAt;
    draft.phaseDeadlineAt = new Date(Date.now() + PHASE_TIMEOUT_MS).toISOString();
  }
  if (draft.status === 'complete' && !draft.completedAt) {
    draft.completedAt = occurredAt;
  }
  if (draft.status !== 'active') draft.phaseDeadlineAt = null;
  const publicEvent = {
    type: 'event', seq: draft.seq, stateVersion: draft.stateVersion, roomId: draft.roomId,
    action, actorId: actorId ?? null, publicState: { ...publicRoom({ data: draft }) },
  };
  const projections = Object.fromEntries(draft.players.filter((player) => !player.removed).map((player) => [player.id, {
    playerId: player.id, seat: { id: player.id, name: player.name, ready: player.ready, online: player.online },
    role: draft.game && draft.game.roles[player.id] ? avalonGameAdapter.getPlayerState(draft.game, player.id) : null,
    publicState: draft.game ? avalonGameAdapter.getPublicState(draft.game) : null,
  }]));
  return {
    ...result,
    roomId: draft.roomId, seq: draft.seq, stateVersion: draft.stateVersion, action, actorId: actorId ?? null, commandId: commandId ?? null,
    publicEvent, privateProjections: projections, actorAck: commandId ? { commandId, ok: true, result: { seq: draft.seq, stateVersion: draft.stateVersion, ...result } } : null,
    stateAfter: serializableRoom(draft), committedAt: new Date().toISOString(),
  };
}

class RoomStore {
  constructor(root) {
    this.root = root;
    this.lockHandle = null;
    this.rooms = new Map();
    this.codeIndex = new Map();
  }

  async initialize() {
    await mkdir(this.root, { recursive: true });
    const lockPath = path.join(this.root, 'server.lock');
    try {
      this.lockHandle = await open(lockPath, 'wx');
    } catch (cause) {
      if (cause.code !== 'EEXIST') throw cause;
      let lock;
      try { lock = JSON.parse(await readFile(lockPath, 'utf8')); } catch { throw new Error('LAN data directory has an unreadable lock', { cause }); }
      let ownerExists = Number.isInteger(lock.pid);
      if (ownerExists) {
        try { process.kill(lock.pid, 0); } catch (failure) { ownerExists = failure.code !== 'ESRCH'; }
      }
      if (ownerExists) throw new Error('LAN data directory is already locked', { cause });
      await rename(lockPath, `${lockPath}.stale.${Date.now()}`);
      this.lockHandle = await open(lockPath, 'wx');
    }
    await this.lockHandle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    await this.lockHandle.sync();
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(entry.name)) continue;
      await this.restoreRoom(entry.name);
    }
  }

  async release() {
    for (const room of this.rooms.values()) await room.logHandle?.close().catch(() => {});
    if (this.lockHandle) {
      await this.lockHandle.close().catch(() => {});
      this.lockHandle = null;
      await rm(path.join(this.root, 'server.lock'), { force: true }).catch(() => {});
    }
  }

  roomDirectory(roomId) {
    return path.join(this.root, roomId);
  }

  async openLog(roomId, filename = 'events.jsonl') {
    const directory = this.roomDirectory(roomId);
    await mkdir(directory, { recursive: true });
    const logPath = path.join(directory, filename);
    return { handle: await open(logPath, 'a+'), filename, logPath };
  }

  async append(room, record) {
    const line = Buffer.from(JSON.stringify(record) + '\n');
    const information = await room.logHandle.stat();
    if (information.size > 0) {
      const lastByte = Buffer.alloc(1);
      await room.logHandle.read(lastByte, 0, 1, information.size - 1);
      if (lastByte[0] !== 10) await room.logHandle.write(Buffer.from('\n'), 0, 1, information.size);
    }
    await room.logHandle.write(line);
    await room.logHandle.sync();
    room.events.push(record);
  }

  async writeSnapshot(room, data = room.data) {
    const directory = this.roomDirectory(data.roomId);
    const temporary = path.join(directory, `snapshot.${randomUUID()}.tmp`);
    const target = path.join(directory, 'snapshot.json');
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(JSON.stringify({ data: serializableRoom(data) }));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  }

  async restoreRoom(roomId) {
    const directory = this.roomDirectory(roomId);
    const recoveryPath = path.join(directory, 'room_recovery.log');
    const ordinaryPath = path.join(directory, 'events.jsonl');
    let filename = 'events.jsonl';
    let logPath = ordinaryPath;
    try {
      await stat(recoveryPath);
      filename = 'room_recovery.log';
      logPath = recoveryPath;
    } catch {}
    let snapshotData = null;
    try {
      snapshotData = JSON.parse(await readFile(path.join(directory, 'snapshot.json'), 'utf8')).data;
      if (!snapshotData || snapshotData.roomId !== roomId || !Number.isInteger(snapshotData.seq) || !Number.isInteger(snapshotData.stateVersion)) throw new Error('invalid snapshot');
    } catch { snapshotData = null; }
    let text = '';
    try { text = await readFile(logPath, 'utf8'); } catch {
      if (!snapshotData) return;
    }
    const lines = text.split('\n');
    let truncateAt = null;
    let hasValidUnterminatedTail = false;
    if (text && !text.endsWith('\n')) {
      const tail = lines.at(-1);
      try {
        JSON.parse(tail);
        hasValidUnterminatedTail = true;
      } catch {
        if (isIncompleteJsonObject(tail)) {
          truncateAt = Buffer.byteLength(text.slice(0, text.length - tail.length));
          lines.pop();
        }
      }
    }
    if (truncateAt !== null) {
      const handle = await open(logPath, 'r+');
      await handle.truncate(truncateAt);
      await handle.sync();
      await handle.close();
    }
    if (lines.at(-1) === '') lines.pop();
    const completeLines = lines.filter(Boolean);
    const events = [];
    let data = null;
    let bad = false;
    let firstSeq = null;
    for (const line of completeLines) {
      try {
        const record = JSON.parse(line);
        if (record.roomId !== roomId || !Number.isInteger(record.seq) || !record.stateAfter) throw new Error('invalid record');
        firstSeq ??= record.seq;
      if (record.seq !== firstSeq + events.length || (data && record.seq !== data.seq + 1) ||
          !Number.isInteger(record.stateVersion) || (data && record.stateVersion !== data.stateVersion + 1) ||
          record.stateAfter.seq !== record.seq || record.stateAfter.stateVersion !== record.stateVersion) throw new Error('sequence gap');
        data = record.stateAfter;
        events.push(record);
      } catch {
        bad = true;
        break;
      }
    }
    if (!data) data = snapshotData;
    if (!data) return;
    if (data.roomId !== roomId || !Number.isInteger(data.seq) || !Number.isInteger(data.stateVersion)) bad = true;
    if (snapshotData && events.length) {
      const snapshotEvent = events.find((event) => event.seq === snapshotData.seq);
      const snapshotIsPreLogBase = !snapshotEvent && snapshotData.seq + 1 === events[0].seq &&
        snapshotData.stateVersion + 1 === events[0].stateVersion;
      if (snapshotData.seq > events.at(-1).seq || (!snapshotEvent && !snapshotIsPreLogBase) ||
          (snapshotEvent && (snapshotEvent.stateVersion !== snapshotData.stateVersion ||
            JSON.stringify(snapshotEvent.stateAfter) !== JSON.stringify(snapshotData)))) bad = true;
    }
    if (snapshotData && events.length && !bad) {
      const snapshotEvent = events.find((event) => event.seq === snapshotData.seq);
      const snapshotIsPreLogBase = !snapshotEvent && snapshotData.seq + 1 === events[0].seq &&
        snapshotData.stateVersion + 1 === events[0].stateVersion;
      if ((!snapshotEvent && !snapshotIsPreLogBase) ||
          (snapshotEvent && (snapshotEvent.stateVersion !== snapshotData.stateVersion ||
            JSON.stringify(snapshotEvent.stateAfter) !== JSON.stringify(snapshotData)))) bad = true;
    }
    if (events.length && !snapshotData && events[0].seq !== 1) bad = true;
    const logInfo = bad ? null : await this.openLog(roomId, filename);
    const room = makeRoomRuntime(data, logInfo?.handle ?? null, logInfo?.filename ?? filename, events);
    this.rebuildIdempotency(room);
    if (bad) {
      const quarantine = `events.quarantine.${Date.now()}.jsonl`;
      const lastValidEvent = events.at(-1);
      const safeData = lastValidEvent?.stateAfter ?? snapshotData;
      if (!safeData) return;
      await rename(logPath, path.join(directory, quarantine));
      const recovery = await this.openLog(roomId, 'room_recovery.log');
      room.logHandle = recovery.handle;
      room.logFilename = recovery.filename;
      room.events = [];
      if (lastValidEvent) await this.append(room, lastValidEvent);
      const draft = serializableRoom(safeData);
      if (lastValidEvent) {
        data = lastValidEvent.stateAfter;
      } else {
        data = safeData;
      }
      draft.status = 'tombstone';
      draft.tombstoneAt = new Date().toISOString();
      const record = toEventRecord(room, draft, 'room_tombstone', null, null, { reason: 'corrupt_log', quarantine });
      await this.append(room, record);
      room.data = draft;
      await this.writeSnapshot(room);
      const audit = await open(path.join(directory, 'room_recovery.audit.log'), 'a');
      await audit.writeFile(JSON.stringify({ at: new Date().toISOString(), quarantine, lastGoodSeq: data.seq }) + '\n');
      await audit.sync();
      await audit.close();
      data = draft;
    } else if (data.status === 'tombstone' && Date.now() >= Date.parse(data.tombstoneAt) + TOMBSTONE_TTL_MS) {
      await room.logHandle?.close();
      this.codeIndex.delete(data.roomCode);
      await rm(path.join(directory, 'snapshot.json'), { force: true });
      await rm(path.join(directory, 'room_recovery.log'), { force: true });
      await rm(path.join(directory, 'events.jsonl'), { force: true });
      return;
    } else {
      if (room.logHandle && room.events.length) {
        const last = room.events.at(-1);
        if (last.action === 'server_shutdown' || last.action === 'recovery_started') {
          const shutdown = last.action === 'server_shutdown' ? last : room.events.find((event) => event.seq === last.shutdownSeq);
          if (last.action === 'server_shutdown') {
            const startedData = serializableRoom(room.data);
            const recoveryAt = new Date().toISOString();
            const started = toEventRecord(room, startedData, 'recovery_started', null, null, {
              shutdownSeq: shutdown?.seq ?? null, recoveryAt, remainingMs: shutdown?.remainingMs ?? null,
            });
            await this.append(room, started);
            room.data = startedData;
          }
          const currentLast = room.events.at(-1);
          if (currentLast?.action === 'recovery_started') {
            const shutdownRecord = room.events.find((event) => event.seq === currentLast.shutdownSeq);
            const markerData = serializableRoom(room.data);
            const remainingMs = currentLast.remainingMs ?? shutdownRecord?.remainingMs;
            if (remainingMs !== undefined && remainingMs !== null && currentLast.recoveryAt) {
              markerData.phaseDeadlineAt = new Date(Date.parse(currentLast.recoveryAt) + remainingMs).toISOString();
            }
            const complete = toEventRecord(room, markerData, 'recovery_complete', null, null, {
              shutdownSeq: shutdownRecord?.seq ?? null, recoveredAt: new Date().toISOString(),
            });
            await this.append(room, complete);
            room.data = markerData;
          } else {
          const markerData = serializableRoom(room.data);
          if (last.action === 'server_shutdown' && shutdown?.remainingMs !== undefined && shutdown.remainingMs !== null) {
            markerData.phaseDeadlineAt = new Date(Date.now() + shutdown.remainingMs).toISOString();
          }
          const marker = toEventRecord(room, markerData, 'recovery_complete', null, null, { shutdownSeq: shutdown?.seq ?? null, recoveredAt: new Date().toISOString() });
          await this.append(room, marker);
          room.data = markerData;
          }
          await this.writeSnapshot(room).catch(() => { room.paused = true; });
        }
      }
    }
    if (hasValidUnterminatedTail && room.logHandle) {
      const info = await room.logHandle.stat();
      await room.logHandle.write(Buffer.from('\n'), 0, 1, info.size);
      await room.logHandle.sync();
    }
    this.rooms.set(roomId, room);
    this.codeIndex.set(room.data.roomCode, roomId);
    await this.writeSnapshot(room).catch(() => { room.paused = true; });
  }

  rebuildIdempotency(room) {
    for (const event of room.events) {
      if (event.idemKey && event.actorAck) room.idempotency.set(event.idemKey, event.actorAck);
    }
  }

  async commitInternal(room, action, extra = {}) {
    const draft = serializableRoom(room.data);
    if (action === 'room_tombstone') {
      draft.status = 'tombstone';
      draft.tombstoneAt = new Date().toISOString();
      for (const player of draft.players) player.removed = true;
    }
    const record = toEventRecord(room, draft, action, null, null, extra);
    await this.append(room, record);
    room.data = draft;
    await this.writeSnapshot(room).catch(() => { room.paused = true; });
    return record;
  }
}

function commandErrorCode(reason) {
  const message = String(reason?.message ?? '');
  if (message.includes('second limit') || message.includes('only five to ten')) return 'invalid_action';
  if (message.includes('not this player') || message.includes('only team members')) return 'wrong_player';
  if (message.includes('not the') || message.includes('current phase')) return 'wrong_phase';
  return 'invalid_action';
}

export async function createLanServer(options = {}) {
  const explicitHost = options.host !== undefined || process.env.HOST !== undefined;
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const port = Number(options.port ?? process.env.PORT ?? 4173);
  const capabilityTtlMs = options.capabilityTtlMs ?? CAPABILITY_TTL_MS;
  const disconnectGraceMs = options.disconnectGraceMs ?? DISCONNECT_GRACE_MS;
  const lobbyTtlMs = options.lobbyTtlMs ?? LOBBY_TTL_MS;
  const activeTtlMs = options.activeTtlMs ?? ACTIVE_TTL_MS;
  const completeTtlMs = options.completeTtlMs ?? 10 * 60 * 1000;
  const tombstoneTtlMs = options.tombstoneTtlMs ?? TOMBSTONE_TTL_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000;
  assertBindHost(host, explicitHost);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535');
  const store = new RoomStore(path.resolve(options.dataDir ?? path.join(homedir(), '.moyu-game', 'lan-rooms')));
  await store.initialize();
  const limiter = new Map();
  const commandBuckets = new Map();
  const failedCodes = new Map();
  const preAuth = new Set();
  const roomConnections = new Map();
  const sessionExpiryTimers = new Map();
  const expiryTimerByPlayer = new Map();
  let ready = false;
  let draining = false;
  let closed = false;
  let cleanupTimer = null;
  let snapshotRetryTimer = null;
  const server = createServer((request, response) => { void handleHttp(request, response); });
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES, perMessageDeflate: false });

  function allowedHosts() {
    const effectivePort = server.address()?.port ?? port;
    const names = new Set([host, '127.0.0.1', 'localhost', '[::1]']);
    if (host === '0.0.0.0' || host === '::') {
      for (const addresses of Object.values(networkInterfaces())) {
        for (const entry of addresses ?? []) if (entry.family === 'IPv4') names.add(entry.address);
      }
    }
    return new Set([...names].map((name) => `${name}:${effectivePort}`));
  }

  function checkHost(request) {
    const received = request.headers.host?.toLowerCase();
    if (!received || !allowedHosts().has(received)) throw error(403, 'host_forbidden');
    return received;
  }

  function checkOrigin(request) {
    const origin = request.headers.origin;
    if (!origin) throw error(403, 'origin_forbidden');
    const receivedHost = checkHost(request);
    let parsed;
    try { parsed = new URL(origin); } catch { throw error(403, 'origin_forbidden'); }
    if (parsed.protocol !== 'http:' || parsed.origin !== origin || origin !== `http://${receivedHost}`) {
      throw error(403, 'origin_forbidden');
    }
  }

  function ensureReady() {
    if (!ready || draining) throw error(503, 'host_unavailable', 2);
  }

  function ensureRoom(roomId, forMutation = false) {
    const room = store.rooms.get(roomId);
    if (!room || room.data.status === 'tombstone') throw error(404, 'room_not_found');
    if (room.paused && forMutation) throw error(503, 'room_paused', 5);
    return room;
  }

  function scheduleCapabilityExpiry(room, playerId) {
    const player = room.data.players.find((entry) => entry.id === playerId && !entry.removed && !entry.capabilityRevoked);
    if (!player) return;
    const oldTimer = expiryTimerByPlayer.get(playerId);
    if (oldTimer) {
      clearTimeout(oldTimer);
      sessionExpiryTimers.get(room.data.roomId)?.delete(oldTimer);
    }
    const delay = Math.max(0, Date.parse(player.capabilityExpiresAt) - Date.now());
    const timer = setTimeout(() => {
      expiryTimerByPlayer.delete(playerId);
      sessionExpiryTimers.get(room.data.roomId)?.delete(timer);
      void expireCapability(room, playerId).catch(() => {});
    }, delay);
    timer.unref?.();
    expiryTimerByPlayer.set(playerId, timer);
    if (!sessionExpiryTimers.has(room.data.roomId)) sessionExpiryTimers.set(room.data.roomId, new Set());
    sessionExpiryTimers.get(room.data.roomId).add(timer);
  }

  function scheduleDisconnectExpiry(room, playerId) {
    const player = room.data.players.find((entry) => entry.id === playerId && !entry.removed);
    if (!player?.graceDeadlineAt) return;
    const oldTimer = room.disconnectTimers.get(playerId);
    if (oldTimer) clearTimeout(oldTimer);
    const delay = Math.max(0, Date.parse(player.graceDeadlineAt) - Date.now());
    const timer = setTimeout(() => {
      room.disconnectTimers.delete(playerId);
      void queueRoom(room, async () => {
        const current = room.data.players.find((entry) => entry.id === playerId);
        if (!current || current.removed || current.online || !current.graceDeadlineAt) return;
        if (Date.parse(current.graceDeadlineAt) > Date.now()) {
          scheduleDisconnectExpiry(room, playerId);
          return;
        }
        const draft = serializableRoom(room.data);
        const expired = draft.players.find((entry) => entry.id === playerId);
        expired.capabilityRevoked = true;
        expired.online = false;
        if (draft.status === 'lobby') expired.removed = true;
        await commit(room, draft, { action: 'player_grace_expired', actorId: playerId });
        disconnectPlayer(room, playerId, 'session_expired');
      }).catch(() => {});
    }, delay);
    timer.unref?.();
    room.disconnectTimers.set(playerId, timer);
  }

  function disconnectPlayer(room, playerId, reason = 'session_expired') {
    const socket = room.sockets.get(playerId);
    if (!socket) return;
    sendSocket(socket, { type: 'kicked', reason });
    closeSocket(socket, 1008);
  }

  function roomExpirationAt(data) {
    if (data.status === 'lobby') return Date.parse(data.createdAt) + lobbyTtlMs;
    if (data.status === 'active') return Date.parse(data.lastActivityAt) + activeTtlMs;
    if (data.status === 'complete') return Date.parse(data.completedAt ?? data.lastActivityAt) + completeTtlMs;
    return Infinity;
  }

  function clearRoomTimers(room) {
    clearTimeout(room.deadlineTimer);
    for (const timer of room.disconnectTimers.values()) clearTimeout(timer);
    room.disconnectTimers.clear();
    for (const player of room.data.players) {
      const timer = expiryTimerByPlayer.get(player.id);
      if (timer) clearTimeout(timer);
      expiryTimerByPlayer.delete(player.id);
    }
    for (const socket of preAuth) {
      if (socket.room === room) {
        preAuth.delete(socket);
        closeSocket(socket, 1008);
      }
    }
    const sessionTimers = sessionExpiryTimers.get(room.data.roomId);
    if (sessionTimers) for (const timer of sessionTimers) clearTimeout(timer);
    sessionExpiryTimers.delete(room.data.roomId);
  }

  function closeRoomSockets(room, reason = 'session_expired') {
    for (const playerId of room.sockets.keys()) disconnectPlayer(room, playerId, reason);
  }

  function authenticate(request, room, requestedPlayerId) {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) throw error(401, 'auth_required');
    const token = header.slice(7);
    const digest = capabilityDigest(token);
    const player = room.data.players.find((entry) => !entry.removed && !entry.capabilityRevoked && digestMatches(entry.capabilityHash, digest));
    if (!player || Date.now() >= Date.parse(player.capabilityExpiresAt)) throw error(401, 'auth_invalid');
    if (requestedPlayerId && requestedPlayerId !== player.id) throw error(403, 'forbidden');
    return player;
  }

  function authenticateCapability(room, token) {
    if (typeof token !== 'string') throw error(401, 'auth_required');
    const digest = capabilityDigest(token);
    const player = room.data.players.find((entry) => !entry.removed && !entry.capabilityRevoked && digestMatches(entry.capabilityHash, digest));
    if (!player || Date.now() >= Date.parse(player.capabilityExpiresAt)) throw error(401, 'auth_invalid');
    return player;
  }

  function authorizeRoomAction(room, player, action, payload = {}) {
    const status = room.data.status;
    if (player.removed || player.capabilityRevoked) throw error(401, 'auth_invalid');
    if (action === 'room.ready') {
      if (status !== 'lobby') throw error(409, 'wrong_phase');
      return player;
    }
    if (action === 'room.start' || action === 'room.close') {
      if (player.id !== room.data.hostPlayerId) throw error(403, 'forbidden');
      if (status !== 'lobby') throw error(409, 'wrong_phase');
      return player;
    }
    if (action === 'room.kick') {
      if (player.id !== room.data.hostPlayerId) throw error(403, 'forbidden');
      if (status !== 'lobby') throw error(409, 'forbidden');
      return room.data.players.find((entry) => entry.id === payload.playerId && !entry.removed) ?? (() => { throw error(404, 'player_not_found'); })();
    }
    if (action === 'room.leave') {
      if (player.id === room.data.hostPlayerId && status === 'lobby') throw error(409, 'host_must_close');
      return player;
    }
    if (action.startsWith('game.')) {
      if (status !== 'active' || !room.data.game) throw error(409, 'wrong_phase');
      if (avalonGameAdapter.getCurrentPlayerId(room.data.game) !== player.id) throw error(403, 'forbidden');
      return player;
    }
    throw error(400, 'invalid_action');
  }

  function touchRoom(room, now = Date.now()) {
    room.data.lastActivityAt = new Date(now).toISOString();
  }

  function queueRoom(room, callback) {
    const result = room.queue.then(callback);
    room.queue = result.catch(() => {});
    return result;
  }

  async function commit(room, draft, { action, actorId = null, commandId = null, idemKey = null, result = {} }) {
    const record = toEventRecord(room, draft, action, actorId, commandId, result);
    record.idemKey = idemKey;
    if (commandId) {
      const ack = { ...record.actorAck, ok: true, seq: record.seq, stateVersion: record.stateVersion, result: { seq: record.seq, stateVersion: record.stateVersion, ...result } };
      record.actorAck = ack;
      const current = new Map(room.idempotency);
      current.set(idemKey, ack);
      while (current.size > 512) current.delete(current.keys().next().value);
      record.idempotency = [...current.entries()];
    }
    try {
      await store.append(room, record);
    } catch {
      room.paused = true;
      room.pauseReason = 'event-log';
      throw error(503, 'room_paused', 5);
    }
    room.data = draft;
    if (commandId) {
      room.idempotency.set(idemKey, record.actorAck);
      while (room.idempotency.size > 512) room.idempotency.delete(room.idempotency.keys().next().value);
    }
    broadcastRecord(room, record);
    await store.writeSnapshot(room).catch(() => {
      room.paused = true;
      room.pauseReason = 'snapshot';
    });
    scheduleDeadline(room);
    return record;
  }

  function broadcastRecord(room, record) {
    const connections = room.sockets;
    for (const socket of connections.values()) sendSocket(socket, record.publicEvent);
    for (const [playerId, projection] of Object.entries(record.privateProjections ?? {})) {
      const socket = connections.get(playerId);
      if (socket) sendSocket(socket, { type: 'private_projection', seq: record.seq, stateVersion: record.stateVersion, projection });
    }
    if (record.actorAck && record.actorId) {
      const socket = connections.get(record.actorId);
      if (socket) sendSocket(socket, { type: 'ack', ...record.actorAck });
    }
  }

  function sendSocket(socket, message) {
    if (socket.readyState === WebSocket.OPEN) socket.send(serializeMessage(message));
  }

  function snapshotFor(room, playerId) {
    return { type: 'snapshot', ...roomSnapshot(room), privateProjection: playerProjection(room, playerId) };
  }

  function recoveryMessages(room, player, lastSeq) {
    if (!Number.isInteger(lastSeq) || lastSeq < 0 || lastSeq > room.data.seq || lastSeq < player.joinedSeq) return [snapshotFor(room, player.id)];
    const records = room.events.filter((event) => event.seq > lastSeq && event.publicEvent);
    if (records.length && records[0].seq !== lastSeq + 1) return [snapshotFor(room, player.id)];
    if (records.length !== room.data.seq - lastSeq) return [snapshotFor(room, player.id)];
    if (records.length === 0) return [snapshotFor(room, player.id)];
    return [
      ...records.map((event) => event.publicEvent),
      ...records.filter((event) => event.privateProjections?.[player.id]).map((event) => ({ type: 'private_projection', seq: event.seq, stateVersion: event.stateVersion, projection: event.privateProjections[player.id] })),
    ];
  }

  function closeSocket(socket, code = 1008) {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(code);
  }

  function findCapability(capability) {
    if (typeof capability !== 'string' || capability.length < 40 || capability.length > 100) return null;
    const digest = capabilityDigest(capability);
    for (const room of store.rooms.values()) {
      if (room.data.status === 'tombstone') continue;
      for (const player of room.data.players) {
        if (!player.removed && !player.capabilityRevoked && digestMatches(player.capabilityHash, digest)) return { room, player, digest };
      }
    }
    return null;
  }

  function validatePhaseCommand(room, player, command) {
    if (!Number.isInteger(command.expectedSeq) || command.expectedSeq < 0) throw error(400, 'invalid_request');
    const isVote = command.action === 'game.castTeamVote' || command.action === 'game.castMissionVote';
    if (!isVote && command.expectedSeq !== room.data.seq) throw error(409, 'state_sync_required');
    if (command.expectedSeq > room.data.seq) throw error(409, 'state_sync_required');
    if (isVote && command.expectedSeq < room.data.seq) {
      const game = room.data.game;
      const canVote = command.action === 'game.castTeamVote'
        ? game?.phase === 'team-vote' && !(player.id in game.teamVotes)
        : game?.phase === 'mission' && game.team.includes(player.id) && !(player.id in game.missionVotes);
      if (!canVote) throw error(409, 'state_sync_required');
    }
  }

  async function applyCommand(room, player, command, socket) {
    if (!isCommandMessage(command) || command.roomId !== room.data.roomId) throw error(400, 'invalid_request');
    ensureReady();
    const activeSocket = room.sockets.get(player.id);
    const currentPlayer = room.data.players.find((entry) => entry.id === player.id);
    if (!socket || activeSocket !== socket || socket.playerId !== player.id || !currentPlayer || currentPlayer.removed || currentPlayer.capabilityRevoked ||
        Date.now() >= Date.parse(currentPlayer.capabilityExpiresAt)) throw error(401, 'auth_invalid');
    player = currentPlayer;
    capabilityRateLimit(commandBuckets, player.capabilityHash);
    const idemKey = `${room.data.roomId}/${player.id}/${player.sessionId}/${command.commandId}`;
    const duplicate = room.idempotency.get(idemKey);
    if (duplicate) {
      const socket = room.sockets.get(player.id);
      if (socket) sendSocket(socket, { type: 'ack', ...duplicate, duplicate: true });
      return;
    }
    ensureRoom(room.data.roomId, true);
    if (command.action === 'events.since') {
      const lastSeq = command.payload?.lastSeq;
      const socket = room.sockets.get(player.id);
      for (const event of recoveryMessages(room, player, lastSeq)) sendSocket(socket, event);
      sendSocket(socket, {
        type: 'ack',
        commandId: command.commandId,
        ok: true,
        seq: room.data.seq,
        stateVersion: room.data.stateVersion,
        result: { seq: room.data.seq, stateVersion: room.data.stateVersion },
      });
      return;
    }
    validatePhaseCommand(room, player, command);
    const draft = serializableRoom(room.data);
    const payload = command.payload ?? {};
    const action = command.action;
    authorizeRoomAction(room, player, action, payload);
    const requiredPhase = {
      'game.acknowledgeRole': 'reveal',
      'game.proposeTeam': 'team-selection',
      'game.castTeamVote': 'team-vote',
      'game.castMissionVote': 'mission',
      'game.assassinate': 'assassination',
    }[action];
    if (requiredPhase && draft.game?.phase !== requiredPhase) throw error(409, 'wrong_phase');
    if (action.startsWith('game.') && draft.game && avalonGameAdapter.getCurrentPlayerId(draft.game) !== player.id) {
      throw error(403, 'forbidden');
    }
    if (action === 'room.ready') {
      if (draft.status !== 'lobby' || typeof payload.ready !== 'boolean') throw error(409, 'wrong_phase');
      const seat = draft.players.find((entry) => entry.id === player.id && !entry.removed);
      if (!seat) throw error(403, 'forbidden');
      seat.ready = payload.ready;
    } else if (action === 'room.start') {
      if (player.id !== draft.hostPlayerId) throw error(403, 'forbidden');
      const seated = draft.players.filter((entry) => !entry.removed);
      if (draft.status !== 'lobby' || seated.length !== draft.targetPlayerCount || seated.some((entry) => !entry.ready)) throw error(409, 'not_ready');
      draft.game = avalonGameAdapter.createGame(seated.map(({ id, name }) => ({ id, name })), randomInt);
      draft.status = 'active';
      draft.phaseStartedAt = new Date().toISOString();
      draft.phaseDeadlineAt = new Date(Date.now() + PHASE_TIMEOUT_MS).toISOString();
    } else if (action === 'room.leave' || action === 'room.kick') {
      const targetId = action === 'room.leave' ? player.id : payload.playerId;
      const target = draft.players.find((entry) => entry.id === targetId && !entry.removed);
      if (!target) throw error(404, 'player_not_found');
      if (action === 'room.kick' && (player.id !== draft.hostPlayerId || draft.status !== 'lobby')) throw error(403, 'forbidden');
      if (action === 'room.leave' && player.id !== targetId) throw error(403, 'forbidden');
      if (target.id === draft.hostPlayerId && draft.status === 'lobby') throw error(409, 'host_must_close');
      if (draft.status === 'active') target.online = false;
      else target.removed = true;
    } else if (action === 'room.close') {
      if (player.id !== draft.hostPlayerId) throw error(403, 'forbidden');
      if (draft.status !== 'lobby') throw error(409, 'wrong_phase');
      draft.status = 'tombstone';
      draft.tombstoneAt = new Date().toISOString();
      for (const seat of draft.players) seat.removed = true;
    } else if (action === 'game.acknowledgeRole') {
      avalonGameAdapter.actions.acknowledgeRole(draft.game, player.id);
    } else if (action === 'game.proposeTeam') {
      avalonGameAdapter.actions.proposeTeam(draft.game, player.id, payload.teamPlayerIds);
    } else if (action === 'game.castTeamVote') {
      avalonGameAdapter.actions.castTeamVote(draft.game, player.id, payload.approved);
    } else if (action === 'game.castMissionVote') {
      avalonGameAdapter.actions.castMissionVote(draft.game, player.id, payload.succeeds);
    } else if (action === 'game.assassinate') {
      avalonGameAdapter.actions.assassinate(draft.game, player.id, payload.targetId);
      draft.status = 'complete';
    } else {
      throw error(400, 'invalid_action');
    }
    if (action.startsWith('game.') && !draft.game) throw error(409, 'wrong_phase');
    const record = await commit(room, draft, { action, actorId: player.id, commandId: command.commandId, idemKey });
    if (action === 'room.close') {
      clearRoomTimers(room);
      closeRoomSockets(room, 'room_closed');
    } else if (action === 'room.leave' || action === 'room.kick') {
      const targetId = action === 'room.leave' ? player.id : payload.playerId;
      disconnectPlayer(room, targetId, action === 'room.leave' ? 'left_room' : 'kicked');
    }
    return record;
  }

  async function handleHello(socket, text) {
    let message;
    try { message = parseMessage(Buffer.from(text)); } catch { closeSocket(socket); return; }
    if (!isHelloMessage(message)) { closeSocket(socket); return; }
    const found = findCapability(message.sessionCapability);
    if (!found || Date.now() >= Date.parse(found.player.capabilityExpiresAt)) { closeSocket(socket); return; }
    const { room, player } = found;
    if (room.data.status === 'tombstone' || room.data.players.find((seat) => seat.id === player.id)?.removed) { closeSocket(socket, 1008); return; }
    if (room.paused) { closeSocket(socket, 1013); return; }
    const now = Date.now();
    if (player.disconnectedAt && (now >= Date.parse(player.graceDeadlineAt) || now >= Date.parse(player.capabilityExpiresAt))) { closeSocket(socket, 1008); return; }
    const activeCount = roomConnections.get(room.data.roomId) ?? 0;
    if (activeCount >= 12) { closeSocket(socket, 1013); return; }
    const old = room.sockets.get(player.id);
    if (old && old !== socket) closeSocket(old, 4001);
    clearTimeout(room.disconnectTimers.get(player.id));
    room.disconnectTimers.delete(player.id);
    socket.room = room;
    socket.player = player;
    socket.playerId = player.id;
    const wasOnline = player.online;
    room.sockets.set(player.id, socket);
    roomConnections.set(room.data.roomId, activeCount + (old ? 0 : 1));
    if (!wasOnline) {
      await queueRoom(room, async () => {
        const draft = serializableRoom(room.data);
        const seat = draft.players.find((entry) => entry.id === player.id);
        if (!seat || seat.removed || seat.capabilityRevoked || Date.now() >= Date.parse(seat.capabilityExpiresAt) ||
            (seat.graceDeadlineAt && Date.now() >= Date.parse(seat.graceDeadlineAt))) {
          closeSocket(socket);
          room.sockets.delete(player.id);
          throw error(401, 'auth_invalid');
        }
        seat.online = true;
        seat.disconnectedAt = null;
        seat.graceDeadlineAt = null;
        clearTimeout(room.disconnectTimers.get(player.id));
        room.disconnectTimers.delete(player.id);
        await commit(room, draft, { action: 'room.player_online', actorId: player.id });
      });
    }
    sendSocket(socket, { type: 'welcome', protocolVersion: PROTOCOL_VERSION, roomId: room.data.roomId, playerId: player.id, seq: room.data.seq, stateVersion: room.data.stateVersion });
    for (const replay of recoveryMessages(room, player, message.lastSeq)) sendSocket(socket, replay);
    socket.removeAllListeners('message');
    socket.on('message', (buffer, isBinary) => {
      if (isBinary) { closeSocket(socket); return; }
      let command;
      try { command = parseMessage(buffer); } catch { sendSocket(socket, { type: 'error', code: 'invalid_json' }); return; }
      void queueRoom(room, () => applyCommand(room, player, command, socket)).catch((failure) => {
        if (failure instanceof HttpError) sendSocket(socket, { type: 'error', code: failure.code, commandId: command?.commandId, snapshot: failure.status === 409 ? roomSnapshot(room) : undefined });
        else sendSocket(socket, { type: 'error', code: commandErrorCode(failure), commandId: command?.commandId });
      });
    });
  }

  function onUpgrade(request, socket, head) {
    const ip = request.socket.remoteAddress ?? 'unknown';
    try {
      checkHost(request);
      checkOrigin(request);
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname !== '/ws' || url.search || url.hash) throw error(404, 'not_found');
      ensureReady();
      if (preAuth.size >= 3) throw error(429, 'rate_limited', 60);
      windowRateLimit(limiter, `upgrade:${ip}`, 20, 60_000);
      webSocketServer.handleUpgrade(request, socket, head, (ws) => {
        preAuth.add(ws);
        const timeout = setTimeout(() => { preAuth.delete(ws); closeSocket(ws); }, 5000);
        timeout.unref?.();
        ws.once('message', (buffer, isBinary) => {
          clearTimeout(timeout);
          preAuth.delete(ws);
          if (isBinary) { closeSocket(ws); return; }
          void handleHello(ws, buffer.toString('utf8')).catch(() => closeSocket(ws));
        });
        ws.once('close', () => {
          clearTimeout(timeout);
          preAuth.delete(ws);
          if (ws.room && ws.player && ws.room.sockets.get(ws.player.id) === ws) {
            ws.room.sockets.delete(ws.player.id);
            const current = roomConnections.get(ws.room.data.roomId) ?? 1;
            roomConnections.set(ws.room.data.roomId, Math.max(0, current - 1));
            const disconnectedAt = new Date().toISOString();
            const graceDeadlineAt = new Date(Date.now() + disconnectGraceMs).toISOString();
            void queueRoom(ws.room, async () => {
              const draft = serializableRoom(ws.room.data);
              const seat = draft.players.find((entry) => entry.id === ws.player.id);
              if (!seat || seat.removed || seat.capabilityRevoked || !seat.online || draining || ws.room.data.status === 'tombstone') return;
              seat.online = false;
              seat.disconnectedAt = disconnectedAt;
              seat.graceDeadlineAt = graceDeadlineAt;
              await commit(ws.room, draft, { action: 'room.player_offline', actorId: ws.player.id });
              scheduleDisconnectExpiry(ws.room, ws.player.id);
            }).catch(() => {});
            scheduleDisconnectExpiry(ws.room, ws.player.id);
          }
        });
        ws.on('error', () => {});
      });
    } catch (failure) {
      const status = failure instanceof HttpError ? failure.status : 500;
      const code = failure instanceof HttpError ? failure.code : 'internal_error';
      const retry = failure instanceof HttpError && failure.retryAfter ? `Retry-After: ${failure.retryAfter}\r\n` : '';
      if (!socket.destroyed) {
        socket.write(`HTTP/1.1 ${status} Error\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(JSON.stringify({ error: { code } }))}\r\n${retry}Connection: close\r\n\r\n${JSON.stringify({ error: { code } })}`);
        socket.destroy();
      }
    }
  }

  server.on('upgrade', onUpgrade);

  async function staticResponse(request, response, pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw error(405, 'method_not_allowed');
    windowRateLimit(limiter, `static:${request.socket.remoteAddress}`, 120, 60_000);
    const decoded = decodeURIComponent(pathname);
    if (decoded.includes('\\') || decoded.split('/').includes('..')) throw error(404, 'not_found');
    const requested = decoded === '/' ? '/index.html' : decoded;
    const file = path.resolve(options.staticDir ?? DEFAULT_STATIC_DIR, `.${requested}`);
    const root = path.resolve(options.staticDir ?? DEFAULT_STATIC_DIR);
    if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) throw error(404, 'not_found');
    let information;
    try { information = await stat(file); } catch { throw error(404, 'not_found'); }
    if (!information.isFile() || information.size > MAX_STATIC_BYTES) throw error(404, 'not_found');
    const headers = { 'content-type': MIME_TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-length': information.size, 'cache-control': 'no-store' };
    response.writeHead(200, headers);
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).pipe(response);
  }

  async function handleHttp(request, response) {
    try {
      checkHost(request);
      const url = new URL(request.url, 'http://localhost');
      const pathname = url.pathname;
      if (pathname.startsWith('/api/')) {
        if (request.method !== 'GET') checkOrigin(request);
        if (pathname === '/api/health' && request.method === 'GET') {
          windowRateLimit(limiter, `read:${request.socket.remoteAddress}`, 30, 60_000);
          ensureReady();
          sendJson(response, 200, { serviceVersion: '0.1.0', protocolVersion: PROTOCOL_VERSION, readiness: true });
          return;
        }
        if (pathname === '/api/rooms' && request.method === 'POST') {
          ensureReady();
          windowRateLimit(limiter, `create:${request.socket.remoteAddress}`, 5, 60_000);
          const body = await parseJsonBody(request);
          const targetPlayerCount = body.playerCount;
          if (body.gameId !== 'avalon' || !Number.isInteger(targetPlayerCount) || targetPlayerCount < 5 || targetPlayerCount > 10) throw error(400, 'invalid_request');
          const name = displayName(body.displayName);
          const roomId = randomUUID();
          let roomCode;
          do { roomCode = String(randomInt(100000, 1_000_000)); } while (store.codeIndex.has(roomCode));
          const capability = makeCapability();
          const createdAt = new Date();
          const player = { id: randomUUID(), name, ready: false, online: false, removed: false, capabilityHash: capabilityDigest(capability), sessionId: randomUUID(), capabilityExpiresAt: new Date(createdAt.getTime() + capabilityTtlMs).toISOString(), joinedSeq: 1, disconnectedAt: createdAt.toISOString(), graceDeadlineAt: new Date(createdAt.getTime() + disconnectGraceMs).toISOString() };
          const room = { data: initialRoom({ roomId, roomCode, targetPlayerCount, player, createdAt: new Date().toISOString() }), events: [], logHandle: null, logFilename: 'events.jsonl', paused: false, queue: Promise.resolve(), sockets: new Map(), disconnectTimers: new Map(), deadlineTimer: null, idempotency: new Map() };
          await mkdir(store.roomDirectory(roomId), { recursive: true });
          const log = await store.openLog(roomId);
          room.logHandle = log.handle;
          const record = toEventRecord(room, room.data, 'room.created', player.id, randomUUID());
          record.idemKey = null;
          await store.append(room, record);
          room.data = record.stateAfter;
          await store.writeSnapshot(room);
          store.rooms.set(roomId, room);
          store.codeIndex.set(roomCode, roomId);
          scheduleCapabilityExpiry(room, player.id);
          scheduleDisconnectExpiry(room, player.id);
          sendJson(response, 201, { roomId, roomCode, playerId: player.id, sessionId: player.sessionId, capability, seq: room.data.seq, snapshot: publicRoom(room), wsPath: '/ws' });
          return;
        }
        if (pathname === '/api/rooms/join' && request.method === 'POST') {
          ensureReady();
          windowRateLimit(limiter, `join:${request.socket.remoteAddress}`, 5, 60_000);
          const body = await parseJsonBody(request);
          const code = typeof body.roomCode === 'string' ? body.roomCode : '';
          const name = displayName(body.displayName);
          const address = request.socket.remoteAddress ?? 'unknown';
          const failedKey = `${address}/${code}`;
          const failed = failedCodes.get(failedKey);
          if (failed?.until > Date.now()) {
            const attempts = failed.attempts + 1;
            const backoff = Math.min(30, 2 ** Math.min(attempts - 1, 5));
            failedCodes.set(failedKey, { attempts, until: Date.now() + backoff * 1000 });
            throw error(404, 'join_rejected', backoff);
          }
          const roomId = /^\d{6}$/.test(code) ? store.codeIndex.get(code) : null;
          const room = roomId ? store.rooms.get(roomId) : null;
          if (room?.paused) throw error(503, 'room_paused', 5);
          if (!room || room.data.status !== 'lobby' || room.data.players.filter((entry) => !entry.removed).length >= room.data.targetPlayerCount) {
            const attempts = (failed?.attempts ?? 0) + 1;
            const backoff = Math.min(30, 2 ** Math.min(attempts - 1, 5));
            failedCodes.set(failedKey, { attempts, until: Date.now() + backoff * 1000 });
            throw error(404, 'join_rejected', backoff);
          }
          const capability = makeCapability();
          const joinedAt = new Date();
          const player = { id: randomUUID(), name, ready: false, online: false, removed: false, capabilityHash: capabilityDigest(capability), sessionId: randomUUID(), capabilityExpiresAt: new Date(joinedAt.getTime() + capabilityTtlMs).toISOString(), joinedSeq: room.data.seq + 1, disconnectedAt: joinedAt.toISOString(), graceDeadlineAt: new Date(joinedAt.getTime() + disconnectGraceMs).toISOString() };
          await queueRoom(room, async () => {
            if (room.data.status !== 'lobby' || room.data.players.filter((entry) => !entry.removed).length >= room.data.targetPlayerCount) {
              throw error(404, 'join_rejected');
            }
            const draft = serializableRoom(room.data);
            draft.players.push(player);
            await commit(room, draft, { action: 'room.player_joined', actorId: player.id, commandId: null });
          });
          scheduleCapabilityExpiry(room, player.id);
          scheduleDisconnectExpiry(room, player.id);
          failedCodes.delete(failedKey);
          sendJson(response, 201, { roomId: room.data.roomId, playerId: player.id, sessionId: player.sessionId, capability, snapshot: publicRoom(room), wsPath: '/ws' });
          return;
        }
        if (pathname === '/api/rooms' && request.method !== 'GET') throw error(405, 'method_not_allowed');
        const roomMatch = pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})$/i);
        if (roomMatch && request.method === 'GET') {
          windowRateLimit(limiter, `read:${request.socket.remoteAddress}`, 30, 60_000);
          ensureReady();
          const room = store.rooms.get(roomMatch[1]);
          if (!room || room.data.status === 'tombstone') throw error(404, 'room_not_found');
          sendJson(response, 200, publicRoom(room));
          return;
        }
        const leaveMatch = pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})\/players\/([0-9a-f-]{36})$/i);
        if (leaveMatch && request.method === 'DELETE') {
          ensureReady();
          windowRateLimit(limiter, `manage:${request.socket.remoteAddress}`, 20, 60_000);
          const room = ensureRoom(leaveMatch[1], true);
          const actor = authenticate(request, room);
          capabilityRateLimit(commandBuckets, actor.capabilityHash);
          const targetId = leaveMatch[2];
          if (actor.id !== targetId && (actor.id !== room.data.hostPlayerId || room.data.status !== 'lobby')) throw error(room.data.status === 'lobby' ? 403 : 409, 'forbidden');
          const target = room.data.players.find((entry) => entry.id === targetId && !entry.removed);
          if (!target) throw error(404, 'player_not_found');
          if (targetId === room.data.hostPlayerId && room.data.status === 'lobby') throw error(409, 'host_must_close');
          await queueRoom(room, async () => {
            ensureReady();
            const currentActor = authenticate(request, room);
            const action = currentActor.id === targetId ? 'room.leave' : 'room.kick';
            authorizeRoomAction(room, currentActor, action, { playerId: targetId });
            const draft = serializableRoom(room.data);
            const draftTarget = draft.players.find((entry) => entry.id === targetId);
            if (!draftTarget || draftTarget.removed) throw error(404, 'player_not_found');
            if (draft.status === 'active') {
              draftTarget.online = false;
              draftTarget.disconnectedAt = new Date().toISOString();
              draftTarget.graceDeadlineAt = new Date(Date.now() + disconnectGraceMs).toISOString();
            } else {
              draftTarget.removed = true;
            }
            await commit(room, draft, { action, actorId: currentActor.id });
          });
          const departedSocket = room.sockets.get(targetId);
          if (departedSocket) {
            sendSocket(departedSocket, { type: 'kicked', reason: actor.id === targetId ? 'left_room' : 'kicked' });
            closeSocket(departedSocket, 1008);
            room.sockets.delete(targetId);
            roomConnections.set(room.data.roomId, Math.max(0, (roomConnections.get(room.data.roomId) ?? 1) - 1));
          }
          response.writeHead(204);
          response.end();
          return;
        }
        const closeMatch = pathname.match(/^\/api\/rooms\/([0-9a-f-]{36})\/close$/i);
        if (closeMatch && request.method === 'POST') {
          ensureReady();
          windowRateLimit(limiter, `manage:${request.socket.remoteAddress}`, 20, 60_000);
          const room = ensureRoom(closeMatch[1], true);
          const actor = authenticate(request, room);
          capabilityRateLimit(commandBuckets, actor.capabilityHash);
          if (actor.id !== room.data.hostPlayerId) throw error(403, 'forbidden');
          if (room.data.status !== 'lobby') throw error(409, 'wrong_phase');
          await queueRoom(room, async () => {
            ensureReady();
            const currentActor = authenticate(request, room);
            authorizeRoomAction(room, currentActor, 'room.close');
            const draft = serializableRoom(room.data);
            draft.status = 'tombstone';
            draft.tombstoneAt = new Date().toISOString();
            for (const player of draft.players) player.removed = true;
            await commit(room, draft, { action: 'room_tombstone', actorId: currentActor.id });
          });
          for (const socket of room.sockets.values()) {
            sendSocket(socket, { type: 'kicked', reason: 'room_closed' });
            closeSocket(socket, 1008);
          }
          room.sockets.clear();
          response.writeHead(204);
          response.end();
          return;
        }
        throw error(404, 'not_found');
      }
      await staticResponse(request, response, pathname);
    } catch (failure) {
      if (!response.headersSent) sendError(response, failure);
      else response.destroy();
    }
  }

  function scheduleDeadline(room) {
    clearTimeout(room.deadlineTimer);
    if (room.data.status !== 'active' || !room.data.phaseDeadlineAt || room.paused) return;
    const delay = Math.max(0, Date.parse(room.data.phaseDeadlineAt) - Date.now());
    room.deadlineTimer = setTimeout(() => { void timeoutPhase(room); }, delay);
    room.deadlineTimer.unref?.();
  }

  async function timeoutPhase(room) {
    await queueRoom(room, async () => {
      if (room.data.status !== 'active' || room.paused || Date.parse(room.data.phaseDeadlineAt) > Date.now()) return;
      const draft = serializableRoom(room.data);
      const actorId = avalonGameAdapter.getCurrentPlayerId(draft.game);
      if (draft.game.phase === 'reveal') avalonGameAdapter.actions.acknowledgeRole(draft.game, actorId);
      else if (draft.game.phase === 'team-selection') {
        const size = avalonGameAdapter.getMissionSizes(draft.game.playerIds.length)[draft.game.quest - 1];
        avalonGameAdapter.actions.proposeTeam(draft.game, actorId, draft.game.playerIds.slice(0, size));
      } else if (draft.game.phase === 'team-vote') avalonGameAdapter.actions.castTeamVote(draft.game, actorId, true);
      else if (draft.game.phase === 'mission') {
        const succeeds = draft.game.roles[actorId] !== 'assassin' && draft.game.roles[actorId] !== 'minion';
        avalonGameAdapter.actions.castMissionVote(draft.game, actorId, succeeds);
      } else if (draft.game.phase === 'assassination') {
        draft.game.phase = 'complete';
        draft.game.winner = 'good';
        draft.game.assassinTarget = null;
        draft.status = 'complete';
      } else return;
      await commit(room, draft, { action: 'server_timeout', actorId });
    }).catch(() => {});
  }

  async function expireCapability(room, playerId) {
    await queueRoom(room, async () => {
      const current = room.data.players.find((entry) => entry.id === playerId);
      if (!current || current.removed || current.capabilityRevoked || Date.parse(current.capabilityExpiresAt) > Date.now()) return;
      const draft = serializableRoom(room.data);
      const player = draft.players.find((entry) => entry.id === playerId);
      if (draft.status === 'lobby') {
        player.removed = true;
        player.capabilityRevoked = true;
      } else {
        player.online = false;
        player.capabilityRevoked = true;
        player.disconnectedAt ??= new Date().toISOString();
        player.graceDeadlineAt ??= new Date().toISOString();
      }
      await commit(room, draft, { action: 'capability_expired', actorId: playerId });
      disconnectPlayer(room, playerId, 'capability_expired');
      const timer = expiryTimerByPlayer.get(playerId);
      if (timer) clearTimeout(timer);
      expiryTimerByPlayer.delete(playerId);
      sessionExpiryTimers.get(room.data.roomId)?.delete(timer);
      if (draft.status === 'lobby') {
        const graceTimer = room.disconnectTimers.get(playerId);
        if (graceTimer) clearTimeout(graceTimer);
        room.disconnectTimers.delete(playerId);
      }
    });
  }

  async function expireRoom(room) {
    await queueRoom(room, async () => {
      const now = Date.now();
      const expiration = roomExpirationAt(room.data);
      if (room.data.status !== 'tombstone' && now >= expiration) {
        const record = await store.commitInternal(room, 'room_tombstone', { reason: 'ttl' });
        clearRoomTimers(room);
        broadcastRecord(room, record);
        closeRoomSockets(room);
        store.codeIndex.delete(room.data.roomCode);
      }
    });
  }

  async function processExpiredDeadlines() {
    const now = Date.now();
    for (const room of store.rooms.values()) {
      if (room.data.status === 'tombstone') {
        if (now >= Date.parse(room.data.tombstoneAt) + tombstoneTtlMs) await cleanupExpiredRooms();
        continue;
      }
      const playerExpirations = room.data.players.filter((player) =>
        !player.removed && !player.capabilityRevoked && Date.parse(player.capabilityExpiresAt) <= now);
      for (const player of playerExpirations) await expireCapability(room, player.id);
      await expireRoom(room);
      if (room.data.status === 'active' && room.data.phaseDeadlineAt && Date.parse(room.data.phaseDeadlineAt) <= Date.now()) {
        await timeoutPhase(room);
      }
    }
  }

  async function setReady(value) { ready = Boolean(value); }

  async function listen() {
    if (server.listening) return server.address();
    ready = false;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.off('error', reject); resolve(); });
    });
    await processExpiredDeadlines();
    for (const room of store.rooms.values()) {
      for (const player of room.data.players) scheduleCapabilityExpiry(room, player.id);
      for (const player of room.data.players) scheduleDisconnectExpiry(room, player.id);
      scheduleDeadline(room);
    }
    ready = options.ready !== false;
    cleanupTimer = setInterval(() => { void cleanupExpiredRooms(); }, cleanupIntervalMs);
    cleanupTimer.unref?.();
    snapshotRetryTimer = setInterval(() => { void retryPausedSnapshots(); }, 5000);
    snapshotRetryTimer.unref?.();
    return server.address();
  }

  async function cleanupExpiredRooms() {
    const now = Date.now();
    for (const room of [...store.rooms.values()]) {
      const expiration = roomExpirationAt(room.data);
      await expireRoom(room);
      if (room.data.status === 'tombstone' && now >= Date.parse(room.data.tombstoneAt) + tombstoneTtlMs) {
        await room.logHandle?.close();
        room.logHandle = null;
        const directory = store.roomDirectory(room.data.roomId);
        for (const filename of ['events.jsonl', 'room_recovery.log', 'snapshot.json']) await rm(path.join(directory, filename), { force: true });
        store.rooms.delete(room.data.roomId);
        store.codeIndex.delete(room.data.roomCode);
      }
    }
  }

  async function retryPausedSnapshots() {
    for (const room of store.rooms.values()) {
      if (!room.paused || room.pauseReason !== 'snapshot') continue;
      await queueRoom(room, async () => {
        if (!room.paused || room.pauseReason !== 'snapshot') return;
        try {
          await store.writeSnapshot(room);
          room.paused = false;
          room.pauseReason = null;
          scheduleDeadline(room);
        } catch {}
      });
    }
  }

  async function close() {
    if (closed) return;
    closed = true;
    draining = true;
    ready = false;
    clearInterval(cleanupTimer);
    clearInterval(snapshotRetryTimer);
    await Promise.all([...store.rooms.values()].map((room) => room.queue));
    for (const room of store.rooms.values()) {
      clearTimeout(room.deadlineTimer);
      for (const timer of room.disconnectTimers.values()) clearTimeout(timer);
    }
    for (const timer of expiryTimerByPlayer.values()) clearTimeout(timer);
    expiryTimerByPlayer.clear();
    for (const timers of sessionExpiryTimers.values()) for (const timer of timers) clearTimeout(timer);
    sessionExpiryTimers.clear();
    for (const socket of preAuth) closeSocket(socket, 1001);
    preAuth.clear();
    for (const room of store.rooms.values()) {
      if (room.data.status === 'tombstone' || room.paused) continue;
      const remainingMs = room.data.phaseDeadlineAt ? Math.max(0, Date.parse(room.data.phaseDeadlineAt) - Date.now()) : null;
      await queueRoom(room, () => store.commitInternal(room, 'server_shutdown', { remainingMs, shutdownAt: new Date().toISOString() })).catch(() => {});
    }
    for (const room of store.rooms.values()) for (const socket of room.sockets.values()) closeSocket(socket, 1001);
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    webSocketServer.close();
    await store.release();
  }

  return { server, webSocketServer, listen, close, setReady, get ready() { return ready && !draining; }, store };
}
