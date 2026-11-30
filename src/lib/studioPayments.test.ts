import { describe, expect, it } from 'vitest'
import { validateSettlement, paymentDelivery } from '../../supabase/functions/_shared/wechat-settlement'
import { WeChatClient } from '../../supabase/functions/_shared/wechat-client'

const order = { id: '023e248ad319492fb987152dfae74ba3', price_cents: 250 }
const account = { merchantId: 'merchant-123', appId: 'app-456' }
const paid = {
  mchid: account.merchantId, appid: account.appId, out_trade_no: order.id,
  trade_state: 'SUCCESS', transaction_id: 'transaction-one', amount: { total: 250, currency: 'CNY' },
}

describe('settle only the exact WeChat order', () => {
  it('accepts the gateway-confirmed order and rejects substitutions', () => {
    expect(validateSettlement(paid, order, account)).toBe('transaction-one')
    expect(() => validateSettlement({ ...paid, amount: { total: 251, currency: 'CNY' } }, order, account)).toThrow()
    expect(() => validateSettlement({ ...paid, appid: 'wrong-app' }, order, account)).toThrow()
    expect(() => validateSettlement({ ...paid, out_trade_no: 'another-order' }, order, account)).toThrow()
    expect(() => validateSettlement({ ...paid, trade_state: 'NOTPAY' }, order, account)).toThrow()
  })

  it('only accepts official payment destinations', () => {
    expect(paymentDelivery('native', 'weixin://wxpay/bizpayurl?pr=123')).toBe('weixin://wxpay/bizpayurl?pr=123')
    expect(paymentDelivery('h5', 'https://wx.tenpay.com/cgi-bin/mmpayweb-bin/checkmweb?x=1')).toContain('wx.tenpay.com')
    expect(() => paymentDelivery('h5', 'https://wx.tenpay.com.bad.example/pay')).toThrow()
    expect(() => paymentDelivery('h5', 'https://hacker@wx.tenpay.com/pay')).toThrow()
  })

  it('verifies the raw notification signature before decrypting its contents', async () => {
    const rsa = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }
    const keys = await crypto.subtle.generateKey(rsa, true, ['sign', 'verify'])
    const base64 = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
    const encode = (value: string) => new TextEncoder().encode(value)
    const secret = '01234567890123456789012345678901'
    const client = new WeChatClient({
      ...account, merchantSerial: 'merchant-test-key', merchantKey: '', platformKeyId: 'platform-test-key',
      platformKey: base64(await crypto.subtle.exportKey('spki', keys.publicKey)),
      apiKey: secret, notifyUrl: 'https://example.test/notify', siteOrigin: 'https://example.test',
    })
    const nonce = 'fixednonce12'
    const associated = 'transaction'
    const key = await crypto.subtle.importKey('raw', encode(secret), 'AES-GCM', false, ['encrypt'])
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: encode(nonce), additionalData: encode(associated) }, key, encode(JSON.stringify(paid)))
    const body = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource: {
      algorithm: 'AEAD_AES_256_GCM', ciphertext: base64(ciphertext), nonce, associated_data: associated,
    } })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = await crypto.subtle.sign(rsa.name, keys.privateKey, encode(`${timestamp}\nheader-nonce\n${body}\n`))
    const headers = {
      'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': 'header-nonce',
      'Wechatpay-Serial': 'platform-test-key', 'Wechatpay-Signature': base64(signature),
    }
    const notify = (content: string) => client.notification(new Request('https://example.test/notify', { method: 'POST', headers, body: content }))
    await expect(notify(body)).resolves.toEqual({ type: 'TRANSACTION.SUCCESS', data: paid })
    await expect(notify(body + ' ')).rejects.toThrow('Invalid WeChat signature')
  })
})
