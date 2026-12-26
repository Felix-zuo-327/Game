import { networkInterfaces } from 'node:os';
import { createLanServer } from './lan-server.js';

function parseArguments(argumentsList) {
  const options = {};
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (!['--host', '--port', '--data-dir'].includes(argument)) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argumentsList[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    if (argument === '--host') options.host = value;
    else if (argument === '--port') options.port = Number(value);
    else options.dataDir = value;
  }
  return options;
}

const service = await createLanServer(parseArguments(process.argv.slice(2)));
const address = await service.listen();
const boundHost = address.family === 'IPv6' ? `[${address.address}]` : address.address;
process.stdout.write(`摸鱼游戏 LAN 服务已启动 http://${boundHost}:${address.port}\n`);
if (address.address === '0.0.0.0') {
  const interfaces = Object.values(networkInterfaces()).flat();
  const privateAddresses = interfaces.filter((entry) => entry?.family === 'IPv4' && !entry.internal &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/u.test(entry.address));
  for (const entry of privateAddresses) {
    process.stdout.write(`局域网访问地址 http://${entry.address}:${address.port}\n`);
  }
  process.stdout.write('同一局域网的玩家使用房主的 Wi-Fi 或以太网地址打开页面，再输入房间码。\n');
}

async function stop() {
  await service.close();
}

process.once('SIGINT', () => { void stop().finally(() => process.exit(0)); });
process.once('SIGTERM', () => { void stop().finally(() => process.exit(0)); });
