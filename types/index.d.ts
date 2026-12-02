export type Step =
  | 'idle'
  | 'input'
  | 'asking'
  | 'questions'
  | 'optimizing'
  | 'preview'
  | 'editing'
  | 'error'

export type Flow = {
  step: Step
  rough: string
  questions: string[]
  answers: string[]
  result: string
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'prompt-master': { isOn: boolean; flow: Shaped<Flow> }
  }
}
