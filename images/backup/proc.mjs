// Runs a program and returns what it printed, without a shell (arguments are never parsed) and with the environment given,
// nothing else. Never throws: a program that cannot start answers code -1. Output is kept to its last MAX characters.
import { spawn } from 'node:child_process';

const MAX = 100_000;

export function run(cmd, args, { cwd, env = {}, signal, timeoutMs = 6 * 3_600_000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    const add = (chunk) => { out = (out + chunk).slice(-MAX); };
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      return resolve({ code: -1, out: String(e.code ?? e.name) });
    }
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', (e) => resolve({ code: -1, out: `${out}${e.code ?? e.name}` }));
    child.on('close', (code) => resolve({ code: code ?? -1, out }));
  });
}

// The last few non-empty lines of an output, for a failure cause.
export const tail = (text, n = 3) => text.split('\n').map((l) => l.trim()).filter(Boolean).slice(-n).join(' | ').slice(0, 400);
