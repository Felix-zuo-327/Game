import { gameCatalog } from './catalog.js';
import { avalonGameAdapter } from './games/avalon/engine.js';

const adapters = new Map();

export function registerGameAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) {
    throw new Error('游戏适配器必须是对象。');
  }
  if (typeof adapter.id !== 'string' || adapter.id.trim() === '') {
    throw new Error('游戏适配器必须提供有效的 id。');
  }

  const catalogEntry = gameCatalog.find((game) => game.id === adapter.id);
  if (!catalogEntry) throw new Error('游戏适配器没有对应的目录条目。');
  if (catalogEntry.status !== 'playable') throw new Error('目录中没有启用这款游戏。');
  if (!Number.isInteger(adapter.version) || adapter.version < 1) {
    throw new Error('游戏适配器必须声明正整数版本。');
  }
  if (adapter.minPlayers !== catalogEntry.minPlayers || adapter.maxPlayers !== catalogEntry.maxPlayers) {
    throw new Error('游戏适配器人数范围必须与目录配置一致。');
  }

  const requiredMethods = [
    'createGame',
    'getPublicState',
    'getPlayerState',
    'getCurrentPlayerId',
    'getMissionSizes',
  ];
  let missingMethod;
  try {
    missingMethod = requiredMethods.find((methodName) => typeof adapter[methodName] !== 'function');
  } catch {
    throw new Error('游戏适配器方法定义无法读取。');
  }
  if (missingMethod) {
    throw new Error('游戏适配器缺少必需方法：' + missingMethod + '。');
  }

  let hasValidActions = false;
  try {
    const actionNames = adapter.actions && typeof adapter.actions === 'object' && !Array.isArray(adapter.actions)
      ? Object.keys(adapter.actions)
      : [];
    hasValidActions = actionNames.length > 0
      && actionNames.every((actionName) => typeof adapter.actions[actionName] === 'function');
  } catch {
    hasValidActions = false;
  }
  if (!hasValidActions) {
    throw new Error('游戏适配器 actions 必须包含至少一个函数动作。');
  }
  if (adapters.has(adapter.id)) throw new Error('这款游戏已经注册。');

  adapters.set(adapter.id, adapter);
}

export function getGameAdapter(gameId) {
  return adapters.get(gameId);
}

export function listGameEntries() {
  return gameCatalog.map((game) => ({
    ...game,
    adapterRegistered: adapters.has(game.id),
  }));
}

export function createRegisteredGame(gameId, players, randomInt) {
  if (!Array.isArray(players)) {
    throw new Error('玩家列表必须是数组。');
  }

  const adapter = getGameAdapter(gameId);
  if (!adapter) throw new Error('这款游戏暂时不能开始。');
  if (players.length < adapter.minPlayers || players.length > adapter.maxPlayers) {
    throw new Error('当前人数不符合这款游戏的开局要求。');
  }
  return adapter.createGame(players, randomInt);
}

registerGameAdapter(avalonGameAdapter);
