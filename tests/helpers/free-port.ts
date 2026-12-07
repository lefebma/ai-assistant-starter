/**
 * Start the HTTP server on a port the OS picks, and wait until it answers.
 *
 * Suites used to draw a random port from a hand-assigned band. The bands
 * overlapped (5700 was taken by four files), and a fetch to a port another
 * suite's server owns still answers, so a collision showed up as a stray 401 or
 * a wrong body instead of an EADDRINUSE. Port 0 cannot collide.
 */
export async function startOnFreePort(server: {
  startHttpServer: (port: number) => void
  listeningPort: () => number | null
}): Promise<number> {
  server.startHttpServer(0)
  const deadline = Date.now() + 5000
  for (;;) {
    const port = server.listeningPort()
    if (port) {
      try {
        await fetch(`http://127.0.0.1:${port}/__ready__`)
        return port
      } catch {
        // not accepting yet
      }
    }
    if (Date.now() > deadline) throw new Error('HTTP server did not start within 5s')
    await new Promise((r) => setTimeout(r, 25))
  }
}
