import { groupGamesByCategory } from './catalog.js';
import { createRegisteredGame, getGameAdapter, listGameEntries } from './game-registry.js';
import { getMissionSizes } from './games/avalon/engine.js';

const app = document.querySelector('#app');
const LAN_SESSION_KEY = 'moyu-lan-session-v1';
const ROLE_NAMES = Object.freeze({ merlin: '梅林', loyal: '忠臣', assassin: '刺客', minion: '爪牙' });
const state = { screen: 'home', players: [], game: null, adapter: null, selectedTeam: new Set(), showingRole: false, confirmingExit: false, error: '', lan: null, lanForm: 'create', lanName: '' };
let commandCounter = 0;

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function playerName(id) {
  return state.game?.players[id] ?? state.lan?.publicGame?.players?.find((player) => player.id === id)?.name ??
    state.lan?.room?.players?.find((player) => player.id === id)?.name ??
    state.players.find((player) => player.id === id)?.name ?? '未知玩家';
}

function publicGameState() {
  return state.lan ? state.lan.publicGame : state.adapter.getPublicState(state.game);
}

function ownRole() {
  const projection = state.lan?.privateProjection;
  return projection?.playerId === state.lan?.playerId ? projection.role : null;
}

function safePublicGame(game) {
  if (!game) return null;
  const { roles, ...publicGame } = game;
  return game.phase === 'complete' ? { ...publicGame, roles } : publicGame;
}

function phaseName(phase) {
  const phases = { reveal: '身份确认', 'team-selection': '组建队伍', 'team-vote': '队伍表决', mission: '执行任务', assassination: '终局刺杀', complete: '本局结束' };
  return phases[phase] ?? '准备中';
}

function renderExitConfirmation() {
  if (!state.confirmingExit) return '';
  const description = state.lan
    ? (state.lan.isHost && state.lan.room?.status === 'lobby' ? '退出会关闭整个房间，并移除所有玩家的访问权限。' : '退出后，你将离开此房间，当前席位不再由此设备操作。')
    : '本机对局只保存在当前页面。退出后，本局进度会丢失。';
  return '<div class="confirm-overlay" data-confirm-overlay><section class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="exit-title" aria-describedby="exit-description"><span class="eyebrow">LEAVE THE TABLE?</span><h2 id="exit-title">退出当前对局？</h2><p id="exit-description">' + description + '</p><div class="confirm-dialog__actions"><button class="decision-button decision-button--quiet" type="button" data-action="cancel-exit">继续本局</button><button class="decision-button decision-button--positive" type="button" data-action="confirm-exit">确认退出</button></div></section></div>';
}

function statusCopy(game) {
  if (game.status === 'playable') return '一台设备，轮流操作';
  if (game.status === 'needs-rules') return '规则待确定后接入';
  return '保留入口，等待开发';
}

function renderCatalogCard(game) {
  const playable = game.status === 'playable';
  return '<article class="game-card ' + (playable ? 'game-card--featured' : '') + '" data-game-card="' + escapeHtml(game.id) + '">' +
    '<div class="game-card__topline"><span class="game-card__symbol" aria-hidden="true">' + escapeHtml(game.icon) + '</span><span class="status-pill status-pill--' + escapeHtml(game.status) + '">' + escapeHtml(game.badge) + '</span></div>' +
    '<div class="game-card__copy"><span class="eyebrow">' + escapeHtml(game.category) + ' · ' + game.minPlayers + '–' + game.maxPlayers + ' 人</span><h3>' + escapeHtml(game.name) + '</h3><p>' + escapeHtml(game.description) + '</p></div>' +
    '<button class="game-card__button" type="button" data-action="' + (playable ? 'open-game' : 'show-status') + '" data-game-id="' + escapeHtml(game.id) + '" ' + (playable ? '' : 'disabled') + '>' + (playable ? '现在开局 <span aria-hidden="true">↗</span>' : escapeHtml(statusCopy(game))) + '</button></article>';
}

function renderHome() {
  const gameCatalog = listGameEntries();
  const groups = groupGamesByCategory();
  const categoryMarkup = groups.map(({ name, games }) => '<section class="catalog-group" aria-labelledby="group-' + name + '"><div class="catalog-group__heading"><h3 id="group-' + name + '">' + escapeHtml(name) + '</h3><span>' + String(games.length).padStart(2, '0') + ' GAMES</span></div><div class="game-grid">' + games.map(renderCatalogCard).join('') + '</div></section>').join('');
  app.innerHTML = '<main class="site-shell"><header class="site-header"><a class="brand" href="#home" data-action="home" aria-label="摸鱼游戏，回到首页"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><a class="header-link" href="#library" data-action="scroll-library">游戏目录 <span aria-hidden="true">↓</span></a></header>' +
    '<section class="lan-entry" aria-label="局域网阿瓦隆"><div><span class="eyebrow">多设备 · 同一局域网</span><h2>每个人用自己的设备，<span>一起玩阿瓦隆。</span></h2><p>房主创建房间后分享页面地址与六位房间码。</p></div><div class="lan-entry__actions"><button class="primary-button" type="button" data-action="open-lan-create">创建局域网房间 <span aria-hidden="true">↗</span></button><button class="secondary-button" type="button" data-action="open-lan-join">加入房间</button></div></section>' +
    '<section class="hero" aria-labelledby="hero-title"><div class="hero__texture" aria-hidden="true"></div><div class="hero__content"><span class="eyebrow eyebrow--light"><i></i> 留一刻，给好玩的事</span><h1 id="hero-title">忙里偷闲，<br><em>开张小桌。</em></h1><p>朋友凑在一起，规则就交给游戏。<br>第一局阿瓦隆，已经备好。</p><a class="hero__button" href="#library" data-action="scroll-library">看看玩什么 <span aria-hidden="true">↓</span></a></div>' +
    '<div class="hero-art" aria-hidden="true"><div class="hero-art__orbit hero-art__orbit--one"></div><div class="hero-art__orbit hero-art__orbit--two"></div><div class="hero-art__moon"></div><div class="hero-art__tower"><span></span></div><div class="hero-art__flag">M</div><div class="hero-art__table"></div><div class="hero-art__token hero-art__token--one">?</div><div class="hero-art__token hero-art__token--two">♜</div><div class="hero-art__token hero-art__token--three">♠</div><div class="hero-art__caption">THE TABLE IS YOURS <span>EST. MMXXVI</span></div></div><div class="hero__seal"><span>让游戏</span><strong>简单<br>一点</strong></div><div class="hero__bottom"><span>朋友 · 推理 · 一点点好运</span><span>01 / 一起开局</span></div></section>' +
    '<section class="library" id="library" aria-labelledby="library-title"><div class="section-heading"><div><span class="eyebrow">挑个喜欢的，坐下来</span><h2 id="library-title">今天玩点<span>什么？</span></h2></div><span class="section-heading__aside">' + gameCatalog.length + ' 款收录<br>一款现在可玩</span></div>' + categoryMarkup + '</section>' +
    '<footer class="site-footer"><a class="brand brand--footer" href="#home" data-action="home"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><p>没有复杂门槛，只有下一轮。</p><span>© 2026 · 好好休息，认真玩耍</span></footer></main>';
}

function lanServerAddress() {
  const origin = globalThis.location?.origin ?? 'http://localhost:4173';
  const url = new URL(origin);
  return { origin: url.origin, port: url.port || (url.protocol === 'https:' ? '443' : '80') };
}

function lanConnectionLabel() {
  const status = state.lan?.connectionStatus;
  if (status === 'connected') return '已连接';
  if (status === 'connecting') return '正在连接';
  if (status === 'reconnecting') return '连接中断，正在重连';
  if (status === 'paused') return '房间正在恢复';
  if (status === 'unreachable') return '房主服务暂时不可达';
  return '尚未连接';
}

function lanStatusMarkup() {
  const host = state.lan?.room?.players?.find((player) => player.id === state.lan.room.hostPlayerId);
  const network = lanServerAddress();
  const hostLabel = state.lan?.connectionStatus === 'unreachable' || state.lan?.connectionStatus === 'paused'
    ? '房主服务不可达'
    : host?.online ? '房主设备在线' : '房主设备未连接';
  return '<div class="lan-status"><span class="status-pill status-pill--playable">服务：' + escapeHtml(lanConnectionLabel()) + '</span><span class="status-pill ' + (host?.online ? 'status-pill--playable' : 'status-pill--needs-rules') + '">' + hostLabel + '</span><span class="lan-status__address">服务地址 <strong>' + escapeHtml(network.origin) + '</strong> · 端口 <strong>' + escapeHtml(network.port) + '</strong></span></div>' + lanSessionNotice();
}

function renderLanForm() {
  const joining = state.lanForm === 'join';
  const network = lanServerAddress();
  const countOptions = Array.from({ length: 6 }, (_, index) => index + 5).map((value) => '<option value="' + value + '" ' + (value === 6 ? 'selected' : '') + '>' + value + ' 位</option>').join('');
  const formFields = joining
    ? '<label class="lan-field"><span>六位房间码</span><input name="roomCode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required value="" /></label>'
    : '<label class="lan-field"><span>目标人数</span><select name="playerCount">' + countOptions + '</select></label>';
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="home">← 游戏目录</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 局域网</small></span></span><span class="mode-note">服务地址 ' + escapeHtml(network.origin) + ' · 端口 ' + escapeHtml(network.port) + '</span></header><section class="lan-form-layout"><div class="setup-intro"><span class="eyebrow">多设备阿瓦隆</span><h1>' + (joining ? '加入<span>房间</span>' : '创建<span>房间</span>') + '</h1><p>' + (joining ? '输入房主设备显示的六位房间码。' : '房主也会占一个玩家席位。设置目标人数后，把当前页面地址分享给其他玩家。') + '</p></div><form class="player-setup lan-form" id="lan-form"><label class="lan-field"><span>你的昵称</span><input name="displayName" maxlength="40" autocomplete="nickname" required value="' + escapeHtml(state.lanName || '') + '" /></label>' + formFields + '<p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button" type="submit">' + (joining ? '加入局域网房间' : '创建房间') + ' <span aria-hidden="true">↗</span></button><p class="fine-print">会话凭据只保存在此浏览器的 sessionStorage，用于刷新后重新连接。</p></form></section></main>';
}

function renderLanClosed() {
  const heading = state.error ? '本次连接已<span>结束</span>' : '这个房间已<span>关闭</span>';
  const description = state.error || '房间已由房主关闭，或已过期。请返回首页重新创建或加入房间。';
  app.innerHTML = '<main class="play-shell"><header class="play-header"><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 局域网</small></span></span></header><section class="lan-closed"><span class="eyebrow">ROOM CLOSED</span><h1>' + heading + '</h1><p>' + escapeHtml(description) + '</p><button class="primary-button primary-button--center" type="button" data-action="dismiss-closed">返回首页</button></section></main>';
}

function renderLanLobby() {
  const room = state.lan.room;
  const players = room?.players ?? [];
  const full = players.length === room?.targetPlayerCount;
  const readyCount = players.filter((player) => player.ready).length;
  const host = state.lan.playerId === room?.hostPlayerId;
  const me = players.find((player) => player.id === state.lan.playerId);
  const startReady = full && players.every((player) => player.ready) && state.lan.connectionStatus === 'connected';
  const playerRows = Array.from({ length: room?.targetPlayerCount ?? 0 }, (_, index) => {
    const player = players[index];
    if (!player) return '<div class="lan-seat lan-seat--empty"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>等待玩家加入</strong><small>空位</small></div>';
    return '<div class="lan-seat"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + (player.id === state.lan.playerId ? ' <small>你</small>' : '') + '</strong><small>' + (player.id === room.hostPlayerId ? '房主 · ' : '') + (player.online ? '在线' : '离线') + ' · ' + (player.ready ? '已准备' : '未准备') + '</small></div>';
  }).join('');
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出房间</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 等待玩家</small></span></span><span class="phase-tag">等待开始</span></header><section class="lan-lobby">' + lanStatusMarkup() + '<div class="lan-room-card"><div><span class="eyebrow">房间码</span><strong class="lan-room-code">' + escapeHtml(room?.roomCode ?? state.lan.roomCode) + '</strong><p>其他玩家打开相同服务地址后，输入此码加入。</p></div><div class="lan-room-card__meta"><span>服务地址</span><strong>' + escapeHtml(lanServerAddress().origin) + '</strong><span>端口 ' + escapeHtml(lanServerAddress().port) + '</span></div></div><div class="lan-lobby-heading"><div><span class="eyebrow">等待名单</span><h1>玩家席位</h1></div><strong>' + players.length + ' / ' + (room?.targetPlayerCount ?? 0) + ' 位 · ' + readyCount + ' 位已准备</strong></div><div class="lan-seat-list">' + playerRows + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><div class="lan-lobby-actions"><button class="primary-button" type="button" data-action="lan-ready" data-ready="' + (!me?.ready) + '" ' + (!me || state.lan.connectionStatus !== 'connected' ? 'disabled' : '') + '>' + (me?.ready ? '取消准备' : '我已准备') + ' <span aria-hidden="true">↗</span></button>' + (host ? '<button class="secondary-button" type="button" data-action="lan-start" ' + (startReady ? '' : 'disabled') + '>所有人准备好，开始阿瓦隆</button>' : '<span class="lan-wait-note">' + (full ? (readyCount === players.length ? '房主可以开始游戏' : '等待所有玩家准备') : '等待玩家加入') + '</span>') + '</div>' + renderExitConfirmation() + '</section></main>';
}

function saveLanSession() {
  if (!state.lan?.capability) return;
  try {
    globalThis.sessionStorage.setItem(LAN_SESSION_KEY, JSON.stringify({
      roomId: state.lan.roomId,
      roomCode: state.lan.roomCode,
      playerId: state.lan.playerId,
      capability: state.lan.capability,
      isHost: state.lan.isHost,
    }));
    state.lan.sessionSaved = true;
  } catch {
    state.lan.sessionSaved = false;
  }
}

function clearLanSession() {
  const lan = state.lan;
  state.lan = null;
  if (lan?.reconnectTimer) clearTimeout(lan.reconnectTimer);
  lan?.socket?.close();
  try { globalThis.sessionStorage?.removeItem(LAN_SESSION_KEY); } catch {}
  state.showingRole = false;
  state.confirmingExit = false;
  state.selectedTeam = new Set();
}

function finishLanSession(message = '') {
  clearLanSession();
  state.screen = 'lan-closed';
  state.error = message;
  render();
}

function lanSessionNotice() {
  return state.lan?.sessionSaved === false
    ? '<p class="fine-print" role="status">浏览器未允许保存会话。本页可以继续游玩，刷新后需要重新加入。</p>'
    : '';
}

function startLanSession(response, capability, isHost) {
  if (!response.playerId || !response.roomId || !capability) {
    state.error = '服务端没有返回完整的房间会话信息。';
    state.screen = 'lan-form';
    renderLanForm();
    return;
  }
  clearLanSession();
  state.game = null;
  state.adapter = null;
  state.players = [];
  state.lan = {
    roomId: response.roomId,
    roomCode: response.roomCode ?? response.snapshot?.roomCode,
    playerId: response.playerId,
    capability,
    isHost,
    seq: response.seq ?? response.snapshot?.seq ?? 0,
    room: response.snapshot,
    publicGame: safePublicGame(response.snapshot?.game),
    privateProjection: null,
    connectionStatus: 'connecting',
    reconnectDelay: 500,
    reconnectTimer: null,
    socket: null,
    pending: new Map(),
    reconnecting: false,
  };
  state.screen = response.snapshot?.game ? 'play' : 'lan-lobby';
  state.error = '';
  saveLanSession();
  connectLanSocket();
}

function setLanMessage(text) {
  if (!state.lan) return;
  state.error = text;
  render();
}

function commandId() {
  commandCounter += 1;
  return 'ui-' + Date.now().toString(36) + '-' + commandCounter.toString(36);
}

function sendLanCommand(action, payload = {}, onAck = null) {
  const lan = state.lan;
  if (!lan || lan.connectionStatus !== 'connected' || lan.socket?.readyState !== WebSocket.OPEN) {
    state.error = '当前连接不可用，已为你尝试重连。';
    if (lan && !lan.reconnectTimer) scheduleLanReconnect();
    render();
    return false;
  }
  const id = commandId();
  if (onAck) lan.pending.set(id, onAck);
  lan.socket.send(JSON.stringify({
    type: 'command',
    commandId: id,
    roomId: lan.roomId,
    expectedSeq: lan.seq,
    action,
    payload,
  }));
  return true;
}

function roomCodeStatusError(code) {
  const messages = {
    join_rejected: '房间码无效、房间已满，或房间已关闭。',
    room_paused: '房间正在恢复，请稍后重新连接。',
    host_unavailable: '房主服务暂时不可达，请确认房主设备和服务仍在运行。',
    rate_limited: '操作太频繁，请稍后再试。',
    invalid_request: '昵称或房间信息无效，请检查后重试。',
  };
  return messages[code] ?? '操作未完成，请稍后重试。';
}

function handleLanMessage(message) {
  const lan = state.lan;
  if (!lan) return;
  if (message.type === 'welcome') {
    if (message.roomId !== lan.roomId || message.playerId !== lan.playerId) {
      lan.socket?.close();
      setLanMessage('服务端返回的房间席位与当前会话不匹配。');
      return;
    }
    lan.connectionStatus = 'connected';
    lan.reconnectDelay = 500;
    lan.reconnecting = false;
    render();
    return;
  }
  if (message.type === 'snapshot') {
    if (message.publicState?.roomId !== lan.roomId || !Number.isInteger(message.seq) || message.seq < lan.seq) return;
    lan.seq = message.seq;
    lan.room = message.publicState;
    lan.publicGame = safePublicGame(message.publicState.game);
    lan.privateProjection = null;
    if (message.privateProjection?.playerId === lan.playerId) {
      lan.privateProjection = message.privateProjection;
    }
    lan.projectionSeq = message.seq;
    state.showingRole = false;
    if (message.publicState.status === 'tombstone') {
      finishLanSession();
      return;
    } else if (message.publicState.status === 'active' || message.publicState.status === 'complete') {
      state.screen = 'play';
    } else {
      state.screen = 'lan-lobby';
    }
    state.error = '';
    render();
    return;
  }
  if (message.type === 'event') {
    if (message.roomId !== lan.roomId || !Number.isInteger(message.seq)) return;
    if (message.seq <= lan.seq) return;
    if (message.seq !== lan.seq + 1) {
      sendLanCommand('events.since', { lastSeq: lan.seq });
      return;
    }
    lan.seq = message.seq;
    lan.room = message.publicState;
    lan.publicGame = safePublicGame(message.publicState?.game);
    if (lan.publicGame?.phase !== 'reveal' || lan.publicGame?.currentPlayerId !== lan.playerId) state.showingRole = false;
    if (message.publicState?.status === 'tombstone') {
      finishLanSession();
      return;
    } else if (message.publicState?.status === 'active' || message.publicState?.status === 'complete') {
      state.screen = 'play';
    }
    state.error = '';
    render();
    return;
  }
  if (message.type === 'private_projection') {
    if (message.projection?.playerId !== lan.playerId) return;
    if (Number.isInteger(message.seq) && message.seq > lan.seq) {
      sendLanCommand('events.since', { lastSeq: lan.seq });
      return;
    }
    if (Number.isInteger(message.seq) && message.seq < (lan.projectionSeq ?? -1)) return;
    lan.projectionSeq = message.seq;
    lan.privateProjection = message.projection;
    if (lan.publicGame?.phase !== 'reveal' || lan.publicGame?.currentPlayerId !== lan.playerId) state.showingRole = false;
    render();
    return;
  }
  if (message.type === 'ack') {
    const handler = lan.pending.get(message.commandId);
    lan.pending.delete(message.commandId);
    if (typeof handler === 'function') handler(message);
    return;
  }
  if (message.type === 'error') {
    if (['auth_invalid', 'auth_required', 'capability_expired', 'session_expired'].includes(message.code)) {
      finishLanSession('当前会话已失效或过期，请返回首页重新加入房间。');
      return;
    }
    if (message.snapshot?.publicState) {
      lan.seq = message.snapshot.seq;
      lan.room = message.snapshot.publicState;
      lan.publicGame = safePublicGame(message.snapshot.publicState.game);
    }
    if (message.code === 'room_paused') {
      lan.connectionStatus = 'paused';
      lan.socket?.close();
    }
    if (message.commandId) lan.pending.delete(message.commandId);
    if (message.code === 'state_sync_required') sendLanCommand('events.since', { lastSeq: lan.seq });
    else state.error = roomCodeStatusError(message.code);
    render();
    return;
  }
  if (message.type === 'kicked') {
    if (message.reason === 'room_closed') {
      finishLanSession();
    } else {
      const reasons = {
        kicked: '房主已将你移出房间，请返回首页加入其他房间。',
        capability_expired: '当前会话已过期，请返回首页重新加入房间。',
        session_expired: '当前会话已过期，请返回首页重新加入房间。',
        left_room: '你已退出房间。',
      };
      finishLanSession(reasons[message.reason] ?? '当前会话已结束，请返回首页重新加入房间。');
    }
    return;
  }
  if (message.type === 'room_paused') {
    lan.connectionStatus = 'unreachable';
    state.error = '房间正在恢复，操作暂时不可用。';
    render();
    return;
  }
  if (message.type === 'pong') return;
}

function connectLanSocket() {
  const lan = state.lan;
  if (!lan || !globalThis.WebSocket) return;
  lan.connectionStatus = lan.reconnecting ? 'reconnecting' : 'connecting';
  let socket;
  try {
    const address = new URL('/ws', globalThis.location?.origin ?? 'http://localhost:4173');
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(address.href);
  } catch {
    scheduleLanReconnect();
    return;
  }
  lan.socket = socket;
  socket.addEventListener('open', () => {
    if (state.lan !== lan || lan.socket !== socket) return;
    socket.send(JSON.stringify({ type: 'hello', protocolVersion: 1, sessionCapability: lan.capability, roomId: lan.roomId, lastSeq: lan.seq }));
  });
  socket.addEventListener('message', (event) => {
    if (state.lan !== lan || lan.socket !== socket) return;
    try { handleLanMessage(JSON.parse(event.data)); } catch { setLanMessage('收到无法识别的服务器消息。'); }
  });
  socket.addEventListener('close', (event) => {
    if (state.lan !== lan || lan.socket !== socket) return;
    if (state.screen === 'lan-closed') return;
    if (event.code === 1008 || event.code === 4001) {
      finishLanSession(event.code === 4001
        ? '该席位已在另一个页面连接。请在当前连接页面继续游玩。'
        : '当前会话已失效或过期，请返回首页重新加入房间。');
      return;
    }
    scheduleLanReconnect();
  });
  socket.addEventListener('error', () => {
    if (state.lan === lan && lan.socket === socket) lan.connectionStatus = 'unreachable';
  });
  render();
}

function scheduleLanReconnect() {
  const lan = state.lan;
  if (!lan || lan.reconnectTimer) return;
  lan.connectionStatus = 'unreachable';
  lan.reconnecting = true;
  state.showingRole = false;
  render();
  const delay = lan.reconnectDelay;
  lan.reconnectDelay = Math.min(10000, Math.round(lan.reconnectDelay * 1.8));
  lan.reconnectTimer = setTimeout(() => {
    lan.reconnectTimer = null;
    if (state.lan === lan) connectLanSocket();
  }, delay);
}

async function restoreLanSession() {
  let saved;
  try { saved = JSON.parse(globalThis.sessionStorage?.getItem(LAN_SESSION_KEY) ?? 'null'); } catch { return; }
  if (!saved?.capability || !saved?.roomId || !saved?.playerId) return;
  state.lanName = '';
  state.lan = {
    roomId: saved.roomId, roomCode: saved.roomCode, playerId: saved.playerId,
    capability: saved.capability, isHost: saved.isHost, seq: 0,
    room: null, publicGame: null, privateProjection: null,
    connectionStatus: 'connecting', reconnectDelay: 500, reconnectTimer: null,
    socket: null, pending: new Map(), reconnecting: false, sessionSaved: true,
  };
  const lan = state.lan;
  state.screen = 'lan-lobby';
  try {
    const response = await fetch('/api/rooms/' + encodeURIComponent(saved.roomId));
    if (state.lan !== lan) return;
    if (response.status === 404) {
      finishLanSession();
      return;
    }
    if (response.ok) {
      const room = await response.json();
      if (state.lan !== lan) return;
      lan.room = room;
      lan.seq = room.seq;
      lan.publicGame = safePublicGame(room.game);
      if (room.status === 'tombstone') {
        finishLanSession();
        return;
      }
      if (room.status === 'active' || room.status === 'complete') state.screen = 'play';
    }
  } catch {
    if (state.lan !== lan) return;
    lan.connectionStatus = 'unreachable';
  }
  render();
  if (state.screen !== 'lan-closed') connectLanSocket();
}

function renderSetup() {
  if (!listGameEntries().some((game) => game.id === 'avalon' && game.adapterRegistered)) {
    state.error = '阿瓦隆游戏模块暂时不可用，请返回目录后重试。';
    return renderHome();
  }
  const count = Math.min(10, Math.max(5, state.players.length || 6));
  const names = Array.from({ length: count }, (_, index) => state.players[index]?.name ?? '玩家 ' + (index + 1));
  const options = Array.from({ length: 6 }, (_, index) => index + 5).map((value) => '<option value="' + value + '" ' + (value === count ? 'selected' : '') + '>' + value + ' 位</option>').join('');
  const fields = names.map((name, index) => '<label class="player-field"><span>' + String(index + 1).padStart(2, '0') + '</span><input name="player-' + index + '" maxlength="16" autocomplete="off" required value="' + escapeHtml(name) + '" aria-label="玩家 ' + (index + 1) + ' 昵称" /></label>').join('');
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="home">← 游戏目录</button><a class="brand" href="#home" data-action="home"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><span class="mode-note">本机轮流游玩</span></header>' +
    '<section class="setup-layout"><div class="setup-intro"><span class="eyebrow">桌游 · 5–10 人</span><h1>一局<span>阿瓦隆</span></h1><p>第一位玩家确认身份后，把设备交给下一位。所有人确认完毕，就从队长提队开始。</p><div class="setup-note"><span class="setup-note__icon">✳</span><div><strong>一台设备 · 轮流传递</strong><p>身份会逐人单独展示。请确认身边的人暂时看不到屏幕。</p></div></div></div>' +
    '<form class="player-setup" id="player-form"><div class="player-setup__heading"><div><span class="eyebrow">GAME SETUP</span><h2>谁来坐桌？</h2></div><label class="select-wrap"><span class="sr-only">玩家人数</span><select id="player-count" name="count">' + options + '</select><span aria-hidden="true">⌄</span></label></div><div class="player-fields">' + fields + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button" type="submit">洗牌，分配身份 <span aria-hidden="true">↗</span></button><p class="fine-print">本机体验，不创建账号，不会保存本局身份。</p></form></section></main>';
}

function renderRoleReveal() {
  if (state.lan) return renderLanRoleReveal();
  const playerId = state.adapter.getCurrentPlayerId(state.game);
  const role = state.adapter.getPlayerState(state.game, playerId);
  const card = state.showingRole
    ? '<span class="role-symbol" aria-hidden="true">' + (role.side === 'good' ? '✧' : '☾') + '</span><span class="eyebrow">' + escapeHtml(role.label) + '</span><h1>' + escapeHtml(role.name) + '</h1><p>' + escapeHtml(role.information) + '</p><small>记住身份，然后交给下一位。</small>'
    : '<span class="pass-card__icon" aria-hidden="true">◈</span><h1>' + escapeHtml(playerName(playerId)) + '</h1><p>请独自查看身份<br>准备好后再翻开。</p>';
  const action = state.showingRole ? 'acknowledge-role' : 'reveal-role';
  const button = state.showingRole ? (state.game.revealIndex === state.game.playerIds.length - 1 ? '隐藏身份，开始游戏' : '隐藏身份，交给下一位') : '查看我的身份';
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出本局</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 身份确认</small></span></span><span class="progress-label">' + (state.game.revealIndex + 1) + ' / ' + state.game.playerIds.length + '</span></header><section class="pass-screen"><span class="eyebrow">PASS THE DEVICE</span><div class="pass-card ' + (state.showingRole ? 'pass-card--revealed' : '') + '">' + card + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button primary-button--center" type="button" data-action="' + action + '">' + button + ' <span aria-hidden="true">↗</span></button><p class="fine-print">其他玩家请暂时回避屏幕。</p></section>' + renderExitConfirmation() + '</main>';
}

function renderLanRoleReveal() {
  const role = ownRole();
  const myTurn = state.lan.publicGame?.currentPlayerId === state.lan.playerId;
  const card = state.showingRole && role && myTurn
    ? '<span class="role-symbol" aria-hidden="true">' + (role.side === 'good' ? '✧' : '☾') + '</span><span class="eyebrow">' + escapeHtml(role.label) + '</span><h1>' + escapeHtml(role.name) + '</h1><p>' + escapeHtml(role.information) + '</p><small>确认身份后将进入下一位玩家的确认。</small>'
    : '<span class="pass-card__icon" aria-hidden="true">◈</span><h1>' + escapeHtml(playerName(state.lan.playerId)) + '</h1><p>请独自查看身份<br>准备好后再翻开。</p>';
  const canReveal = Boolean(role) && myTurn && state.lan.connectionStatus === 'connected';
  const action = state.showingRole ? 'acknowledge-role' : 'reveal-role';
  const button = state.showingRole && myTurn ? '确认身份，进入下一步' : canReveal ? '查看我的身份' : '等待我的身份信息';
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出本局</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 身份确认</small></span></span><span class="progress-label">' + escapeHtml(lanConnectionLabel()) + '</span></header><section class="pass-screen"><span class="eyebrow">YOUR PRIVATE ROLE</span><div class="pass-card ' + (state.showingRole && role ? 'pass-card--revealed' : '') + '">' + card + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button primary-button--center" type="button" data-action="' + action + '" ' + (!canReveal ? 'disabled' : '') + '>' + button + ' <span aria-hidden="true">↗</span></button><p class="fine-print">身份仅显示给当前登录设备的玩家。</p></section>' + renderExitConfirmation() + '</main>';
}

function renderQuestTrack(publicState) {
  const sizes = state.lan ? getMissionSizes(publicState.players.length) : state.adapter.getMissionSizes(state.game.playerIds.length);
  return '<div class="quest-track" aria-label="任务进展">' + Array.from({ length: 5 }, (_, index) => {
    const result = publicState.questResults[index];
    const current = publicState.quest === index + 1 && publicState.phase !== 'complete';
    const icon = result ? (result.success ? '✓' : '×') : sizes[index] + '人';
    return '<div class="quest-mark ' + (result ? (result.success ? 'quest-mark--success' : 'quest-mark--failure') : '') + ' ' + (current ? 'quest-mark--current' : '') + '"><span>0' + (index + 1) + '</span><strong>' + icon + '</strong></div>';
  }).join('') + '</div>';
}

function renderPlayers(publicState, selectedTeam = new Set()) {
  return '<div class="player-list">' + publicState.players.map((player, index) => {
    const leader = player.id === publicState.leaderId;
    const selected = publicState.team.includes(player.id) || selectedTeam.has(player.id);
    const current = player.id === publicState.currentPlayerId;
    return '<div class="seat-row ' + (current ? 'seat-row--current' : '') + ' ' + (selected ? 'seat-row--selected' : '') + '"><span class="seat-row__number">' + String(index + 1).padStart(2, '0') + '</span><span class="seat-row__name">' + escapeHtml(player.name) + (current ? '<small>正在操作</small>' : '') + '</span><span class="seat-row__badges">' + (leader ? '<span class="mini-badge">队长</span>' : '') + (publicState.team.includes(player.id) ? '<span class="mini-badge mini-badge--team">队员</span>' : '') + '</span></div>';
  }).join('') + '</div>';
}

function renderTable(message, content) {
  const view = publicGameState();
  const modeNote = state.lan ? lanConnectionLabel() : '本机轮流游玩';
  const privateStatus = state.lan && ownRole() ? '<div class="private-reminder">你的身份：<strong>' + escapeHtml(ownRole().name) + '</strong> · ' + escapeHtml(ownRole().information) + '</div>' : '';
  const privateBanner = state.lan ? privateStatus : '<div class="sidebar-note"><span aria-hidden="true">✳</span>本机传屏模式：每位玩家按顺序操作，不需要创建房间或账号。</div>';
  app.innerHTML = '<main class="table-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出本局</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · ' + modeNote + '</small></span></span><span class="phase-tag">' + phaseName(view.phase) + '</span></header><section class="table-layout"><div class="table-main"><div class="table-kicker"><span class="eyebrow">THE AVALON TABLE</span><span>第 ' + view.quest + ' / 5 轮</span></div><h1>' + message + '</h1>' + renderQuestTrack(view) + content + '</div><aside class="table-sidebar"><div class="sidebar-heading"><span class="eyebrow">玩家座位</span><span>' + view.players.length + ' 位在桌</span></div>' + renderPlayers(view, state.selectedTeam) + privateBanner + '</aside></section>' + renderExitConfirmation() + '</main>';
}

function renderTeamSelection() {
  const view = publicGameState();
  const required = state.lan ? getMissionSizes(view.players.length)[view.quest - 1] : state.adapter.getMissionSizes(state.game.playerIds.length)[state.game.quest - 1];
  const selectedNames = [...state.selectedTeam].map((id) => '<span>' + escapeHtml(playerName(id)) + '</span>').join('') || '<span class="selected-strip__empty">还没选人</span>';
  const isMyTurn = !state.lan || view.currentPlayerId === state.lan.playerId;
  const canAct = isMyTurn && (!state.lan || state.lan.connectionStatus === 'connected');
  const candidates = view.players.map((player, index) => '<button type="button" class="candidate ' + (state.selectedTeam.has(player.id) ? 'candidate--selected' : '') + '" data-action="toggle-player" data-player-id="' + escapeHtml(player.id) + '" aria-pressed="' + state.selectedTeam.has(player.id) + '" ' + (!canAct ? 'disabled' : '') + '><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><i>' + (state.selectedTeam.has(player.id) ? '✓' : '+') + '</i></button>').join('');
  const content = '<div class="turn-banner"><span class="turn-banner__icon">♙</span><div><small>' + (isMyTurn ? '轮到你提队' : '轮到队长提队') + '</small><strong>' + escapeHtml(playerName(view.currentPlayerId)) + '</strong></div><span class="turn-banner__count">' + required + ' 人<br>出任务</span></div><div class="selection-tools"><p>点选 ' + required + ' 位队员，队长可以选自己。</p><span>' + state.selectedTeam.size + ' / ' + required + ' 已选</span></div><div class="candidate-grid">' + candidates + '</div><div class="selected-strip">本轮队伍 <div>' + selectedNames + '</div></div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button" type="button" data-action="propose-team" ' + (state.selectedTeam.size === required && isMyTurn && (!state.lan || state.lan.connectionStatus === 'connected') ? '' : 'disabled') + '>交给大家表决 <span aria-hidden="true">↗</span></button>';
  renderTable('组一支队，<em>一起出发。</em>', content);
}

function renderTeamVote() {
  const view = publicGameState();
  const votes = view.teamVotesRemaining;
  const team = view.team.map(playerName).join('、');
  const canAct = !state.lan || (view.currentPlayerId === state.lan.playerId && state.lan.connectionStatus === 'connected');
  const content = '<div class="proposal-card"><span class="eyebrow">队长 ' + escapeHtml(playerName(view.leaderId)) + ' 提议</span><h2>这支队伍，<br>你信得过吗？</h2><p>' + escapeHtml(team) + '</p><div class="proposal-card__meter"><span style="width:' + (votes / view.players.length) * 100 + '%"></span></div><small>' + (votes === 0 ? '表决尚未开始' : '已有 ' + votes + ' / ' + view.players.length + ' 位完成表决') + ' · 结果在全员投票后公开</small></div><div class="turn-banner"><span class="turn-banner__icon">☞</span><div><small>' + (canAct ? '轮到你私下表决' : '把设备交给') + '</small><strong>' + escapeHtml(playerName(view.currentPlayerId)) + '</strong></div><span class="turn-banner__count">私人<br>表决</span></div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><div class="decision-row"><button class="decision-button decision-button--quiet" type="button" data-action="team-vote" data-approve="false" ' + (!canAct ? 'disabled' : '') + '>拒绝队伍 <span>×</span></button><button class="decision-button decision-button--positive" type="button" data-action="team-vote" data-approve="true" ' + (!canAct ? 'disabled' : '') + '>同意出发 <span>✓</span></button></div>';
  renderTable('每个人都投，<em>结果稍后揭晓。</em>', content);
}

function renderMission() {
  const view = publicGameState();
  const id = view.currentPlayerId;
  const role = state.lan ? ownRole() : state.adapter.getPlayerState(state.game, id);
  const evil = role?.side === 'evil';
  const votes = view.missionVotesRemaining;
  const canAct = !state.lan || (id === state.lan.playerId && state.lan.connectionStatus === 'connected' && Boolean(role));
  const teamLength = state.lan ? (view.team?.length ?? 0) : state.game.team.length;
  const roleCopy = role ? escapeHtml(role.name) : '等待身份';
  const privateCopy = role ? '<div class="private-reminder">身份：<strong>' + escapeHtml(role.name) + '</strong> · ' + escapeHtml(role.information) + '</div>' : '';
  const content = '<div class="mission-card"><span class="eyebrow">队员的私人行动</span><h2>愿这趟任务<br><em>平安回来。</em></h2><p>本轮队伍：' + escapeHtml(view.team.map(playerName).join('、')) + '</p><div class="mission-card__meter"><span style="width:' + (teamLength ? (votes / teamLength) * 100 : 0) + '%"></span></div><small>' + votes + ' / ' + teamLength + ' 位队员已行动 · 结果不显示是谁投的</small></div><div class="turn-banner"><span class="turn-banner__icon">◈</span><div><small>' + (canAct ? '轮到你执行任务' : '队员确认身份后行动') + '</small><strong>' + escapeHtml(playerName(id)) + '</strong></div><span class="turn-banner__count">' + roleCopy + '<br>私下查看</span></div>' + privateCopy + '<p class="form-error" role="alert">' + escapeHtml(state.error) + '</p>';
  const actionMarkup = '<div class="decision-row"><button class="decision-button decision-button--positive" type="button" data-action="mission-vote" data-succeeds="true" ' + (!canAct ? 'disabled' : '') + '>' + (evil ? '让任务成功' : '确认任务成功') + ' <span>✓</span></button>' + (evil ? '<button class="decision-button decision-button--quiet" type="button" data-action="mission-vote" data-succeeds="false" ' + (!canAct ? 'disabled' : '') + '>秘密破坏 <span>×</span></button>' : '') + '</div>';
  renderTable('任务在前，<em>立场在心。</em>', content + actionMarkup + '<p class="fine-print">你的身份与行动请勿透露给其他玩家。</p>');
}

function renderAssassination() {
  const view = publicGameState();
  const canAct = !state.lan || (view.currentPlayerId === state.lan.playerId && state.lan.connectionStatus === 'connected');
  const targets = view.players.filter((player) => player.id !== view.currentPlayerId).map((player, index) => '<button type="button" class="candidate" data-action="assassinate" data-player-id="' + escapeHtml(player.id) + '" ' + (!canAct ? 'disabled' : '') + '><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><i>↗</i></button>').join('');
  const content = '<div class="finale-card"><span class="finale-card__symbol">☾</span><span class="eyebrow">THE FINAL MOVE</span><h2>胜负未定，<br>刺客还有一击。</h2><p>把设备交给 ' + escapeHtml(playerName(view.currentPlayerId)) + '，选择你认为的梅林。</p></div><div class="candidate-grid candidate-grid--targets">' + targets + '</div><p class="fine-print">刺客选错，亚瑟阵营获胜。</p>';
  renderTable('梅林是谁？<em>最后一猜。</em>', content);
}

function renderComplete() {
  const view = publicGameState();
  const good = view.winner === 'good';
  const winner = good ? '亚瑟阵营' : '莫德雷德阵营';
  const recap = view.players.map((player, index) => '<div class="recap-row"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><span class="recap-role ' + (['merlin', 'loyal'].includes(view.roles?.[player.id]) ? 'recap-role--good' : 'recap-role--evil') + '">' + escapeHtml(ROLE_NAMES[view.roles?.[player.id]] ?? '身份待同步') + '</span></div>').join('');
  const ending = view.assassinTarget ? '刺客选择了 ' + escapeHtml(playerName(view.assassinTarget)) + '。'
    : view.consecutiveRejections === 5 ? '五次队伍提案全部遭到否决。'
    : view.questResults.filter((result) => !result.success).length === 3 ? '三次任务失败，莫德雷德阵营获胜。'
    : '刺杀阶段结束，亚瑟阵营获胜。';
  const content = '<div class="result-card ' + (good ? 'result-card--good' : 'result-card--evil') + '"><span class="result-card__symbol">' + (good ? '✧' : '☾') + '</span><span class="eyebrow">THE GAME IS OVER</span><h2>' + winner + '<br><em>赢得本局。</em></h2><p>' + ending + '</p></div><div class="role-recap"><span class="eyebrow">身份揭晓</span>' + recap + '</div><button class="primary-button" type="button" data-action="new-game">再开一局 <span aria-hidden="true">↗</span></button>';
  renderTable('终于揭晓，<em>是你们赢了。</em>', content);
}

function render() {
  if (state.screen === 'lan-form') return renderLanForm();
  if (state.screen === 'lan-lobby' && state.lan) return renderLanLobby();
  if (state.screen === 'lan-closed') return renderLanClosed();
  if (state.screen === 'home') return renderHome();
  if (state.screen === 'setup') return renderSetup();
  const phase = state.lan?.publicGame?.phase ?? state.game?.phase;
  if (phase === 'reveal') return renderRoleReveal();
  if (phase === 'team-selection') return renderTeamSelection();
  if (phase === 'team-vote') return renderTeamVote();
  if (phase === 'mission') return renderMission();
  if (phase === 'assassination') return renderAssassination();
  if (phase === 'complete') return renderComplete();
  renderHome();
}

function runAction(action) {
  state.error = '';
  try {
    switch (action.type) {
      case 'open-lan-create':
        state.lanForm = 'create';
        state.screen = 'lan-form';
        break;
      case 'open-lan-join':
        state.lanForm = 'join';
        state.screen = 'lan-form';
        break;
      case 'dismiss-closed':
        state.screen = 'home';
        state.confirmingExit = false;
        break;
      case 'lan-ready':
        sendLanCommand('room.ready', { ready: action.ready });
        return;
      case 'lan-start':
        sendLanCommand('room.start');
        return;
      case 'open-game':
        state.screen = 'setup';
        state.players = Array.from({ length: 6 }, (_, index) => ({ id: 'p' + (index + 1), name: '玩家 ' + (index + 1) }));
        break;
      case 'home':
        state.screen = 'home';
        state.game = null;
        state.adapter = null;
        state.confirmingExit = false;
        state.players = [];
        break;
      case 'scroll-library':
        document.querySelector('#library')?.scrollIntoView({ behavior: 'smooth' });
        return;
      case 'toggle-player':
        if (state.lan && (state.lan.publicGame?.phase !== 'team-selection' || state.lan.publicGame.currentPlayerId !== state.lan.playerId || state.lan.connectionStatus !== 'connected')) return;
        if (state.selectedTeam.has(action.playerId)) state.selectedTeam.delete(action.playerId);
        else state.selectedTeam.add(action.playerId);
        break;
      case 'propose-team':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId) return;
          sendLanCommand('game.proposeTeam', { teamPlayerIds: [...state.selectedTeam] });
          state.selectedTeam = new Set();
          render();
          return;
        }
        state.adapter.actions.proposeTeam(state.game, state.adapter.getCurrentPlayerId(state.game), [...state.selectedTeam]);
        state.selectedTeam = new Set();
        break;
      case 'reveal-role':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId || !ownRole()) return;
          state.showingRole = true;
          render();
          return;
        }
        state.showingRole = true;
        break;
      case 'acknowledge-role':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId || !ownRole()) return;
          sendLanCommand('game.acknowledgeRole', {}, () => {
            state.showingRole = false;
            render();
          });
          return;
        }
        state.adapter.actions.acknowledgeRole(state.game, state.adapter.getCurrentPlayerId(state.game));
        state.showingRole = false;
        break;
      case 'request-exit':
        state.confirmingExit = true;
        break;
      case 'cancel-exit':
        state.confirmingExit = false;
        break;
      case 'confirm-exit':
        if (state.lan) {
          const lobbyHost = state.lan.isHost && state.lan.room?.status === 'lobby';
          if (lobbyHost) {
            sendLanCommand('room.close', {}, () => {
              clearLanSession();
              state.confirmingExit = false;
              state.screen = 'lan-closed';
              state.error = '';
              render();
            });
            return;
          }
          sendLanCommand('room.leave', {}, () => {
            clearLanSession();
            state.confirmingExit = false;
            state.screen = 'home';
            state.error = '';
            render();
          });
          return;
        }
        state.confirmingExit = false;
        state.screen = 'home';
        state.game = null;
        state.adapter = null;
        state.players = [];
        state.selectedTeam = new Set();
        break;
      case 'team-vote':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId) return;
          sendLanCommand('game.castTeamVote', { approved: action.approve });
          return;
        }
        state.adapter.actions.castTeamVote(state.game, state.adapter.getCurrentPlayerId(state.game), action.approve);
        break;
      case 'mission-vote':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId || !ownRole()) return;
          sendLanCommand('game.castMissionVote', { succeeds: action.succeeds });
          return;
        }
        state.adapter.actions.castMissionVote(state.game, state.adapter.getCurrentPlayerId(state.game), action.succeeds);
        break;
      case 'assassinate':
        if (state.lan) {
          if (state.lan.publicGame?.currentPlayerId !== state.lan.playerId) return;
          sendLanCommand('game.assassinate', { targetId: action.playerId });
          return;
        }
        state.adapter.actions.assassinate(state.game, state.adapter.getCurrentPlayerId(state.game), action.playerId);
        break;
      case 'new-game':
        if (state.lan) {
          state.confirmingExit = true;
          break;
        }
        state.screen = 'setup';
        state.game = null;
        state.adapter = null;
        break;
      default:
        return;
    }
    render();
    if (action.type === 'home') window.scrollTo({ top: 0, behavior: 'instant' });
  } catch (error) {
    state.error = error instanceof Error ? error.message : '这一步没有完成，请再试一次。';
    render();
  }
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  runAction({ type: target.dataset.action, gameId: target.dataset.gameId, playerId: target.dataset.playerId, approve: target.dataset.approve === 'true', succeeds: target.dataset.succeeds === 'true', ready: target.dataset.ready === 'true' });
});

app.addEventListener('change', (event) => {
  if (event.target.id !== 'player-count') return;
  const oldNames = state.players.map((player) => player.name);
  state.players = Array.from({ length: Number(event.target.value) }, (_, index) => ({ id: 'p' + (index + 1), name: oldNames[index] ?? '玩家 ' + (index + 1) }));
  state.error = '';
  renderSetup();
});

app.addEventListener('submit', (event) => {
  if (event.target.id === 'lan-form') {
    event.preventDefault();
    const form = new FormData(event.target);
    const displayName = String(form.get('displayName') ?? '').trim();
    state.lanName = displayName;
    const joining = state.lanForm === 'join';
    const requestBody = joining
      ? { roomCode: String(form.get('roomCode') ?? '').trim(), displayName }
      : { gameId: 'avalon', playerCount: Number(form.get('playerCount')), displayName };
    const endpoint = joining ? '/api/rooms/join' : '/api/rooms';
    fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(requestBody),
    }).then(async (response) => {
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error?.code ?? 'host_unavailable');
      startLanSession(result, result.capability, !joining);
    }).catch((failure) => {
      state.error = roomCodeStatusError(failure.message);
      renderLanForm();
    });
    return;
  }
  if (event.target.id !== 'player-form') return;
  event.preventDefault();
  const form = new FormData(event.target);
  const count = Number(form.get('count'));
  const players = Array.from({ length: count }, (_, index) => ({ id: 'p' + (index + 1), name: String(form.get('player-' + index) ?? '').trim() }));
  try {
    state.game = createRegisteredGame('avalon', players);
    state.adapter = getGameAdapter('avalon');
    state.players = players;
    state.screen = 'play';
    state.selectedTeam = new Set();
    state.showingRole = false;
    state.error = '';
    render();
  } catch (error) {
    state.error = error instanceof Error ? error.message : '设置没有完成，请检查玩家名单。';
    renderSetup();
  }
});

render();
void restoreLanSession();
