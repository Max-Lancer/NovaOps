import type {
  CreateInspection, InspectionDetail, InspectionItem, InspectionSummary, SubmitInspection,
} from '@/api/assetInspection'
import type { PageResult } from '@/types/api'
import { getAssetDetail } from './assetDb'
import { createTicket, getTicketDetail } from './ticketDb'

export class InspectionError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

interface Actor {
  username: string
  userId: string
  displayName: string
  permissions: string[]
}

interface RecordEntry {
  assetId: string
  summary: Omit<InspectionSummary, 'hasTicket' | 'ticket'>
  items: InspectionItem[]
  ticketId?: string
}

const byId = new Map<string, RecordEntry>()

function guard(actor: Actor, assetId: string, write = false) {
  if (!actor.permissions.includes('asset:view') || (write && !actor.permissions.includes('asset:inspect'))) {
    throw new InspectionError(403, '无权限执行该操作')
  }
  const asset = getAssetDetail(assetId)
  if (!asset) throw new InspectionError(404, '资产不存在')
  if (write && asset.status === 'scrapped') throw new InspectionError(409, '报废资产的巡检记录仅可查看')
  return asset
}

function lookup(assetId: string, id: string) {
  const row = byId.get(id)
  if (!row || row.assetId !== assetId) throw new InspectionError(404, '巡检记录不存在')
  return row
}

function project(row: RecordEntry, actor: Actor): InspectionSummary {
  const ticket = row.ticketId ? getTicketDetail(row.ticketId) : undefined
  const canOpenDetail = actor.permissions.includes('ticket:view') || ticket?.assigneeId === actor.userId
  return {
    ...row.summary, hasTicket: Boolean(ticket),
    ticket: ticket && (canOpenDetail || ticket.creatorId === actor.userId)
      ? { id: ticket.id, status: ticket.status, mode: canOpenDetail ? 'detail' : 'reported' }
      : null,
  }
}

function detail(row: RecordEntry, actor: Actor): InspectionDetail {
  return { inspection: project(row, actor), items: row.items.map(item => ({ ...item })) }
}

export function mockInspectionList(actor: Actor, asset: string, page: number): PageResult<InspectionSummary> {
  guard(actor, asset)
  if (!Number.isInteger(page) || page < 1 || page > 1000000) throw new InspectionError(400, '页数不正确')
  const all = [...byId.values()].filter(row => row.assetId === asset).reverse()
  return { list: all.slice((page - 1) * 10, page * 10).map(row => project(row, actor)),
    page, pageSize: 10, total: all.length }
}

export function mockInspectionDetail(actor: Actor, asset: string, id: string) {
  guard(actor, asset)
  return detail(lookup(asset, id), actor)
}

export function mockCreateInspection(actor: Actor, asset: string, body: CreateInspection) {
  guard(actor, asset, true)
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  const checks = Array.isArray(body?.checkNames) ? body.checkNames : []
  if (!title || title.length > 100 || !checks.length || checks.length > 12 ||
    checks.some(name => typeof name !== 'string' || !name.trim() || name.length > 100)) {
    throw new InspectionError(400, '请填写巡检名称和检查项')
  }
  if (new Set(checks.map(name => name.trim())).size !== checks.length) {
    throw new InspectionError(400, '检查项名称不能重复')
  }
  const id = crypto.randomUUID()
  const row: RecordEntry = {
    assetId: asset,
    summary: {
      id, title, status: 'pending', creatorName: actor.displayName, createdAt: new Date().toISOString(),
      operatorName: null, completedAt: null,
    },
    items: checks.map((name, index) => ({ itemNo: index + 1, name: name.trim(), result: null, note: null })),
  }
  byId.set(id, row)
  return detail(row, actor)
}

export function mockCompleteInspection(actor: Actor, asset: string, id: string, body: SubmitInspection) {
  guard(actor, asset, true)
  const row = lookup(asset, id)
  if (row.summary.status !== 'pending') throw new InspectionError(409, '这次巡检已经提交')
  const results = Array.isArray(body?.results) ? body.results : []
  if (results.length !== row.items.length || new Set(results.map(item => item?.itemNo)).size !== results.length) {
    throw new InspectionError(400, '请为每个检查项提交一次结果')
  }
  const revised = row.items.map(item => {
    const input = results.find(result => result?.itemNo === item.itemNo)
    if (!input || (input.result !== 'normal' && input.result !== 'abnormal')) {
      throw new InspectionError(400, '请提交本次巡检的全部检查项')
    }
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    if ((input.result === 'abnormal' && !note) || note.length > 500) {
      throw new InspectionError(400, '请填写异常检查说明，最多 500 字')
    }
    return { ...item, result: input.result, note: note || null }
  })
  row.items = revised
  row.summary.status = revised.some(item => item.result === 'abnormal') ? 'abnormal' : 'normal'
  row.summary.operatorName = actor.displayName
  row.summary.completedAt = new Date().toISOString()
  return detail(row, actor)
}

export function mockRaiseInspectionTicket(actor: Actor, asset: string, id: string) {
  if (!actor.permissions.includes('ticket:create')) throw new InspectionError(403, '无权限执行该操作')
  const equipment = guard(actor, asset, true)
  const row = lookup(asset, id)
  if (row.summary.status !== 'abnormal') throw new InspectionError(409, '只有异常巡检可以转工单')
  if (!row.ticketId) {
    const findings = row.items.filter(item => item.result === 'abnormal').map(item => '- ' + item.name + '：' + item.note)
    const ticket = createTicket(actor.username, {
      title: '巡检异常 · ' + equipment.name, priority: 'medium', assetIds: [asset],
      description: [
        '资产：' + equipment.assetNo + ' / ' + equipment.name,
        '巡检：' + row.summary.title + '（' + id + '）', '异常检查项：', ...findings,
      ].join('\n'),
    })
    row.ticketId = ticket.id
  }
  return detail(row, actor)
}
