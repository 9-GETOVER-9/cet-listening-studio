import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'

export type StudioCashStatus = 'pending' | 'paid' | 'closed' | 'refund_pending' | 'refunded' | 'refund_issue'
export type StudioCashOrder = {
  id: string
  product_id: string
  product_title: string
  price_cents: number
  status: StudioCashStatus
  channel: 'native' | 'h5'
  created_at: string
  expires_at: string
}
export const cashStatusLabel: Record<StudioCashStatus, string> = {
  pending: '待支付', paid: '已付款', closed: '已关闭', refund_pending: '退款处理中', refunded: '已退款', refund_issue: '退款需人工核对',
}

export async function requestStudioCash<T>(body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('studio-payments', { body })
  if (error instanceof FunctionsHttpError) {
    let message = '支付服务暂不可用，请稍后重试。'
    try {
      const detail = await error.context.json() as { error?: string }
      if (detail.error) message = detail.error
    } catch { /* Use the customer-facing fallback for infrastructure responses. */ }
    throw new Error(message)
  }
  if (error || !data) throw new Error('支付服务暂不可用，请稍后重试。')
  return data
}

export function formatStudioCny(cents: number) {
  return new Intl.NumberFormat('zh-CN', { currency: 'CNY', style: 'currency' }).format(cents / 100)
}
