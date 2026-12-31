'use client';
import { BookOpen, CheckCircle2, Clock, Trophy, Play, ChevronRight, Flame, Target, GraduationCap, Megaphone, ClipboardList, Award, Pin, CalendarDays, MessagesSquare, ListChecks, BarChart3 } from 'lucide-react';
import { todayPlan, weekDays, dday, ddayLabel } from '../../../lib/insights';
import { useState } from 'react';
import { useEdu } from '../../../lib/edu-store';
import { fmt, fmtLong, fmtShort, streak, thisWeek, heatmap, badges, kstDay } from '../../../lib/learning';
import { Button, PageHead, Ring, StatCard, Pill } from '../ui';
import { fmtDT, eventTimes } from './EventsPaths';
import { CourseCard } from '../public/CourseCard';

export function Heatmap({ weeks = 16 }: { weeks?: number }) {
  const { data } = useEdu();
  const cells = heatmap(data?.learningDays ?? [], weeks);
  const level = (s: number, c: number) => (c > 0 || s >= 1800 ? 4 : s >= 900 ? 3 : s >= 300 ? 2 : s > 0 ? 1 : 0);
  const months: { col: number; label: string }[] = [];
  cells.forEach((c, i) => { if (i % 7 === 0) { const label = Number(c.day.slice(5, 7)) + '월'; if (!months.length || months[months.length - 1].label !== label) months.push({ col: i / 7, label }); } });
  return (
    <div className="heatmap" role="img" aria-label="최근 학습 기록">
      <div className="heatmap-months">{months.map((m) => <span key={m.col} style={{ gridColumnStart: m.col + 1 }}>{m.label}</span>)}</div>
      <div className="heatmap-grid" style={{ gridTemplateColumns: `repeat(${weeks}, 1fr)` }}>
        {cells.map((c) => <i key={c.day} className={`l${c.future ? 'f' : level(c.seconds, c.completed)}`} title={`${c.day} · ${Math.round(c.seconds / 60)}분${c.completed ? ` · ${c.completed}강 완료` : ''}`} />)}
      </div>
      <div className="heatmap-legend"><span>적음</span>{[0, 1, 2, 3, 4].map((l) => <i key={l} className={`l${l}`} />)}<span>많음</span></div>
    </div>
  );
}

export function Dashboard() {
  const { user, data, courses, lessons, progress, go, pfor, ls, pct, perform } = useEdu();
  void ls;
  const [nowMs] = useState(() => Date.now());
  if (!user || !data) return null;
  const done = progress.filter((p) => p.complete).length;
  // 운영진 계정은 전체 제출물을 받으므로 내 것만 센다
  const mySubs = data.submissions.filter((s) => s.user_id === user.id);
  const last = [...progress].sort((a, b) => b.updated.localeCompare(a.updated)).find((p) => !p.complete && p.watched > 0);
  const next = lessons.find((l) => l.id === last?.lesson_id) || lessons.find((l) => !pfor(l.id).complete) || lessons[0];
  const nextCourse = courses.find((c) => c.id === next?.course_id);
  const st = streak(data.learningDays);
  const week = thisWeek(data.learningDays);
  const goal = user.weekly_goal || 3;
  const cohort = data.cohorts.find((c) => c.id === data.memberships.find((m) => m.user_id === user.id)?.cohort_id);
  const myBadges = badges(progress, data.learningDays, data.certificates.length, data.notes.length, data.messages.filter((m) => m.user_id === user.id).length, { passed: mySubs.filter((s) => s.status === 'passed').length, posts: data.posts.filter((p) => p.user_id === user.id).length, events: data.events.filter((e) => e.mine).length });
  const earned = myBadges.filter((b) => b.earned);
  const pendingAssignments = data.assignments.filter((a) => !mySubs.some((s) => s.assignment_id === a.id && s.status !== 'revise')).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  const plan = todayPlan(courses, lessons, progress, 3);
  const planMin = Math.round(plan.reduce((s, l) => s + Math.max(0, l.duration - (pfor(l.id).watched || 0)), 0) / 60);
  const wd = weekDays(data.learningDays);
  const maxMin = Math.max(30, ...wd.map((d) => d.minutes));
  const bestDay = [...wd].sort((a, b) => b.minutes - a.minutes)[0];
  const unreadNotices = data.announcements.filter((a) => !a.read).length;
  const revise = mySubs.filter((s) => s.status === 'revise').length;
  const today = data.learningDays.find((d) => d.day === kstDay());
  const inProgress = courses.filter((c) => { const p = pct(c.id); return p > 0 && p < 100; });
  const recommended = courses.filter((c) => pct(c.id) === 0).slice(0, 3);
  const hour = new Date().getHours();
  const greeting = hour < 5 ? '늦은 시간까지 수고 많아요' : hour < 12 ? '좋은 아침이에요' : hour < 18 ? '오늘도 한 단계 성장해요' : '오늘 하루도 수고했어요';

  return (
    <>
      <PageHead title={`${user.name}님, ${greeting}.`} sub={st > 0 ? `${st}일 연속 학습 중이에요. 지금의 배움이 다음 라이브의 자신감이 됩니다.` : '오늘 첫 강의로 학습 루틴을 시작해 보세요.'} />
      <div className="cohort-banner">
        <GraduationCap size={20} />
        <span>{cohort?.name || '기수 배정 대기'}</span>
        <small>나의 교육 기수{cohort?.starts ? ` · ${fmtShort(cohort.starts)}${cohort.ends ? ` ~ ${fmtShort(cohort.ends)}` : ''}` : ''}</small>
        <button onClick={() => go('/learn/community')}>동료 셀러 만나기</button>
      </div>

      <div className="dash-top">
        <div className="panel streak-panel">
          <div className="streak-main">
            <span className={'streak-flame ' + (st > 0 ? 'on' : '')}><Flame size={30} /></span>
            <div><b>{st}일</b><p>연속 학습</p></div>
          </div>
          <div className="streak-today">{today && today.seconds >= 60 ? <><CheckCircle2 size={15} /> 오늘 {Math.round(today.seconds / 60)}분 학습했어요</> : <>오늘 아직 학습 기록이 없어요</>}</div>
          <Heatmap weeks={12} />
        </div>
        <div className="panel goal-panel">
          <div className="section-heading"><div><h3><Target size={18} className="purple" /> 이번 주 목표</h3><p className="muted">주 {goal}개 강의 완료</p></div>
            <select aria-label="주간 목표" value={goal} onChange={(e) => perform('preferences', { weeklyGoal: e.target.value }, '주간 목표를 변경했습니다.')}>{[1, 2, 3, 4, 5, 7, 10].map((n) => <option key={n} value={n}>주 {n}개</option>)}</select>
          </div>
          <div className="goal-body">
            <Ring value={Math.min(100, Math.round((week.completed / goal) * 100))} size={96} stroke={9}><b>{week.completed}</b><small>/ {goal}</small></Ring>
            <ul>
              <li><Clock size={15} /> 이번 주 {fmtLong(week.seconds)} 학습</li>
              <li><CheckCircle2 size={15} /> {week.completed}개 강의 완료</li>
              <li><Award size={15} /> 배지 {earned.length} / {myBadges.length}</li>
            </ul>
          </div>
          {week.completed >= goal ? <div className="info-note good">이번 주 목표를 달성했어요! 🎉</div> : <p className="small-muted">{goal - week.completed}개만 더 완료하면 목표 달성이에요.</p>}
        </div>
      </div>

      <div className="stats-grid">
        <StatCard icon={BookOpen} label="학습 중인 과정" value={inProgress.length + '개'} />
        <StatCard icon={CheckCircle2} label="완료한 강의" value={`${done} / ${lessons.length}`} />
        <StatCard icon={Clock} label="누적 학습 시간" value={fmtLong(progress.reduce((s, p) => s + (p.watched || 0), 0))} />
        <StatCard icon={Trophy} label="수료한 과정" value={data.certificates.length + '개'} />
      </div>

      {next && (
        <div className="resume-card">
          <div>
            <span className="pill">{last ? '이어서 학습' : '오늘의 다음 학습'}</span>
            <h2>{next.title}</h2>
            <p>{nextCourse?.title} · {last ? `${fmt(pfor(next.id).position || 0)}부터 이어보기` : `${fmt(next.duration)} · 확인 문제 ${next.questions.length}개`}</p>
            <Button onClick={() => go('/lesson/' + next.id)}><Play size={17} fill="currentColor" />{last ? '이어서 학습하기' : done ? '다음 강의 시작' : '첫 학습 시작하기'}</Button>
          </div>
          <img src={`/images/banner-${nextCourse?.image || 1}.webp`} alt="" />
        </div>
      )}

      <div className="dash-two">
        <div className="panel plan-panel">
          <div className="section-heading"><div><h3><ListChecks size={18} className="purple" /> 오늘의 학습 플랜</h3><p className="muted">{plan.length ? `${plan.length}강 · 약 ${planMin}분이면 끝나요` : '모든 강의를 완료했어요'}</p></div></div>
          {plan.length ? (
            <ol className="plan-list">
              {plan.map((l, i) => { const p = pfor(l.id); const c = courses.find((x) => x.id === l.course_id); return (
                <li key={l.id}><button onClick={() => go('/lesson/' + l.id)}><span>{i + 1}</span><div><b>{l.title}</b><small>{c?.title} · {fmt(l.duration)}{p.watched && !p.complete ? ` · ${Math.min(100, Math.round((p.watched / l.duration) * 100))}% 시청` : ''}</small></div><Play size={15} /></button></li>
              ); })}
            </ol>
          ) : <p className="muted small-muted">다음 과정이 열리면 이곳에 추천 강의가 표시돼요.</p>}
        </div>
        <div className="panel week-panel">
          <div className="section-heading"><div><h3><BarChart3 size={18} className="purple" /> 이번 주 학습 리듬</h3><p className="muted">{bestDay.minutes ? `${bestDay.name}요일에 가장 많이 학습했어요 (${bestDay.minutes}분)` : '이번 주 첫 학습을 기록해 보세요'}</p></div></div>
          <div className="week-bars" role="img" aria-label="이번 주 요일별 학습 시간">
            {wd.map((d) => <div key={d.day} className={'wb' + (d.today ? ' today' : '') + (d.future ? ' future' : '')} title={`${d.day} · ${d.minutes}분${d.completed ? ` · ${d.completed}강 완료` : ''}`}><em>{d.minutes ? d.minutes + '분' : ''}</em><i style={{ height: `${d.minutes ? Math.max(6, Math.round((d.minutes / maxMin) * 100)) : 2}%` }} /><small>{d.name}</small></div>)}
          </div>
        </div>
      </div>

      {revise > 0 && <div className="info-note warn"><ClipboardList size={16} /> 보완 요청을 받은 과제가 {revise}개 있어요. <button className="text-link" onClick={() => go('/learn/assignments')}>피드백 확인하기</button></div>}

      {(() => { const up = data.events.filter((e) => eventTimes(e).end.getTime() > nowMs).sort((a, b) => a.starts.localeCompare(b.starts))[0]; return up ? (
        <div className="event-banner"><CalendarDays size={20} /><div><b>{up.title}</b><small>{fmtDT(up.starts)} · {up.mine ? '참석 신청 완료' : `${up.going}명 참석 예정`}</small></div><Button small secondary={!!up.mine} onClick={() => go('/learn/events')}>{up.mine ? '일정 보기' : '참석 신청'}</Button></div>
      ) : null; })()}
      <div className="dash-two">
        <div className="panel">
          <div className="section-heading"><div><h3><Megaphone size={18} className="purple" /> 공지사항 {unreadNotices > 0 && <Pill tone="warn">새 공지 {unreadNotices}</Pill>}</h3></div><button onClick={() => go('/learn/notices')}>전체 보기 <ChevronRight size={15} /></button></div>
          {data.announcements.length ? data.announcements.slice(0, 4).map((a) => <button className="list-row" key={a.id} onClick={() => go('/learn/notices')}>{a.pinned ? <Pin size={14} className="purple" /> : <span className={'dot' + (a.read ? ' read' : '')} />}<b className={a.read ? 'read' : ''}>{a.title}</b><small>{fmtShort(a.created)}</small></button>) : <p className="muted small-muted">새 공지가 없어요.</p>}
        </div>
        <div className="panel">
          <div className="section-heading"><div><h3><ClipboardList size={18} className="purple" /> 제출할 과제</h3></div><button onClick={() => go('/learn/assignments')}>전체 보기 <ChevronRight size={15} /></button></div>
          {pendingAssignments.length ? pendingAssignments.slice(0, 4).map((a) => <button className="list-row" key={a.id} onClick={() => go('/learn/assignments')}><span className="dot warn" /><b>{a.title}</b>{a.due ? <Pill tone={(dday(a.due) ?? 9) <= 2 ? 'bad' : ''}>{ddayLabel(dday(a.due))}</Pill> : <small>{courses.find((c) => c.id === a.course_id)?.title}</small>}</button>) : <p className="muted small-muted">제출할 과제가 없어요.</p>}
        </div>
      </div>

      <div className="section-heading">
        <div><h2>{inProgress.length ? '학습 중인 과정' : '추천 교육 과정'}</h2><p>작은 배움이 쌓여, 더 좋은 방송이 됩니다.</p></div>
        <button onClick={() => go('/learn/courses')}>전체 보기 <ChevronRight size={17} /></button>
      </div>
      <div className="course-grid portal-courses">{(inProgress.length ? inProgress : recommended).slice(0, 3).map((c) => <CourseCard key={c.id} course={c} learning />)}</div>

      {data.posts.length > 0 && (
        <div className="panel">
          <div className="section-heading"><div><h3><MessagesSquare size={18} className="purple" /> 셀러 라운지 새 글</h3></div><button onClick={() => go('/learn/lounge')}>라운지 가기 <ChevronRight size={15} /></button></div>
          {data.posts.slice(0, 4).map((p) => <button className="list-row" key={p.id} onClick={() => go('/learn/lounge/' + p.id)}><Pill>{p.category}</Pill><b>{p.title}</b><small>{p.name} · 댓글 {p.comments}</small></button>)}
        </div>
      )}
      <div className="dashboard-bottom">
        <div className="panel">
          <div className="section-heading"><div><h3><Award size={18} className="purple" /> 나의 배지</h3></div><button onClick={() => go('/learn/achievements')}>전체 보기 <ChevronRight size={15} /></button></div>
          <div className="badge-row">{myBadges.slice(0, 6).map((b) => <span key={b.id} className={'badge ' + (b.earned ? 'earned' : '')} title={b.desc}><i>{b.icon}</i><small>{b.name}</small></span>)}</div>
        </div>
        <div className="panel purple-panel">
          <GraduationCap size={32} />
          <h3>첫 방송까지, 함께 준비해요.</h3>
          <p>무엇부터 시작할지 고민이라면<br />셀러 입문 과정부터 차근차근 배워보세요.</p>
          <Button secondary small onClick={() => { const intro = courses.find((c) => c.id === 'start') || courses.find((c) => c.category === '입문'); go(intro ? '/course/' + intro.id : '/learn/courses'); }}>입문 과정 보기</Button>
        </div>
      </div>
    </>
  );
}
