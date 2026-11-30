import { record, requiredText } from './wechat-settlement.ts'

const encoder = new TextEncoder()
const utf8 = new TextDecoder()
const v3Base = 'https://api.mch.weixin.qq.com'
const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0))
}

function pemBytes(pem: string) {
  return fromBase64(pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, ''))
}

export interface WeChatConfig {
  merchantId: string
  appId: string
  merchantSerial: string
  merchantKey: string
  platformKeyId: string
  platformKey: string
  apiKey: string
  notifyUrl: string
  siteOrigin: string
}

export function loadWeChat(env: (name: string) => string | undefined): WeChatConfig | null {
  const merchantId = env('STUDIO_WECHAT_MCHID')
  const appId = env('STUDIO_WECHAT_APPID')
  const merchantSerial = env('STUDIO_WECHAT_MERCHANT_SERIAL')
  const merchantKey = env('STUDIO_WECHAT_PRIVATE_KEY')
  const platformKeyId = env('STUDIO_WECHAT_PUBLIC_KEY_ID')
  const platformKey = env('STUDIO_WECHAT_PUBLIC_KEY')
  const apiKey = env('STUDIO_WECHAT_API_V3_KEY')
  const notifyUrl = env('STUDIO_WECHAT_NOTIFY_URL')
  const siteOrigin = env('STUDIO_SITE_ORIGIN')
  if (!merchantId || !appId || !merchantSerial || !merchantKey || !platformKeyId || !platformKey ||
      !apiKey || encoder.encode(apiKey).length !== 32 || !notifyUrl || !siteOrigin) return null
  const notify = new URL(notifyUrl)
  const site = new URL(siteOrigin)
  if (notify.protocol !== 'https:' || site.protocol !== 'https:' || site.origin !== siteOrigin) return null
  if (![merchantId, appId, merchantSerial, platformKeyId].every(value => /^[\w-]+$/.test(value))) return null
  return { merchantId, appId, merchantSerial, merchantKey, platformKeyId, platformKey, apiKey, notifyUrl, siteOrigin }
}

export class WeChatApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super('WeChat payment API request failed')
    this.status = status
    this.code = code
  }
}

export class WeChatClient {
  readonly config: WeChatConfig

  constructor(config: WeChatConfig) {
    this.config = config
  }

  async verify(headers: Headers, body: string) {
    const stamp = requiredText(headers.get('Wechatpay-Timestamp'))
    const nonce = requiredText(headers.get('Wechatpay-Nonce'))
    const serial = requiredText(headers.get('Wechatpay-Serial'))
    const signature = fromBase64(requiredText(headers.get('Wechatpay-Signature')))
    if (!/^\d+$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 || serial !== this.config.platformKeyId) {
      throw new Error('Invalid WeChat signature headers')
    }
    const key = await crypto.subtle.importKey('spki', pemBytes(this.config.platformKey), rsa, false, ['verify'])
    if (!await crypto.subtle.verify(rsa.name, key, signature, encoder.encode(`${stamp}\n${nonce}\n${body}\n`))) {
      throw new Error('Invalid WeChat signature')
    }
  }

  async request(method: 'GET' | 'POST', route: string, data?: object): Promise<Record<string, unknown>> {
    const body = data ? JSON.stringify(data) : ''
    const stamp = Math.floor(Date.now() / 1000)
    const nonce = crypto.randomUUID().replaceAll('-', '')
    const key = await crypto.subtle.importKey('pkcs8', pemBytes(this.config.merchantKey), rsa, false, ['sign'])
    const message = `${method}\n${route}\n${stamp}\n${nonce}\n${body}\n`
    const signed = new Uint8Array(await crypto.subtle.sign(rsa.name, key, encoder.encode(message)))
    const signature = btoa(String.fromCharCode(...signed))
    const { merchantId, merchantSerial, platformKeyId } = this.config
    const response = await fetch(v3Base + route, {
      method, headers: {
        Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${merchantId}",nonce_str="${nonce}",signature="${signature}",timestamp="${stamp}",serial_no="${merchantSerial}"`,
        'Wechatpay-Serial': platformKeyId, Accept: 'application/json', 'Content-Type': 'application/json',
      },
      body: data ? body : undefined,
      signal: AbortSignal.timeout(12_000),
    })
    const content = await response.text()
    // An unsigned or invalid response is ambiguous. Callers leave the order reconcilable.
    await this.verify(response.headers, content)
    const result = content ? record(JSON.parse(content)) : {}
    if (!response.ok) throw new WeChatApiError(response.status, typeof result.code === 'string' ? result.code : 'UNKNOWN')
    return result
  }

  async notification(request: Request): Promise<{ type: string; data: Record<string, unknown> }> {
    const body = await request.text()
    if (body.length > 64_000) throw new Error('Invalid WeChat request length')
    await this.verify(request.headers, body)
    const event = record(JSON.parse(body))
    const resource = record(event.resource)
    if (resource.algorithm !== 'AEAD_AES_256_GCM') throw new Error('Invalid resource encryption')
    const key = await crypto.subtle.importKey('raw', encoder.encode(this.config.apiKey), 'AES-GCM', false, ['decrypt'])
    const clear = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: encoder.encode(requiredText(resource.nonce)),
      additionalData: encoder.encode(typeof resource.associated_data === 'string' ? resource.associated_data : ''),
    }, key, fromBase64(requiredText(resource.ciphertext)))
    return { type: requiredText(event.event_type), data: record(JSON.parse(utf8.decode(clear))) }
  }
}
