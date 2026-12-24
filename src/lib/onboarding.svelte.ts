// Only the step belongs in the WebView profile, never provider credentials.
const key = 'cf:onboarding'
type Stage = 'started' | 'connection' | 'instructions' | 'done'
type Entry = 'startup' | 'about' | 'connection'

export function initialStage(store: Storage): Stage {
  const saved = store.getItem(key)
  if (saved === 'started' || saved === 'connection' || saved === 'instructions' || saved === 'done')
    return saved
  // Migrate existing CCG profiles without interrupting their next launch.
  return Object.keys(store).some((name) => name.startsWith('cf:')) ? 'done' : 'started'
}

export type InstructionChat = { cwd: string; prompt: string }

class Onboarding {
  private stage = $state(initialStage(localStorage))
  private run = $state.raw<{ entry: Entry; resolve: (chat?: InstructionChat) => void }>()

  get firstRun() {
    return this.stage === 'started'
  }
  get active() {
    return !!this.run
  }
  get entry() {
    return this.run?.entry
  }
  get connection() {
    return this.stage === 'connection'
  }
  get instructions() {
    return this.stage === 'instructions'
  }
  private remember(stage: Stage) {
    this.stage = stage
    localStorage.setItem(key, stage)
  }
  start(entry: Entry = 'startup') {
    if (this.run) throw Error('Setup already open')
    if (entry === 'startup') this.remember('started')
    return new Promise<InstructionChat | undefined>((resolve) => (this.run = { entry, resolve }))
  }
  finish(stage?: Exclude<Stage, 'started'>, chat?: InstructionChat) {
    // Leaving a replay doesn't re-enable a reminder the user already dismissed.
    if (stage && !(this.stage === 'done' && stage === 'instructions')) this.remember(stage)
    this.run?.resolve(chat)
    this.run = undefined
  }
  acknowledgeInstructions() {
    if (this.instructions) this.remember('done')
  }
}

export const onboarding = new Onboarding()
