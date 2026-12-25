import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(projectRoot, 'dist');

await mkdir(outputDirectory, { recursive: true });
await cp(path.join(projectRoot, 'index.html'), path.join(outputDirectory, 'index.html'));
await cp(path.join(projectRoot, 'styles.css'), path.join(outputDirectory, 'styles.css'));
await cp(path.join(projectRoot, 'src'), path.join(outputDirectory, 'src'), { recursive: true });
await cp(path.join(projectRoot, 'assets'), path.join(outputDirectory, 'assets'), { recursive: true });

process.stdout.write('Static site built to ' + outputDirectory + '\n');
