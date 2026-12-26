import { closeSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.mjs';

// Also serialize separate CLI and MCP processes using the same browser profile.
export async function withApplyLock(env, task) {
  const home = dataDir(env);
  mkdirSync(home, { recursive: true });
  const path = join(home, 'apply.lock');
  let fd;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('已有投递在执行，已停止。请核实运行状态及 apply.lock。');
    throw err;
  }
  try {
    return await task();
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}
