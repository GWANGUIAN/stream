import { describe, expect, it } from 'vitest'
import { WakmenuEngine } from './wakmenu'

const menu = { id: 'pho', label: '쌀국수', aliases: ['포'], imageUrl: '' }
const event = (id: string, nickname: string, text: string, at: number) => ({ type: 'message' as const, platform: 'soop' as const, user: { platform: 'soop' as const, id, nickname, role: 'viewer' as const, badges: [] }, text, emojis: {}, at })
const donation = (id: string, nickname: string, amount: number, at: number) => ({ type: 'donation' as const, platform: 'soop' as const, user: { platform: 'soop' as const, id, nickname, role: 'viewer' as const, badges: [] }, amount, currency: 'balloon', at })
describe('WakmenuEngine', () => {
  it('normalizes aliases and keeps the latest answer by default', () => { const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start(); expect(engine.handleMessage(event('a','A','!밥  포 ',1))).toBe(true); engine.handleMessage(event('a','A','!밥 아닌메뉴',2)); expect(engine.getSnapshot().results[0]?.winners).toHaveLength(1); engine.handleMessage(event('a','A','!밥 쌀국수',3)); expect(engine.getSnapshot().results[0]?.fastest[0]?.at).toBe(3) })
  it('keeps earlier correct submissions and ranks first five stably when enabled', () => { const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.setAllowMultipleAnswers(true); engine.start(); for (let i=0;i<6;i++) engine.handleMessage(event(String(i), `u${i}`, '!밥 쌀국수', 10)); const result=engine.getSnapshot().results[0]; expect(result?.winners).toHaveLength(6); expect(result?.fastest.map((winner) => winner.nickname)).toEqual(['u0','u1','u2','u3','u4']) })
  it('counts every distinct viewer who submitted, right or wrong', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1))
    engine.handleMessage(event('b', 'B', '!밥 아닌메뉴', 2))
    engine.handleMessage(event('b', 'B', '!밥 여전히아님', 3))
    engine.handleMessage(event('c', 'C', '!밥 포', 4))
    expect(engine.getSnapshot().participantCount).toBe(3)
    expect(engine.getSnapshot().acceptedMessages).toBe(4)
  })
  it('counts a viewer who wins multiple menus only once toward correctParticipantCount', () => {
    const menu2 = { id: 'ramen', label: '라면', aliases: [], imageUrl: '' }
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu, menu2]); engine.setAllowMultipleAnswers(true); engine.start()
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1))
    engine.handleMessage(event('a', 'A', '!밥 라면', 2))
    engine.handleMessage(event('b', 'B', '!밥 오답', 3))
    expect(engine.getSnapshot().correctParticipantCount).toBe(1)
    expect(engine.getSnapshot().participantCount).toBe(2)
  })
  it('merges normalized-equivalent wrong answers and ranks them by frequency', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleMessage(event('a', 'A', '!밥 라면', 1))
    engine.handleMessage(event('b', 'B', '!밥 라 면', 2))
    engine.handleMessage(event('c', 'C', '!밥 김밥', 3))
    const top = engine.getSnapshot().topWrongAnswers
    expect(top[0]).toEqual({ text: '라면', count: 2 })
    expect(top[1]).toEqual({ text: '김밥', count: 1 })
  })
  it('resets wrong-answer tracking on start()', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleMessage(event('a', 'A', '!밥 오답', 1))
    expect(engine.getSnapshot().topWrongAnswers).toHaveLength(1)
    engine.start()
    expect(engine.getSnapshot().topWrongAnswers).toHaveLength(0)
  })
  it('matches a 50+ balloon donation to the same viewer\'s !밥 chat that follows it', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    expect(engine.handleDonation(donation('a', 'A', 50, 1000))).toBe(true)
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
    engine.handleMessage(event('b', 'B', '!밥 끼어든채팅', 1100))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1300))
    const entries = engine.getSnapshot().donationSubmissions
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ nickname: 'A', amount: 50, submittedText: '쌀국수', correct: true, imageUrl: '' })
  })
  it('never matches a !밥 chat sent before the donation', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1000))
    engine.handleDonation(donation('a', 'A', 100, 1500))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('ignores donations under 50 balloons', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    expect(engine.handleDonation(donation('a', 'A', 49, 1000))).toBe(false)
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1500))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('ignores a donation with no following !밥 chat from that viewer', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 1000))
    engine.handleMessage(event('b', 'B', '!밥 쌀국수', 1200))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('ignores a !밥 chat that arrives after the 3s match window', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 0))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 3_001))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('treats the donor\'s first chat as the donation message even when it is not !밥', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 1000))
    engine.handleMessage(event('a', 'A', '방송 잘 보고 있어요', 1200))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1400))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('attaches one chat to only one donation', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 1000))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1100))
    engine.handleDonation(donation('a', 'A', 200, 1200))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(1)
  })
  it('matches back-to-back donations from one viewer in FIFO order without overwriting', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 1000))
    engine.handleDonation(donation('a', 'A', 200, 1100))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 1200))
    engine.handleMessage(event('a', 'A', '!밥 오답메뉴', 1300))
    expect(engine.getSnapshot().donationSubmissions.map((entry) => [entry.amount, entry.submittedText])).toEqual([[100, '쌀국수'], [200, '오답메뉴']])
  })
  it('treats a multi-session chat id (a(2)) as the same viewer as the donation', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 1000))
    engine.handleMessage(event('a(2)', 'A', '!밥 쌀국수', 1200))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(1)
  })
  it('matches the rehearsal donation flow (donation, then !밥 chat)', () => {
    let t = 0; const engine = new WakmenuEngine({ now: () => t }); engine.setAnswers([menu]); engine.start()
    engine.injectRehearsalDonation('리허설', 100); t += 10
    engine.injectRehearsal('!밥 쌀국수', '리허설')
    expect(engine.getSnapshot().donationSubmissions[0]).toMatchObject({ nickname: '리허설', amount: 100, correct: true })
  })
  it('resets donationSubmissions on start()', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 0))
    engine.handleMessage(event('a', 'A', '!밥 쌀국수', 0))
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(1)
    engine.start()
    expect(engine.getSnapshot().donationSubmissions).toHaveLength(0)
  })
  it('leaves imageUrl unset when the donated submission is wrong', () => {
    const engine = new WakmenuEngine({ now: () => 0 }); engine.setAnswers([menu]); engine.start()
    engine.handleDonation(donation('a', 'A', 100, 0))
    engine.handleMessage(event('a', 'A', '!밥 오답메뉴', 0))
    expect(engine.getSnapshot().donationSubmissions[0]).toMatchObject({ correct: false, imageUrl: undefined })
  })
})
