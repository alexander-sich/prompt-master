import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'prompt-master',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 40,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('rough Georgian prompt -> questions -> preview -> send', async ($, on) => {
  const asked: string[] = []
  const sent: string[] = []
  on('prompt.read', () => ({ value: { text: 'დამიწერე პოსტი ახალ ბინებზე', cursor: 0 } }))
  on('prompt.fill', (_, e) => ({ isFilled: true, text: e.text, cursor: 0 }))
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  on('model.complete', (_, e) => {
    asked.push(e.prompt)
    const text = e.schema
      ? JSON.stringify({ questions: ['ვისთვის არის ეს პოსტი?', 'რა ტონი გსურთ?'] })
      : 'როლი: ...\nამოცანა: ...\nკონტექსტი: ...\nფორმატი: ...'
    return { value: { isAnswered: true, text, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'pm-open' })
  expect((await ui.find({ type: 'Text', text: /ვისთვის/ }))?.text).toContain('ვისთვის')
  expect(asked[0]).toContain('თქვენ')

  await ui.input({ key: 'pm-a0', text: 'მყიდველებისთვის' })
  await ui.press({ key: 'pm-optimize' })
  expect(asked[1]).toContain('მყიდველებისთვის')
  expect((await ui.find({ type: 'Text', text: /როლი/ }))?.text).toContain('ამოცანა')
  expect(sent).toEqual([])

  await ui.press({ key: 'pm-send' })
  expect(sent[0]).toContain('როლი')
  await ui.unmount()
})

test('the toggle pauses the bar', async $ => {
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'pm-toggle' })
  expect(await ui.find({ key: 'pm-open' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /paused/ }))?.text).toContain('paused')
  await ui.unmount()
})
