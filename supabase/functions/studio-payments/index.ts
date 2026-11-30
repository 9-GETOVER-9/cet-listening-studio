// @ts-types="npm:@types/qrcode@1.5.6"
import QRCode from 'npm:qrcode@1.5.4'
import { finalizeRefund, findOrder, gateway, privateDb, reconcileOrder, type CashOrder } from '../_shared/studio-cash.ts'
import { paymentDelivery, record } from '../_shared/wechat-settlement.ts'

const orderPattern = /^[a-f0-9]{32}$/
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const publicOrder = ({ id, product_id, product_title, price_cents, channel, status, created_at, expires_at }: CashOrder) =>
  ({ id, product_id, product_title, price_cents, channel, status, created_at, expires_at })

Deno.serve(async request => {
  const origin = request.headers.get('Origin')
  const siteOrigin = Deno.env.get('STUDIO_SITE_ORIGIN') ?? 'https://www.listening.website'
  const localOrigin = Deno.env.get('STUDIO_PREVIEW_ORIGIN')
  const allowed = !origin || origin === siteOrigin || origin === localOrigin
  const cors = {
    ...(origin && allowed ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin',
  }
  const reply = (body: object, status = 200) => Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store' } })
  if (!allowed) return reply({ error: '来源不受支持' }, 403)
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (request.method !== 'POST') return reply({ error: '仅支持 POST' }, 405)

  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return reply({ error: '请先登录' }, 401)
  try {
    const db = privateDb()
    const { data: auth, error: authError } = await db.auth.getUser(token)
    if (authError || !auth.user) return reply({ error: '请先登录' }, 401)
    const owner = auth.user.id
    const raw = await request.text()
    if (raw.length > 4000) return reply({ error: '请求过长' }, 413)
    let data
    try { data = record(JSON.parse(raw)) } catch { return reply({ error: '订单请求无效' }, 400) }
    const wechat = gateway()
    const { data: role, error: roleError } = await db.from('studio_operators').select('user_id').eq('user_id', owner).maybeSingle()
    if (roleError) throw roleError
    const operator = Boolean(role)

    if (data.action === 'list') {
      const all = data.operator === true && operator
      let query = db.from('studio_cash_orders').select('*').order('created_at', { ascending: false }).limit(60)
      if (!all) query = query.eq('user_id', owner)
      else if (data.attention === true) query = query.in('status', ['pending', 'refund_pending', 'refund_issue'])
      const { data: orders, error } = await query
      if (error) throw error
      return reply({ orders: (orders as CashOrder[]).map(publicOrder), operator })
    }
    if (!wechat) return reply({ error: '微信支付尚未配置' }, 503)

    if (data.action === 'start') {
      if (typeof data.productId !== 'string' || !uuidPattern.test(data.productId) || !Number.isInteger(data.priceCents) ||
          (data.channel !== 'native' && data.channel !== 'h5')) return reply({ error: '商品或支付方式无效' }, 400)
      const { data: result, error } = await db.rpc('studio_cash_begin', {
        p_user_id: owner, p_product_id: data.productId, p_expected_price: data.priceCents, p_channel: data.channel,
      })
      if (error) return reply({ error: error.message }, 409)
      let order = result as CashOrder
      if (order.status !== 'pending') return reply({ error: '退款正在处理，请在订单记录中查看' }, 409)
      if (Date.parse(order.expires_at) <= Date.now()) {
        order = await reconcileOrder(db, order, wechat)
        return reply({ order: publicOrder(order) })
      }
      if (order.channel !== data.channel) return reply({ error: '请先在原设备完成或取消本单，再切换支付方式' }, 409)

      let url = order.checkout_url
      if (!url) {
        const { appId, merchantId, notifyUrl } = wechat.config
        let scene: object = {}
        if (order.channel === 'h5') {
          const ip = request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
          if (!ip || ip.length > 64 || !/^[\da-f.:]+$/i.test(ip)) return reply({ error: '手机支付暂不可用，请用电脑扫码' }, 503)
          scene = { scene_info: { payer_client_ip: ip, h5_info: { type: 'Wap' } } }
        }
        try {
          const r = await wechat.request('POST', `/v3/pay/transactions/${order.channel}`, {
            appid: appId, mchid: merchantId, description: Array.from(order.product_title).slice(0, 40).join(''),
            out_trade_no: order.id, notify_url: notifyUrl, time_expire: new Date(order.expires_at).toISOString().replace(/\.\d{3}Z$/, 'Z'),
            amount: { total: order.price_cents, currency: 'CNY' }, ...scene,
          })
          url = paymentDelivery(order.channel, order.channel === 'h5' ? r.h5_url : r.code_url)
        } catch {
          const existing = await findOrder(db, order.id)
          if (existing?.status === 'paid') return reply({ order: publicOrder(existing) })
          if (!existing?.checkout_url) throw new Error('WeChat order creation is not confirmed')
          url = existing.checkout_url
        }
        const { error: updateError } = await db.from('studio_cash_orders').update({ checkout_url: url })
          .eq('id', order.id).eq('status', 'pending')
        if (updateError) throw updateError
      }
      const delivery = paymentDelivery(order.channel, url)
      if (order.channel === 'native') return reply({ order: publicOrder(order), qr: await QRCode.toDataURL(delivery) })
      const checkout = new URL(delivery)
      checkout.searchParams.set('redirect_url', `${wechat.config.siteOrigin}/market?tab=orders&order=${order.id}`)
      return reply({ order: publicOrder(order), checkout: checkout.toString() })
    }

    if (!['refresh', 'cancel', 'refund'].includes(String(data.action)) || typeof data.orderId !== 'string' || !orderPattern.test(data.orderId)) {
      return reply({ error: '订单请求无效' }, 400)
    }
    const order = await findOrder(db, data.orderId)
    if (!order || (!operator && order.user_id !== owner)) return reply({ error: '订单不存在' }, 404)
    if (data.action === 'refund') {
      if (!operator) return reply({ error: '无退款权限' }, 403)
      const { data: pending, error } = await db.rpc('studio_cash_request_refund', { p_order_id: order.id, p_operator_id: owner })
      if (error) return reply({ error: error.message }, 409)
      const refund = await wechat.request('POST', '/v3/refund/domestic/refunds', {
        out_trade_no: order.id, out_refund_no: `R${order.id}`, notify_url: wechat.config.notifyUrl, reason: '学习资料全额退款',
        amount: { refund: order.price_cents, total: order.price_cents, currency: 'CNY' },
      })
      await finalizeRefund(db, pending as CashOrder, refund, wechat)
      return reply({ order: publicOrder(await findOrder(db, order.id) ?? order) })
    }
    if (data.action === 'cancel' && order.user_id !== owner) return reply({ error: '无订单操作权限' }, 403)
    return reply({ order: publicOrder(await reconcileOrder(db, order, wechat, data.action === 'cancel')) })
  } catch {
    console.error('studio payments request was not confirmed')
    return reply({ error: '支付状态暂未确认，请打开订单记录刷新状态。' }, 503)
  }
})
