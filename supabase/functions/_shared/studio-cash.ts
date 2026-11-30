import { createClient } from 'npm:@supabase/supabase-js@2.100.1'
import { loadWeChat, WeChatApiError, WeChatClient } from './wechat-client.ts'
import { validateRefund, validateSettlement, type PaymentChannel } from './wechat-settlement.ts'

export type CashStatus = 'pending' | 'paid' | 'closed' | 'refund_pending' | 'refunded' | 'refund_issue'
export interface CashOrder {
  id: string
  user_id: string | null
  product_id: string
  product_title: string
  price_cents: number
  channel: PaymentChannel
  status: CashStatus
  created_at: string
  expires_at: string
  checkout_url: string | null
  transaction_id: string | null
}

export const privateDb = () => createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { persistSession: false, autoRefreshToken: false } },
)
export type CashDb = ReturnType<typeof privateDb>

export function gateway() {
  const config = loadWeChat(key => Deno.env.get(key))
  return config ? new WeChatClient(config) : null
}

export async function findOrder(db: CashDb, id: string): Promise<CashOrder | null> {
  const { data, error } = await db.from('studio_cash_orders').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data as CashOrder | null
}

export async function finalizePayment(db: CashDb, order: CashOrder, payment: unknown, wechat: WeChatClient) {
  const transaction = validateSettlement(payment, order, wechat.config)
  const { error } = await db.rpc('studio_cash_paid', { p_order_id: order.id, p_transaction_id: transaction })
  if (error) throw error
}

export async function finalizeRefund(db: CashDb, order: CashOrder, refund: unknown, wechat: WeChatClient) {
  if (!order.transaction_id) throw new Error('Refund order lacks a transaction')
  const status = validateRefund(refund, { ...order, transaction_id: order.transaction_id }, wechat.config.merchantId)
  if (status === 'SUCCESS') {
    const { error } = await db.rpc('studio_cash_refunded', { p_order_id: order.id })
    if (error) throw error
  } else if (status === 'CLOSED' || status === 'ABNORMAL') {
    const { error } = await db.from('studio_cash_orders').update({ status: 'refund_issue' })
      .eq('id', order.id).eq('status', 'refund_pending')
    if (error) throw error
  }
}

export async function reconcileOrder(db: CashDb, order: CashOrder, wechat: WeChatClient, closeUnpaid = false) {
  if (order.status === 'refund_pending' || order.status === 'refund_issue') {
    try {
      const refund = await wechat.request('GET', `/v3/refund/domestic/refunds/R${order.id}`)
      await finalizeRefund(db, order, refund, wechat)
    } catch (error) {
      if (!(error instanceof WeChatApiError) || error.status !== 404) throw error
    }
  } else if (order.status === 'pending') {
    const location = `/v3/pay/transactions/out-trade-no/${order.id}`
    const { merchantId } = wechat.config
    let close = false
    try {
      const payment = await wechat.request('GET', `${location}?mchid=${merchantId}`)
      if (payment.trade_state === 'SUCCESS') await finalizePayment(db, order, payment, wechat)
      else if (payment.trade_state === 'CLOSED') close = true
      else if (payment.trade_state === 'NOTPAY' && (closeUnpaid || Date.parse(order.expires_at) <= Date.now())) {
        await wechat.request('POST', `${location}/close`, { mchid: merchantId })
        close = true
      }
    } catch (error) {
      // A concurrent in-flight provider submission could still create a NOT_EXIST order. Wait for its time_expire before closing locally.
      if (!(error instanceof WeChatApiError) || error.code !== 'ORDER_NOT_EXIST') throw error
      close = Date.parse(order.expires_at) <= Date.now()
    }
    if (close) {
      const { error } = await db.from('studio_cash_orders').update({ status: 'closed', checkout_url: null })
        .eq('id', order.id).eq('status', 'pending')
      if (error) throw error
    }
  }
  return await findOrder(db, order.id) ?? order
}
