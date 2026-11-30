import { describe, expect, it } from 'vitest'
import { communityLessonLink } from './communityLesson'

describe('community lesson links', () => {
  it.each([
    ['/card/CET6_2016.06.01_SectionA_Conversation1', 'card'],
    ['/card/NCE_Book1_Lesson01?targetCardId=sentence-1', 'card'],
    ['/nce/shadowing/NCE_Book2_Lesson01?start=1&end=8&mode=hidden', 'shadowing'],
    ['/ielts/reading-538', 'ielts_reading'],
    ['/ielts/listening', 'ielts_listening'],
  ])('keeps the approved study route %s', (path, kind) => {
    expect(communityLessonLink(path)).toMatchObject({ path, kind })
  })

  it.each([
    'https://example.test/card/example',
    '//example.test/card/example',
    '/card/..',
    '/card/../profile',
    '/card/%2e%2e',
    '/card/NCE%2fBook',
    '/card/NCE\\Book',
    '/card/NCE#notes',
    '/card/NCE?redirect=//example.test',
    '/card/NCE?index=2&index=4',
    '/nce/shadowing/NCE?mode=unknown',
    '/ielts/reading-538?redirect=external',
    '/admin-9x7k',
    '/card/NCE\n',
  ])('rejects %j', (path) => {
    expect(communityLessonLink(path)).toBeNull()
  })
})
