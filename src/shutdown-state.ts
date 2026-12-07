/**
 * Whether this process has started shutting down. Set by the SIGTERM/SIGINT
 * handler in index.ts, read by code that has to tell a restart apart from an
 * owner's Stop (a web turn cut off by a restart says so; a stopped one does not).
 */
let shuttingDown = false

export function markShuttingDown(): void {
  shuttingDown = true
}

export function isShuttingDown(): boolean {
  return shuttingDown
}

export function resetShuttingDownForTest(): void {
  shuttingDown = false
}
