import { supabase } from '@/lib/supabase'

export type CommunityKind = 'discussion' | 'suggestion'
export type CommunityOrder = 'new' | 'top'
export type CommunityStatus = 'pending' | 'in_progress' | 'shipped'

export interface CommunityPost {
  id: string
  author_id: string | null
  author_name: string
  kind: CommunityKind
  title: string
  body: string
  lesson_path: string | null
  status: CommunityStatus | null
  created_at: string
  vote_count: number
  reply_count: number
  voted: boolean
}

export interface CommunityReply {
  id: string
  author_id: string | null
  author_name: string
  body: string
  created_at: string
}

export interface CommunityReport {
  id: string
  post_id: string
  reply_id: string | null
  reason: string
  state: 'open' | 'resolved' | 'dismissed'
  created_at: string
  title: string
  body: string
  author_id: string | null
  hidden: boolean
  post_hidden: boolean
}

export interface CommunityAudit {
  id: number
  actor_id: string
  post_id: string
  reply_id: string | null
  report_id: string | null
  action: 'post_hidden' | 'post_restored' | 'reply_hidden' | 'reply_restored' | 'report_dismissed' | 'suggestion_status'
  reason: string
  target_hidden: boolean
  previous_status: CommunityStatus | null
  new_status: CommunityStatus | null
  created_at: string
}

export const communityPageSize = 15
export const communityReplyPageSize = 20

async function request<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw error
  return data as T
}

export const communityAPI = {
  access: () => request<{ enabled: boolean; operator: boolean; messages: boolean; market: boolean }>('community_access'),
  list: (kind: CommunityKind, order: CommunityOrder, page: number) =>
    request<{ posts: CommunityPost[]; has_more: boolean }>('community_list_posts', {
      p_kind: kind, p_order: order, p_offset: (page - 1) * communityPageSize, p_limit: communityPageSize,
    }),
  detail: (postId: string, page: number) =>
    request<{ post: CommunityPost; replies: CommunityReply[]; has_more: boolean } | null>('community_get_post', {
      p_post_id: postId, p_offset: (page - 1) * communityReplyPageSize, p_limit: communityReplyPageSize,
    }),
  create: (kind: CommunityKind, title: string, body: string, lesson: string | null) =>
    request<string>('community_create_post', { p_kind: kind, p_title: title, p_body: body, p_lesson_path: lesson }),
  reply: (postId: string, body: string) =>
    request<string>('community_add_reply', { p_post_id: postId, p_body: body }),
  vote: (postId: string, voted: boolean) =>
    request<{ vote_count: number; voted: boolean }>('community_set_vote', { p_post_id: postId, p_voted: voted }),
  report: (postId: string, replyId: string | null, reason: string) =>
    request<null>('community_report', { p_post_id: postId, p_reply_id: replyId, p_reason: reason }),
  setStatus: (postId: string, status: CommunityStatus) =>
    request<null>('community_set_status', { p_post_id: postId, p_status: status }),
  setHidden: (postId: string, replyId: string | null, hidden: boolean, reason: string) =>
    request<null>('community_set_hidden', { p_post_id: postId, p_reply_id: replyId, p_hidden: hidden, p_reason: reason }),
  dismiss: (reportId: string, reason: string) =>
    request<null>('community_dismiss_report', { p_report_id: reportId, p_reason: reason }),
  reports: (openOnly: boolean, page: number) =>
    request<{ reports: CommunityReport[]; has_more: boolean }>('community_list_reports', {
      p_open_only: openOnly, p_offset: (page - 1) * communityPageSize, p_limit: communityPageSize,
    }),
  audit: (page: number) =>
    request<{ entries: CommunityAudit[]; has_more: boolean }>('community_list_audit', {
      p_offset: (page - 1) * communityPageSize, p_limit: communityPageSize,
    }),
  setName: (name: string) => request<string>('studio_set_display_name', { p_display_name: name }),
  setBan: (userId: string, until: string | null, reason: string) =>
    request<null>('studio_set_posting_ban', { p_user_id: userId, p_banned_until: until, p_reason: reason }),
}

export function communityError(error: unknown): string {
  const issue = error as { message?: string; code?: string } | null | undefined
  if (issue?.message === 'community_disabled') return '学习社区暂未开放。'
  if (issue?.message === 'community_not_found') return '这条内容已不可用。'
  if (issue?.code === '22023') return '请检查内容长度和关联课程。'
  if (issue?.code === 'PT429') return '操作太频繁，请稍后再试。'
  if (issue?.message === '此账号暂时无法发言') return '此账号暂时无法在社区互动。'
  if (issue?.code === '42501') return '当前账号没有执行此操作的权限。'
  return '操作失败，请检查网络后重试。'
}
