import type { Course, LearningDay, Lesson, Progress } from './types';

export const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtLong = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}시간 ${m}분` : `${m}분`;
};
export const fmtDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' }) : '');
/**
 * 한국 날짜 YYYY-MM-DD. 기록 시각(created 등)은 UTC(끝이 Z)로 저장되므로 앞 10자를 그대로 자르면 한국 시간 0~9시의 기록이 전날로 보인다.
 * 날짜만 있는 값(마감일·기수 기간)과 한국 시간으로 저장된 일정(Z 없음)은 그대로 쓴다.
 */
export const dayOf = (v: string | null | undefined) => (!v ? '' : /T.*Z$/.test(v) ? kstDay(new Date(v)) : v.slice(0, 10));
export const fmtShort = (iso: string) => dayOf(iso).replace(/-/g, '.');
export const relTime = (iso: string) => {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return '방금';
  if (d < 3600) return `${Math.floor(d / 60)}분 전`;
  if (d < 86400) return `${Math.floor(d / 3600)}시간 전`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}일 전`;
  return fmtShort(iso);
};

/** KST 기준 YYYY-MM-DD */
export const kstDay = (d = new Date()) => new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
/**
 * 일정 시각('YYYY-MM-DDTHH:mm')은 한국 시간 기준으로 저장된다(서버 알림도 KST로 비교).
 * 기기 시간대가 한국이 아니어도 같은 순간으로 해석하도록 +09:00 을 붙여 읽는다. 시간대가 이미 붙은 값은 그대로.
 */
export const kstTime = (s: string) => new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(s) ? s : (s.length <= 10 ? s + 'T00:00' : s) + '+09:00');
/** 기기 시간대가 한국(UTC+9)이 아닌지 — 일정 시각 옆에 '한국 시간' 안내를 붙일 때 사용 */
export const outsideKst = () => new Date().getTimezoneOffset() !== -540;
export const addDays = (day: string, n: number) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** 연속 학습일 — 오늘 또는 어제부터 거꾸로 센다 */
export function streak(days: LearningDay[]) {
  const set = new Set(days.filter((d) => d.seconds >= 60 || d.completed > 0).map((d) => d.day));
  let day = kstDay();
  if (!set.has(day)) day = addDays(day, -1);
  let n = 0;
  while (set.has(day)) {
    n++;
    day = addDays(day, -1);
  }
  return n;
}

/** 최장 연속 학습일 */
export function longestStreak(days: LearningDay[]) {
  const set = new Set(days.filter((d) => d.seconds >= 60 || d.completed > 0).map((d) => d.day));
  let best = 0;
  for (const d of set) {
    if (set.has(addDays(d, -1))) continue;
    let n = 0, cur = d;
    while (set.has(cur)) { n++; cur = addDays(cur, 1); }
    best = Math.max(best, n);
  }
  return best;
}

/** 이번 주(월~일) 완료 강의 수와 학습 시간 */
export function thisWeek(days: LearningDay[]) {
  const today = kstDay();
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7; // 월=0
  const monday = addDays(today, -dow);
  const week = days.filter((d) => d.day >= monday && d.day <= today);
  return { monday, completed: week.reduce((s, d) => s + d.completed, 0), seconds: week.reduce((s, d) => s + d.seconds, 0), days: week.length };
}

/** 최근 N주 히트맵 격자 (주 단위, 월요일 시작) */
export function heatmap(days: LearningDay[], weeks = 16) {
  const map = new Map(days.map((d) => [d.day, d]));
  const today = kstDay();
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const start = addDays(today, -(dow + (weeks - 1) * 7));
  const cells: { day: string; seconds: number; completed: number; future: boolean }[] = [];
  for (let i = 0; i < weeks * 7; i++) {
    const day = addDays(start, i);
    const d = map.get(day);
    cells.push({ day, seconds: d?.seconds || 0, completed: d?.completed || 0, future: day > today });
  }
  return cells;
}

export function coursePct(course: Course | undefined, lessons: Lesson[], progress: Progress[]) {
  if (!course) return 0;
  const items = lessons.filter((l) => l.course_id === course.id);
  if (!items.length) return 0;
  return Math.round((items.filter((l) => progress.some((p) => p.lesson_id === l.id && p.complete)).length / items.length) * 100);
}

export interface Badge { id: string; name: string; desc: string; earned: boolean; icon: string }
export function badges(progress: Progress[], days: LearningDay[], certificates: number, notesCount: number, questions: number, extra: { passed?: number; posts?: number; events?: number } = {}): Badge[] {
  // 한 번 얻은 배지는 연속 학습이 끊기거나 재수강으로 진도를 초기화해도 사라지지 않게, 지금 값이 아니라 지금까지의 최고 기록으로 판단한다
  const done = progress.filter((p) => p.complete || p.ever_completed).length;
  const watched = Math.max(progress.reduce((s, p) => s + p.watched, 0), days.reduce((s, d) => s + d.seconds, 0));
  const st = longestStreak(days);
  const perfect = progress.some((p) => (p.best_score ?? 0) === 100);
  return [
    { id: 'first', name: '첫 걸음', desc: '첫 강의 완료', earned: done >= 1, icon: '🚀' },
    { id: 'five', name: '꾸준한 셀러', desc: '강의 5개 완료', earned: done >= 5, icon: '📚' },
    { id: 'ten', name: '성장하는 셀러', desc: '강의 10개 완료', earned: done >= 10, icon: '🌱' },
    { id: 'hour', name: '집중 1시간', desc: '누적 1시간 시청', earned: watched >= 3600, icon: '⏱️' },
    { id: 'streak3', name: '3일 연속', desc: '3일 연속 학습', earned: st >= 3, icon: '🔥' },
    { id: 'streak7', name: '일주일 루틴', desc: '7일 연속 학습', earned: st >= 7, icon: '🏅' },
    { id: 'perfect', name: '만점', desc: '확인 문제 100점', earned: perfect, icon: '💯' },
    { id: 'note', name: '기록하는 습관', desc: '학습 노트 5개', earned: notesCount >= 5, icon: '📝' },
    { id: 'ask', name: '질문하는 셀러', desc: '질문 1개 이상', earned: questions >= 1, icon: '💬' },
    { id: 'cert', name: '수료', desc: '과정 1개 수료', earned: certificates >= 1, icon: '🎓' },
    { id: 'twenty', name: '실력파 셀러', desc: '강의 20개 완료', earned: done >= 20, icon: '🧭' },
    { id: 'streak30', name: '한 달 루틴', desc: '30일 연속 학습', earned: st >= 30, icon: '🌕' },
    { id: 'assignment', name: '실전 적용', desc: '과제 1개 통과', earned: (extra.passed || 0) >= 1, icon: '🛠️' },
    { id: 'lounge', name: '나눔의 시작', desc: '라운지에 첫 글 작성', earned: (extra.posts || 0) >= 1, icon: '🤝' },
    { id: 'live', name: '라이브 참여', desc: '라이브 세션 참석 신청', earned: (extra.events || 0) >= 1, icon: '🎥' },
    { id: 'certs3', name: '마스터 셀러', desc: '과정 3개 수료', earned: certificates >= 3, icon: '👑' },
  ];
}

export const platformMark: Record<string, string> = { youtube: '▶', instagram: '◎', tiktok: '♪', x: 'X', naver: 'N' };
export const platformName: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', naver: '네이버' };
export { PLATFORMS, CATEGORIES, LEVELS } from './constants';

export function downloadText(name: string, text: string, type = 'text/plain;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 바로 해제하면 일부 브라우저(iOS Safari 등)에서 내려받기가 취소된다
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  // 엑셀이 수식으로 실행하지 않도록 =,+,-,@ 로 시작하는 문자열 앞에 ' 를 붙인다(숫자는 그대로)
  const cell = (v: string | number | null | undefined) => { const t = String(v ?? ''); return typeof v === 'string' && /^[=+\-@\t\r]/.test(t) ? "'" + t : t; };
  const csv = '﻿' + rows.map((r) => r.map((v) => '"' + cell(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  downloadText(name, csv, 'text/csv;charset=utf-8');
}

/** 검색어 포함 여부 — 앞뒤 공백 무시, 영문 대소문자 무시 */
export const matchText = (q: string, ...fields: (string | null | undefined)[]) => { const k = q.trim().toLowerCase(); return !k || fields.some((f) => (f || '').toLowerCase().includes(k)); };

/** 클립보드 복사 — 권한이 없거나 지원하지 않으면 false (호출한 쪽에서 내용을 직접 보여준다) */
export async function copyText(text: string): Promise<boolean> {
  try { if (!navigator.clipboard) return false; await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
