import request from '@/utils/request'
import type { PageResult } from '@/types/api'
import type { TicketStatus } from '@/types/ticket'

export type InspectionResult = 'normal' | 'abnormal'
export type InspectionStatus = 'pending' | InspectionResult

export interface InspectionTicketLink {
  id: string
  status: TicketStatus
  mode: 'detail' | 'reported'
}

export interface InspectionSummary {
  id: string
  title: string
  status: InspectionStatus
  creatorName: string
  createdAt: string
  operatorName?: string | null
  completedAt?: string | null
  hasTicket: boolean
  ticket?: InspectionTicketLink | null
}

export interface InspectionItem {
  itemNo: number
  name: string
  result?: InspectionResult | null
  note?: string | null
}

export interface InspectionDetail {
  inspection: InspectionSummary
  items: InspectionItem[]
}

export interface CreateInspection {
  title: string
  checkNames: string[]
}

export interface SubmitInspection {
  results: Array<{ itemNo: number; result: InspectionResult; note: string }>
}

const root = (id: string) => '/assets/' + encodeURIComponent(id) + '/inspections'
const inspectionPath = (asset: string, id: string) => root(asset) + '/' + encodeURIComponent(id)
const config = (signal?: AbortSignal) => ({ signal, skipErrorToast: true })

export const listAssetInspections = (asset: string, page: number, signal?: AbortSignal) =>
  request.get<PageResult<InspectionSummary>>(root(asset), { ...config(signal), params: { page } })

export const getAssetInspection = (asset: string, id: string, signal?: AbortSignal) =>
  request.get<InspectionDetail>(inspectionPath(asset, id), config(signal))

export const createAssetInspection = (asset: string, body: CreateInspection, signal?: AbortSignal) =>
  request.post<InspectionDetail, CreateInspection>(root(asset), body, config(signal))

export const completeAssetInspection = (asset: string, id: string, body: SubmitInspection, signal?: AbortSignal) =>
  request.post<InspectionDetail, SubmitInspection>(inspectionPath(asset, id) + '/complete', body, config(signal))

export const raiseInspectionTicket = (asset: string, id: string, signal?: AbortSignal) =>
  request.post<InspectionDetail>(inspectionPath(asset, id) + '/ticket', undefined, config(signal))
