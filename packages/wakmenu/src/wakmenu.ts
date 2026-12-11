import type { ChatDonationEvent, ChatMessageEvent } from '@stream/chat'

export type WakmenuPhase = 'idle' | 'running' | 'closed' | 'revealed'

const DONATION_MIN_BALLOONS = 50
/**
 * SOOP은 "후원 + 메시지"를 후원 패킷 → (같은 유저의) 일반 채팅 순으로 따로 보낸다. 후원 패킷 이후
 * 이 시간 안에 온 그 유저의 **첫 채팅**만 후원 메시지로 본다. 후원 이전 채팅은 절대 보지 않는다.
 */
const DONATION_MATCH_WINDOW_MS = 3_000

export interface MenuAnswer {
  id: string
  label: string
  aliases: string[]
  imageUrl?: string
  sourceUrl?: string
  license?: string
}

export interface Winner { viewerId: string; nickname: string; at: number; sequence: number }
export interface SubmissionFeedEntry { id: string; nickname: string; submittedText: string; correct: boolean; at: number }
export interface DonationSubmissionEntry { id: string; nickname: string; amount: number; submittedText: string; correct: boolean; imageUrl?: string; at: number }
export interface MenuResult { menu: MenuAnswer; winners: Winner[]; fastest: Winner[] }
export interface WakmenuHistory { id: string; startedAt: number; endedAt: number; results: MenuResult[] }
export interface WrongAnswerEntry { text: string; count: number }
export interface WakmenuSnapshot {
  phase: WakmenuPhase; answers: MenuAnswer[]; durationSec: number; startedAt: number | null; endsAt: number | null
  allowMultipleAnswers: boolean; results: MenuResult[]; history: WakmenuHistory[]; acceptedMessages: number; feed: SubmissionFeedEntry[]
  participantCount: number; correctParticipantCount: number; topWrongAnswers: WrongAnswerEntry[]; donationSubmissions: DonationSubmissionEntry[]
}

export interface WakmenuOptions { now?: () => number; idFactory?: () => string; historyLimit?: number }
export type WakmenuListener = (snapshot: WakmenuSnapshot) => void

/** SOOP 다중 접속 표식(`abc(2)`)을 떼어 후원 패킷의 ID와 같은 유저로 비교한다. */
function viewerKey(id: string): string { return id.replace(/\(\d+\)$/, '') }
function normalize(value: string): string { return value.trim().toLowerCase().replace(/\s+/g, '') }
function makeId(): string { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }

/** Chat answer engine. It retains only valid participant records, never the room chat firehose. */
export class WakmenuEngine {
  private phase: WakmenuPhase = 'idle'
  private answers: MenuAnswer[] = []
  private durationSec = 30
  private startedAt: number | null = null
  private endsAt: number | null = null
  private allowMultipleAnswers = false
  private winners = new Map<string, Map<string, Winner>>()
  private history: WakmenuHistory[] = []
  private acceptedMessages = 0
  private feed: SubmissionFeedEntry[] = []
  private participants = new Set<string>()
  private wrongAnswers = new Map<string, WrongAnswerEntry>()
  /** viewerKey → 아직 메시지 채팅을 기다리는 후원(FIFO). 같은 유저의 연속 후원이 서로 덮어쓰지 않는다. */
  private pendingDonations = new Map<string, Array<{ nickname: string; amount: number; at: number }>>()
  private donationSubmissions: DonationSubmissionEntry[] = []
  private sequence = 0
  private readonly listeners = new Set<WakmenuListener>()
  private readonly now: () => number
  private readonly idFactory: () => string
  private readonly historyLimit: number

  constructor(options: WakmenuOptions = {}) { this.now = options.now ?? Date.now; this.idFactory = options.idFactory ?? makeId; this.historyLimit = options.historyLimit ?? 50 }
  setAnswers(answers: MenuAnswer[]): void { if (this.phase !== 'idle') return; this.answers = answers.map((a) => ({ ...a, aliases: [...a.aliases] })); this.notify() }
  setDurationSec(seconds: number): void { if (this.phase !== 'idle') return; this.durationSec = Math.max(5, Math.round(seconds) || 30); this.notify() }
  setAllowMultipleAnswers(value: boolean): void { if (this.phase !== 'idle') return; this.allowMultipleAnswers = value; this.notify() }
  start(): boolean { if (!this.answers.length) return false; this.phase = 'running'; this.startedAt = this.now(); this.endsAt = this.startedAt + this.durationSec * 1000; this.winners.clear(); this.acceptedMessages = 0; this.feed = []; this.participants.clear(); this.wrongAnswers.clear(); this.pendingDonations.clear(); this.donationSubmissions = []; this.sequence = 0; this.notify(); return true }
  close(): void { if (this.phase !== 'running') return; this.phase = 'closed'; this.endsAt = null; this.notify() }
  reveal(): void { if (this.phase === 'running') this.close(); if (this.phase !== 'closed') return; this.phase = 'revealed'; const results = this.results(); this.history = [...this.history.slice(-(this.historyLimit - 1)), { id: this.idFactory(), startedAt: this.startedAt ?? this.now(), endedAt: this.now(), results }]; this.notify() }
  reset(): void { this.phase = 'idle'; this.startedAt = null; this.endsAt = null; this.winners.clear(); this.acceptedMessages = 0; this.feed = []; this.participants.clear(); this.wrongAnswers.clear(); this.pendingDonations.clear(); this.donationSubmissions = []; this.notify() }
  clearHistory(): void { this.history = []; this.notify() }
  getRemainingMs(): number | null { if (this.phase === 'running' && this.endsAt != null && this.now() >= this.endsAt) this.close(); return this.endsAt == null ? null : Math.max(0, this.endsAt - this.now()) }
  /** 정답 여부와 무관하게 `!밥 <텍스트>` 채팅은 모두 피드에 남긴다 — 오답도 실제로 시청자가 뭘 외쳤는지 보여야 하기 때문. */
  handleMessage(event: ChatMessageEvent): boolean {
    this.getRemainingMs(); if (this.phase !== 'running') return false
    const viewerId = event.user.id || event.user.nickname; const nickname = event.user.nickname.trim(); if (!viewerId || !nickname) return false
    // `!밥` 여부와 무관하게, 후원 이후 그 유저의 첫 채팅이 곧 후원 메시지다. 여기서 먼저 소비해야
    // 메시지가 `!밥`이 아닌 후원이 뒤이어 온 무관한 `!밥` 채팅에 잘못 붙지 않는다.
    const pendingDonation = this.takePendingDonation(viewerId, event.at)
    const match = event.text.trim().match(/^!밥\s+(.+)$/i); if (!match) return false
    const submittedText = (match[1] ?? '').trim(); if (!submittedText) return false
    this.participants.add(viewerId)
    const token = normalize(submittedText); const menu = this.answers.find((answer) => [answer.label, ...answer.aliases].some((name) => normalize(name) === token))
    this.feed = [...this.feed.slice(-9), { id: this.idFactory(), nickname, submittedText, correct: !!menu, at: event.at }]
    if (pendingDonation) this.pushDonationSubmission(pendingDonation.nickname, pendingDonation.amount, submittedText, !!menu, menu?.imageUrl, event.at)
    this.acceptedMessages += 1
    if (!menu) { const existing = this.wrongAnswers.get(token); this.wrongAnswers.set(token, { text: existing?.text ?? submittedText, count: (existing?.count ?? 0) + 1 }); this.notify(); return false }
    if (!this.allowMultipleAnswers) for (const list of this.winners.values()) list.delete(viewerId)
    const list = this.winners.get(menu.id) ?? new Map<string, Winner>(); if (!list.has(viewerId)) { this.sequence += 1; list.set(viewerId, { viewerId, nickname, at: event.at, sequence: this.sequence }); this.winners.set(menu.id, list) }
    this.notify(); return true
  }
  /** 방송 전 리허설용 가짜 채팅 주입. 실제 이벤트와 동일한 경로(handleMessage)를 탑니다. */
  injectRehearsal(text: string, nickname: string): boolean {
    return this.handleMessage({
      type: 'message',
      platform: 'soop',
      user: { platform: 'soop', id: `rehearsal-${nickname}`, nickname, role: 'viewer', badges: [] },
      text,
      emojis: {},
      at: this.now(),
    })
  }
  /**
   * 별풍선 후원 처리. 후원 패킷 자체에는 메시지가 없고, SOOP은 메시지를 후원 패킷 **뒤에** 같은 유저의
   * 일반 채팅으로 따로 보낸다. 그래서 여기서는 보류만 하고, `DONATION_MATCH_WINDOW_MS` 안에 온 그 유저의
   * 첫 채팅이 `!밥`이면 handleMessage에서 배너로 연결한다. 후원 이전 채팅은 매칭하지 않는다.
   * @returns 후원이 접수(보류)되면 true, 진행 중이 아니거나 금액 미달이면 false
   */
  handleDonation(event: ChatDonationEvent): boolean {
    this.getRemainingMs(); if (this.phase !== 'running') return false
    if (event.currency !== 'balloon' || event.amount < DONATION_MIN_BALLOONS) return false
    const viewerId = event.user.id || event.user.nickname; const nickname = event.user.nickname.trim(); if (!viewerId || !nickname) return false
    this.pruneExpiredDonations(event.at)
    const key = viewerKey(viewerId); const queue = this.pendingDonations.get(key) ?? []
    queue.push({ nickname, amount: event.amount, at: event.at }); this.pendingDonations.set(key, queue)
    return true
  }
  /** 이 유저의 가장 오래된 유효(후원 이후 window 이내) 보류 후원을 꺼낸다. 만료된 것은 버린다. */
  private takePendingDonation(viewerId: string, at: number): { nickname: string; amount: number; at: number } | undefined {
    const key = viewerKey(viewerId); const queue = this.pendingDonations.get(key); if (!queue) return undefined
    while (queue.length && at - queue[0]!.at > DONATION_MATCH_WINDOW_MS) queue.shift()
    const head = queue[0] && at >= queue[0].at ? queue.shift() : undefined
    if (!queue.length) this.pendingDonations.delete(key)
    return head
  }
  /** 메시지가 끝내 오지 않은 후원이 라운드 내내 쌓이지 않게 정리한다. */
  private pruneExpiredDonations(at: number): void {
    for (const [key, queue] of this.pendingDonations) {
      while (queue.length && at - queue[0]!.at > DONATION_MATCH_WINDOW_MS) queue.shift()
      if (!queue.length) this.pendingDonations.delete(key)
    }
  }
  private pushDonationSubmission(nickname: string, amount: number, submittedText: string, correct: boolean, imageUrl: string | undefined, at: number): void {
    this.donationSubmissions = [...this.donationSubmissions.slice(-29), { id: this.idFactory(), nickname, amount, submittedText, correct, imageUrl, at }]
    this.notify()
  }
  /** 방송 전 리허설용 가짜 후원 주입. 실제 이벤트와 동일한 경로(handleDonation)를 탑니다. */
  injectRehearsalDonation(nickname: string, amount: number): boolean {
    return this.handleDonation({
      type: 'donation',
      platform: 'soop',
      user: { platform: 'soop', id: `rehearsal-${nickname}`, nickname, role: 'viewer', badges: [] },
      amount,
      currency: 'balloon',
      at: this.now(),
    })
  }
  private results(): MenuResult[] { return this.answers.map((menu) => { const winners = [...(this.winners.get(menu.id)?.values() ?? [])].sort((a,b) => a.at - b.at || a.sequence - b.sequence); return { menu, winners, fastest: winners.slice(0, 5) } }) }
  private correctParticipantCount(): number { const ids = new Set<string>(); for (const list of this.winners.values()) for (const id of list.keys()) ids.add(id); return ids.size }
  private topWrongAnswers(): WrongAnswerEntry[] { return [...this.wrongAnswers.values()].sort((a, b) => b.count - a.count).slice(0, 5) }
  getSnapshot(): WakmenuSnapshot { return { phase: this.phase, answers: this.answers.map((a) => ({ ...a, aliases: [...a.aliases] })), durationSec: this.durationSec, startedAt: this.startedAt, endsAt: this.endsAt, allowMultipleAnswers: this.allowMultipleAnswers, results: this.results(), history: this.history.map((entry) => ({ ...entry, results: entry.results.map((result) => ({ ...result, winners: [...result.winners], fastest: [...result.fastest] })) })), acceptedMessages: this.acceptedMessages, feed: [...this.feed], participantCount: this.participants.size, correctParticipantCount: this.correctParticipantCount(), topWrongAnswers: this.topWrongAnswers(), donationSubmissions: [...this.donationSubmissions] } }
  loadSnapshot(snapshot: Partial<WakmenuSnapshot>): void { if (snapshot.answers) this.answers = snapshot.answers; if (snapshot.durationSec) this.durationSec = snapshot.durationSec; if (snapshot.allowMultipleAnswers != null) this.allowMultipleAnswers = snapshot.allowMultipleAnswers; if (snapshot.history) this.history = snapshot.history; this.notify() }
  onChange(listener: WakmenuListener): () => void { this.listeners.add(listener); listener(this.getSnapshot()); return () => this.listeners.delete(listener) }
  private notify(): void { const snapshot = this.getSnapshot(); for (const listener of this.listeners) listener(snapshot) }
}
