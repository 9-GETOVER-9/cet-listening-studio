import { finalizePayment, finalizeRefund, findOrder, gateway, privateDb } from '../_shared/studio-cash.ts'

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  let event
  let wechat
  try {
    wechat = gateway()
    if (!wechat) return new Response(null, { status: 503 })
    event = await wechat.notification(request)
  } catch {
    return Response.json({ code: 'FAIL' }, { status: 400 })
  }
  if (!['TRANSACTION.SUCCESS', 'REFUND.SUCCESS', 'REFUND.ABNORMAL', 'REFUND.CLOSED'].includes(event.type)) return new Response(null, { status: 204 })
  const id = event.data.out_trade_no
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return Response.json({ code: 'FAIL' }, { status: 400 })
  try {
    const db = privateDb()
    const order = await findOrder(db, id)
    if (!order) throw new Error('Unknown order')
    if (event.type === 'TRANSACTION.SUCCESS') await finalizePayment(db, order, event.data, wechat)
    else await finalizeRefund(db, order, event.data, wechat)
    return new Response(null, { status: 204 })
  } catch {
    console.error('studio payment requires reconciliation', { order: id, event: event.type })
    return Response.json({ code: 'FAIL' }, { status: 500 })
  }
})
