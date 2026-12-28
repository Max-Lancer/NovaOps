import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupAntd } from '@/plugins/antd'
import { retryKbDocumentApi } from '@/api/kb'
import { getUserOptionsApi } from '@/api/auth'
import { getAssetBatchApi } from '@/api/asset'
import {
  getTicketCommentsApi,
  getTicketDetailApi,
  getTicketListApi,
  previewTicketRetrospectiveApi,
  getSimilarTicketsApi,
  getRetrospectiveDraftApi,
  saveRetrospectiveDraftApi,
  publishRetrospectiveApi,
  ticketActionApi,
  uploadTicketAttachmentApi,
} from '@/api/ticket'
import type { TicketDetailDto, TicketListItemDto } from '@/types/ticket'
import { useAuthStore } from '@/store/auth'
import { usePermissionStore } from '@/store/permission'
import Permission from '@/components/Permission.vue'
import TicketDetail from './detail.vue'
import TicketList from './list.vue'

vi.mock('@/api/auth', () => ({
  getUserOptionsApi: vi.fn(),
}))

vi.mock('@/api/kb', () => ({ retryKbDocumentApi: vi.fn() }))

vi.mock('@/api/asset', () => ({
  getAssetBatchApi: vi.fn(),
}))

vi.mock('@/api/ticket', () => ({
  getTicketListApi: vi.fn(),
  previewTicketRetrospectiveApi: vi.fn(),
  getSimilarTicketsApi: vi.fn(),
  getRetrospectiveDraftApi: vi.fn(),
  saveRetrospectiveDraftApi: vi.fn(),
  publishRetrospectiveApi: vi.fn(),
  getTicketDetailApi: vi.fn(),
  createTicketApi: vi.fn(),
  updateTicketApi: vi.fn(),
  ticketActionApi: vi.fn(),
  getTicketCommentsApi: vi.fn(),
  createTicketCommentApi: vi.fn(),
  uploadTicketAttachmentApi: vi.fn(),
}))

const ticket: TicketDetailDto = {
  id: 'A-TICKET-0001',
  title: '网络故障',
  description: '交换机端口异常',
  status: 'processing',
  priority: 'high',
  assigneeId: 'u-staff',
  assigneeName: 'Support Staff',
  creatorId: 'u-admin',
  creatorName: 'System Admin',
  createdAt: '2026-08-28T08:00:00Z',
  updatedAt: '2026-08-28T09:00:00Z',
  assetIds: [],
  timeline: [
    {
      id: 'tl-1',
      action: 'assign',
      operatorId: 'u-admin',
      operatorName: 'System Admin',
      fromStatus: 'pending',
      toStatus: 'processing',
      createdAt: '2026-08-28T09:00:00Z',
    },
  ],
  comments: [],
  attachments: [],
}

const antdPlugin = { install: setupAntd }
const globalOptions = {
  plugins: [antdPlugin],
  stubs: { Permission: { template: '<div><slot /></div>' } },
}

type StubOverrides = Record<string, { template: string }>

const mountPage = async (
  path: string,
  component: typeof TicketList | typeof TicketDetail,
  stubs: StubOverrides = {},
  realPermission = false,
  prepare?: () => void,
  initialQuery = '',
) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  prepare?.()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path, component }, { path: '/away', component: { template: '<div />' } }],
  })
  const target = path.replace(':id', ticket.id)
  await router.push(target + initialQuery)
  await router.isReady()
  const pageStubs: Record<string, { template: string }> = { ...globalOptions.stubs, ...stubs }
  if (realPermission) {
    delete pageStubs.Permission
  }
  return mount(component, {
    global: {
      ...globalOptions,
      plugins: [antdPlugin, pinia, router],
      stubs: pageStubs,
      components: realPermission ? { Permission } : {},
    },
  })
}

describe('ticket pages person contract', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRetrospectiveDraftApi).mockResolvedValue(null)
    vi.mocked(getUserOptionsApi).mockResolvedValue([
      { id: 'u-staff', username: 'staff', displayName: 'Support Staff' },
      { id: 'u-jerry', username: 'jerry', displayName: 'Jerry' },
    ])
    vi.mocked(getTicketListApi).mockResolvedValue({
      list: [ticket as TicketListItemDto],
      page: 1,
      pageSize: 10,
      total: 1,
    })
    vi.mocked(getTicketDetailApi).mockResolvedValue(ticket)
    vi.mocked(getTicketCommentsApi).mockResolvedValue([])
    vi.mocked(getAssetBatchApi).mockResolvedValue([])
    vi.mocked(ticketActionApi).mockResolvedValue(ticket)
  })

  const mountReview = async (status: TicketDetailDto['status'] = 'done') => {
    vi.mocked(getTicketDetailApi).mockResolvedValue({ ...ticket, status })
    const page = await mountPage('/ticket/detail/:id', TicketDetail, {}, false, () => {
      useAuthStore().user = {
        id: 'u-staff', username: 'staff', displayName: 'Support Staff', roles: ['staff'],
        permissions: ['ticket:view', 'agent:task'],
      }
    })
    await flushPromises()
    return page
  }

  const preview = {
    ticketId: ticket.id, summary: '交换机故障', resolution: '端口已恢复', followUp: '继续监测',
    sources: [{ id: 'tl-3', action: 'close', remark: '端口已恢复', createdAt: ticket.updatedAt }],
  }

  it('previews only on demand, renders evidence and clears it on permission loss', async () => {
    vi.mocked(previewTicketRetrospectiveApi).mockResolvedValueOnce(preview)
    const page = await mountReview()
    expect(previewTicketRetrospectiveApi).not.toHaveBeenCalled()
    const button = page.findAll('button').find(item => item.text() === '生成预览')!
    await button.trigger('click')
    await flushPromises()
    expect(previewTicketRetrospectiveApi).toHaveBeenCalledWith(ticket.id, expect.any(AbortSignal))
    for (const text of ['交换机故障', '端口已恢复', '继续监测', '#tl-3']) expect(page.text()).toContain(text)
    useAuthStore().user!.permissions = ['ticket:view']
    await flushPromises()
    expect(page.text()).not.toContain('AI 工单复盘')
    expect(page.text()).not.toContain('#tl-3')
    expect(ticketActionApi).not.toHaveBeenCalled()
    page.unmount()
  })

  it('keeps an unsaved retrospective preview after the ticket updatedAt changes', async () => {
    vi.mocked(previewTicketRetrospectiveApi).mockResolvedValueOnce(preview)
    const page = await mountReview()
    await page.findAll('button').find(item => item.text() === '生成预览')!.trigger('click')
    await flushPromises()
    expect(page.text()).toContain('交换机故障')
    vi.mocked(getTicketDetailApi).mockResolvedValueOnce({
      ...ticket, status: 'done', updatedAt: '2026-08-28T10:00:00Z',
    })
    vi.mocked(uploadTicketAttachmentApi).mockResolvedValueOnce(undefined as never)
    const upload = page.findComponent({ name: 'AUpload' })
    await upload.vm.$emit('custom-request')
    const request = (upload.props('customRequest') || upload.props('custom-request')) as
      ((options: { file: File; onSuccess?: () => void }) => Promise<void>) | undefined
    if (request) {
      await request({ file: new File(['note'], 'note.txt'), onSuccess: () => {} })
    } else {
      await (page.vm as unknown as { handleUpload: (options: { file: File }) => Promise<void> }).handleUpload({
        file: new File(['note'], 'note.txt'),
      })
    }
    await flushPromises()
    expect(page.text()).toContain('交换机故障')
    page.unmount()
  })

  it('blocks a second preview while busy and discards late results after navigation', async () => {
    let complete!: (result: typeof preview) => void
    vi.mocked(previewTicketRetrospectiveApi).mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    const page = await mountReview()
    const button = page.findAll('button').find(item => item.text() === '生成预览')!
    await Promise.all([button.trigger('click'), button.trigger('click')])
    expect(previewTicketRetrospectiveApi).toHaveBeenCalledTimes(1)
    const signal = vi.mocked(previewTicketRetrospectiveApi).mock.calls[0]![1]
    vi.mocked(getTicketDetailApi).mockResolvedValueOnce({ ...ticket, id: 'next', status: 'done' })
    await page.vm.$router.push('/ticket/detail/next')
    await flushPromises()
    expect(signal.aborted).toBe(true)
    complete(preview)
    await flushPromises()
    expect(page.text()).not.toContain('#tl-3')
    expect(page.text()).toContain('生成预览')
    page.unmount()
  })

  it('hides preview on active tickets and lets a failed preview retry safely', async () => {
    const active = await mountReview('processing')
    expect(active.text()).not.toContain('生成预览')
    active.unmount()
    const page = await mountReview()
    vi.mocked(previewTicketRetrospectiveApi)
      .mockRejectedValueOnce({ code: 502 })
      .mockResolvedValueOnce({ ...preview, ticketId: 'different' })
      .mockResolvedValueOnce(preview)
    for (const text of ['暂时无法生成', '未找到可核对', '#tl-3']) {
      await page.findAll('button').find(item => ['生成预览', '重试'].includes(item.text().replace(/\s/g, '')))!.trigger('click')
      await flushPromises()
      expect(page.text()).toContain(text)
      if (text !== '#tl-3') expect(page.text()).not.toContain(preview.summary)
    }
    page.unmount()
  })

  const serverDraft = { ...preview, version: 1, status: 'DRAFT' as const, updatedAt: ticket.updatedAt }
  const findAction = (page: Awaited<ReturnType<typeof mountReview>>, label: string) =>
    page.findAll('button').find(item => item.text().replace(/\s/g, '') === label)!

  it('saves only the edited text and source IDs, restores the draft and hides approval from staff', async () => {
    vi.mocked(previewTicketRetrospectiveApi).mockResolvedValueOnce(preview)
    const saved = { ...serverDraft, summary: '更换网线后恢复' }
    vi.mocked(saveRetrospectiveDraftApi).mockResolvedValueOnce(saved)
    const page = await mountReview()
    await findAction(page, '生成预览').trigger('click')
    await flushPromises()
    await findAction(page, '编辑正文').trigger('click')
    await page.get('textarea[aria-label="问题概述"]').setValue(saved.summary)
    await findAction(page, '保存草稿').trigger('click')
    await flushPromises()
    expect(saveRetrospectiveDraftApi).toHaveBeenCalledWith(ticket.id, {
      version: 0, sourceIds: ['tl-3'], summary: saved.summary, resolution: preview.resolution, followUp: preview.followUp,
    }, expect.any(AbortSignal))
    expect(page.text()).toContain('草稿 · v1')
    expect(page.text()).not.toContain('审核发布')
    page.unmount()
    vi.mocked(getRetrospectiveDraftApi).mockResolvedValueOnce(saved)
    const reopened = await mountReview()
    expect(reopened.text()).toContain(saved.summary)
    expect(previewTicketRetrospectiveApi).toHaveBeenCalledTimes(1)
    reopened.unmount()
  })

  it('retains local edits on a conflict until explicit reload, and publishes only the confirmed version', async () => {
    vi.mocked(getRetrospectiveDraftApi).mockResolvedValueOnce(serverDraft)
    const page = await mountReview()
    useAuthStore().user!.permissions.push('ticket:approve', 'kb:view', 'kb:edit')
    await findAction(page, '编辑正文').trigger('click')
    expect(page.text()).not.toContain('审核发布')
    await page.get('textarea[aria-label="问题概述"]').setValue('本地修订')
    vi.mocked(saveRetrospectiveDraftApi).mockRejectedValueOnce({ code: 409 })
    await findAction(page, '保存草稿').trigger('click')
    await flushPromises()
    expect(page.get<HTMLTextAreaElement>('textarea[aria-label="问题概述"]').element.value).toBe('本地修订')
    const latest = { ...serverDraft, version: 2, summary: '他人修订' }
    vi.mocked(getRetrospectiveDraftApi).mockResolvedValueOnce(latest)
    await findAction(page, '放弃修改并重新加载').trigger('click')
    await flushPromises()
    await findAction(page, '审核发布').trigger('click')
    await flushPromises()
    expect(publishRetrospectiveApi).not.toHaveBeenCalled()
    const modal = document.querySelector('.ant-modal-content')!
    expect(modal.textContent).toContain('他人修订')
    expect(modal.textContent).not.toContain('#tl-3')
    vi.mocked(publishRetrospectiveApi).mockResolvedValueOnce({
      ...latest, version: 3, status: 'PUBLISHED', documentId: 'd', documentStatus: 'PARSING',
    })
    modal.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
    await flushPromises()
    expect(publishRetrospectiveApi).toHaveBeenCalledWith(ticket.id, 2, expect.any(AbortSignal))
    expect(page.get('.review').text()).toContain('正在解析')
    expect(page.get('.review').text()).not.toContain('可检索')
    expect(page.text()).not.toContain('编辑正文')
    page.unmount()
  })

  it('replaces stale sources through a new preview while preserving the saved version', async () => {
    vi.mocked(getRetrospectiveDraftApi).mockResolvedValueOnce(serverDraft)
    const regenerated = { ...preview, sources: [{ ...preview.sources[0]!, id: 'tl-4' }] }
    vi.mocked(previewTicketRetrospectiveApi).mockResolvedValueOnce(regenerated)
    vi.mocked(saveRetrospectiveDraftApi).mockResolvedValueOnce({ ...serverDraft, ...regenerated, version: 2 })
    const page = await mountReview()
    await findAction(page, '重新生成').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('#tl-4')
    expect(saveRetrospectiveDraftApi).not.toHaveBeenCalled()
    await findAction(page, '保存草稿').trigger('click')
    await flushPromises()
    expect(saveRetrospectiveDraftApi).toHaveBeenCalledWith(ticket.id,
      expect.objectContaining({ version: 1, sourceIds: ['tl-4'] }), expect.any(AbortSignal))
    page.unmount()
  })

  it('reconciles a deleted document on index retry without removing the published review', async () => {
    const published = { ...serverDraft, status: 'PUBLISHED' as const, documentId: 'doc' }
    vi.mocked(getRetrospectiveDraftApi)
      .mockResolvedValueOnce({ ...published, documentStatus: 'FAILED' })
      .mockResolvedValueOnce({ ...published, documentStatus: 'DELETED' })
    vi.mocked(retryKbDocumentApi).mockRejectedValueOnce({ code: 404 })
    const page = await mountReview()
    useAuthStore().user!.permissions.push('ticket:approve', 'kb:view', 'kb:edit')
    await flushPromises()
    await findAction(page, '重试索引').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('知识库文档已删除')
    expect(page.text()).toContain(serverDraft.summary)
    expect(page.text()).not.toContain('找不到此工单')
    page.unmount()
  })

  it('loads keyword matches on request and clears them when knowledge access is revoked', async () => {
    const page = await mountReview('processing')
    expect(page.text()).not.toContain('查找相似工单')
    useAuthStore().user!.permissions.push('kb:view')
    await flushPromises()
    vi.mocked(getSimilarTicketsApi).mockResolvedValueOnce([]).mockResolvedValueOnce([{
      ticketId: 'old', documentId: 'doc', summary: '已审核的故障', resolution: '重新接线', matchedKeywords: ['网络'],
    }])
    await findAction(page, '查找相似工单').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('暂无匹配的复盘')
    await findAction(page, '重新查找').trigger('click')
    await flushPromises()
    expect(page.text()).toContain('重新接线')
    useAuthStore().user!.permissions = ['ticket:view', 'agent:task']
    await flushPromises()
    expect(page.text()).not.toContain('重新接线')
    page.unmount()
  })

  it('cancels a slow model preview without accepting a late response', async () => {
    let complete!: (result: typeof preview) => void
    vi.mocked(previewTicketRetrospectiveApi).mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    const page = await mountReview()
    await findAction(page, '生成预览').trigger('click')
    await findAction(page, '停止等待').trigger('click')
    complete(preview)
    await flushPromises()
    expect(page.text()).not.toContain('#tl-3')
    expect(page.text()).toContain('生成预览')
    page.unmount()
  })

  it('restores the deadline window and page when returning to the queue', async () => {
    const cutoff = '2026-07-01T09:00:00Z'
    const wrapper = await mountPage('/ops/ticket/list', TicketList, {}, false, undefined,
      '?deadline=overdue&deadlineAsOf=' + encodeURIComponent(cutoff) + '&page=2')
    await flushPromises()
    const query = { deadline: 'overdue', deadlineAsOf: cutoff, page: 2 }
    expect(getTicketListApi).toHaveBeenLastCalledWith(expect.objectContaining(query))
    const router = wrapper.vm.$router
    await router.push('/away')
    vi.mocked(getTicketListApi).mockClear()
    router.back()
    await vi.waitFor(() => expect(getTicketListApi).toHaveBeenLastCalledWith(expect.objectContaining(query)))
    wrapper.unmount()
  })

  it('renders person names and submits assigneeId from the list', async () => {
    const wrapper = await mountPage('/ticket/list', TicketList)
    await flushPromises()

    expect(wrapper.text()).toContain('Support Staff')
    expect(wrapper.text()).toContain('System Admin')

    const vm = wrapper.vm as unknown as {
      openAssignModal: (record: TicketListItemDto) => void
      assignForm: { assigneeId: string; remark: string }
      submitAssign: () => Promise<void>
    }
    vm.openAssignModal({ ...ticket, status: 'pending' })
    vm.assignForm.assigneeId = 'u-jerry'
    await vm.submitAssign()

    expect(ticketActionApi).toHaveBeenCalledWith(ticket.id, {
      action: 'assign',
      assigneeId: 'u-jerry',
      remark: '列表页指派',
    })
  })

  it('renders person names and submits assigneeId for transfer in detail', async () => {
    const wrapper = await mountPage('/ticket/detail/:id', TicketDetail)
    await flushPromises()

    expect(wrapper.text()).toContain('Support Staff')
    expect(wrapper.text()).toContain('System Admin')

    const vm = wrapper.vm as unknown as {
      actionForm: { assigneeId: string; remark: string }
      doAction: (action: 'transfer') => Promise<void>
    }
    vm.actionForm.assigneeId = 'u-jerry'
    vm.actionForm.remark = '轮班转派'
    await vm.doAction('transfer')

    expect(ticketActionApi).toHaveBeenCalledWith(ticket.id, {
      action: 'transfer',
      assigneeId: 'u-jerry',
      remark: '轮班转派',
    })
  })

  it('shows review actions and submits approve instead of advance for a ticket under review', async () => {
    vi.mocked(getTicketDetailApi).mockResolvedValue({ ...ticket, status: 'review' })
    const wrapper = await mountPage('/ticket/detail/:id', TicketDetail)
    await flushPromises()

    const buttonLabels = wrapper
      .findAll('button')
      .map((button) => button.text().replace(/\s/g, ''))
    expect(buttonLabels).toContain('复核通过')
    expect(buttonLabels).toContain('驳回')
    expect(buttonLabels).not.toContain('提交复核')
    expect(buttonLabels).not.toContain('指派')

    const approveButton = wrapper.findAll('button').find((button) => button.text() === '复核通过')
    expect(approveButton).toBeDefined()
    await approveButton!.trigger('click')
    await flushPromises()

    expect(ticketActionApi).toHaveBeenCalledWith(ticket.id, {
      action: 'approve',
      assigneeId: undefined,
      remark: undefined,
    })
  })

  it('shows only the state-machine actions allowed for a processing ticket', async () => {
    const wrapper = await mountPage('/ticket/detail/:id', TicketDetail)
    await flushPromises()

    const buttonLabels = wrapper
      .findAll('button')
      .map((button) => button.text().replace(/\s/g, ''))
    expect(buttonLabels).toContain('提交复核')
    expect(buttonLabels).toContain('转派')
    expect(buttonLabels).toContain('关闭')
    expect(buttonLabels).not.toContain('指派')
    expect(buttonLabels).not.toContain('复核通过')
    expect(buttonLabels).not.toContain('驳回')
  })

  it('does not submit an action that is illegal for the current ticket status', async () => {
    vi.mocked(getTicketDetailApi).mockResolvedValue({ ...ticket, status: 'review' })
    const wrapper = await mountPage('/ticket/detail/:id', TicketDetail)
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      doAction: (action: 'advance') => Promise<void>
    }
    await vm.doAction('advance')

    expect(ticketActionApi).not.toHaveBeenCalled()
  })

  it('lets the assignee submit review and comment without ticket permissions', async () => {
    const wrapper = await mountPage('/ticket/detail/:id', TicketDetail, {}, true, () => {
      const authStore = useAuthStore()
      authStore.user = {
        id: 'u-staff',
        username: 'staff',
        displayName: 'Support Staff',
        roles: ['member'],
        permissions: [],
      }
      usePermissionStore().codes = []
    })
    await flushPromises()

    const buttonLabels = wrapper.findAll('button').map((button) => button.text().replace(/\s/g, ''))
    expect(buttonLabels).toContain('提交复核')
    expect(buttonLabels).not.toContain('关闭')
    expect(buttonLabels).not.toContain('转派')
    expect(wrapper.text()).toContain('发表评论')
  })

  it('shows list actions only for statuses accepted by the backend state machine', async () => {
    const statuses = ['pending', 'processing', 'review', 'done'] as const
    vi.mocked(getTicketListApi).mockResolvedValue({
      list: statuses.map((status, index) => ({
        ...ticket,
        id: `A-TICKET-000${index + 1}`,
        status,
      })),
      page: 1,
      pageSize: 10,
      total: statuses.length,
    })
    // 指派/关闭收在"更多"下拉里，且 dropdown 的 overlay 默认懒渲染；
    // 让 dropdown/menu 在挂载时直接渲染出来，才能按状态断言行内允许的操作
    const wrapper = await mountPage('/ticket/list', TicketList, {
      'a-dropdown': { template: '<div><slot /><slot name="overlay" /></div>' },
      'a-menu': { template: '<ul><slot /></ul>' },
      'a-menu-item': { template: '<li><slot /></li>' },
    })
    await flushPromises()

    const rowActions = (id: string) => {
      const row = wrapper.findAll('tbody tr').find((item) => item.text().includes(id))
      expect(row).toBeDefined()
      return [
        ...row!.findAll('button').map((button) => button.text().replace(/\s/g, '')),
        ...row!.findAll('li').map((item) => item.text().replace(/\s/g, '')),
      ]
    }

    expect(rowActions('A-TICKET-0001')).toEqual(expect.arrayContaining(['指派']))
    expect(rowActions('A-TICKET-0001')).not.toEqual(expect.arrayContaining(['关闭']))
    expect(rowActions('A-TICKET-0002')).not.toEqual(expect.arrayContaining(['指派']))
    expect(rowActions('A-TICKET-0002')).toEqual(expect.arrayContaining(['关闭']))
    expect(rowActions('A-TICKET-0003')).not.toEqual(expect.arrayContaining(['指派']))
    expect(rowActions('A-TICKET-0003')).toEqual(expect.arrayContaining(['关闭']))
    expect(rowActions('A-TICKET-0004')).not.toEqual(expect.arrayContaining(['指派']))
    expect(rowActions('A-TICKET-0004')).not.toEqual(expect.arrayContaining(['关闭']))
  })
})
