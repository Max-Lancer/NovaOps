import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright-core'
import { app, stream } from '../fixtures/app.mjs'

let browser
before(async () => {
  browser = await chromium.launch()
})
after(() => browser?.close())

const newChat = '.desktop-history [aria-label="新建会话"]'

test('登录失败后重试，收回权限后刷新和直接访问均受限', async (t) => {
  const { page, login, permissions, routes, requests } = await app(t, browser)
  const success = routes['POST /auth/login']
  routes['POST /auth/login'] = ({ res }) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: 400, message: '登录信息错误' }))
  }
  await login('/agent/chat')
  await page.locator('.login-alert').getByText('登录信息错误').waitFor()
  assert.deepEqual(requests, ['POST /auth/login'])
  routes['POST /auth/login'] = success
  await page.locator('input[type=password]').fill('retry')
  await page.locator('button[type=submit]').click()
  await page.locator('.desktop-history').getByText('固定长会话').waitFor()
  permissions.splice(0, permissions.length, 'kb:view')
  const boundary = requests.length
  await page.reload()
  await page.waitForURL('/403')
  await page.goto('/agent/console')
  await page.waitForURL('/403')
  await page.getByText('抱歉，你没有权限访问该页面。').waitFor()
  assert.equal(requests.filter((k) => k === 'POST /auth/login').length, 2)
  assert.equal(requests.slice(boundary).filter((k) => k === 'GET /auth/menu').length, 2)
  assert.deepEqual(
    requests.slice(boundary).filter((k) => k.includes('/agent/')),
    []
  )
})

async function startChat(t) {
  const fixture = await app(t, browser)
  const { page, login, routes } = fixture
  let response, closed
  routes['POST /agent/chat'] = ({ res }) => {
    response = res
    closed = once(res, 'close')
    stream(res, 'delta', { conversationId: 'live', content: '已接收的回答' })
  }
  await login('/agent/chat')
  await page.locator('.chat-core .suggestions button').first().click()
  await page.locator('.assistant-message').getByText('已接收的回答').waitFor()
  assert.equal(await page.locator(newChat).isDisabled(), true)
  return { ...fixture, response, closed }
}

test('流式问答断网保留已收到的回答并提示失败', async (t) => {
  const { page, response, requests } = await startChat(t)
  response.destroy()
  await page.locator('.sender-dock .ant-alert').waitFor()
  await page.locator(newChat + ':enabled').waitFor()
  await page.locator('.assistant-message').getByText('已接收的回答').waitFor()
  assert.equal(requests.filter((k) => k === 'POST /agent/chat').length, 1)
})

test('停止生成关闭连接，切换历史会话可上翻并回到最新消息', async (t) => {
  const { page, routes, closed, requests } = await startChat(t)
  routes['GET /agent/conversations/history'] = () => ({
    id: 'history',
    messages: Array.from({ length: 200 }, (_, i) => ({
      id: 'msg-' + i,
      role: i % 2 ? 'assistant' : 'user',
      content: '固定消息编号 ' + i,
    })),
  })
  await page.locator('.elx-x-sender__loading-button').click()
  await page.locator(newChat + ':enabled').waitFor()
  await closed
  assert.equal(await page.locator('.sender-dock .ant-alert').count(), 0)
  await page.locator('.desktop-history').getByText('固定长会话').click()
  await page.getByText('固定消息编号 199', { exact: true }).waitFor()
  assert.equal(await page.getByText('已接收的回答').count(), 0)
  const area = page.locator('.elx-bubble-list__list')
  const atBottom = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.elx-bubble-list__list')
      return (
        el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 3
      )
    })
  await atBottom()
  await area.hover()
  await page.mouse.wheel(0, -600)
  const jump = page.locator('.jump-to-latest')
  await jump.waitFor()
  const awayFromBottom = (min) =>
    page.waitForFunction((threshold) => {
      const el = document.querySelector('.elx-bubble-list__list')
      return el.scrollHeight - el.clientHeight - el.scrollTop > threshold
    }, min)
  await awayFromBottom(450)
  await page.mouse.wheel(0, -600)
  await awayFromBottom(1000)
  await page.mouse.wheel(0, -600)
  await awayFromBottom(1500)
  await jump.click()
  await atBottom()
  await jump.waitFor({ state: 'hidden' })
  await page.locator(newChat).click()
  await page.locator('.chat-core .suggestions').waitFor()
  assert.equal(requests.filter((k) => k === 'POST /agent/chat').length, 1)
})

for (const approved of [true, false]) {
  test('诊断刷新后' + (approved ? '批准' : '拒绝') + '同一确认，终态回放只读', async (t) => {
    const { page, login, routes, requests } = await app(t, browser)
    const creations = []
    const decisions = []
    const pending = {
      confirmationId: approved ? 'approve-note' : 'reject-note',
      tool: 'ticket.comment',
      title: '添加处置备注',
      preview: { ticketId: 'T1', content: '核对设备告警' },
    }
    routes['POST /agent/tasks/diagnosis'] = ({ body }) => {
      creations.push(body)
      return { taskId: 'job' }
    }
    routes['POST /agent/tasks/job/stream'] = ({ res }) =>
      stream(res, 'step', { taskId: 'job', leaseEpoch: 1 })
    routes['GET /agent/tasks/job'] = () => {
      const done = decisions.length > 0
      const steps = [
        { id: 'read', seq: 1, kind: 'tool', toolName: 'ticket.detail', status: 'DONE' },
      ]
      if (done)
        steps.push({
          id: 'write',
          seq: 2,
          kind: 'tool',
          toolName: pending.tool,
          status: decisions[0].approved ? 'DONE' : 'SKIPPED',
        })
      return {
        task: {
          id: 'job',
          goal: '检查工单',
          status: done ? 'DONE' : 'AWAITING_CONFIRM',
          eventVersion: done ? 5 : 4,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:01:00Z',
        },
        steps,
        pendingConfirmation: done ? null : pending,
      }
    }
    routes['POST /agent/tasks/job/confirm'] = ({ body }) => {
      decisions.push(body)
      return { taskId: 'job', approved: body.approved }
    }
    routes['GET /agent/tasks/job/evidence'] = () => [
      {
        id: 'ref',
        taskId: 'job',
        seq: 1,
        toolName: 'ticket.detail',
        observationJson: JSON.stringify({ id: 'T1', title: '测试工单' }),
      },
    ]
    await login('/agent/console?ticketId=T1')
    const button = (name) => page.getByRole('button', { name })
    await button('开始诊断').click()
    const preview = page.locator('.ant-modal .preview-json')
    await preview.waitFor()
    assert.deepEqual(JSON.parse(await preview.textContent()), pending.preview)
    await page.reload()
    await preview.waitFor()
    assert.deepEqual(JSON.parse(await preview.textContent()), pending.preview)
    await button('稍后处理').click()
    await preview.waitFor({ state: 'hidden' })
    await button('查看待确认').click()
    await preview.waitFor()
    assert.deepEqual(decisions, [])
    await button(approved ? '确认执行' : /拒\s*绝/).click()
    await button('回放步骤').waitFor()
    const boundary = requests.length
    await page.reload()
    await button('回放步骤').waitFor()
    assert.equal(await page.locator('.ant-modal').count(), 0)
    await button('加载完整证据').click()
    await page.locator('.evidence-list').getByText('ticket.detail · 第 1 步').click()
    const link = page.locator('.evidence-list').getByRole('link', { name: '测试工单', exact: true })
    assert.equal(await link.getAttribute('href'), '/ops/ticket/detail/T1')
    await button('回放步骤').click()
    await button('下一步').click()
    await page.getByText('只读回放 · 2 / 2').waitFor()
    await button('退出回放').click()
    await button('回放步骤').waitFor()
    assert.deepEqual(creations, [{ ticketId: 'T1' }])
    assert.deepEqual(decisions, [{ confirmationId: pending.confirmationId, approved }])
    assert.deepEqual(
      requests.slice(boundary).filter((k) => !k.startsWith('GET ')),
      []
    )
  })
}

test('分片断网重选同一文件只补缺片，合并后等待可检索', async (t) => {
  const { page, login, routes, requests } = await app(t, browser)
  const file = {
    name: 'fixture.md',
    mimeType: 'text/markdown',
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 65),
  }
  const document = {
    id: 'sample-doc',
    title: '测试文档',
    fileName: file.name,
    fileType: 'md',
    status: 'PARSING',
    chunkCount: 0,
    updatedAt: '2026-01-01T00:00:00Z',
  }
  const init = []
  const accepted = new Set()
  const chunks = []
  const merge = 'POST /kb/uploads/sample/merge'
  let merged = false
  routes['GET /kb/documents'] = () => ({ list: merged ? [document] : [], total: merged ? 1 : 0 })
  routes['POST /kb/uploads/init'] = ({ body }) => {
    init.push(body)
    return { instant: false, sessionId: 'sample', uploaded: [...accepted] }
  }
  routes['POST /kb/uploads/sample/chunks'] = ({ params }) => {
    const index = Number(params.get('index'))
    chunks.push(index)
    accepted.add(index)
  }
  routes[merge] = () => {
    merged = true
    return document
  }
  await page.route(
    '**/api/kb/uploads/sample/chunks?index=1',
    (route) => {
      chunks.push(1)
      return route.abort('internetdisconnected')
    },
    { times: 1 }
  )
  await login('/kb/list')
  const input = page.locator('input[type=file]')
  await input.setInputFiles(file)
  await page.getByText('上传中断，请重新选择同一文件继续上传').waitFor()
  assert.deepEqual([...accepted], [0])
  assert.equal(requests.includes(merge), false)
  await input.setInputFiles(file)
  await page.getByText('文件已上传，正在解析，尚不可检索').waitFor()
  const row = page.locator('.ant-table-row')
  const preview = row.getByRole('button', { name: '分块预览' })
  await row.getByText('解析中，不可检索', { exact: true }).waitFor()
  assert.equal(await preview.isDisabled(), true)
  document.status = 'READY'
  document.chunkCount = 1
  await row.getByText('可检索', { exact: true }).waitFor()
  assert.equal(await preview.isEnabled(), true)
  assert.equal(init.length, 2)
  assert.deepEqual(init[0], init[1])
  assert.equal(init[0].fileSize, file.buffer.length)
  assert.match(init[0].contentHash, /^[a-f0-9]{64}$/)
  assert.deepEqual(chunks.slice(0, 2).sort(), [0, 1])
  assert.deepEqual(chunks.slice(2), [1])
  assert.equal(requests.filter((k) => k === merge).length, 1)
})
