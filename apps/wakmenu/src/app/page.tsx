"use client";

import confetti from "canvas-confetti";
import {
  Crown,
  Flame,
  History,
  Medal,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trophy,
  Users,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { chatSseUrl, subscribeChatSse } from "@stream/sse/client";
import { colorForNickname } from "@stream/ui";
import type { MenuAnswer, MenuResult, WakmenuPhase } from "@stream/wakmenu";
import { AmbientBgm } from "@/components/ambient-bgm";
import { AutoRehearsalFeed } from "@/components/auto-rehearsal-feed";
import { BgmPlayer } from "@/components/bgm-player";
import { DonationSubmissionBanner } from "@/components/donation-submission-banner";
import { FOOD_CATALOG } from "@/lib/catalog";
import { eulOrReul } from "@/lib/korean";
import {
  playCountdownUrgent,
  playCountdownWarn,
  playRevealChime,
  startSpinSound,
  stopSpinSound,
} from "@/lib/sfx";
import { getWakmenuStore } from "@/lib/store";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "/wakmenu";
const SSE = process.env.NEXT_PUBLIC_CHAT_SSE_BASE || `${BASE}/api/chat`;
const isStatic = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";
const phaseText: Record<WakmenuPhase, string> = {
  idle: "정답 입력 대기",
  running: "채팅 접수 중",
  closed: "마감 · 공개 대기",
  revealed: "정답 공개 완료",
};
const blank = (label: string): MenuAnswer => ({
  id: `custom-${crypto.randomUUID()}`,
  label,
  aliases: [],
  imageUrl: "",
  license: "개발자 사진 등록 대기",
});
const ROULETTE_LABELS = [
  "라면",
  "치킨",
  "김밥",
  "초밥",
  "피자",
  "국밥",
  "떡볶이",
  "쌀국수",
  "카레",
];
const DEFAULT_DURATION_SEC = 30;

function formatTime(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

function FoodImage({ menu }: { menu: MenuAnswer }) {
  const [failed, setFailed] = useState(false);
  if (!menu.imageUrl || failed)
    return <div className="food-image fallback">🍚</div>;
  return (
    <img
      className="food-image"
      src={menu.imageUrl}
      alt={menu.label}
      onError={() => setFailed(true)}
    />
  );
}

function ResultCard({
  result,
  index,
  startedAt,
  mode,
}: {
  result: MenuResult;
  index: number;
  startedAt: number | null;
  mode: "spinning" | "stopped" | "revealed";
}) {
  if (mode === "spinning")
    return (
      <article className="result-card roulette-card">
        <div className="roulette-window roulette-running">
          <div className="roulette-mask">
            <div className="roulette-strip">
              {[...Array(6)]
                .flatMap(() => [...ROULETTE_LABELS, result.menu.label])
                .map((label, row) => (
                  <span key={`${label}-${row}`}>{label}</span>
                ))}
            </div>
          </div>
        </div>
        <p>오늘의 밥을 고르는 중…</p>
      </article>
    );
  if (mode === "stopped")
    return (
      <article className="result-card roulette-card roulette-stopped">
        <div className="roulette-window">
          <strong>{result.menu.label}</strong>
        </div>
        <p>
          정답은… <b>{result.menu.label}</b>!
        </p>
      </article>
    );
  return (
    <article
      className="result-card result-revealed"
      style={{ animationDelay: `${index * 180}ms` }}
    >
      <FoodImage menu={result.menu} />
      <div className="result-title">
        <span>오늘의 밥</span>
        <h2>{result.menu.label}</h2>
        <strong className="winner-count">
          <Users size={14} />
          <b>{result.winners.length.toLocaleString("ko-KR")}</b>명 정답
        </strong>
      </div>
      <ol className="fastest-list">
        {result.fastest.length ? (
          result.fastest.map((winner, rank) => (
            <li key={winner.viewerId} className={`rank-${rank + 1}`}>
              <span className="rank-badge">
                {rank === 0 ? (
                  <Crown size={16} />
                ) : rank < 3 ? (
                  <Medal size={15} />
                ) : (
                  rank + 1
                )}
              </span>
              <span className="nickname">{winner.nickname}</span>
              <time>
                {startedAt ? `+${formatTime(winner.at - startedAt)}` : ""}
              </time>
            </li>
          ))
        ) : (
          <li className="empty">아직 정답자가 없어요</li>
        )}
      </ol>
      {result.winners.length > 5 && (
        <details className="all-winners">
          <summary>전체 정답자 {result.winners.length}명 보기</summary>
          <div className="winner-chips">
            {result.winners.map((winner) => (
              <span className="winner-chip" key={winner.viewerId}>
                <i style={{ background: colorForNickname(winner.nickname) }} />
                {winner.nickname}
              </span>
            ))}
          </div>
        </details>
      )}
    </article>
  );
}

export default function WakmenuPage() {
  const [store, setStore] = useState<ReturnType<typeof getWakmenuStore> | null>(
    null,
  );
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("SOOP 연결 중");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const [stoppedCount, setStoppedCount] = useState(0);
  const [revealedCount, setRevealedCount] = useState(0);
  const [answerStepDone, setAnswerStepDone] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [durationText, setDurationText] = useState(
    String(DEFAULT_DURATION_SEC),
  );
  const completeAudio = useRef<HTMLAudioElement>(null);
  const endingAudio = useRef<HTMLAudioElement>(null);
  const tickingAudio = useRef<HTMLAudioElement>(null);
  const prevPhase = useRef<WakmenuPhase | null>(null);
  const lastTickSec = useRef<number | null>(null);
  useEffect(() => setStore(getWakmenuStore()), []);
  const snapshot = useSyncExternalStore(
    store ? store.subscribe : () => () => {},
    store ? store.getSnapshot : () => null,
    () => null,
  );
  useEffect(() => {
    if (snapshot) setDurationText(String(snapshot.durationSec));
  }, [snapshot?.durationSec]);
  const selected = snapshot?.answers ?? [];
  const preloadedImageUrls = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const menu of selected) {
      if (!menu.imageUrl || preloadedImageUrls.current.has(menu.imageUrl))
        continue;
      preloadedImageUrls.current.add(menu.imageUrl);
      const img = new Image();
      img.src = menu.imageUrl;
    }
  }, [selected]);
  const results = snapshot?.results ?? [];
  const allRevealed =
    snapshot?.phase === "revealed" &&
    results.length > 0 &&
    revealedCount === results.length;
  const showWrongAnswerPanel =
    allRevealed && (snapshot?.topWrongAnswers.length ?? 0) > 0;
  const suggestions = useMemo(() => {
    const term = query.trim().toLowerCase().replace(/\s/g, "");
    if (!term) return [];
    return FOOD_CATALOG.filter(
      (item) =>
        !selected.some((chosen) => chosen.id === item.id) &&
        [item.label, ...item.aliases].some((name) =>
          name.toLowerCase().replace(/\s/g, "").includes(term),
        ),
    ).slice(0, 7);
  }, [query, selected]);
  useEffect(() => setActiveSuggestion(0), [query]);
  const add = (menu: MenuAnswer) => {
    if (!store || selected.some((item) => item.id === menu.id)) return;
    store.engine.setAnswers([...selected, menu]);
    setQuery("");
  };
  const connect = useCallback(() => {
    if (!store) return;
    if (isStatic && !process.env.NEXT_PUBLIC_CHAT_SSE_BASE) {
      setStatus("SOOP 연동 불가");
      return;
    }
    setStatus("SOOP 연결 중");
    const sub = subscribeChatSse({
      url: chatSseUrl(SSE, "soop", "ecvhao", {
        types: ["message", "status", "donation"],
        prefixes: ["!밥"],
      }),
      onOpen: () => setStatus("SOOP 연동됨"),
      onEvent: (event) => {
        if (event.type === "message") {
          store.engine.handleMessage(event);
          setStatus("SOOP 연동됨");
        } else if (event.type === "donation") {
          store.engine.handleDonation(event);
        } else if (event.type === "status") {
          if (event.status === "connected") setStatus("SOOP 연동됨");
          else if (
            event.status === "connecting" ||
            event.status === "reconnecting"
          )
            setStatus("SOOP 연결 중");
          else if (event.status === "disconnected" || event.status === "error")
            setStatus("SOOP 연동 실패");
        }
      },
      onError: () => setStatus("SOOP 연동 실패"),
    });
    return () => sub.close();
  }, [store]);
  useEffect(() => {
    const close = connect();
    return close;
  }, [connect]);
  useEffect(() => {
    if (snapshot?.phase !== "running") return;
    const id = window.setInterval(() => {
      store?.engine.getRemainingMs();
      setTick((value) => value + 1);
    }, 250);
    return () => clearInterval(id);
  }, [snapshot?.phase, store]);
  useEffect(() => {
    if (snapshot?.phase !== "running" || !snapshot.endsAt) {
      lastTickSec.current = null;
      return;
    }
    const sec = Math.ceil(Math.max(0, snapshot.endsAt - Date.now()) / 1000);
    if (sec <= 0 || sec > 10 || sec === lastTickSec.current) return;
    lastTickSec.current = sec;
    sec <= 5 ? playCountdownUrgent() : playCountdownWarn();
  }, [snapshot?.phase, snapshot?.endsAt, tick]);
  useEffect(() => {
    const audio = tickingAudio.current;
    if (!audio) return;
    if (snapshot?.phase === "running") {
      audio.currentTime = 0;
      void audio.play().catch(() => undefined);
    } else {
      audio.pause();
      audio.currentTime = 0;
    }
  }, [snapshot?.phase]);
  useEffect(() => {
    if (
      prevPhase.current === "running" &&
      snapshot?.phase === "closed" &&
      endingAudio.current
    ) {
      endingAudio.current.currentTime = 0;
      void endingAudio.current.play().catch(() => undefined);
    }
    prevPhase.current = snapshot?.phase ?? null;
  }, [snapshot?.phase]);
  useEffect(() => {
    if (snapshot?.phase !== "revealed") {
      setStoppedCount(0);
      setRevealedCount(0);
      stopSpinSound();
      return;
    }
    startSpinSound();
    const timers = results.flatMap((_, index) => [
      window.setTimeout(
        () => {
          setStoppedCount(index + 1);
          if (index === results.length - 1) stopSpinSound();
        },
        2_800 + index * 850,
      ),
      window.setTimeout(
        () => {
          setRevealedCount(index + 1);
          playRevealChime();
          if (index === results.length - 1 && completeAudio.current) {
            completeAudio.current.currentTime = 0;
            void completeAudio.current.play().catch(() => undefined);
          }
          confetti({
            particleCount: index === 0 ? 130 : 50,
            spread: 75,
            origin: { y: 0.62 },
            colors: ["#ff7a66", "#b9e743", "#ffd65a"],
          });
        },
        3_650 + index * 850,
      ),
    ]);
    return () => {
      timers.forEach(window.clearTimeout);
      stopSpinSound();
    };
  }, [snapshot?.phase, results.length]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!store || (event.target as HTMLElement)?.tagName === "INPUT") return;
      if (event.code === "Space") {
        event.preventDefault();
        snapshot?.phase === "idle"
          ? store.engine.start()
          : snapshot?.phase === "running"
            ? store.engine.close()
            : snapshot?.phase === "closed"
              ? store.engine.reveal()
              : store.engine.reset();
      }
      if (event.key.toLowerCase() === "h") setHistoryOpen(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [store, snapshot?.phase]);
  if (!store || !snapshot)
    return <main className="loading">밥상 차리는 중…</main>;
  const remaining =
    snapshot.phase === "running" && snapshot.endsAt
      ? Math.max(0, snapshot.endsAt - Date.now())
      : null;
  const unlock = (audio: HTMLAudioElement | null) => {
    if (!audio) return;
    void audio
      .play()
      .then(() => {
        audio.pause();
        audio.currentTime = 0;
      })
      .catch(() => undefined);
  };
  const reveal = () => {
    unlock(completeAudio.current);
    store.engine.reveal();
  };
  const startGame = () => {
    unlock(completeAudio.current);
    unlock(endingAudio.current);
    store.engine.start();
    setAnswerStepDone(false);
  };
  return (
    <main className="page-shell">
      <audio ref={completeAudio} src={`${BASE}/complete.mp3`} preload="auto" />
      <audio ref={endingAudio} src={`${BASE}/ending.mp3`} preload="auto" />
      <audio
        ref={tickingAudio}
        src={`${BASE}/ticking.mp3`}
        preload="auto"
        loop
      />
      <header>
        <div>
          <div className="header-audio-row">
            <BgmPlayer />
            <AmbientBgm />
          </div>
          <p className="eyebrow">WAKGOOD’S LUNCH GAME</p>
          <h1>
            우왁굳의 <em>밥</em>을 맞춰라!
          </h1>
          <p className="subtitle">
            팬치분들은 <code>!밥 메뉴명</code>으로 정답을 외쳐주세요.
          </p>
        </div>
        <div className="wakdu-frame">
          <img
            className="wakdu"
            src={`${BASE}/wakdu.gif`}
            alt="밥 먹는 우왁굳"
          />
        </div>
      </header>
      <section className="status-row">
        <span
          className={`status-dot ${status.includes("연동됨") ? "online" : status.includes("실패") || status.includes("불가") ? "error" : "connecting"}`}
        />{" "}
        {status}
        <span className="message-count">
          유효 응답 {snapshot.acceptedMessages.toLocaleString()}개
        </span>
      </section>
      <section className="game-board">
        <div className="phase-line">
          <span className={`phase ${snapshot.phase}`}>
            {phaseText[snapshot.phase]}
          </span>
          <span className="phase-actions">
            {snapshot.phase === "revealed" && (
              <button
                className="new-game"
                type="button"
                onClick={() => store.engine.reset()}
              >
                <RotateCcw size={14} /> 새 게임
              </button>
            )}
          </span>
        </div>
        {snapshot.phase === "idle" && (
          <>
            {!answerStepDone ? (
              <>
                <div className="masked-stage">
                  <span>?</span>
                  <p>
                    방송 화면을 가리고
                    <br />
                    정답 메뉴를 선택하세요!
                  </p>
                  <small>정답을 모두 고른 뒤 입력 완료를 눌러주세요.</small>
                </div>
                <div className="menu-picker">
                  <label>
                    <Search size={16} />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (!suggestions.length) return;
                        if (event.key === "ArrowDown") {
                          event.preventDefault();
                          setActiveSuggestion(
                            (index) => (index + 1) % suggestions.length,
                          );
                        } else if (event.key === "ArrowUp") {
                          event.preventDefault();
                          setActiveSuggestion(
                            (index) =>
                              (index - 1 + suggestions.length) %
                              suggestions.length,
                          );
                        } else if (event.key === "Enter") {
                          event.preventDefault();
                          const menu =
                            suggestions[activeSuggestion] ?? suggestions[0];
                          if (menu) add(menu);
                        }
                      }}
                      placeholder="정답 메뉴를 검색해서 추가"
                    />
                  </label>
                  {suggestions.length > 0 && (
                    <div className="suggestions">
                      {suggestions.map((menu, index) => (
                        <button
                          type="button"
                          className={index === activeSuggestion ? "active" : ""}
                          key={menu.id}
                          onMouseEnter={() => setActiveSuggestion(index)}
                          onClick={() => add(menu)}
                        >
                          <span>{menu.label}</span>
                          <small>{menu.aliases.join(" · ")}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  {query.trim() && !suggestions.length && (
                    <button
                      className="custom-add"
                      type="button"
                      onClick={() => add(blank(query.trim()))}
                    >
                      <Plus size={15} /> “{query.trim()}” 임시 추가{" "}
                      <small>사진은 개발자가 수동 등록 예정</small>
                    </button>
                  )}
                </div>
                <div className="selected-menu">
                  {selected.length ? (
                    selected.map((menu) => (
                      <button
                        type="button"
                        key={menu.id}
                        onClick={() =>
                          store.engine.setAnswers(
                            selected.filter((item) => item.id !== menu.id),
                          )
                        }
                      >
                        {menu.label} ×
                      </button>
                    ))
                  ) : (
                    <p>먼저 정답 메뉴를 하나 이상 선택하세요.</p>
                  )}
                </div>
                <button
                  className="primary"
                  disabled={!selected.length}
                  type="button"
                  onClick={() => setAnswerStepDone(true)}
                >
                  <Play size={18} /> 정답 입력 완료
                </button>
              </>
            ) : (
              <div className="start-step">
                <p className="ready-answer">
                  정답 메뉴 {selected.length}개 입력 완료
                </p>
                <div className="settings">
                  <label>
                    타이머{" "}
                    <input
                      type="number"
                      min="5"
                      value={durationText}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setDurationText(raw);
                        const num = Number(raw);
                        if (
                          raw.trim() !== "" &&
                          Number.isFinite(num) &&
                          num >= 5
                        )
                          store.engine.setDurationSec(num);
                      }}
                      onBlur={() => {
                        if (durationText.trim() === "") {
                          setDurationText(String(DEFAULT_DURATION_SEC));
                          store.engine.setDurationSec(DEFAULT_DURATION_SEC);
                        }
                      }}
                    />{" "}
                    초
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={snapshot.allowMultipleAnswers}
                      onChange={(event) =>
                        store.engine.setAllowMultipleAnswers(
                          event.target.checked,
                        )
                      }
                    />{" "}
                    중복 맞추기 허용
                  </label>
                </div>
                <div className="start-step-actions">
                  <button
                    className="secondary"
                    type="button"
                    onClick={() => setAnswerStepDone(false)}
                  >
                    정답 수정
                  </button>
                  <button
                    className="primary"
                    disabled={durationText.trim() === ""}
                    type="button"
                    onClick={startGame}
                  >
                    <Play size={18} /> {snapshot.durationSec}초 시작
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {snapshot.phase === "running" && (
          <div className="live-stage">
            <Trophy size={55} />
            <h2>정답 접수 중!</h2>
            <p>
              정답은 아직 비밀이에요. <code>!밥 메뉴명</code>
            </p>
            <div className="submission-feed" aria-live="polite">
              {snapshot.feed.length ? (
                snapshot.feed.map((entry) => (
                  <p className="submission-line" key={entry.id}>
                    <b style={{ color: colorForNickname(entry.nickname) }}>
                      {entry.nickname}
                    </b>
                    <span>님이 </span>
                    <strong>{entry.submittedText}</strong>
                    <span>{eulOrReul(entry.submittedText)} 제출했습니다</span>
                  </p>
                ))
              ) : (
                <p className="submission-empty">
                  첫 정답 채팅을 기다리고 있어요…
                </p>
              )}
            </div>
            <DonationSubmissionBanner
              entries={snapshot.donationSubmissions}
              phase={snapshot.phase}
            />
            {process.env.NODE_ENV === "development" && (
              <AutoRehearsalFeed
                store={store}
                active={snapshot.phase === "running"}
                answers={selected}
              />
            )}
            <div className="close-row">
              {remaining != null && (
                <strong
                  className={`timer ${remaining <= 10_000 ? "urgent" : ""}`}
                >
                  {formatTime(remaining)}
                </strong>
              )}
              <button
                className="danger"
                type="button"
                onClick={() => store.engine.close()}
              >
                <Square size={16} /> 지금 마감
              </button>
            </div>
          </div>
        )}
        {snapshot.phase === "closed" && (
          <div className="live-stage">
            <img className="small-wakdu" src={`${BASE}/wakdu.gif`} alt="" />
            <h2 className="um-wave-title">
              <img className="um-char" src={`${BASE}/um.webp`} alt="음" />
              <img className="wave-char" src={`${BASE}/wave.webp`} alt="" />
              <img className="um-char" src={`${BASE}/um.webp`} alt="음" />
              <img className="wave-char" src={`${BASE}/wave.webp`} alt="" />
              <img className="wave-char" src={`${BASE}/wave.webp`} alt="" />
              <img className="um-char" src={`${BASE}/um.webp`} alt="음" />
              (쩝쩝)
            </h2>
            <button className="primary" type="button" onClick={reveal}>
              <Sparkles size={17} /> 정답 공개
            </button>
          </div>
        )}
        {snapshot.phase === "revealed" && (
          <>
            {allRevealed && (
              <p className="submissions-summary">
                <Sparkles size={14} /> 총{" "}
                <b>{snapshot.participantCount.toLocaleString("ko-KR")}</b>명 중{" "}
                <b>
                  {snapshot.correctParticipantCount.toLocaleString("ko-KR")}
                </b>
                명 정답
                {snapshot.participantCount > 0 && (
                  <span className="accuracy-pct">
                    (
                    {Math.round(
                      (snapshot.correctParticipantCount /
                        snapshot.participantCount) *
                        100,
                    )}
                    %)
                  </span>
                )}
              </p>
            )}
            <div className="results">
              {results.map((result, index) => (
                <ResultCard
                  key={result.menu.id}
                  result={result}
                  index={index}
                  startedAt={snapshot.startedAt}
                  mode={
                    index < revealedCount
                      ? "revealed"
                      : index < stoppedCount
                        ? "stopped"
                        : "spinning"
                  }
                />
              ))}
            </div>
          </>
        )}
      </section>
      <button
        className="history-button"
        type="button"
        onClick={() => setHistoryOpen(true)}
      >
        <History size={16} /> 히스토리 ({snapshot.history.length})
      </button>
      {(showWrongAnswerPanel || historyOpen) && (
        <div className="floating-stack">
          {showWrongAnswerPanel && (
            <aside className="wrong-answer-panel" aria-live="polite">
              <h2>
                <Flame size={16} /> 인기 오답
              </h2>
              <ol>
                {snapshot.topWrongAnswers.slice(0, 3).map((entry, rank) => (
                  <li key={entry.text} className={`rank-${rank + 1}`}>
                    <span className="rank-badge">{rank + 1}</span>
                    <span className="wrong-text">{entry.text}</span>
                    <b className="wrong-count">
                      {entry.count.toLocaleString("ko-KR")}
                    </b>
                  </li>
                ))}
              </ol>
            </aside>
          )}
          {historyOpen && (
            <aside className="history">
              <button type="button" onClick={() => setHistoryOpen(false)}>
                닫기 ×
              </button>
              <h2>지난 밥 맞추기</h2>
              {[...snapshot.history].reverse().map((entry) => (
                <article key={entry.id}>
                  <time>
                    {new Date(entry.endedAt).toLocaleString("ko-KR")}
                  </time>
                  {entry.results.map((result) => (
                    <div key={result.menu.id}>
                      <b>{result.menu.label}</b> · {result.winners.length}명{" "}
                      <small>
                        TOP 5:{" "}
                        {result.fastest
                          .map((winner) => winner.nickname)
                          .join(", ") || "없음"}
                      </small>
                    </div>
                  ))}
                </article>
              ))}
              {!snapshot.history.length && <p>아직 공개된 게임이 없어요.</p>}
              <button
                className="clear"
                type="button"
                onClick={() => store.engine.clearHistory()}
              >
                히스토리 비우기
              </button>
            </aside>
          )}
        </div>
      )}
    </main>
  );
}
