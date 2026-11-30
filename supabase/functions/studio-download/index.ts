import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LINK_LIFETIME_SECONDS = 5 * 60

function respond(body: Record<string, string>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders })
  if (request.method !== 'POST') return respond({ error: '请求方式不支持' }, 405)

  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!token) return respond({ error: '请先登录' }, 401)

  const payload = await request.json().catch(() => null)
  if (typeof payload?.productId !== 'string' || !UUID_PATTERN.test(payload.productId)) {
    return respond({ error: '资料编号无效' }, 400)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) return respond({ error: '下载服务暂不可用' }, 503)

  try {
    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: authData, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authData.user) return respond({ error: '登录已失效，请重新登录' }, 401)

    const { data: material, error: entitlementError } = await supabase.rpc('studio_get_download_material', {
      p_user_id: authData.user.id,
      p_product_id: payload.productId,
    })
    if (entitlementError) throw entitlementError
    if (!material?.pdf_key) return respond({ error: '当前账号没有这份资料的下载权限' }, 403)

    const { data, error } = await supabase.storage.from('studio-materials')
      .createSignedUrl(material.pdf_key, LINK_LIFETIME_SECONDS, { download: true })
    if (error) throw error
    if (!data?.signedUrl) return respond({ error: '文件暂无法下载，请稍后重试' }, 503)

    return respond({ signedUrl: data.signedUrl })
  } catch (error) {
    console.error('studio-download failed:', error)
    return respond({ error: '下载失败，请稍后重试' }, 500)
  }
})
