import { createLanServer } from './lan-server.js';

function parseArguments(argumentsList) {
  const options = {};
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === '--host') options.host = argumentsList[++index];
    else if (argument === '--port') options.port = Number(argumentsList[++index]);
    else if (argument === '--data-dir') options.dataDir = argumentsList[++index];
    else throw new Error(`Unknown argument: ${argument}`);
  }
  return options;
}

const service = await createLanServer(parseArguments(process.argv.slice(2)));
const address = await service.listen();
process.stdout.write(`摸鱼游戏 LAN 服务已启动 http://${address.address}:${address.port}\n`);

async function stop() {
  await service.close();
}

process.once('SIGINT', () => { void stop().finally(() => process.exit(0)); });
process.once('SIGTERM', () => { void stop().finally(() => process.exit(0)); });
