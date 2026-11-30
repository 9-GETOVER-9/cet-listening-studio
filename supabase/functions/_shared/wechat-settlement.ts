export type PaymentChannel = 'native' | 'h5'
type MerchantIdentity = { merchantId: string; appId: string }
type Trade = { id: string; price_cents: number }

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid payment response')
  return value as Record<string, unknown>
}

export function requiredText(value: unknown): string {
  if (typeof value !== 'string' || !value || /[\r\n]/.test(value)) throw new Error('Invalid payment value')
  return value
}

export function validateSettlement(input: unknown, order: Trade, merchant: MerchantIdentity): string {
  const row = record(input)
  const amount = record(row.amount)
  if (row.trade_state !== 'SUCCESS' || row.mchid !== merchant.merchantId || row.appid !== merchant.appId ||
      row.out_trade_no !== order.id || amount.total !== order.price_cents || amount.currency !== 'CNY') {
    throw new Error('Payment identity or amount does not match')
  }
  return requiredText(row.transaction_id)
}

export function validateRefund(input: unknown, order: Trade & { transaction_id: string }, merchantId: string) {
  const row = record(input)
  const amount = record(row.amount)
  if ((row.mchid !== undefined && row.mchid !== merchantId) || row.out_trade_no !== order.id ||
      row.transaction_id !== order.transaction_id || row.out_refund_no !== `R${order.id}` ||
      amount.refund !== order.price_cents || amount.total !== order.price_cents) {
    throw new Error('Refund identity or amount does not match')
  }
  return requiredText(row.refund_status ?? row.status)
}

export function paymentDelivery(channel: PaymentChannel, value: unknown): string {
  const text = requiredText(value)
  const url = new URL(text)
  if (channel === 'native' && url.protocol === 'weixin:' && url.hostname === 'wxpay' && url.pathname === '/bizpayurl') return text
  if (channel === 'h5' && url.origin === 'https://wx.tenpay.com' && !url.username && !url.password) return text
  throw new Error('Unrecognized WeChat payment destination')
}
