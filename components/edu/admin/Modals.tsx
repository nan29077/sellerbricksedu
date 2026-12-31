'use client';
import { useState } from 'react';
import { Plus, Upload, Trash2, Sparkles, Copy, Timer, Download } from 'lucide-react';
import { uploadLessonFile } from '../../../lib/upload';
import { detectDuration, videoSource } from '../../../lib/video';
import { downloadCsv, dayOf, kstDay } from '../../../lib/learning';
import { useEdu } from '../../../lib/edu-store';
import { CATEGORIES, LEVELS, PLATFORMS, platformName, fmt, outsideKst } from '../../../lib/learning';
import { Button, Modal, Pill } from '../ui';
import { localGet, localPut } from '../../../lib/insights';

const REPLY_KEY = 'sbc-reply-templates';
const DEFAULT_TEMPLATES = ['좋은 질문 감사합니다! 강의 노트의 체크리스트를 먼저 확인해 보시고, 그래도 막히는 부분이 있으면 다시 질문 남겨주세요.', '말씀하신 상황은 방송 전 리허설로 대부분 해결돼요. 10분 정도 실제 순서대로 연습해 보시는 걸 추천드립니다.', '이 부분은 다음 라이브 Q&A 세션에서 자세히 다룰 예정이에요. 일정 메뉴에서 참석 신청해 주세요.'];

/** 자주 쓰는 답변을 저장해 두고 한 번에 넣는다 (관리자 브라우저에 저장) */
function ReplyTemplates({ value, onPick }: { value: string; onPick: (t: string) => void }) {
  const [list, setList] = useState<string[]>(() => localGet(REPLY_KEY, DEFAULT_TEMPLATES));
  const save = (next: string[]) => { setList(next); localPut(REPLY_KEY, next); };
  return (
    <div className="reply-templates">
      <div className="between"><b>자주 쓰는 답변</b>{value.trim() && !list.includes(value.trim()) && <button type="button" className="text-link" onClick={() => save([...list, value.trim()].slice(-12))}><Plus size={13} /> 지금 답변을 템플릿으로 저장</button>}</div>
      <ul>{list.map((t, i) => <li key={i}><button type="button" onClick={() => onPick(value.trim() ? value.trimEnd() + '\n\n' + t : t)} title="답변에 넣기">{t}</button><button type="button" className="icon-button" aria-label="템플릿 삭제" onClick={() => save(list.filter((_, j) => j !== i))}><Trash2 size={13} /></button></li>)}</ul>
    </div>
  );
}

const TITLES: Record<string, string> = { ai_chapters: 'AI로 챕터 나누기', post: '라운지 글쓰기', event: '라이브 세션·일정', path: '학습 경로', faq: 'FAQ', invite_bulk: '교육생 CSV 일괄 등록', content_import: '콘텐츠 JSON 가져오기', nudge: '교육생에게 알림 보내기', course: '교육 과정 편집', lesson: '영상 강의와 확인 문제', reply: '질문 답변', cohort: '교육 기수 편집', channel: '나의 SNS 채널', progress: '학습 현황', announcement: '공지 작성', assignment: '과제 편집', review_submission: '과제 검토', import: '강의 일괄 등록', invite: '교육생 직접 등록', ai: 'AI로 확인 문제 생성' };

export function EduModals() {
  const store = useEdu();
  const { modal, closeModal, editor, setEditor, perform, busy, courses, lessons, data, ls, pct, setBusy, load, setToast, act, openModal } = store;
  const [aiText, setAiText] = useState('');
  if (!modal) return null;
  const close = () => { setAiText(''); void closeModal(); };
  const set = (k: string, v: any) => setEditor({ ...editor, [k]: v });
  const wide = ['lesson', 'progress', 'import', 'announcement', 'assignment', 'post', 'event', 'path', 'invite_bulk', 'content_import'].includes(modal.type);
  // 새로 만드는 창과 고치는 창의 제목을 구분한다 (예: '교육 과정 등록' / '교육 과정 편집')
  const NEW_TITLES: Record<string, string> = { course: '교육 과정 등록', cohort: '교육 기수 등록', assignment: '과제 등록', faq: 'FAQ 추가', path: '학습 경로 등록', event: '라이브 세션·일정 등록' };
  const EDIT_TITLES: Record<string, string> = { post: '라운지 글 수정', announcement: '공지 수정', faq: 'FAQ 편집', path: '학습 경로 편집', event: '라이브 세션·일정 편집' };
  const title = modal.type === 'progress' ? `${modal.user?.name}님의 학습 현황` : modal.type === 'ai' && editor.mode === 'chapters' ? TITLES.ai_chapters : (editor?.id ? EDIT_TITLES[modal.type] : NEW_TITLES[modal.type]) || TITLES[modal.type] || '설정';

  const actionOf: Record<string, string> = { post: 'post', event: 'event', path: 'path', faq: 'faq', invite_bulk: 'invite_bulk', content_import: 'content_import', nudge: 'nudge', channel: 'channel', course: 'course', lesson: 'lesson', cohort: 'cohort', reply: 'reply', announcement: 'announcement', assignment: 'assignment', review_submission: 'review_submission', import: 'lessons_import', invite: 'invite' };
  const successOf: Record<string, string> = { post: '게시글을 저장했습니다.', event: '일정을 저장했습니다.', path: '학습 경로를 저장했습니다.', faq: 'FAQ를 저장했습니다.', invite_bulk: '일괄 등록을 완료했습니다.', content_import: '콘텐츠를 가져왔습니다.', nudge: '알림을 보냈습니다.', reply: '답변을 등록했습니다. 교육생에게 알림이 전달됩니다.', announcement: '공지를 저장했습니다.', review_submission: '검토 결과를 저장했습니다. 교육생에게 알림이 전달됩니다.', import: '강의를 일괄 등록했습니다.', invite: '교육생을 등록했습니다. 비밀번호 재설정 링크를 전달해 주세요.' };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const a = actionOf[modal!.type];
    if (!a) return;
    const r = await perform(a, { ...editor }, successOf[a] || '저장되었습니다.');
    if (r && a === 'post' && r.id && !editor.id) store.go('/learn/lounge/' + r.id);
    if (r && a === 'invite_bulk') {
      const failed = r.results.filter((x: any) => !x.ok);
      setToast(`${r.created}명 등록 완료${r.mailed ? ` · 초대 메일 ${r.mailed}통 발송` : ''}${failed.length ? ` · 실패 ${failed.length}건 (${failed.slice(0, 3).map((x: any) => x.email + ':' + x.reason).join(', ')})` : ''}`);
      // 비밀번호 설정 링크 목록 (메일이 없거나 직접 전달할 때)
      if (r.created && !r.mailed) downloadCsv(`초대-링크-${kstDay()}.csv`, [['이메일', '비밀번호 설정 링크(7일 유효)'], ...r.results.filter((x: any) => x.ok).map((x: any) => [x.email, x.link])]);
    }
    if (r && a === 'content_import') setToast(`${r.count}건을 가져왔습니다.`);
    if (r && a === 'invite' && r.userId) {
      if (r.mailed) setToast('교육생을 등록하고 초대 메일을 보냈습니다. 메일의 링크로 비밀번호를 설정하면 바로 학습할 수 있어요.');
      else { try { await navigator.clipboard?.writeText(r.link); setToast('교육생을 등록하고 비밀번호 설정 링크(7일 유효)를 복사했습니다. 교육생에게 전달해 주세요.'); } catch { setToast('교육생을 등록했습니다. 설정 링크: ' + r.link, 'info'); } }
    }
  }

  // ───────── 학습 현황 상세 ─────────
  if (modal.type === 'progress') {
    const ps = modal.progress || [];
    const u = modal.user;
    const myQ = (data?.messages ?? []).filter((m) => m.user_id === u?.id);
    const mySub = (data?.submissions ?? []).filter((s) => s.user_id === u?.id);
    const myCerts = (data?.allCertificates ?? []).filter((c) => c.user_id === u?.id);
    return (
      <Modal title={title} wide onClose={close}>
        <div className="member-detail-top">
          <div className="stats-grid compact">
            <div className="stat-card"><p>완료 강의</p><b>{ps.filter((p: any) => p.complete).length} / {lessons.length}</b></div>
            <div className="stat-card"><p>시청 시간</p><b>{Math.round(ps.reduce((s: number, p: any) => s + (p.watched || 0), 0) / 60)}분</b></div>
            <div className="stat-card"><p>수료</p><b>{myCerts.length}건</b></div>
            <div className="stat-card"><p>질문 · 과제</p><b>{myQ.length} · {mySub.length}</b></div>
          </div>
          <label>관리자 메모 <small className="muted">(교육생에게 보이지 않음)</small>
            <textarea rows={2} value={editor.memo ?? ''} onChange={(e) => set('memo', e.target.value)} placeholder="상담 내용, 특이사항, 후속 조치 등" maxLength={2000} />
          </label>
          <div className="admin-actions"><Button small onClick={() => perform('memo', { userId: u.id, memo: editor.memo ?? '' }, '메모를 저장했습니다.', { keepModal: true })} disabled={busy}>메모 저장</Button><Button small secondary onClick={() => openModal('nudge', { ids: [u.id], title: '', body: '', link: '/learn', name: u.name })}>알림 보내기</Button></div>
          {myCerts.length > 0 && <p className="small-muted">수료: {myCerts.map((c) => `${c.course_title} (${c.id})`).join(', ')}</p>}
          {mySub.length > 0 && <p className="small-muted">과제: {mySub.map((s) => `${data?.assignments.find((a) => a.id === s.assignment_id)?.title || ''} · ${s.status === 'passed' ? '통과' : s.status === 'revise' ? '보완' : '검토 대기'}`).join(', ')}</p>}
        </div>
        <div>
          {courses.map((c) => (
            <div key={c.id} className="progress-detail">
              <h3>{c.title} <span className="purple">{pct(c.id, ps)}%</span></h3>
              {ls(c.id).map((l) => {
                const p = ps.find((x: any) => x.lesson_id === l.id) || {};
                return <div className="report-row" key={l.id}><b>{l.title}</b><span>시청 {fmt(p.watched || 0)} / {fmt(l.duration)}</span><span>퀴즈 {p.best_score == null ? '미응시' : `최고 ${p.best_score}점 · ${p.attempts || 0}회`}</span><Pill tone={p.complete ? 'good' : p.watched ? 'warn' : ''}>{p.complete ? `완료 ${dayOf(p.completed_at)}` : p.watched ? '진행 중' : '학습 전'}</Pill></div>;
              })}
            </div>
          ))}
        </div>
      </Modal>
    );
  }

  // ───────── AI 퀴즈 생성 (강의 편집기에서) ─────────
  if (modal.type === 'ai') {
    return (
      <Modal title={title} onClose={close}>
        <p className="muted">{editor.mode === 'chapters' ? '강의 내용을 바탕으로 챕터(시작 시각·제목)를 나눕니다.' : '강의 내용을 바탕으로 객관식 확인 문제 3개를 생성합니다.'} 생성 후 강의 편집 화면에서 검토·수정하세요.</p>
        <label>강의 내용<textarea rows={6} value={editor.topic} onChange={(e) => set('topic', e.target.value)} /></label>
        {!data?.hasAiKey && <div className="info-note">AI 키가 연결되지 않았습니다. 연동 설정에서 등록해 주세요.</div>}
        {aiText && <pre className="resource-text">{aiText}</pre>}
        <div className="modal-actions">
          <Button secondary onClick={close}>닫기</Button>
          <Button disabled={busy || !data?.hasAiKey} onClick={async () => { const mode = editor.mode === 'chapters' ? 'chapters' : 'quiz'; try { const r = await act('ai', { topic: editor.topic, mode }); if (r.json) { openModal('lesson', { ...editor.lesson, [mode === 'chapters' ? 'chapters' : 'questions']: JSON.stringify(r.json, null, 2) }, { dirty: true }); setAiText(''); setToast(mode === 'chapters' ? '챕터 초안을 적용했습니다. 검토 후 저장하세요.' : '확인 문제 초안을 적용했습니다. 검토 후 저장하세요.'); } else setAiText(r.text); } catch (e: any) { setToast(e.message, 'error'); } }}><Sparkles size={16} /> {busy ? '생성 중…' : editor.mode === 'chapters' ? '챕터 생성' : '문제 생성'}</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={title} wide={wide} onClose={close}>
      <form onSubmit={submit}>
        {modal.type === 'course' && (
          <>
            <label>과정명<input required value={editor.title} onChange={(e) => set('title', e.target.value)} /></label>
            <label>과정 소개<textarea rows={3} value={editor.description} onChange={(e) => set('description', e.target.value)} /></label>
            <div className="form-two">
              <label>교육 단계<select value={editor.category} onChange={(e) => set('category', e.target.value)}>{CATEGORIES.slice(1).map((c) => <option key={c}>{c}</option>)}</select></label>
              <label>난이도<select value={editor.level || '입문'} onChange={(e) => set('level', e.target.value)}>{LEVELS.map((c) => <option key={c}>{c}</option>)}</select></label>
            </div>
            <div className="form-two">
              <label>표시 순서<input type="number" min="1" value={editor.position} onChange={(e) => set('position', e.target.value)} /></label>
              <label>대표 이미지<select value={editor.image} onChange={(e) => set('image', e.target.value)}><option value="1">라이브 셀러 스튜디오</option><option value="2">상품 방송 준비</option><option value="3">실전 방송 스튜디오</option></select></label>
            </div>
            <label>학습 목표 (줄바꿈으로 구분)<textarea rows={3} value={editor.objectives || ''} onChange={(e) => set('objectives', e.target.value)} placeholder="이 과정을 마치면 할 수 있는 것" /></label>
            <label>강사·운영 담당<input value={editor.instructor || ''} onChange={(e) => set('instructor', e.target.value)} placeholder="셀러브릭스 캠퍼스 운영팀" /></label>
            <label className="check-label"><input type="checkbox" checked={!!editor.published} onChange={(e) => set('published', e.target.checked ? 1 : 0)} /><span>교육생에게 과정 공개</span></label>
            <label className="check-label"><input type="checkbox" checked={!!editor.sequential} onChange={(e) => set('sequential', e.target.checked ? 1 : 0)} /><span>순차 학습 — 앞 강의를 완료해야 다음 강의가 열려요</span></label>
            <label className="check-label"><input type="checkbox" checked={!!editor.require_assignments} onChange={(e) => set('require_assignments', e.target.checked ? 1 : 0)} /><span>수료 조건에 과제 통과 포함 — 공개된 과제를 모두 통과해야 수료증 발급</span></label>
          </>
        )}

        {modal.type === 'lesson' && <LessonForm editor={editor} set={set} />}

        {modal.type === 'cohort' && (
          <>
            <label>기수명<input required value={editor.name} onChange={(e) => set('name', e.target.value)} placeholder="예: 1기 · 첫 라이브 셀러" /></label>
            <div className="form-two">
              <label>교육 시작일<input type="date" value={editor.starts} onChange={(e) => set('starts', e.target.value)} /></label>
              <label>교육 종료일<input type="date" value={editor.ends} min={editor.starts || undefined} onChange={(e) => set('ends', e.target.value)} /></label>
            </div>
            <label>기수 소개<textarea rows={3} value={editor.description} onChange={(e) => set('description', e.target.value)} /></label>
            <label>운영 상태<select value={editor.status} onChange={(e) => set('status', e.target.value)}><option value="recruiting">모집 중</option><option value="active">교육 중</option><option value="completed">교육 종료</option></select></label>
          </>
        )}

        {modal.type === 'channel' && (
          <>
            <label>플랫폼<select value={editor.platform} onChange={(e) => set('platform', e.target.value)}>{PLATFORMS.map((p) => <option key={p} value={p}>{platformName[p]}</option>)}</select></label>
            <label>내 채널 주소<input type="url" required value={editor.url} onChange={(e) => set('url', e.target.value)} placeholder="https://www.youtube.com/@mychannel" /></label>
            <label>채널 소개<textarea rows={3} maxLength={300} value={editor.bio} onChange={(e) => set('bio', e.target.value)} placeholder="어떤 콘텐츠를 만드는지 소개해 주세요." /></label>
            <label className="check-label"><input type="checkbox" checked={!!editor.shared} onChange={(e) => set('shared', e.target.checked ? 1 : 0)} /><span>교육생에게 내 이름, 기수와 채널 정보를 공개합니다.</span></label>
            <p className="small-muted">언제든 비공개로 전환하거나 등록을 해제할 수 있습니다.</p>
          </>
        )}

        {modal.type === 'nudge' && (
          <>
            <p className="muted">{editor.name ? `${editor.name}님에게` : `선택한 교육생 ${editor.ids?.length || 0}명에게`} 알림 센터로 메시지를 보냅니다. 학습 독려, 일정 안내, 개별 피드백에 활용하세요.</p>
            <div className="quick-templates">{[['이번 주 학습 목표를 확인해 주세요', '이어서 학습하기에서 다음 강의를 시작해 보세요. 작은 진도가 큰 자신감이 됩니다.'], ['과제 제출 기한 안내', '이번 과정의 과제 마감이 다가오고 있어요. 과제 메뉴에서 제출해 주세요.'], ['새 강의가 추가되었어요', '나의 강의실에서 새로 추가된 강의를 확인해 보세요.']].map(([t, b]) => <button type="button" key={t} className="text-link" onClick={() => setEditor({ ...editor, title: t, body: b })}>{t}</button>)}</div>
            <label>제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} maxLength={120} /></label>
            <label>내용<textarea rows={4} value={editor.body} onChange={(e) => set('body', e.target.value)} maxLength={500} /></label>
            <label>이동 링크<select value={editor.link} onChange={(e) => set('link', e.target.value)}><option value="/learn">학습 대시보드</option><option value="/learn/courses">나의 강의실</option><option value="/learn/assignments">과제</option><option value="/learn/notices">공지사항</option><option value="/learn/questions">학습 Q&A</option></select></label>
          </>
        )}
        {modal.type === 'post' && (
          <>
            <label>분류<select value={editor.category} onChange={(e) => set('category', e.target.value)}>{['자유', '질문', '방송 후기', '팁 공유', '상품 추천', ...(store.moderator ? ['공지'] : [])].map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} maxLength={120} /></label>
            <label>내용<textarea required rows={10} value={editor.body} onChange={(e) => set('body', e.target.value)} maxLength={10000} placeholder="방송 후기, 궁금한 점, 도움이 된 팁을 자유롭게 나눠주세요. 개인정보와 타인 비방은 삼가 주세요." /></label>
          </>
        )}
        {modal.type === 'event' && (
          <>
            <label>제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} placeholder="예: 1기 오리엔테이션 라이브" /></label>
            <label>안내<textarea rows={4} value={editor.description} onChange={(e) => set('description', e.target.value)} /></label>
            <div className="form-two">
              <label>시작{outsideKst() ? ' (한국 시간 기준)' : ''}<input type="datetime-local" required value={editor.starts} onChange={(e) => set('starts', e.target.value)} /></label>
              <label>종료 (선택)<input type="datetime-local" value={editor.ends} min={editor.starts || undefined} onChange={(e) => set('ends', e.target.value)} /></label>
            </div>
            <div className="form-two">
              <label>세션 링크 (Zoom·유튜브 등)<input type="url" value={editor.link} onChange={(e) => set('link', e.target.value)} placeholder="https://" /></label>
              <label>장소<input value={editor.location} onChange={(e) => set('location', e.target.value)} placeholder="온라인" /></label>
            </div>
            <label>다시보기 링크 (선택)<input type="url" value={editor.replay || ''} onChange={(e) => set('replay', e.target.value)} placeholder="https:// 녹화본 링크 — 등록하면 참석 신청자에게 알림" /></label>
            <div className="form-two">
              <label>대상<select value={editor.cohortId || ''} onChange={(e) => set('cohortId', e.target.value)}><option value="">전체 교육생</option>{(data?.cohorts ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label>정원 (0 = 제한 없음)<input type="number" min={0} value={editor.capacity} onChange={(e) => set('capacity', e.target.value)} /></label>
            </div>
            {!editor.id && <label className="check-label"><input type="checkbox" checked={editor.notify !== false} onChange={(e) => set('notify', e.target.checked)} /><span>대상 교육생에게 알림 보내기</span></label>}
            <p className="small-muted">세션 링크는 참석 신청한 교육생에게만 표시됩니다.</p>
          </>
        )}
        {modal.type === 'path' && (
          <>
            <label>경로 이름<input required value={editor.title} onChange={(e) => set('title', e.target.value)} placeholder="예: 첫 라이브 4주 완성" /></label>
            <label>설명<textarea rows={3} value={editor.description} onChange={(e) => set('description', e.target.value)} /></label>
            <fieldset className="path-picker"><legend>과정 순서 (누르면 추가 · 다시 누르면 제거)</legend>
              <ol>{(editor.courses || []).map((id: string, i: number) => { const c = courses.find((x) => x.id === id); return <li key={id}><span>{i + 1}</span>{c?.title || id}<button type="button" onClick={() => set('courses', editor.courses.filter((x: string) => x !== id))} aria-label="제거">×</button></li>; })}</ol>
              <div className="chips">{courses.filter((c) => !(editor.courses || []).includes(c.id)).map((c) => <button type="button" key={c.id} className="chip" onClick={() => set('courses', [...(editor.courses || []), c.id])}>+ {c.title}</button>)}</div>
            </fieldset>
            <div className="form-two"><label>표시 순서<input type="number" min={1} value={editor.position} onChange={(e) => set('position', e.target.value)} /></label><label className="check-label"><input type="checkbox" checked={!!editor.published} onChange={(e) => set('published', e.target.checked ? 1 : 0)} /><span>교육생에게 공개</span></label></div>
          </>
        )}
        {modal.type === 'faq' && (
          <>
            <label>질문<input required value={editor.question} onChange={(e) => set('question', e.target.value)} maxLength={300} /></label>
            <label>답변<textarea required rows={5} value={editor.answer} onChange={(e) => set('answer', e.target.value)} maxLength={3000} /></label>
            <div className="form-two"><label>순서<input type="number" min={1} value={editor.position} onChange={(e) => set('position', e.target.value)} /></label><label className="check-label"><input type="checkbox" checked={!!editor.published} onChange={(e) => set('published', e.target.checked ? 1 : 0)} /><span>공개</span></label></div>
          </>
        )}
        {modal.type === 'invite_bulk' && (
          <>
            <p className="muted">한 줄에 한 명씩 <code>이름, 이메일, 기수명</code> 형식으로 붙여 넣으세요. 기수는 생략 가능하며 즉시 학습 가능 상태로 등록됩니다. {data?.mailReady ? '등록하면 교육생에게 비밀번호 설정 링크(7일 유효)가 담긴 초대 메일을 보냅니다.' : '등록하면 교육생별 비밀번호 설정 링크(7일 유효)가 CSV 파일로 내려받아지니 각자에게 전달해 주세요.'}</p>
            <label>기본 기수 (CSV에 없을 때)<select value={editor.cohortId || ''} onChange={(e) => set('cohortId', e.target.value)}><option value="">미배정</option>{(data?.cohorts ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <label>CSV<textarea required rows={10} value={editor.csv || ''} onChange={(e) => set('csv', e.target.value)} placeholder={'김셀러, seller1@example.com, 1기\n이라이브, seller2@example.com'} /></label>
          </>
        )}
        {modal.type === 'content_import' && (
          <>
            <p className="muted">내보내기한 JSON을 붙여 넣으면 같은 ID의 과정·강의는 덮어쓰고 새 항목은 추가됩니다. 교육생 진도는 영향받지 않습니다.</p>
            <label>JSON<textarea required rows={12} value={editor.data || ''} onChange={(e) => set('data', e.target.value)} /></label>
            <input type="file" accept="application/json" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; f.text().then((t) => set('data', t)); }} />
          </>
        )}
        {modal.type === 'reply' && <>
          {editor.question && <div className="reply-question"><small>{editor.asker} 님의 질문</small><p className="note-text">{editor.question}</p></div>}
          <label>답변 내용<textarea required rows={7} value={editor.reply} onChange={(e) => set('reply', e.target.value)} placeholder="교육생에게 전달될 답변을 작성하세요. 저장하면 알림이 전송됩니다." /></label>
          <ReplyTemplates value={editor.reply || ''} onPick={(t) => set('reply', t)} />
        </>}

        {modal.type === 'announcement' && (
          <>
            <label>제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} /></label>
            <label>내용<textarea required rows={8} value={editor.body} onChange={(e) => set('body', e.target.value)} /></label>
            <div className="form-two">
              <label>대상<select value={editor.cohortId || ''} onChange={(e) => set('cohortId', e.target.value)}><option value="">전체 교육생</option>{(data?.cohorts ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label className="check-label"><input type="checkbox" checked={!!editor.pinned} onChange={(e) => set('pinned', e.target.checked ? 1 : 0)} /><span>상단 고정</span></label>
            </div>
            {!editor.cohortId && <label className="check-label"><input type="checkbox" checked={editor.public !== 0} onChange={(e) => set('public', e.target.checked ? 1 : 0)} /><span>로그인 전 공지사항 페이지에도 공개 (끄면 교육생에게만 보임)</span></label>}
            {!editor.id && <label className="check-label"><input type="checkbox" checked={editor.notify !== false} onChange={(e) => set('notify', e.target.checked)} /><span>대상 교육생에게 알림 보내기</span></label>}
          </>
        )}

        {modal.type === 'assignment' && (
          <>
            <label>과제 제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} /></label>
            <label>과제 안내<textarea rows={6} value={editor.description} onChange={(e) => set('description', e.target.value)} placeholder="무엇을, 어떤 형식으로 제출해야 하는지 구체적으로 안내하세요." /></label>
            <div className="form-two">
              <label>과정<select value={editor.courseId} onChange={(e) => setEditor({ ...editor, courseId: e.target.value, lessonId: '' })}>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
              <label>연관 강의 (선택)<select value={editor.lessonId || ''} onChange={(e) => set('lessonId', e.target.value)}><option value="">없음</option>{ls(editor.courseId).map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
            </div>
            <div className="form-two">
              <label>마감일 (선택)<input type="date" value={editor.due || ''} onChange={(e) => set('due', e.target.value)} /></label>
              <label>순서<input type="number" min="1" value={editor.position} onChange={(e) => set('position', e.target.value)} /></label>
            </div>
            <label className="check-label"><input type="checkbox" checked={!!editor.published} onChange={(e) => set('published', e.target.checked ? 1 : 0)} /><span>교육생에게 공개</span></label>
          </>
        )}

        {modal.type === 'review_submission' && (
          <>
            <label>검토 결과<select value={editor.status} onChange={(e) => set('status', e.target.value)}><option value="passed">통과</option><option value="revise">보완 요청</option><option value="submitted">검토 대기로 되돌리기</option></select></label>
            <label>점수 (선택, 0~100)<input type="number" min={0} max={100} value={editor.score ?? ''} onChange={(e) => set('score', e.target.value)} /></label>
            <label>피드백<textarea rows={6} value={editor.feedback} onChange={(e) => set('feedback', e.target.value)} placeholder="잘한 점과 보완할 점을 구체적으로 적어주세요." /></label>
          </>
        )}

        {modal.type === 'import' && (
          <>
            <label>과정<select value={editor.course_id} onChange={(e) => set('course_id', e.target.value)}>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
            <label>강의 목록 JSON<textarea rows={12} required value={editor.items} onChange={(e) => set('items', e.target.value)} placeholder={'[\n  {"title":"강의 제목","summary":"소개","duration":600,"section":"섹션명","video":"https://...","objectives":"목표1\\n목표2",\n   "chapters":[{"at":0,"title":"인트로"}],\n   "questions":[{"question":"...","options":["A","B"],"answer":0,"explanation":"..."}],"resource":"학습 자료"}\n]'} /></label>
            <div className="info-note">title 만 필수입니다. questions 를 생략하면 기본 확인 문제가 들어가며, 기존 강의 뒤에 순서대로 추가됩니다.</div>
          </>
        )}

        {modal.type === 'invite' && (
          <>
            <p className="muted">가입 절차 없이 교육생 계정을 바로 만듭니다. {data?.mailReady ? '초대 메일로 비밀번호 설정 링크(7일 유효)를 보냅니다.' : '저장 후 비밀번호 설정 링크(7일 유효)가 복사되니 교육생에게 전달하세요.'}</p>
            <label>이름<input required value={editor.name} onChange={(e) => set('name', e.target.value)} /></label>
            <label>이메일<input type="email" required value={editor.email} onChange={(e) => set('email', e.target.value)} /></label>
            <label>기수 (선택)<select value={editor.cohortId || ''} onChange={(e) => set('cohortId', e.target.value)}><option value="">미배정</option>{(data?.cohorts ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          </>
        )}

        <div className="modal-actions">
          <button type="button" className="button secondary" onClick={close}>취소</button>
          <button className="button" disabled={busy} type="submit">{busy ? '저장 중…' : '저장하기'}</button>
        </div>
      </form>
    </Modal>
  );
  void lessons; void setBusy; void load;
}

function LessonForm({ editor, set }: { editor: any; set: (k: string, v: any) => void }) {
  const { courses, ls, setBusy, load, setEditor, setToast, data, openModal, perform } = useEdu();
  const [tab, setTab] = useState<'basic' | 'chapters' | 'quiz' | 'resource'>('basic');
  const [progress, setProgress] = useState<number | null>(null);
  const [detecting, setDetecting] = useState(false);
  let qs: any[] = [];
  let qsError = false;
  try { qs = JSON.parse(editor.questions || '[]').map((q: any) => ({ ...q, options: Array.isArray(q?.options) ? q.options : ['', ''] })); } catch { qsError = true; }
  let chapters: any[] = [];
  let chError = false;
  try { chapters = JSON.parse(editor.chapters || '[]'); } catch { chError = true; }
  const updateQ = (i: number, key: string, value: any) => set('questions', JSON.stringify(qs.map((q, j) => (j === i ? { ...q, [key]: value } : q)), null, 2));
  const updateC = (i: number, key: string, value: any) => set('chapters', JSON.stringify(chapters.map((c, j) => (j === i ? { ...c, [key]: key === 'at' ? Number(value) : value } : c)), null, 2));
  const maxMb = Number(data?.settings?.max_video_mb) || 50;
  // 숨은 탭의 필수 입력(영상 제목)이 비어 있으면 브라우저가 저장을 막고도 아무것도 보여주지 못하므로 해당 탭을 연다
  return (
    <div style={{ display: 'contents' }} onInvalidCapture={() => setTab('basic')}>
      <div className="tabs small-tabs" role="tablist">
        {([['basic', '기본 정보'], ['chapters', `챕터 (${chapters.length})`], ['quiz', `확인 문제 (${qs.length})`], ['resource', '학습 자료·대본']] as const).map(([v, n]) => <button key={v} type="button" role="tab" aria-selected={tab === v} className={tab === v ? 'selected' : ''} onClick={() => setTab(v)}>{n}</button>)}
      </div>
      <div hidden={tab !== 'basic'}>
        <div className="form-two">
          <label>교육 과정<select value={editor.course_id} onChange={(e) => set('course_id', e.target.value)}>{courses.map((c) => <option value={c.id} key={c.id}>{c.title}</option>)}</select></label>
          <label>강의 순서<input type="number" min="1" value={editor.position} onChange={(e) => set('position', e.target.value)} /></label>
        </div>
        <label>영상 제목<input required value={editor.title} onChange={(e) => set('title', e.target.value)} /></label>
        <div className="form-two">
          <label>섹션 (커리큘럼 묶음)<input list="section-list" value={editor.section || ''} onChange={(e) => set('section', e.target.value)} placeholder="예: 오리엔테이션" /><datalist id="section-list">{Array.from(new Set(ls(editor.course_id).map((l) => l.section).filter(Boolean))).map((s) => <option key={s} value={s} />)}</datalist></label>
          <label>영상 길이 (초)<input type="number" min="1" value={editor.duration} onChange={(e) => set('duration', e.target.value)} /></label>
        </div>
        <label>학습 소개<textarea rows={2} value={editor.summary} onChange={(e) => set('summary', e.target.value)} /></label>
        <label>학습 목표 (줄바꿈 구분)<textarea rows={2} value={editor.objectives || ''} onChange={(e) => set('objectives', e.target.value)} /></label>
        <label>영상 주소 (YouTube · Vimeo · Cloudflare Stream/HLS · MP4)<input value={editor.video} onChange={(e) => set('video', e.target.value)} placeholder="https://youtu.be/… · https://vimeo.com/… · https://…/manifest/video.m3u8 · https://…/video.mp4" /></label>
        {editor.video && <div className="admin-actions inline-tools"><small className="muted">{({ youtube: 'YouTube 영상', vimeo: 'Vimeo 영상', hls: 'HLS 스트리밍(Cloudflare Stream 등)', file: editor.video.startsWith('/api/media/') ? '업로드한 영상' : '직접 재생 파일' } as Record<string, string>)[videoSource(editor.video).kind]}</small>
          <button type="button" className="button secondary small" disabled={detecting} onClick={async () => { setDetecting(true); const d = await detectDuration(editor.video); setDetecting(false); if (d) { set('duration', d); setToast(`영상 길이 ${fmt(d)}로 맞췄어요. 저장해 주세요.`); } else setToast('영상 길이를 읽지 못했어요. 직접 입력해 주세요.', 'error'); }}><Timer size={14} /> {detecting ? '확인 중…' : '길이 자동 감지'}</button></div>}
        <label>자막 (WebVTT, 선택)<input value={editor.captions || ''} onChange={(e) => set('captions', e.target.value)} placeholder="https://…/ko.vtt 또는 아래에서 .vtt 파일 업로드" /></label>
        {editor.id && <div className="admin-actions inline-tools"><label className="button secondary small file-button"><Upload size={14} /> .vtt 자막 업로드<input type="file" accept=".vtt,text/vtt" hidden onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; setBusy(true); try { const j = await uploadLessonFile(editor.id, 'captions', file); setEditor((prev: any) => ({ ...prev, captions: j.captions })); await load(); setToast('자막을 올렸습니다.'); } catch (err: any) { setToast(err.message, 'error'); } finally { setBusy(false); e.target.value = ''; } }} /></label>{editor.captions && <button type="button" className="text-link danger-text" onClick={() => set('captions', '')}>자막 빼기</button>}<small className="muted">YouTube·Vimeo 영상은 해당 서비스에 올린 자막이 표시됩니다.</small></div>}
        <div className="upload-box">
          <Upload size={25} />
          <b>교육 영상 파일 업로드</b>
          <p>{maxMb}MB 이하 MP4·WebM. 더 큰 영상은 외부 영상 URL을 사용하세요.</p>
          {editor.id ? (
            <>
              <input type="file" accept="video/mp4,video/webm" disabled={progress !== null} onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > maxMb * 1024 * 1024) { setToast(`${maxMb}MB 이하 영상만 올릴 수 있어요. 큰 영상은 YouTube·Vimeo·Cloudflare Stream 주소를 사용하세요.`, 'error'); e.target.value = ''; return; }
                setBusy(true); setProgress(0);
                try {
                  const j = await uploadLessonFile(editor.id, 'video', file, setProgress);
                  // 새 영상 주소를 바로 편집기에 반영 — 길이 감지가 끝나기 전에 저장해도 방금 올린 영상이 지워지지 않게 한다
                  setEditor((prev: any) => ({ ...prev, video: j.video }));
                  await load();
                  // 영상 길이 자동 감지
                  const url = URL.createObjectURL(file); const v = document.createElement('video'); v.preload = 'metadata'; v.src = url;
                  v.onloadedmetadata = () => { setEditor((prev: any) => ({ ...prev, video: j.video, duration: Math.round(v.duration) || prev.duration })); URL.revokeObjectURL(url); };
                  v.onerror = () => setEditor((prev: any) => ({ ...prev, video: j.video }));
                  setToast('영상을 업로드했습니다. 길이와 확인 문제를 확인한 뒤 저장해 주세요.');
                } catch (err: any) { setToast(err.message, 'error'); } finally { setBusy(false); setProgress(null); e.target.value = ''; }
              }} />
              {progress !== null && <div className="upload-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: progress + '%' }} /><span>{progress < 100 ? `업로드 중 ${progress}%` : '저장 중…'}</span></div>}
            </>
          ) : <small>강의를 먼저 저장하면 영상 파일을 업로드할 수 있어요.</small>}
        </div>
        <label className="check-label"><input type="checkbox" checked={!!editor.preview} onChange={(e) => set('preview', e.target.checked ? 1 : 0)} /><span>로그인 없이 미리보기 허용 (과정 소개용 공개 강의)</span></label>
      </div>
      <div hidden={tab !== 'chapters'}>
        <p className="muted">챕터는 영상 아래 목차로 표시되고 누르면 해당 시점으로 이동합니다. 시작 시각은 초 단위입니다.</p>
        {chError ? <p className="warn-text">챕터 형식을 확인해 주세요.</p> : chapters.map((c, i) => (
          <div className="chapter-editor" key={i}>
            <input type="number" min={0} value={c.at} onChange={(e) => updateC(i, 'at', e.target.value)} aria-label="시작 시각(초)" />
            <span>{fmt(Number(c.at) || 0)}</span>
            <input value={c.title} onChange={(e) => updateC(i, 'title', e.target.value)} placeholder="챕터 제목" />
            <button type="button" className="icon-button" onClick={() => set('chapters', JSON.stringify(chapters.filter((_, j) => j !== i)))} aria-label="삭제"><Trash2 size={15} /></button>
          </div>
        ))}
        <div className="admin-actions">
          <button type="button" className="button secondary small" onClick={() => set('chapters', JSON.stringify([...chapters, { at: chapters.length ? (Number(chapters[chapters.length - 1].at) || 0) + 60 : 0, title: '' }]))}><Plus size={15} /> 챕터 추가</button>
          <button type="button" className="button secondary small" onClick={() => openModal('ai', { topic: `${editor.title}\n${editor.summary}\n${editor.transcript || ''}`, mode: 'chapters', lesson: editor, back: true })} disabled={!data?.hasAiKey}><Sparkles size={15} /> AI로 챕터 나누기</button>
        </div>
      </div>
      <div hidden={tab !== 'quiz'}>
        <p className="muted">문제·보기·정답과 해설을 작성하세요. 정답은 라디오 버튼으로 선택합니다. 문제를 모두 지우면 영상 강의는 기준 시청률만 채우면, 영상이 없는 읽기 강의는 &lsquo;학습 완료하기&rsquo; 버튼으로 완료됩니다.</p>
        {qsError ? <p className="warn-text">문제 형식을 확인해 주세요.</p> : qs.map((q, i) => (
          <div className="question-editor" key={i}>
            <label>문제 {i + 1}<input value={q.question} onChange={(e) => updateQ(i, 'question', e.target.value)} /></label>
            {q.options.map((o: string, j: number) => (
              <label key={j} className="quiz-edit-option">
                <input type="radio" name={'answer-' + i} checked={q.answer === j} onChange={() => updateQ(i, 'answer', j)} aria-label={`보기 ${j + 1} 정답`} />
                <input value={o} placeholder={'보기 ' + (j + 1)} onChange={(e) => updateQ(i, 'options', q.options.map((x: string, k: number) => (k === j ? e.target.value : x)))} />
                {q.options.length > 2 && <button type="button" className="icon-button" onClick={() => updateQ(i, 'options', q.options.filter((_: any, k: number) => k !== j))} aria-label="보기 삭제"><Trash2 size={13} /></button>}
              </label>
            ))}
            <div className="admin-actions">
              <button type="button" className="text-link" onClick={() => updateQ(i, 'options', [...q.options, ''])}><Plus size={13} /> 보기 추가</button>
              <button type="button" className="text-link" onClick={() => set('questions', JSON.stringify([...qs.slice(0, i + 1), { ...q }, ...qs.slice(i + 1)]))}><Copy size={13} /> 복제</button>
              <button type="button" className="text-link danger-text" onClick={() => set('questions', JSON.stringify(qs.filter((_, j) => j !== i)))}><Trash2 size={13} /> 문제 삭제</button>
            </div>
            <label>정답 해설<textarea rows={2} value={q.explanation || ''} onChange={(e) => updateQ(i, 'explanation', e.target.value)} /></label>
          </div>
        ))}
        <div className="admin-actions">
          <button type="button" className="button secondary small" onClick={() => set('questions', JSON.stringify([...qs, { question: '', options: ['', ''], answer: 0, explanation: '' }]))}><Plus size={15} /> 확인 문제 추가</button>
          <button type="button" className="button secondary small" disabled={!data?.hasAiKey} onClick={() => openModal('ai', { topic: `${editor.title}\n${editor.summary}\n${editor.objectives || ''}\n${editor.transcript || ''}`, mode: 'quiz', lesson: editor, back: true })}><Sparkles size={15} /> AI로 문제 생성</button>
        </div>
      </div>
      <div hidden={tab !== 'resource'}>
        <label>학습 자료 (체크리스트·템플릿)<textarea rows={6} value={editor.resource} onChange={(e) => set('resource', e.target.value)} /></label>
        <div className="upload-box small">
          <b>첨부 파일 (PDF·이미지·문서, 20MB)</b>
          {editor.id ? (
            <>
              <ul className="file-list">{(data?.lessonFiles ?? []).filter((f) => f.lesson_id === editor.id).map((f) => <li key={f.id}><a href={'/api/media/' + f.id} target="_blank" rel="noopener noreferrer">{f.name}</a><small>{Math.round(f.size / 1024)}KB</small><button type="button" className="icon-button" aria-label="삭제" onClick={() => perform('lesson_file_delete', { id: f.id }, '파일을 삭제했습니다.', { keepModal: true })}><Trash2 size={14} /></button></li>)}</ul>
              <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.docx,.xlsx,.pptx,.zip" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; setBusy(true); try { await uploadLessonFile(editor.id, 'file', file); await load(); setToast('파일을 첨부했습니다.'); } catch (err: any) { setToast(err.message, 'error'); } finally { setBusy(false); e.target.value = ''; } }} />
            </>
          ) : <small>강의를 먼저 저장하면 파일을 첨부할 수 있어요.</small>}
        </div>
        <label>강의 대본 (선택 · 교육생에게 &lsquo;대본&rsquo; 탭으로 표시)<textarea rows={8} value={editor.transcript || ''} onChange={(e) => set('transcript', e.target.value)} /></label>
      </div>
    </div>
  );
}
