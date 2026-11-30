import { describe, expect, it, vi } from 'vitest'
import { getMessagePeer, bodyLength, newestMessagePage, sendStudioMessage } from './studioMessages'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }))

const myId = '00000000-0000-0000-0009-000000000001'
const recipientId = '00000000-0000-0000-0009-000000000002'

describe('studio messages client', () => {
  it('accepts a selected peer UUID and rejects accidental or invalid links', () => {
    expect(getMessagePeer(recipientId, myId)).toBe(recipientId)
    expect(getMessagePeer(myId.toUpperCase(), myId)).toBeNull()
    expect(getMessagePeer('/community', myId)).toBeNull()
  })

  it('counts Unicode characters after removing leading and trailing whitespace', () => {
    expect(bodyLength('  你🙂\n')).toBe(2)
  })

  it('keeps the newest page in chronological order when an older record exists', () => {
    const messages = Array.from({ length: 41 }, (_, offset) => ({
      id: offset + 1, sender_id: myId, body: '你好', created_at: '2026-11-29T10:00:00Z',
    }))
    expect(newestMessagePage(messages)).toEqual({ items: messages.slice(1), hasOlder: true })
  })

  it('sends a stable client token and leaves sender identity to the server', async () => {
    const message = { id: 1, sender_id: myId, body: '你好', created_at: '2026-11-29T10:00:00Z' }
    rpc.mockResolvedValueOnce({ data: message, error: null })

    await expect(sendStudioMessage('thread', '你好', 'client-mutation')).resolves.toEqual(message)
    expect(rpc).toHaveBeenCalledWith('studio_send_message', {
      p_thread_id: 'thread', p_body: '你好', p_client_id: 'client-mutation',
    })
  })
})
