// Reads notes again a batch at a time, tries one whose read failed for a while again later and ignores the answers to
// reads and listings sent before the last resync or forget

// Refusals that mean the note is gone or no longer the plugin's to read. Any other is passing: the gate or the luoshu is
// starting, busy or down
const GONE = new Set(['not-found', 'not-granted', 'switched-off'])
// A read that fails for a while goes again after a second, doubling to half a minute while it keeps failing, for at
// most this many notes at once
const MAX_RETRIES = 1024
const FIRST_RETRY_MS = 1000
const LAST_RETRY_MS = 30_000
// Reads go this many at a time, so they never fill the calls the plugin may have in flight and nothing else it asks
// waits behind them
const BATCH = 16

export type Answer<Note> = { ok: true, value: Note } | { ok: false, refused: { code: string } }

export type RereadOptions<Note> = {
  read(path: string): Promise<Answer<Note>>
  found(path: string, note: Note): void | Promise<void>
  gone(path: string): void
  // Every note due has been read
  drained(): void
  // Asks for a listing, which reads what it names and tells listed how it ended
  list(): void
  threw(err: unknown): void
}

export class Reread<Note> {
  private readonly options: RereadOptions<Note>
  private resyncs = 0
  private readonly retries = new Set<string>()
  // A whole listing is owed from the start, since a resync and since a failed read found retries full, so a note may be
  // in neither what the plugin holds nor retries. With listAgain the next retry asks for it
  private owed = true
  private listAgain = false
  private retryMs = FIRST_RETRY_MS
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  // Set from a forget to the next resync, while nothing is read
  private forgotten = false
  // Notes to read, read by one loop a batch at a time
  private readonly due = new Set<string>()
  private draining: Promise<void> | null = null

  constructor(options: RereadOptions<Note>) {
    this.options = options
  }

  // The resyncs and forgets so far
  get generation(): number {
    return this.resyncs
  }

  // Done once every note due has been read, these among them
  read(paths: Iterable<string>): Promise<void> {
    if (this.forgotten) return Promise.resolve()
    for (const path of paths) this.due.add(path)
    if (this.draining === null && this.due.size > 0) this.draining = this.drain()
    return this.draining ?? Promise.resolve()
  }

  // Reads one note now. An answer that comes after a resync is dropped and the note is read again
  async refresh(path: string): Promise<void> {
    const sent = this.generation
    const read = await this.options.read(path)
    if (sent !== this.generation) {
      void this.read([path]).catch(this.options.threw)
      return
    }
    if (!read.ok) {
      if (GONE.has(read.refused.code)) {
        this.retries.delete(path)
        this.options.gone(path)
        return
      }
      if (this.retries.size < MAX_RETRIES) this.retries.add(path)
      else this.owed = this.listAgain = true
      this.retryLater()
      return
    }
    this.retries.delete(path)
    if (this.retries.size === 0 && !this.owed) this.retryMs = FIRST_RETRY_MS
    await this.options.found(path, read.value)
  }

  // Events were dropped, or the notes folder is another one. The caller forgets all it read before, then names the notes
  // it held, which are read again. A listing is asked for, since a note may have been made
  resync(held: readonly string[]): void {
    this.forgotten = false
    this.startOver()
    void this.read([...held, ...this.retries]).catch(this.options.threw)
    this.options.list()
  }

  // No change is heard from here on. Every read due, waiting or on its way is dropped and none is made until a resync
  forget(): void {
    this.forgotten = true
    this.startOver()
    this.due.clear()
    this.retries.clear()
  }

  // Whether a note waits to be tried again
  retrying(path: string): boolean {
    return this.retries.has(path)
  }

  // How a listing asked for at the generation sent ended. false for one a resync came after, which says nothing of the
  // folder now. One cut short while a whole one is owed is asked for again later
  listed(sent: number, refused: string | null): boolean {
    if (sent !== this.generation) return false
    if (refused === null || GONE.has(refused)) this.owed = false
    else if (this.owed) {
      this.listAgain = true
      this.retryLater()
    }
    return true
  }

  stop(): void {
    this.stopped = true
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
  }

  // What was sent before counts for nothing and a whole listing is owed. The wait a note that keeps failing grew starts
  // over, so what fails now is tried again soon
  private startOver(): void {
    this.resyncs++
    this.owed = true
    this.listAgain = false
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retryMs = FIRST_RETRY_MS
  }

  private retryLater(): void {
    if (this.retryTimer !== null || this.stopped) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS)
      void this.read(this.retries).catch(this.options.threw)
      if (this.listAgain) {
        this.listAgain = false
        this.options.list()
      }
    }, this.retryMs)
  }

  private async drain(): Promise<void> {
    try {
      while (this.due.size > 0) {
        const batch = [...this.due].slice(0, BATCH)
        for (const path of batch) this.due.delete(path)
        await Promise.all(batch.map(path => this.refresh(path)))
      }
      this.options.drained()
    } finally {
      this.draining = null
    }
  }
}
