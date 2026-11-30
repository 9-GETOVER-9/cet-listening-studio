import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/useAuth'
import { cashStatusLabel, formatStudioCny, requestStudioCash, type StudioCashOrder } from '@/lib/studioCash'

export default function StudioCashOrders() {
  const { user, loading } = useAuth()
  if (loading) return <p role="status">正在读取账号…</p>
  if (!user) return <p>登录后可查看订单。</p>
  return <OrderHistory key={user.id} />
}

function OrderHistory() {
  const [params] = useSearchParams()
  const highlight = params.get('order')
  const [data, setData] = useState<{ orders: StudioCashOrder[]; operator: boolean }>()
  const [view, setView] = useState<'mine' | 'all' | 'attention'>('mine')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const lock = useRef(false)

  useEffect(() => {
    let alive = true
    void requestStudioCash<{ orders: StudioCashOrder[]; operator: boolean }>({
      action: 'list', operator: view !== 'mine', attention: view === 'attention',
    }).then(result => { if (alive) { setData(result); setError('') } })
      .catch(reason => { if (alive) setError(reason instanceof Error ? reason.message : '订单暂不可用。') })
    return () => { alive = false }
  }, [view, revision])

  async function operate(order: StudioCashOrder, action: 'refresh' | 'cancel' | 'refund') {
    if (lock.current || (action === 'refund' && !window.confirm(`确认全额退款 ${formatStudioCny(order.price_cents)}？退款成功后，该笔购买的下载权限将撤销。`))) return
    lock.current = true
    setBusy(order.id)
    setError('')
    try {
      const { order: updated } = await requestStudioCash<{ order: StudioCashOrder }>({ action, orderId: order.id })
      setData(previous => previous && { ...previous, orders: previous.orders.map(row => row.id === updated.id ? updated : row) })
    } catch (reason) { setError(reason instanceof Error ? reason.message : '订单状态暂不可用。') }
    finally { lock.current = false; setBusy('') }
  }

  function changeView(value: typeof view) {
    if (value === view) return
    setData(undefined)
    setError('')
    setView(value)
  }

  return <section className="quiet-surface space-y-3 p-4" aria-label="微信订单">
    <h2 className="font-serif text-xl">微信订单</h2>
    {data?.operator && <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant={view === 'mine' ? 'default' : 'outline'} onClick={() => changeView('mine')}>我的订单</Button>
      <Button type="button" size="sm" variant={view === 'all' ? 'default' : 'outline'} onClick={() => changeView('all')}>管理订单</Button>
      <Button type="button" size="sm" variant={view === 'attention' ? 'default' : 'outline'} onClick={() => changeView('attention')}>待核对</Button>
    </div>}
    {error && <p role="alert" className="text-sm">{error} <Button type="button" size="sm" variant="ghost" onClick={() => setRevision(value => value + 1)}>重试</Button></p>}
    {!data && !error && <p role="status">正在读取订单…</p>}
    {data?.orders.length === 0 && <p className="text-sm">没有订单记录。</p>}
    <ul className="divide-y divide-[var(--app-line)]">
      {data?.orders.map(order => <li key={order.id} className={`flex flex-wrap items-center justify-between gap-2 py-3 ${highlight === order.id ? 'rounded-lg bg-[var(--app-accent-soft)] px-3' : ''}`}>
        <div className="min-w-0">
          <p className="break-words font-medium">{order.product_title}</p>
          <p className="text-sm">{formatStudioCny(order.price_cents)} · {cashStatusLabel[order.status]}</p>
          <p className="break-all text-xs text-[var(--app-muted)]">{order.id}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {['pending', 'refund_pending', 'refund_issue'].includes(order.status) && <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void operate(order, 'refresh')}>刷新状态</Button>}
          {view === 'mine' && order.status === 'pending' && <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void operate(order, 'cancel')}>取消订单</Button>}
          {view !== 'mine' && data?.operator && ['paid', 'refund_pending'].includes(order.status) && <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void operate(order, 'refund')}>{order.status === 'paid' ? '申请全额退款' : '重试退款申请'}</Button>}
        </div>
      </li>)}
    </ul>
  </section>
}
