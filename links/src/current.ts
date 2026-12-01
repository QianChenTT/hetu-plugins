import type { EditorClient } from '@hetu/sdk'

// The note open in the editor as far as a plugin can tell. hetu tells no plugin which note is current, so this is
// the note last opened, typed in or scrolled among those still open. A closed note is told only to a plugin that marked
// it, so the open notes are listed again whenever a note not known is heard of and on ask
export class Current {
  private readonly editor: EditorClient
  private readonly paths = new Map<string, string>()
  // Instances by when they were last heard of, the latest last
  private recent: string[] = []
  // Told after each event with whether the current note is another one now
  private readonly changed: (moved: boolean) => void

  constructor(editor: EditorClient, changed: (moved: boolean) => void) {
    this.editor = editor
    this.changed = changed
  }

  // Asks for the range each note's editor draws, which comes when a note opens and each time it scrolls
  start(): void {
    for (const topic of ['opened', 'changed', 'viewport'] as const) {
      this.editor.on(topic, event => void this.heard((event as { instance: string }).instance))
    }
    this.editor.on('closed', event => {
      const was = this.get()?.instance
      this.forget((event as { instance: string }).instance)
      this.changed(this.get()?.instance !== was)
    })
    void this.editor.viewports(true).catch(() => {})
  }

  // The instance and path of the current note, null with none
  get(): { instance: string, path: string } | null {
    const instance = this.recent.at(-1)
    if (instance === undefined) return null
    const path = this.paths.get(instance)
    return path === undefined ? null : { instance, path }
  }

  // The path of an open note, null for one not known
  pathOf(instance: string): string | null {
    return this.paths.get(instance) ?? null
  }

  // hetu moved the note at from to the path to. Its tab follows as hetu's editor follows it: not while another tab is
  // there already
  moved(from: string, to: string): void {
    const open = [...this.paths]
    if (open.some(([, path]) => path === to)) return
    for (const [instance, path] of open) if (path === from) this.paths.set(instance, to)
  }

  // Lists the open notes again, dropping the ones closed. A refused listing keeps what was known
  async refresh(): Promise<void> {
    let listed: Awaited<ReturnType<EditorClient['instances']>>
    try {
      listed = await this.editor.instances()
    } catch {
      return
    }
    this.paths.clear()
    for (const each of listed) this.paths.set(each.instance, each.path)
    this.recent = this.recent.filter(instance => this.paths.has(instance))
    // A note open before the plugin heard of it goes below every note heard of
    const heard = new Set(this.recent)
    this.recent = [...listed.map(each => each.instance).filter(instance => !heard.has(instance)), ...this.recent]
  }

  private async heard(instance: string): Promise<void> {
    const was = this.get()?.instance
    this.forget(instance)
    this.recent.push(instance)
    if (!this.paths.has(instance)) await this.refresh()
    this.changed(this.get()?.instance !== was)
  }

  private forget(instance: string): void {
    this.recent = this.recent.filter(each => each !== instance)
  }
}
