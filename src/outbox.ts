import type { BeforeSend, Message, Provider } from "./messages.js"

interface OutboxOptions {
  /** How many messages may be on their way at the same time. */
  concurrency: number
  /** How long one message may hold up the others, in milliseconds. */
  patience: number
}

interface Entry {
  message: Message
  /** To call once it is sent, forgotten, or has taken too long. */
  finish(): void
}

// What a provider that answers too slowly, or not at all, may cost in memory.
const MAX_WAITING = 10_000

const logError = (error: unknown) => {
  console.error("[analytics] A message was not sent.", error)
}

/** Sends messages in order, a few at a time, through `beforeSend` and then the provider. */
export class Outbox {
  provider: Provider | null = null
  beforeSend: BeforeSend | undefined
  private waiting: Entry[] = []
  private isFull = false
  private running = 0
  private readonly unfinished = new Set<Promise<void>>()
  private clearings = 0

  constructor(private readonly options: OutboxOptions) {}

  add(message: Message): void {
    if (this.waiting.length >= MAX_WAITING) {
      if (!this.isFull)
        console.error(
          "[analytics] Too many messages are waiting. New ones are dropped.",
        )
      this.isFull = true
      return
    }
    const entry: Entry = { message, finish() {} }
    const finished = new Promise<void>((resolve) => {
      entry.finish = resolve
    }).then(() => {
      this.unfinished.delete(finished)
    })
    this.unfinished.add(finished)
    this.waiting.push(entry)
    this.sendNext()
  }

  /** Forgets what has not left yet. */
  clear(): void {
    for (const { finish } of this.waiting.splice(0)) finish()
    this.clearings += 1
  }

  /** Sends everything at once: the page is about to close. */
  sendAll(): void {
    for (const { message, finish } of this.waiting.splice(0))
      void this.send(message).then(finish)
  }

  /** Resolves once everything added so far has been sent, or has taken too long. */
  async flush(): Promise<void> {
    await Promise.all(this.unfinished)
  }

  private sendNext(): void {
    if (this.running >= this.options.concurrency) return
    const entry = this.waiting.shift()
    if (!entry) {
      this.isFull = false
      return
    }
    this.running += 1
    const turn = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.options.patience)
      void this.send(entry.message).then(() => {
        clearTimeout(timer)
        resolve()
      })
    })
    void turn.then(() => {
      this.running -= 1
      entry.finish()
      this.sendNext()
    })
  }

  /** Reaches the provider in the same tick unless `beforeSend` is asynchronous. Never rejects. */
  private send(message: Message): Promise<void> {
    return this.deliver(message).catch(logError)
  }

  private async deliver(message: Message): Promise<void> {
    const { clearings } = this
    const checked = this.beforeSend ? this.beforeSend(message) : message
    const allowed = checked instanceof Promise ? await checked : checked
    if (allowed && clearings === this.clearings)
      await this.provider?.send(allowed)
  }
}
