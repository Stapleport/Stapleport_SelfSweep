import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(__dirname, '..');
const ENV_NAME = 'SWEEP_PRIVATE_KEY';
const TEST_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const TEST_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

const userArgs = process.argv.slice(2);
const printArgs = userArgs.includes('--print-args');
const passthrough = userArgs.filter((a) => a !== '--print-args');

const argv = ['npx', 'wrangler', 'dev', '--test-scheduled', ...passthrough, '--var', `${ENV_NAME}:${TEST_KEY}`];

if (printArgs) {
    const masked = argv.map((a) => (a.startsWith(`${ENV_NAME}:`) ? `${ENV_NAME}:${TEST_ADDR.slice(0, 6)}…${TEST_ADDR.slice(-4)}` : a));
    console.log('[dev-with-mnemonic] cwd:', REPO_DIR);
    console.log('[dev-with-mnemonic] argv:', masked.join(' '));
    console.log(`[dev-with-mnemonic] （${ENV_NAME} 值已打码；上行显示的是公开测试地址，非私钥）`);
    process.exit(0);
}

const child = spawn(argv[0], argv.slice(1), { cwd: REPO_DIR, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
