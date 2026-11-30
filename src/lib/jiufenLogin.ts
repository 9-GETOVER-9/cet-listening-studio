export function jiufenLoginReturn(next:string|null):string{
  if (!next || next.includes('\\') || next.includes('#') || Array.from(next).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return '/'
  const path = next.split('?')[0]
  if (['/jiufen', '/community', '/market', '/messages'].includes(path)) return next
  return /^\/community\/[a-f0-9-]{36}$/i.test(path) ? next : '/'
}
