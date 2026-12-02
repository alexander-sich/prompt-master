import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Flow } from '../types'

const MODEL = 'sonnet'

const IDLE: Flow = {
  step: 'idle',
  rough: '',
  questions: [],
  answers: [],
  result: '',
  error: '',
}

const isOn = atom({ plugin: 'prompt-master', key: 'isOn' } as const, true)
// Bump the tag when Flow's fields change: an older stored value is declined.
const flow = atom({ plugin: 'prompt-master', key: 'flow' } as const, IDLE, {
  shape: 'flow-1',
})

const QUESTIONS_SCHEMA = {
  type: 'object',
  properties: {
    questions: { type: 'array', items: { type: 'string' } },
  },
  required: ['questions'],
  additionalProperties: false,
}

const isGeorgian = (text: string) => /[Ⴀ-ჿᲐ-Ჿ]/.test(text)

const languageRule = (rough: string) =>
  isGeorgian(rough)
    ? 'The rough prompt is in Georgian. Write ONLY in natural, polite Georgian, addressing the person with "თქვენ" (formal you).'
    : 'Write in EXACTLY the same language as the rough prompt (detect it from the text). Do not switch to English unless the rough prompt is in English.'

const headingsRule = (rough: string) =>
  isGeorgian(rough)
    ? 'Use exactly these four section headings, in this order: "როლი", "ამოცანა", "კონტექსტი", "ფორმატი".'
    : 'Use exactly four section headings, in this order: Role, Task, Context, Output Format, written in the language of the rough prompt (keep the English words if it is in English).'

function parseQuestions(text: string): string[] {
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s) as { questions?: unknown }
      return Array.isArray(v.questions)
        ? v.questions.filter((q): q is string => typeof q === 'string' && q.trim() !== '')
        : null
    } catch {
      return null
    }
  }
  const direct = tryParse(text.trim())
  if (direct) return direct.slice(0, 3)
  const match = text.match(/\{[\s\S]*\}/)
  const inner = match ? tryParse(match[0]) : null
  return (inner ?? []).slice(0, 3)
}

// Per-load drafts of what the person types; the redraw value of each field.
let roughDraft = ''
let answerDrafts: string[] = []
let editDraft = ''
// Each new run bumps this, so a late model reply from a cancelled run is ignored.
let run = 0
let stop: AbortController | undefined

function setFlow($: EngineInterface, patch: Partial<Flow>) {
  return update($, flow, f => ({ ...f, ...patch }))
}

async function reset($: EngineInterface) {
  run += 1
  stop?.abort()
  stop = undefined
  roughDraft = ''
  answerDrafts = []
  editDraft = ''
  await update($, flow, () => IDLE)
}

async function optimize(
  $: EngineInterface,
  rough: string,
  questions: string[],
  answers: string[],
) {
  const mine = ++run
  stop?.abort()
  stop = new AbortController()
  await setFlow($, { step: 'optimizing', rough, questions, answers, error: '' })

  const qa = questions
    .map((q, i) => ({ q, a: (answers[i] ?? '').trim() }))
    .filter(x => x.a !== '')
    .map(x => `Q: ${x.q}\nA: ${x.a}`)
    .join('\n\n')

  const r = await $.model.complete(
    {
      model: MODEL,
      effort: 'medium',
      maxTokens: 2048,
      timeoutMs: 90000,
      system:
        'You are an expert prompt engineer. You turn rough, short requests from non-technical people into clear, specific, high-performing prompts for Claude. You never answer the request itself; you only write the improved prompt.',
      prompt: [
        'Rewrite the rough prompt below into a clean, ready-to-use prompt for Claude.',
        '',
        'Rules:',
        `- ${languageRule(rough)} The improved prompt must stay in that same language unless the person explicitly asked for another language.`,
        `- ${headingsRule(rough)}`,
        '- Role: who Claude should act as (a concrete expert role).',
        '- Task: what exactly to do, stated clearly and specifically.',
        '- Context: audience, purpose, constraints, tone and any facts from the person\'s answers.',
        '- Output Format: structure, length, style and anything the answer must include.',
        '- Keep every concrete detail the person gave. Do not invent facts (names, numbers, prices); where something is unknown, ask Claude to state assumptions or leave a clear placeholder like [..].',
        '- Write it addressed to Claude, in second person. Be concise: no filler.',
        '- Output ONLY the improved prompt. No preamble, no explanation, no code fences.',
        '',
        '<rough_prompt>',
        rough,
        '</rough_prompt>',
        '',
        qa ? `<clarifications>\n${qa}\n</clarifications>` : '<clarifications>none (the person skipped the questions)</clarifications>',
      ].join('\n'),
    },
    { signal: stop.signal },
  )
  if (mine !== run) return

  if (!r.isAnswered || r.text.trim() === '') {
    await setFlow($, {
      step: 'error',
      error: r.isAnswered ? 'The model returned an empty prompt.' : `Could not rewrite the prompt (${String(r.reason)}).`,
    })
    return
  }
  const result = r.text.trim().replace(/^```[a-z]*\n?|\n?```$/g, '')
  editDraft = result
  await setFlow($, { step: 'preview', result })
}

async function ask($: EngineInterface, rough: string) {
  const mine = ++run
  stop?.abort()
  stop = new AbortController()
  await update($, flow, () => ({ ...IDLE, step: 'asking', rough }))

  const r = await $.model.complete(
    {
      model: MODEL,
      effort: 'low',
      maxTokens: 800,
      timeoutMs: 60000,
      schema: QUESTIONS_SCHEMA,
      system:
        'You help non-technical people improve a rough request before it is sent to an AI assistant. You find what is missing and ask short, friendly, everyday questions.',
      prompt: [
        'Read the rough prompt below and decide what important information is missing for an AI to do an excellent job',
        '(for example: who it is for, the purpose, tone or style, length or format, key facts or constraints).',
        '',
        'Ask 2 or 3 short clarifying questions (never more than 3), each one sentence, in plain everyday words, no jargon.',
        'Ask only about things that would really change the result. Do not ask about anything the rough prompt already says.',
        languageRule(rough),
        '',
        'Reply with JSON only, exactly this shape: {"questions": ["...", "..."]}',
        '',
        '<rough_prompt>',
        rough,
        '</rough_prompt>',
      ].join('\n'),
    },
    { signal: stop.signal },
  )
  if (mine !== run) return

  if (!r.isAnswered) {
    await setFlow($, { step: 'error', error: `Could not prepare questions (${String(r.reason)}).` })
    return
  }
  const questions = parseQuestions(r.text)
  if (questions.length === 0) {
    // Nothing worth asking: go straight to the rewrite.
    await optimize($, rough, [], [])
    return
  }
  answerDrafts = questions.map(() => '')
  await setFlow($, { step: 'questions', questions, answers: answerDrafts })
}

// Step 1: read the typed draft (or the given text); with nothing, ask for it.
async function start($: EngineInterface, given?: string) {
  await update($, isOn, () => true)
  const typed = given?.trim() || (await $.prompt.read()).text.trim()
  if (typed === '') {
    run += 1
    stop?.abort()
    roughDraft = ''
    await update($, flow, () => ({ ...IDLE, step: 'input' }))
    return
  }
  await ask($, typed)
}

async function send($: EngineInterface, text: string) {
  const f = await read($, flow)
  const box = await $.prompt.read()
  // Clear the rough draft from the prompt box so it is not sent twice later.
  if (box.text.trim() !== '' && box.text.trim() === f.rough.trim()) {
    await $.prompt.fill({ text: '', mode: 'replace' })
  }
  await reset($)
  await $.prompt.submit({ text })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'prompt-master',
      description: 'Improve a rough prompt before sending it (optional: /prompt-master <your rough idea>)',
    })
    const started = await next(e)
    // Some surfaces (the desktop app) attach after the session starts and do not
    // ask the band to draw until something changes: redraw it a few times.
    $.ui.invalidate('ui.render')
    for (const ms of [300, 1500, 4000, 10000]) {
      $.clock.after(ms, () => $.ui.invalidate('ui.render'))
    }
    return started
  })

  on('command.run', { command: 'prompt-master' }, async ($, e) => {
    void start($, e.args)
    return {
      text: 'Prompt Master opened above the prompt box.',
      isTextDisplayOnly: true,
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const on_ = await read($, isOn)
    const f = await read($, flow)

    const toggle = (
      <Button
        key="pm-toggle"
        label={on_ ? 'ON' : 'OFF'}
        variant="secondary"
        dimColor={!on_}
        onPress={async () => {
          if (on_) await reset($)
          await update($, isOn, v => !v)
        }}
      />
    )

    if (!on_) {
      return (
        <Box flexDirection="row" gap={1}>
          <Text dimColor>Prompt Master is paused</Text>
          {toggle}
        </Box>
      )
    }

    const bar = (
      <Box flexDirection="row" gap={1}>
        <Button
          key="pm-open"
          label="Prompt Master"
          variant="primary"
          onPress={() => start($)}
        />
        {toggle}
        {f.step === 'idle' && <Text dimColor>Improve my rough prompt before sending</Text>}
        {f.step !== 'idle' && (
          <Button key="pm-close" label="Cancel" role="dismiss" variant="secondary" onPress={() => reset($)} />
        )}
      </Box>
    )

    let body = null as unknown

    if (f.step === 'input') {
      body = (
        <Box flexDirection="column">
          <Text>Type your rough idea:</Text>
          <Input
            key="pm-rough"
            rows={3}
            autoFocus
            value={roughDraft}
            placeholder="e.g. write a post about our new apartments in Vake"
            submitLabel="next"
            onInput={v => {
              roughDraft = v
            }}
            onSubmit={v => {
              roughDraft = v
              if (v.trim() !== '') void ask($, v.trim())
            }}
          />
          <Box flexDirection="row" gap={1}>
            <Button
              key="pm-rough-next"
              label="Continue"
              variant="primary"
              onPress={() => (roughDraft.trim() !== '' ? ask($, roughDraft.trim()) : undefined)}
            />
          </Box>
        </Box>
      )
    } else if (f.step === 'asking') {
      body = <Text dimColor>Reading your prompt and preparing a few questions…</Text>
    } else if (f.step === 'questions') {
      body = (
        <Box flexDirection="column">
          <Text dimColor>A few quick questions (optional):</Text>
          {f.questions.map((q, i) => (
            <Box flexDirection="column">
              <Text bold>{`${i + 1}. ${q}`}</Text>
              <Input
                key={`pm-a${i}`}
                autoFocus={i === 0 ? true : undefined}
                value={answerDrafts[i] ?? ''}
                submitLabel="save"
                onInput={v => {
                  answerDrafts[i] = v
                }}
                onSubmit={v => {
                  answerDrafts[i] = v
                }}
              />
            </Box>
          ))}
          <Box flexDirection="row" gap={1}>
            <Button
              key="pm-optimize"
              label="Improve prompt"
              variant="primary"
              onPress={() => optimize($, f.rough, f.questions, [...answerDrafts])}
            />
            <Button
              key="pm-skip"
              label="Skip questions"
              variant="secondary"
              onPress={() => optimize($, f.rough, f.questions, [])}
            />
          </Box>
        </Box>
      )
    } else if (f.step === 'optimizing') {
      body = <Text dimColor>Writing your improved prompt…</Text>
    } else if (f.step === 'preview') {
      body = (
        <Box flexDirection="column">
          <Text dimColor>Your improved prompt (nothing is sent until you press Send):</Text>
          <Box borderStyle="round" paddingX={1} flexDirection="column">
            <Text wrap="wrap">{f.result}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Button key="pm-send" label="Send to Claude" variant="primary" onPress={() => send($, f.result)} />
            <Button
              key="pm-edit"
              label="Edit"
              variant="secondary"
              onPress={() => {
                editDraft = f.result
                return setFlow($, { step: 'editing' })
              }}
            />
            <Button key="pm-cancel" label="Cancel" role="dismiss" variant="secondary" onPress={() => reset($)} />
          </Box>
        </Box>
      )
    } else if (f.step === 'editing') {
      body = (
        <Box flexDirection="column">
          <Text dimColor>Edit the prompt, then press Done:</Text>
          <Input
            key="pm-edit-field"
            rows={10}
            autoFocus
            value={editDraft}
            submitLabel="done"
            onInput={v => {
              editDraft = v
            }}
            onSubmit={v => {
              editDraft = v
              void setFlow($, { step: 'preview', result: v })
            }}
          />
          <Box flexDirection="row" gap={1}>
            <Button
              key="pm-edit-done"
              label="Done"
              variant="primary"
              onPress={() => setFlow($, { step: 'preview', result: editDraft })}
            />
            <Button key="pm-send-edited" label="Send to Claude" variant="secondary" onPress={() => send($, editDraft)} />
            <Button key="pm-edit-cancel" label="Cancel" role="dismiss" variant="secondary" onPress={() => reset($)} />
          </Box>
        </Box>
      )
    } else if (f.step === 'error') {
      body = (
        <Box flexDirection="column">
          <Text color="red">{f.error}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="pm-retry" label="Try again" variant="primary" onPress={() => ask($, f.rough)} />
            <Button key="pm-err-cancel" label="Cancel" role="dismiss" variant="secondary" onPress={() => reset($)} />
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {bar}
        {body as JSX.Element}
      </Box>
    )
  })
}
