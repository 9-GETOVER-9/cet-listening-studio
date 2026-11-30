import { supabase } from '@/lib/supabase'

export const MESSAGE_PAGE_SIZE = 40
export const MESSAGE_BODY_LIMIT = 1000
export const MESSAGE_REPORT_LIMIT = 500

export type StudioMessageAccess = { enabled: boolean; operator: boolean }

export type StudioThread = {
  id: string
  peer_id: string
  display_name: string
  state: 'pending' | 'accepted' | 'rejected' | 'blocked'
  incoming: boolean
  unread: boolean
  peer_read_id: number
  updated_at: string
}

export type StudioMessageTarget = { display_name: string; thread: StudioThread | null }

export type StudioMessage = {
  id: number
  sender_id: string
  body: string
  created_at: string
}

export type StudioReportResolution = 'reviewed' | 'dismissed'

export type StudioMessageReport = {
  id: string
  message_id: number
  reporter_id: string
  reported_user_id: string
  reason: string
  status: 'pending' | StudioReportResolution
  created_at: string
}

export type StudioMessageReportDetail = StudioMessageReport & {
  evidence: Array<StudioMessage & { selected: boolean; truncated: boolean }>
}

const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function getMessagePeer(raw: string | null, actor: string): string | null {
  const peer = raw?.toLowerCase()
  return peer && peer !== actor.toLowerCase() && UUID_PATTERN.test(peer) ? peer : null
}

export function bodyLength(text: string) {
  return Array.from(text.trim()).length
}

export function newestMessagePage(rows: StudioMessage[]) {
  return { items: rows.slice(-MESSAGE_PAGE_SIZE), hasOlder: rows.length > MESSAGE_PAGE_SIZE }
}

export function studioMessageError(error: unknown, fallback = '操作失败，请稍后重试。') {
  if (error instanceof Error && /^[\u3400-\u9fff]/u.test(error.message) && error.message.length < 130) {
    return error.message
  }
  return fallback
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw new Error(error.message)
  return data as T
}

export function getStudioMessageAccess() {
  return rpc<StudioMessageAccess>('studio_message_access')
}

export function listStudioInbox(before?: Pick<StudioThread, 'id' | 'updated_at'>) {
  return rpc<StudioThread[]>('studio_list_inbox', {
    p_before_time: before?.updated_at ?? null,
    p_before_thread_id: before?.id ?? null,
    p_limit: MESSAGE_PAGE_SIZE + 1,
  })
}

export function getStudioMessageTarget(peer: string) {
  return rpc<StudioMessageTarget | null>('studio_message_target', { p_peer: peer })
}

export function requestStudioMessages(peer: string) {
  return rpc<string>('studio_request_messages', { p_peer: peer })
}

export function respondToStudioRequest(threadId: string, accept: boolean) {
  return rpc<void>('studio_respond_message_request', { p_thread_id: threadId, p_accept: accept })
}

export function blockStudioMessages(threadId: string) {
  return rpc<void>('studio_block_messages', { p_thread_id: threadId })
}

export function sendStudioMessage(threadId: string, body: string, clientId: string) {
  return rpc<StudioMessage>('studio_send_message', {
    p_thread_id: threadId, p_body: body, p_client_id: clientId,
  })
}

export function listStudioMessages(threadId: string, cursor?: { before?: number; after?: number }) {
  return rpc<StudioMessage[]>('studio_list_messages', {
    p_thread_id: threadId,
    p_before_id: cursor?.before ?? null,
    p_after_id: cursor?.after ?? null,
    p_limit: cursor?.after === undefined ? MESSAGE_PAGE_SIZE + 1 : MESSAGE_PAGE_SIZE,
  })
}

export function markStudioMessagesRead(threadId: string, messageId: number) {
  return rpc<void>('studio_mark_messages_read', { p_thread_id: threadId, p_message_id: messageId })
}

export function reportStudioMessage(messageId: number, reason: string) {
  return rpc<string>('studio_report_message', { p_message_id: messageId, p_reason: reason })
}

export function listStudioMessageReports() {
  return rpc<StudioMessageReport[]>('studio_message_report_queue')
}

export function reviewStudioMessageReport(reportId: string) {
  return rpc<StudioMessageReportDetail>('studio_review_message_report', { p_report_id: reportId })
}

export function resolveStudioMessageReport(reportId: string, resolution: StudioReportResolution) {
  return rpc<void>('studio_resolve_message_report', {
    p_report_id: reportId, p_resolution: resolution,
  })
}
