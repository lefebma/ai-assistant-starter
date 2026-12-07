import { readFileSync } from 'node:fs'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Read a pid a shell wrote with `echo $! > file`. The file exists before the pid is in it. */
export async function readPidWhenWritten(file: string, timeoutMs = 5000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const pid = Number(readFileSync(file, 'utf-8').trim())
      if (pid > 0) return pid
    } catch {
      // not created yet
    }
    if (Date.now() > deadline) throw new Error(`no pid in ${file} after ${timeoutMs}ms`)
    await sleep(20)
  }
}

/** Resolve once the process is gone (kill -0 throws). A fixed sleep before the check is a race on a loaded box. */
export async function waitUntilGone(pid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    if (Date.now() > deadline) throw new Error(`process ${pid} still running after ${timeoutMs}ms`)
    await sleep(20)
  }
}
