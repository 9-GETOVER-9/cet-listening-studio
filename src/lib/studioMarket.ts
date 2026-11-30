import { supabase } from './supabase'

const MATERIALS_BUCKET = 'studio-materials'

export type MarketProduct = {
  id: string
  title: string
  description: string
  preview_text: string
  price_points: number | null
  price_cents: number | null
}

export type MarketProductStatus = 'draft' | 'published' | 'unpublished'

export type MarketAdminProduct = MarketProduct & {
  status: MarketProductStatus
  has_pdf: boolean
  updated_at: string
}

export type MarketAccount = {
  balance: number
  checked_in_today: boolean
  ledger: {
    id: string
    kind: 'daily_check_in' | 'product_redemption'
    delta: number
    claim_date: string | null
    title: string | null
    created_at: string
  }[]
  library: {
    product_id: string
    title: string
    description: string
    source: 'points' | 'cash'
    created_at: string
  }[]
}

export type StudioDailyPointClaim = { claimed: boolean; balance: number; claim_date: string }

export async function claimStudioDailyPoint() {
  const { data, error } = await supabase.rpc('studio_claim_daily_point').single<StudioDailyPointClaim>()
  if (error) throw new Error(error.message)
  return data
}

export async function fetchMarketCatalog() {
  const { data, error } = await supabase.rpc('studio_get_market_catalog')
  if (error) throw new Error(error.message)
  return data as { enabled: boolean; cash_enabled: boolean; products: MarketProduct[] }
}

export async function fetchMarketAccount() {
  const { data, error } = await supabase.rpc('studio_get_market_account')
  if (error) throw new Error(error.message)
  return data as MarketAccount
}

export async function redeemMarketProduct(productId: string, expectedPrice: number) {
  const { data, error } = await supabase.rpc('studio_redeem_product', {
    p_product_id: productId,
    p_expected_price_points: expectedPrice,
  })
  if (error) throw new Error(error.message)
  return data as { redeemed: boolean; balance: number }
}

export async function downloadMarketPdf(productId: string) {
  const { data, error } = await supabase.functions.invoke<{ signedUrl: string }>('studio-download', {
    body: { productId },
  })
  if (error) {
    const response = error.context
    if (response instanceof Response) {
      const detail = await response.json().catch(() => null)
      if (typeof detail?.error === 'string') throw new Error(detail.error)
    }
    throw error
  }
  if (!data?.signedUrl) throw new Error('未能生成下载链接，请重试')

  const link = document.createElement('a')
  link.href = data.signedUrl
  link.rel = 'noopener'
  link.referrerPolicy = 'no-referrer'
  link.click()
}

export async function canManageMarket() {
  const { data, error } = await supabase.rpc('is_studio_operator')
  if (error) throw new Error(error.message)
  return data === true
}

export async function fetchMarketAdminCatalog() {
  const { data, error } = await supabase.rpc('studio_get_market_admin_catalog')
  if (error) throw new Error(error.message)
  return data as MarketAdminProduct[]
}

export async function uploadMarketPdf(file: File) {
  if (file.size > 25 * 1024 * 1024) throw new Error('PDF 文件最多 25 MB')
  const header = await file.slice(0, 5).text()
  if (header !== '%PDF-') throw new Error('请选择有效的 PDF 文件')

  const objectKey = `materials/${crypto.randomUUID()}.pdf`
  const { error } = await supabase.storage.from(MATERIALS_BUCKET).upload(objectKey, file, {
    contentType: 'application/pdf',
    upsert: false,
  })
  if (error) throw new Error(error.message)
  return objectKey
}

export async function saveMarketProduct(product: MarketAdminProduct, pdfKey: string | null) {
  const { error } = await supabase.rpc('studio_save_market_product', {
    p_product_id: product.id,
    p_expected_updated_at: product.updated_at || null,
    p_title: product.title,
    p_description: product.description,
    p_preview_text: product.preview_text,
    p_price_points: product.price_points,
    p_price_cents: product.price_cents,
    p_status: product.status,
    p_pdf_key: pdfKey,
  })
  if (error) throw new Error(error.message)
}
