export const gameCatalog = [
  { id: 'short-deck', name: '德州短牌', category: '牌类', description: '短牌牌型与完整下注流程', minPlayers: 2, maxPlayers: 6, status: 'planned', badge: '规划中', icon: '♠' },
  { id: 'bullfight', name: '牛牛', category: '牌类', description: '轻松分牌，快速比牌', minPlayers: 2, maxPlayers: 6, status: 'planned', badge: '规划中', icon: '♦' },
  { id: 'showdown', name: '炸金花', category: '牌类', description: '简洁明快的牌桌对决', minPlayers: 2, maxPlayers: 6, status: 'planned', badge: '规划中', icon: '♥' },
  { id: 'werewolf', name: '狼人杀', category: '桌游', description: '8–12 人身份推理与讨论', minPlayers: 8, maxPlayers: 12, status: 'planned', badge: '规划中', icon: '☾' },
  { id: 'avalon', name: '阿瓦隆', category: '桌游', description: '隐藏身份、组队出征与推理', minPlayers: 5, maxPlayers: 10, status: 'playable', badge: '现在可玩', icon: '⚔' },
  { id: 'monopoly', name: '大富翁', category: '桌游', description: '棋盘经营与交易规则待定', minPlayers: 2, maxPlayers: 6, status: 'needs-rules', badge: '待定玩法', icon: '⌂' },
];

export function getGameById(gameId) {
  return gameCatalog.find((game) => game.id === gameId);
}

export function groupGamesByCategory(games = gameCatalog) {
  const categories = new Map();
  for (const game of games) {
    const group = categories.get(game.category) ?? [];
    group.push(game);
    categories.set(game.category, group);
  }
  return [...categories.entries()].map(([name, entries]) => ({ name, games: entries }));
}
