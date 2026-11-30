import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cashStatusLabel, formatStudioCny, requestStudioCash, type StudioCashOrder } from '@/lib/studioCash'

type Checkout = { order: StudioCashOrder; qr?: string; checkout?: string }

export default function StudioCashCheckout({ productId, priceCents, onPaid }: {
  productId: string; priceCents: number; onPaid: () => void
}) {
  const [checkout, setCheckout] = useState<Checkout>()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const insideWeChat = /MicroMessenger/i.test(navigator.userAgent)

  async function act(action: 'start' | 'refresh' | 'cancel') {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setStatus('')
    try {
      const result = await requestStudioCash<Checkout>(action === 'start'
        ? { action, productId, priceCents, channel: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'h5' : 'native' }
        : { action, orderId: checkout?.order.id })
      setCheckout(action !== 'start' && result.order.status === 'pending' ? { ...checkout, ...result } : result)
      if (result.order.status === 'paid') onPaid()
      if (action === 'cancel' && result.order.status === 'pending') setStatus('微信尚未确认关单，请刷新订单状态。')
    } catch (error) { setStatus(error instanceof Error ? error.message : '订单状态暂不可用。') }
    finally { lock.current = false; setBusy(false) }
  }

  if (insideWeChat) return <p className="text-sm">请通过微信右上角菜单在浏览器中打开此页面，再使用微信支付。</p>
  const order = checkout?.order
  const hasOrder = Boolean(order && order.status !== 'closed')
  return <section className="space-y-2" aria-label="微信支付">
    {!hasOrder && <Button type="button" disabled={busy} onClick={() => void act('start')}>微信支付 {formatStudioCny(priceCents)}</Button>}
    {order && <p role="status" className="text-sm">{cashStatusLabel[order.status]}</p>}
    {checkout && order?.status === 'pending' && <>
      {checkout.qr && <img src={checkout.qr} className="h-36 w-36 rounded border bg-white" alt="扫描微信支付二维码" />}
      {checkout.checkout && <Button asChild type="button"><a href={checkout.checkout}>打开微信收银台</a></Button>}
      <div className="flex flex-wrap gap-2">
        {!checkout.qr && !checkout.checkout && <Button type="button" disabled={busy} onClick={() => void act('start')}>获取支付入口</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={() => void act('refresh')}>刷新支付状态</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void act('cancel')}>取消订单</Button>
      </div>
    </>}
    {status && <p role="alert" className="text-sm">{status}</p>}
  </section>
}
