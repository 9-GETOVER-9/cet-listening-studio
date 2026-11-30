const MAX_DATABASE_INTEGER = 2_147_483_647

export function parseMarketPrices(points: string, yuan: string) {
  const pointsText = points.trim()
  const yuanText = yuan.trim()
  const pricePoints = pointsText === '' ? null : Number(pointsText)

  if (pricePoints !== null && (!/^\d+$/.test(pointsText) || pricePoints < 1 || pricePoints > MAX_DATABASE_INTEGER)) {
    throw new Error('积分价格请输入大于零的整数')
  }

  let priceCents = null
  if (yuanText !== '') {
    if (!/^\d+(?:\.\d{1,2})?$/.test(yuanText)) throw new Error('金额最多保留两位小数')
    const [whole, fraction = ''] = yuanText.split('.')
    priceCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    if (priceCents < 1 || priceCents > MAX_DATABASE_INTEGER) throw new Error('金额超出允许范围')
  }

  return { pricePoints, priceCents }
}
