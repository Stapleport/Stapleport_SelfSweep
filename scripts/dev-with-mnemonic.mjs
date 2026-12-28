import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const argv = ['run', 'dev:sweep', '--', '--var', 'DRY_RUN:true'];
if (process.argv.includes('--print-args')) {
  console.log('npm', ...argv);
} else {
  console.log('This compatibility command now starts the keyless dry run. Set EXECUTOR_ADDRESS in .dev.vars.');
  const child = spawn('npm', argv, { cwd: root, stdio: 'inherit' });
  child.on('exit', code => process.exitCode = code ?? 1);
}
