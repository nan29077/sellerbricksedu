#!/usr/bin/env node
/**
 * 셀러브릭스 캠퍼스 API 회귀 점검
 * 사용: 서버를 띄운 뒤  node scripts/smoke-test.mjs [http://127.0.0.1:3040]
 * 체험 계정(demo)을 사용하므로 로컬/스테이징에서만 실행하세요.
 */
const BASE = process.argv[2] || 'http://127.0.0.1:3040';
let pass = 0, fail = 0;
const jar = {};
const client = (name) => ({
  async call(action, extra = {}) {
    const r = await fetch(BASE + '/api/edu', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: jar[name] || '' }, body: JSON.stringify({ action, ...extra }) });
    const sc = r.headers.get('set-cookie');
    if (sc) jar[name] = sc.split(';')[0];
    return { status: r.status, json: await r.json().catch(() => ({})) };
  },
  async get(q = '') {
    const r = await fetch(BASE + '/api/edu' + q, { headers: { cookie: jar[name] || '' } });
    return { status: r.status, json: await r.json().catch(() => ({})), headers: r.headers };
  },
});
function check(label, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`);
}
const S = client('student'), A = client('admin'), D = client('demoAdmin'), X = client('anon');
import { createHmac } from 'node:crypto';
/** TOTP (RFC 6238) — 2단계 인증 점검용 */
function totp(secret, at = Date.now()) {
  const A32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0; const bytes = [];
  for (const ch of secret) { value = (value << 5) | A32.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

// ── 공개
let r = await X.get();
check('비로그인 GET 200', r.status === 200 && Array.isArray(r.json.courses), `courses=${r.json.courses?.length} lessons=${r.json.lessons?.length}`);
check('비로그인 응답에 진도·메시지 없음', r.json.progress?.length === 0 && r.json.messages?.length === 0);
check('비로그인에 비공개 강의 본문(대본·자료) 미노출', r.json.lessons.filter((l) => !l.preview).every((l) => !l.transcript && !l.resource && l.video !== '/sample-intro.mp4'));
check('비로그인에 비밀 설정 미노출', !('kakao_client' in r.json.settings) && !('mail_from' in r.json.settings));
const etag = r.headers.get('etag');
check('ETag 제공', !!etag);
r = await fetch(BASE + '/api/edu', { headers: { 'If-None-Match': etag } });
check('If-None-Match → 304', r.status === 304);
r = await X.call('nope');
check('알 수 없는 액션 400', r.status === 400);
r = await X.call('progress', { lessonId: 'start-1' });
check('비로그인 보호 액션 401', r.status === 401);

// ── 로그인
r = await S.call('demo', { role: 'student' });
check('교육생 체험 로그인', r.status === 200 && r.json.user?.role === 'student');
r = await D.call('demo', { role: 'admin' });
check('관리자 체험 로그인', r.status === 200 && r.json.user?.role === 'admin');
// 실제 최고 관리자 확보: 없으면 가입 → 체험 관리자가 최초 1회 지정
const ADMIN = { email: 'smoke-admin@test.local', password: 'smokeadmin1234' };
r = await A.call('login', ADMIN);
if (r.status !== 200) {
  await client('reg0').call('register', { name: '점검관리자', email: ADMIN.email, password: ADMIN.password, agree: true });
  const target = (await D.get()).json.users.find((u) => u.name === '점검관리자');
  r = await D.call('bootstrap_admin', { id: target?.id });
  check('최초 최고 관리자 지정(체험 관리자, 관리자 없을 때만)', r.status === 200, r.json.error);
  r = await A.call('login', ADMIN);
}
check('실제 최고 관리자 로그인', r.status === 200 && r.json.user?.role === 'admin', r.json.error);
r = await D.call('bootstrap_admin', { id: 'x' });
check('관리자가 있으면 최초 지정 차단', r.status === 403);
// 체험 관리자: 둘러보기 전용
r = await D.call('reset_link', { userId: (await A.get()).json.user.id });
check('체험 관리자 재설정 링크 발급 차단(계정 탈취 방지)', r.status === 403);
r = await D.call('settings', { pass_score: '1' });
check('체험 관리자 연동 설정 차단', r.status === 403);
r = await D.call('announcement', { title: 'x', body: 'y' });
check('체험 관리자 운영 작업 차단', r.status === 403);
r = await D.get('?export=content');
check('체험 관리자 콘텐츠 내보내기 차단', r.status === 403);
{ const dp = (await D.get()).json; const real = dp.users.find((u) => u.name === '점검관리자');
  check('체험 관리자에게 실제 회원 이메일 가림', real && real.email.includes('***') && dp.adminSettings === undefined && (dp.resets ?? []).length === 0); }
// 변경 스탬프
{ const s1 = (await S.get('?stamp=1')).json.stamp; await A.call('faq', { question: '스탬프 점검', answer: '답', published: 0 });
  const s2 = (await S.get('?stamp=1')).json.stamp;
  check('변경 스탬프(가벼운 폴링) 증가', s1 && s2 && Number(s2) > Number(s1), `${s1}→${s2}`);
  const hiddenFaq = (await A.get()).json.faqs.find((x) => x.question === '스탬프 점검');
  check('비공개 FAQ: 운영진 목록에는 보이고 교육생·비로그인에는 안 보임', !!hiddenFaq && hiddenFaq.published === 0 && !(await S.get()).json.faqs.some((x) => x.id === hiddenFaq.id) && !(await X.get()).json.faqs.some((x) => x.id === hiddenFaq?.id));
  if (hiddenFaq) await A.call('faq_delete', { id: hiddenFaq.id }); }
r = await S.call('settings', { pass_score: '1' });
check('교육생이 관리자 액션 → 403', r.status === 403);

// ── 학습 흐름 (영상 강의)
const data = (await S.get()).json;
const videoLesson = data.lessons.find((l) => l.video);
const readingLesson = data.lessons.find((l) => !l.video);
if (videoLesson) {
  // 서버는 벽시계 기준으로 시청 시간을 상한(경과초×2+3)하므로 실제 플레이어처럼 작은 delta 를 여러 번 보낸다
  await S.call('progress_reset', { courseId: videoLesson.course_id });
  r = await S.call('progress', { lessonId: videoLesson.id, position: 1, delta: 15 });
  check('시청 시간 상한(즉시 15초 요청 → 약 3초만 인정)', r.status === 200 && r.json.watched <= 5, `watched=${r.json.watched}`);
  for (let i = 0; i < Math.ceil((videoLesson.duration * 0.9) / 3) + 1; i++) await S.call('progress', { lessonId: videoLesson.id, position: 1, delta: 3 });
  const full = (await A.get()).json.questions.find((q) => q.id === videoLesson.id).questions;
  r = await S.call('quiz', { lessonId: videoLesson.id, answers: full.map((q) => (q.answer + 1) % q.options.length) });
  check('영상 강의 퀴즈 응시', r.status === 200 && typeof r.json.score === 'number', `score=${r.json.score}`);
  check('통과 전에는 정답·해설 비공개', r.json.passed === false && r.json.revealed === false && r.json.results.every((x) => x.answer === undefined && x.explanation === undefined));
  r = await S.call('quiz', { lessonId: videoLesson.id, answers: full.map((q) => q.answer) });
  check('통과하면 정답·해설 공개', r.json.passed === true && r.json.revealed === true && r.json.results.every((x) => x.answer !== undefined));
}
if (readingLesson) {
  const full = (await A.get()).json.questions.find((q) => q.id === readingLesson.id).questions;
  r = await S.call('quiz', { lessonId: readingLesson.id, answers: full.map((q) => q.answer) });
  check('읽기 강의(영상 없음) 퀴즈로 완료', r.status === 200 && r.json.passed === true, r.json.error);
  const p = (await S.get()).json.progress.find((x) => x.lesson_id === readingLesson.id);
  check('읽기 강의 complete=1', p?.complete === 1);
}
r = await S.call('bookmark', { lessonId: data.lessons[0].id });
check('책갈피 토글', r.status === 200);
r = await S.call('tnote', { lessonId: data.lessons[0].id, at: 3, body: '메모' });
check('타임스탬프 노트', r.status === 200);
r = await S.call('question', { lessonId: data.lessons[0].id, body: '질문입니다', isPublic: true });
check('질문 등록', r.status === 200);
{ const mine = (await S.get()).json.messages.find((m) => m.body === '질문입니다' && !m.reply);
  r = await S.call('question_edit', { id: mine?.id, body: '질문입니다(수정)', isPublic: true });
  check('답변 전 질문 수정', r.status === 200);
  r = await S.call('question', { body: '일반 학습 문의', isPublic: false });
  check('강의 없는 일반 질문 등록', r.status === 200); }
r = await S.call('review', { courseId: data.lessons[0].course_id, rating: 5, body: '좋아요' });
check('후기 등록', r.status === 200);
r = await S.call('question', { lessonId: 'no-such-lesson', body: 'x' });
check('없는 강의에 질문 차단', r.status === 404);

// ── 라운지
r = await S.call('post', { category: '자유', title: '테스트 글', body: '내용' });
check('게시글 작성', r.status === 200 && r.json.id);
const postId = r.json.id;
r = await S.call('comment', { postId, body: '댓글' });
check('댓글 작성', r.status === 200);
r = await S.call('like', { id: postId });
check('좋아요', r.status === 200 && r.json.liked === true);
r = await S.get('?post=' + postId);
check('게시글 상세', r.status === 200 && r.json.comments?.length === 1);
r = await S.call('post', { category: '공지', title: 'x', body: 'y' });
check('교육생 공지 작성 차단', r.status === 403);

// ── 관리자 흐름
const admin = (await A.get()).json;
check('관리자 전용 데이터', Array.isArray(admin.users) && admin.quizStats !== undefined && admin.superAdmin === true);
const msg = admin.messages.find((m) => !m.reply);
if (msg) {
  r = await A.call('reply', { id: msg.id, reply: '' });
  const m0 = (await A.get()).json.messages.find((m) => m.id === msg.id);
  check('빈 답변은 답변 완료로 기록하지 않음', r.status === 200 && !m0.resolved && !m0.replied);
  r = await A.call('reply', { id: msg.id, reply: '답변' }); check('질문 답변', r.status === 200);
}
r = await A.call('announcement', { title: '점검 공지', body: '본문', cohortId: '', pinned: 0, notify: true });
check('공지 등록', r.status === 200);
r = await A.call('announcement', { title: '내부 공지', body: '본문', cohortId: '', pinned: 0, notify: false, public: 0 });
check('비공개 공지는 비로그인에 미노출', r.status === 200 && !(await X.get()).json.announcements.some((a) => a.title === '내부 공지') && (await S.get()).json.announcements.some((a) => a.title === '내부 공지'));
r = await A.call('event', { title: '점검 세션', starts: '2099-01-01T10:00', cohortId: '', capacity: 0, notify: false, link: 'https://meet.example.com/x' });
check('일정 등록', r.status === 200);
const evId = r.json.id;
check('참석 신청 전 세션 링크 비노출', (await S.get()).json.events.find((e) => e.id === evId)?.link !== 'https://meet.example.com/x');
r = await S.call('rsvp', { eventId: evId });
check('참석 신청', r.status === 200 && r.json.going === true);
check('참석 신청 후 세션 링크 노출', (await S.get()).json.events.find((e) => e.id === evId)?.link === 'https://meet.example.com/x');
{ // 자동 시작 알림: 40분 뒤 시작하는 일정 → 주기 작업 실행 시 참석자에게 1회만
  const kst = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 16);
  const soon = (await A.call('event', { title: '곧 시작 점검', starts: kst(Date.now() + 40 * 60000), notify: false })).json.id;
  await S.call('rsvp', { eventId: soon });
  r = await A.call('maintenance_run');
  const n1 = (await S.get()).json.notifications.filter((n) => n.title === '곧 시작: 곧 시작 점검').length;
  await A.call('maintenance_run');
  const n2 = (await S.get()).json.notifications.filter((n) => n.title === '곧 시작: 곧 시작 점검').length;
  check('일정 시작 전 자동 알림(1회만)', r.status === 200 && n1 === 1 && n2 === 1, `n1=${n1} n2=${n2}`);
  await A.call('event_delete', { id: soon });
}
r = await A.call('nudge', { ids: ['demo-student'], title: '점검 알림', body: '', link: '/learn' });
check('독려 알림', r.status === 200);
const notifs = (await S.get()).json.notifications;
check('교육생 알림 수신(답변·공지·독려)', notifs.some((n) => n.title.includes('답변')) && notifs.some((n) => n.title === '점검 공지') && notifs.some((n) => n.title === '점검 알림'));
{ const sp = (await S.get()).json; const ann = sp.announcements.find((a) => a.title === '점검 공지');
  check('새 공지는 안 읽음 상태', ann && !ann.read);
  r = await S.call('notice_read', { id: ann?.id });
  check('공지 읽음 처리', r.status === 200 && (await S.get()).json.announcements.find((a) => a.id === ann?.id)?.read === 1);
  r = await S.call('notice_read', { all: true });
  check('공지 모두 읽음', r.status === 200);
  check('관리자 공지 읽음 수 집계', ((await A.get()).json.announcements.find((a) => a.id === ann?.id)?.reads || 0) >= 1);
  r = await S.call('notif_read', { all: true }); r = await S.call('notif_clear');
  check('읽은 알림 지우기', r.status === 200 && (await S.get()).json.notifications.length === 0); }
r = await A.call('event', { id: evId, title: '점검 세션', starts: '2099-01-01T10:00', cohortId: '', capacity: 0, replay: 'https://example.com/replay' });
check('다시보기 링크 등록 + 참석자 알림', r.status === 200 && (await S.get()).json.notifications.some((n) => n.title.startsWith('다시보기 등록')));
r = await A.call('event', { id: evId, title: '점검 세션', starts: '2099-01-01T10:00', replay: 'javascript:alert(1)' });
check('다시보기 링크 https 검증', r.status === 400);
if (admin.assignments?.length) { r = await A.call('assignment_remind', { id: admin.assignments[0].id }); check('과제 미제출 리마인드', r.status === 200 && typeof r.json.count === 'number'); }
r = await S.call('assignment_remind', { id: 'x' });
check('교육생 과제 리마인드 차단', r.status === 403);
r = await A.call('reorder', { table: 'courses', ids: admin.courses.map((c) => c.id) });
check('과정 순서 저장', r.status === 200);
r = await A.call('invite_bulk', { csv: `점검,smoke-${Date.now()}@test.com` });
check('CSV 일괄 등록', r.status === 200 && r.json.created === 1);
{ const em = `rev-${Date.now()}@test.com`;
  r = await A.call('invite_bulk', { csv: `이름,이메일,기수\n${em},역순이름` });
  const made = (await A.get()).json.users.find((u) => u.email === em);
  check('CSV 일괄 등록: 머리글 줄은 건너뛰고 이메일·이름 순서가 바뀌어도 인식', r.status === 200 && r.json.created === 1 && r.json.results.length === 1 && made?.name === '역순이름', JSON.stringify(r.json.results)); }
r = await A.call('reorder', { table: 'courses', ids: Array.from({ length: 501 }, (_, i) => 'x' + i) });
check('순서 변경 501개 → 400', r.status === 400);
r = await A.get('?export=content');
check('콘텐츠 내보내기', r.status === 200 && Array.isArray(r.json.lessons));
r = await A.call('member', { id: 'demo-student', status: 'active' });
check('교육생 상태 변경', r.status === 200);

// ── 운영 관리자 경계
const mgrEmail = `mgr-${Date.now()}@test.com`;
r = await A.call('invite', { name: '점검매니저', email: mgrEmail });
const mgrId = r.json.userId;
await A.call('member', { id: mgrId, role: 'manager' });
check('초대 시 비밀번호 설정 링크 반환', typeof r.json.link === 'string' && r.json.link.includes('/reset/'));
const tok = r.json.link.split('/reset/')[1];
const M = client('manager');
r = await M.call('reset', { token: tok, password: 'managerpass123' });
check('운영 관리자 비밀번호 설정 로그인', r.status === 200);
{ // 운영진 2단계 인증
  const setup = (await M.call('mfa_setup')).json;
  r = await M.call('mfa_enable', { code: '000000' });
  check('2단계 인증: 잘못된 코드 거부', r.status === 400);
  r = await M.call('mfa_enable', { code: totp(setup.secret) });
  check('2단계 인증 켜기', r.status === 200, r.json.error);
  const M2 = client('manager2');
  r = await M2.call('login', { email: mgrEmail, password: 'managerpass123' });
  check('2단계 인증 계정 로그인 → 코드 요구', r.status === 200 && !!r.json.mfa && !r.json.user);
  const t2 = r.json.mfa;
  r = await M2.call('login_mfa', { token: t2, code: '123456' });
  check('2단계 인증 코드 오류 401', r.status === 401);
  r = await M2.call('login_mfa', { token: t2, code: totp(setup.secret) });
  check('2단계 인증 코드 확인 후 로그인', r.status === 200 && r.json.user?.role === 'manager', r.json.error);
  r = await A.call('mfa_reset', { userId: mgrId });
  check('최고 관리자 2단계 인증 초기화', r.status === 200);
  r = await M.call('login', { email: mgrEmail, password: 'managerpass123' });
  check('초기화 후 비밀번호만으로 로그인', r.status === 200 && r.json.user);
}
const mp = (await M.get()).json;
check('운영 관리자 응답에 재설정 토큰·비밀 설정 없음', (mp.resets ?? []).length === 0 && mp.adminSettings === undefined && mp.superAdmin === false);
r = await M.call('settings', { pass_score: '1' });
check('운영 관리자 연동 설정 403', r.status === 403);
const q2 = (await S.call('question', { body: '삭제 테스트', isPublic: true }));
const qid = (await A.get()).json.messages.find((m) => m.body === '삭제 테스트')?.id;
r = await M.call('question_delete', { id: qid });
check('운영 관리자 질문 삭제 실제 반영', r.status === 200 && !(await A.get()).json.messages.some((m) => m.id === qid));
await A.call('member_delete', { id: mgrId });
void q2;

// ── 체험 계정 토글
await A.call('settings', { demo_mode: '0' });
r = await client('x2').call('demo', { role: 'admin' });
check('체험 계정 끄면 demo 403', r.status === 403);
await A.call('settings', { demo_mode: '1' });

// ── 약관 동의·회원 탈퇴
r = await client('reg').call('register', { name: '동의없음', email: `noagree-${Date.now()}@test.com`, password: 'password1234' });
check('약관 미동의 가입 차단 400', r.status === 400);
r = await client('reg2').call('register', { name: '동의함', email: `agree-${Date.now()}@test.com`, password: 'password1234', agree: true });
check('약관 동의 가입 신청', r.status === 200);
{
  const em = `wd-${Date.now()}@test.com`;
  const wid = (await A.call('invite', { name: '탈퇴테스트', email: em })).json.userId;
  const wtok = (await A.call('reset_link', { userId: wid })).json.link.split('/reset/')[1];
  const W = client('withdraw');
  await W.call('reset', { token: wtok, password: 'withdrawpass123' });
  await W.call('post', { category: '자유', title: '탈퇴 전 글', body: '내용' });
  r = await W.call('withdraw', { password: 'wrongpass000' });
  check('탈퇴: 비밀번호 틀리면 400', r.status === 400);
  r = await W.call('withdraw', { password: 'withdrawpass123' });
  check('탈퇴 완료', r.status === 200);
  const after = (await A.get()).json;
  check('탈퇴 후 계정·게시물 삭제', !after.users.some((u) => u.id === wid) && !after.posts.some((p) => p.user_id === wid));
  r = await W.call('progress', { lessonId: 'start-1' });
  check('탈퇴 후 세션 무효(401)', r.status === 401);
}
r = await S.call('withdraw', { confirm: '탈퇴' });
check('체험 계정 탈퇴 차단', r.status === 400);

// ── 초대 링크로 비밀번호 설정 후 변경
{
  const em = `nopw-${Date.now()}@test.com`;
  const inv = (await A.call('invite', { name: '비번없음', email: em })).json;
  const N = client('nopw');
  r = await N.call('reset', { token: inv.link.split('/reset/')[1], password: 'firstpass1234' });
  check('초대 링크로 비밀번호 설정·로그인', r.status === 200 && (await N.get()).json.user?.email === em);
  r = await N.call('password', { newPassword: 'secondpass1234', confirmPassword: 'secondpass1234', currentPassword: 'wrongpass1234' });
  check('비밀번호 변경: 현재 비밀번호 확인', r.status === 400);
  r = await N.call('password', { newPassword: 'secondpass1234', confirmPassword: 'secondpass1234', currentPassword: 'firstpass1234' });
  check('비밀번호 변경', r.status === 200, r.json.error);
  await A.call('member_delete', { id: inv.userId });
}

// ── 과제 재제출·순차 학습·수료
{
  let ap = (await A.get()).json;
  if (!ap.assignments.some((a) => a.published)) { await A.call('assignment', { courseId: data.lessons[0].course_id, title: '점검 과제', description: '설명', published: 1, position: 1 }); ap = (await A.get()).json; }
  const asg = ap.assignments.find((a) => a.published);
  r = await A.call('assignment_remind', { id: asg.id });
  check('과제 리마인드: 과정 시작한 미제출자만', r.status === 200 && typeof r.json.count === 'number');
  if (asg) {
    await S.call('submit', { assignmentId: asg.id, body: '첫 제출' });
    const sub = (await A.get()).json.submissions.find((s) => s.assignment_id === asg.id && s.user_id === 'demo-student');
    await A.call('review_submission', { id: sub.id, status: 'passed', score: 90, feedback: '좋아요' });
    r = await S.call('submit', { assignmentId: asg.id, body: '덮어쓰기' });
    const after = (await A.get()).json.submissions.find((s) => s.id === sub.id);
    check('통과한 과제 재제출 차단(점수·피드백 보존)', r.status === 400 && after.status === 'passed' && after.score === 90 && after.feedback === '좋아요');
    await A.call('review_submission', { id: sub.id, status: 'revise', feedback: '보완' });
    r = await S.call('submit', { assignmentId: asg.id, body: '보완 제출' });
    check('보완 요청 과제는 재제출 가능', r.status === 200);
  }
  // 순차 학습: 앞 강의를 끝내지 않으면 다음 강의 확인 문제 차단
  const c = ap.courses.find((x) => ap.lessons.filter((l) => l.course_id === x.id).length >= 3 && !ap.lessons.some((l) => l.course_id === x.id && l.video));
  if (c) {
    const ls = ap.lessons.filter((l) => l.course_id === c.id).sort((a, b) => a.position - b.position);
    await S.call('progress_reset', { courseId: c.id });
    await A.call('course', { ...c, sequential: 1 });
    const qs = (id) => ap.questions.find((q) => q.id === id).questions.map((q) => q.answer);
    r = await S.call('quiz', { lessonId: ls[1].id, answers: qs(ls[1].id) });
    check('순차 학습: 이전 강의 미완료 시 차단', r.status === 403);
    await A.call('course', { ...c, sequential: 0 });
    // 수료: 모든 강의 통과 → 수료증 1건, 다시 통과해도 중복 발급 없음
    for (const l of ls) await S.call('quiz', { lessonId: l.id, answers: qs(l.id) });
    await S.call('quiz', { lessonId: ls[0].id, answers: qs(ls[0].id) });
    const certs = (await S.get()).json.certificates.filter((x) => x.course_id === c.id);
    check('과정 수료증 발급(중복 없음)', certs.length === 1 && /^SB-[A-Z0-9]{10}$/.test(certs[0].id), certs.map((x) => x.id).join(','));
    r = await X.get('?verify=' + certs[0]?.id);
    check('수료증 공개 검증', r.status === 200 && r.json.ok);
    await S.call('progress_reset', { courseId: c.id });
    const days = (await S.get()).json.learningDays.reduce((s, d) => s + d.completed, 0);
    for (const l of ls) await S.call('quiz', { lessonId: l.id, answers: qs(l.id) });
    const days2 = (await S.get()).json.learningDays.reduce((s, d) => s + d.completed, 0);
    check('재수강 완료는 학습 통계에 중복 집계 안 함', days2 === days, `${days}→${days2}`);
  }
}

// ── 영상 업로드·복제 공유 파일 보호 (R2)
{
  const fs = await import('node:fs');
  const mp4 = fs.readFileSync(new URL('../public/sample-intro.mp4', import.meta.url));
  const up = async (lessonId, body = mp4, type = 'video/mp4', kind = 'video', name = 'a.mp4') => {
    const res = await fetch(`${BASE}/api/upload?lessonId=${encodeURIComponent(lessonId)}&kind=${kind}&name=${name}`, { method: 'POST', headers: { 'Content-Type': type, cookie: jar.admin }, body });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const c = (await A.call('course', { title: '업로드 점검 과정', description: '', category: '입문', position: 99, published: 0 })).json.id;
  const l = (await A.call('lesson', { course_id: c, title: '업로드 강의', duration: 60, questions: JSON.stringify([{ question: 'q', options: ['a', 'b'], answer: 0 }]) })).json.id;
  r = await up(l);
  check('영상 스트리밍 업로드', r.status === 200 && r.json.video?.startsWith('/api/media/'), r.json.error);
  const v1 = r.json.video;
  { // 비공개 과정의 영상·자료는 운영진만 (저장 주소를 알아도 교육생·비로그인은 받을 수 없음)
    const asRole = (cookie) => fetch(BASE + v1, { headers: { ...(cookie ? { cookie } : {}), Range: 'bytes=0-99' } }).then((x) => x.status);
    const st = [await asRole(jar.student), await asRole(''), await asRole(jar.admin)];
    check('비공개 과정 영상: 교육생 404 · 비로그인 401 · 운영진 206', st[0] === 404 && st[1] === 401 && st[2] === 206, st.join('/'));
    r = await up(l, Buffer.from('%PDF-1.4 test'), 'application/pdf', 'file', 'guide.pdf');
    const fid = (await A.get()).json.lessonFiles.find((f) => f.lesson_id === l)?.id;
    const fileAs = (cookie) => fetch(`${BASE}/api/media/${fid}`, { headers: cookie ? { cookie } : {} }).then((x) => x.status);
    const f1 = [await fileAs(jar.student), await fileAs(''), await fileAs(jar.admin)];
    check('비공개 과정 강의 자료: 교육생 404 · 비로그인 401 · 운영진 200', r.status === 200 && !!fid && f1[0] === 404 && f1[1] === 401 && f1[2] === 200, f1.join('/'));
    await A.call('course', { id: c, title: '업로드 점검 과정', description: '', category: '입문', position: 99, published: 1 });
    const st2 = [await asRole(jar.student), await asRole(''), await fileAs(jar.student)];
    check('과정을 공개하면 교육생이 영상·자료를 받을 수 있음(비로그인은 계속 401)', st2[0] === 206 && st2[1] === 401 && st2[2] === 200, st2.join('/'));
    await A.call('course', { id: c, title: '업로드 점검 과정', description: '', category: '입문', position: 99, published: 0 });
  }
  r = await up(l, Buffer.from('x'), 'text/html');
  check('허용되지 않은 형식 업로드 거부', r.status === 400);
  r = await fetch(`${BASE}/api/upload?lessonId=${l}&kind=video&name=a.mp4`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', cookie: jar.student }, body: mp4 });
  check('교육생 업로드 차단', r.status === 403);
  const dup = (await A.call("course_duplicate", { id: c })).json.id;
  const dl = (await A.get()).json.lessons.find((x) => x.course_id === dup);
  r = await up(dl.id);
  const orig = await fetch(BASE + v1, { headers: { cookie: jar.admin, Range: 'bytes=0-99' } });
  check('복제본에 새 영상 업로드해도 원본 영상 유지', r.status === 200 && orig.status === 206, `orig=${orig.status}`);
  r = await up(l, Buffer.from('WEBVTT\n\n00:00.000 --> 00:02.000\n안녕하세요\n'), 'text/vtt', 'captions', 'ko.vtt');
  check('자막(VTT) 업로드', r.status === 200 && r.json.captions?.startsWith('/api/media/'), r.json.error);
  await A.call('course_delete', { id: dup });
  const still = await fetch(BASE + v1, { headers: { cookie: jar.admin, Range: 'bytes=0-99' } });
  check('복제본 삭제 후에도 원본 영상 유지', still.status === 206);
  await A.call('course_delete', { id: c });
  const gone = await fetch(BASE + v1, { headers: { cookie: jar.admin } });
  check('마지막 참조 강의 삭제 시 영상 정리', gone.status === 404);
  r = await A.call('lesson', { course_id: 'start', title: 'x', video: 'javascript:alert(1)', questions: '[{"question":"q","options":["a","b"],"answer":0}]' });
  check('강의 영상 주소 검증', r.status === 400);
  r = await A.call('lessons_import', { course_id: 'start', items: JSON.stringify([{ title: 'x', questions: [{ question: 'q', options: ['a'], answer: 3 }] }]) });
  check('강의 일괄 등록: 잘못된 확인 문제 거부', r.status === 400);
}

// ── 빈도 제한·로그인 IP 카운터
{
  const B = client('spam');
  await A.call('settings', { auto_approve: '1' });
  const em = `spam-${Date.now()}@test.com`;
  await B.call('register', { name: '도배', email: em, password: 'spampass1234', agree: true });
  await B.call('login', { email: em, password: 'spampass1234' });
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await B.call('post', { category: '자유', title: 't' + i, body: 'b' })).status;
  check('게시글 도배 제한(15분 10건) → 429', last === 429);
  await A.call('settings', { auto_approve: '0' });
  const sp = (await A.get()).json.users.find((u) => u.email === em);
  if (sp) await A.call('member_delete', { id: sp.id });
}

// ── 설정 검증·배너
r = await A.call('settings', { banner_on: '1', banner_text: '점검 배너', banner_link: 'javascript:alert(1)' });
check('배너 링크 검증(javascript: 차단)', r.status === 400);
check('검증 실패 시 다른 값도 저장 안 됨', (await X.get()).json.settings.banner_text !== '점검 배너');
r = await A.call('settings', { banner_on: '1', banner_text: '점검 배너', banner_link: '/courses', banner_tone: 'good' });
const pub = (await X.get()).json.settings;
check('배너 공개 설정 반영', r.status === 200 && pub.banner_on === '1' && pub.banner_text === '점검 배너' && pub.banner_tone === 'good');
await A.call('settings', { banner_on: '0', banner_text: '' });

// ── SEO·보안 헤더
r = await fetch(BASE + '/robots.txt');
check('robots.txt', r.status === 200 && (await r.text()).includes('Disallow: /admin'));
r = await fetch(BASE + '/sitemap.xml');
{ const t = await r.text(); check('sitemap.xml (공개 과정 포함)', r.status === 200 && t.includes('<urlset') && t.includes('/course/')); }
r = await fetch(BASE + '/');
check('보안 헤더(nosniff·X-Frame-Options)', r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options') === 'SAMEORIGIN');

// ── v5 점검: 운영 관리자 권한, 주소 위조 방지, 체험 관리자 개인정보 보호, 입력 검증
{
  const stampNow = Date.now();
  // 운영 관리자(manager) 계정 준비: 가입 → 최고 관리자가 지정(승인 포함)
  const MGR = { email: `smoke-mgr-${stampNow}@test.local`, password: 'smokemanager1234' };
  await client('regm').call('register', { name: '점검운영자', email: MGR.email, password: MGR.password, agree: true });
  const mgrUser = (await A.get()).json.users.find((u) => u.email === MGR.email);
  r = await A.call('member', { id: mgrUser?.id, role: 'manager' });
  check('최고 관리자가 운영 관리자 지정', r.status === 200, r.json.error);
  const M = client('manager');
  r = await M.call('login', MGR);
  check('운영 관리자 로그인(지정과 함께 승인)', r.status === 200 && r.json.user?.role === 'manager', r.json.error);
  const mp = (await M.get()).json;
  check('운영 관리자: 회원·진도 조회 가능, 연동 설정·재설정 링크 미노출', Array.isArray(mp.users) && mp.users.length > 0 && mp.adminSettings === undefined && (mp.resets || []).length === 0 && mp.superAdmin === false);
  r = await M.call('announcement', { title: '운영자 공지 점검', body: '운영 관리자가 등록', notify: false });
  check('운영 관리자: 공지 등록', r.status === 200, r.json.error);
  const mAnn = (await M.get()).json.announcements.find((a) => a.title === '운영자 공지 점검');
  check('교육생에게 운영 관리자 공지 표시', (await S.get()).json.announcements.some((a) => a.id === mAnn?.id));
  r = await M.call('settings', { pass_score: '1' });
  check('운영 관리자: 연동 설정 차단', r.status === 403);
  r = await M.call('member', { id: mgrUser?.id === undefined ? 'x' : (await A.get()).json.users.find((u) => u.role === 'student' && !u.id.startsWith('demo-'))?.id || 'x', role: 'admin' });
  check('운영 관리자: 역할 변경 차단', r.status === 403);
  r = await M.call('member_delete', { id: 'demo-student' });
  check('운영 관리자: 계정 삭제 차단', r.status === 403);
  r = await M.call('reset_link', { userId: (await A.get()).json.user.id });
  check('운영 관리자: 재설정 링크 발급 차단', r.status === 403);
  r = await M.call('course_delete', { id: 'start' });
  check('운영 관리자: 과정 삭제 차단', r.status === 403);
  r = await M.get('?export=content');
  check('운영 관리자: 콘텐츠 내보내기 차단', r.status === 403);
  await A.call('announcement_delete', { id: mAnn?.id });

  // 메일 링크 주소: 저장된 사이트 주소가 요청 헤더보다 우선 (Host 헤더 주입 방지)
  const before = (await A.get()).json.adminSettings.site_origin || '';
  const evil = await fetch(BASE + '/api/edu', { headers: { 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https' } });
  await evil.text();
  check('비로그인 요청의 전달 헤더로 사이트 주소가 기록되지 않음', ((await A.get()).json.adminSettings.site_origin || '') === before);
  await A.call('settings', { site_origin: 'https://campus.example.com' });
  const victim = (await A.get()).json.users.find((u) => u.role === 'student' && !u.id.startsWith('demo-'));
  const rl = await fetch(BASE + '/api/edu', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: jar.admin, 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ action: 'reset_link', userId: victim?.id }) });
  const rlj = await rl.json().catch(() => ({}));
  check('재설정 링크는 저장된 사이트 주소 사용(전달 헤더 위조 무시)', rl.status === 200 && String(rlj.link).startsWith('https://campus.example.com/reset/'), rlj.link || rlj.error);
  const rb = await (await fetch(BASE + '/robots.txt', { headers: { 'X-Forwarded-Host': 'evil.example' } })).text();
  check('robots.txt 사이트맵 주소도 저장된 주소 사용', rb.includes('Sitemap: https://campus.example.com/sitemap.xml') && !rb.includes('evil.example'));
  const bad = await fetch(BASE + '/robots.txt', { headers: { 'X-Forwarded-Host': 'evil.example/<script>' } });
  await A.call('settings', { site_origin: before });
  check('형식이 잘못된 전달 호스트 무시', bad.status === 200);

  // 체험 관리자: 활동 로그·알림에 실제 회원 이메일이 드러나지 않는다
  const inv = `pii-${stampNow}@test.local`;
  r = await A.call('invite', { name: '개인정보점검', email: inv, sendMail: false });
  check('교육생 직접 등록', r.status === 200 && String(r.json.link).includes('/reset/'), r.json.error);
  await client('regp').call('register', { name: '가입알림점검', email: `pii2-${stampNow}@test.local`, password: 'smokepii123456', agree: true });
  const dp = JSON.stringify((await D.get()).json);
  check('체험 관리자 응답에 실제 회원 이메일 미노출(활동 로그·알림 포함)', !dp.includes(inv) && !dp.includes(`pii2-${stampNow}@test.local`) && !dp.includes(ADMIN.email));
  check('최고 관리자에게는 가입 신청 알림 전달', (await A.get()).json.notifications.some((n) => String(n.body).includes(`pii2-${stampNow}@test.local`)));

  // 비로그인: 잠긴 강의의 확인 문제 내용은 내려가지 않고 문항 수만 유지
  const anon = (await X.get()).json;
  const lockedL = anon.lessons.find((l) => !l.preview && l.questions.length);
  check('비로그인에 잠긴 강의의 확인 문제 내용 미노출', !!lockedL && lockedL.questions.every((q) => !q.question && (!q.options || !q.options.length)));

  // 과정 복제: 순차 학습·수료 조건 유지
  r = await A.call('course', { title: '복제 원본 점검', category: '입문', level: '입문', image: 1, position: 99, published: 0, sequential: 1, require_assignments: 1 });
  const srcId = r.json.id;
  r = await A.call('course_duplicate', { id: srcId });
  const dup = (await A.get()).json.courses.find((c) => c.id === r.json.id);
  check('과정 복제 시 순차 학습·과제 수료 조건 유지', !!dup && dup.sequential === 1 && dup.require_assignments === 1 && dup.published === 0);
  await A.call('course_delete', { id: srcId }); await A.call('course_delete', { id: dup?.id });

  // 입력 검증
  r = await A.call('event', { title: '검증', starts: '2030-01-02T10:00', ends: '2030-01-01T10:00', notify: false });
  check('일정 종료가 시작보다 빠르면 400', r.status === 400);
  r = await A.call('cohort', { name: '검증기수', starts: '2030-02-01', ends: '2030-01-01', status: 'recruiting' });
  check('기수 종료일이 시작일보다 빠르면 400', r.status === 400);
  r = await A.call('cohort', { id: { a: 1 }, name: '검증기수', status: 'recruiting' });
  check('잘못된 형식의 id 는 500 없이 처리', r.status < 500);
  r = await A.call('assignment', { title: '검증 과제', courseId: 'no-such-course' });
  check('없는 과정에 과제 등록 404', r.status === 404);
  r = await A.call('content_import', { data: { courses: [], lessons: [{ id: 'imp-bad', course_id: 'start', title: '잘못된 챕터', questions: [{ question: 'q', options: ['a', 'b'], answer: 0 }], chapters: '{"a":1}' }] } });
  check('콘텐츠 가져오기: 잘못된 챕터 형식 400', r.status === 400, r.json.error);
  r = await A.call('content_import', { data: { courses: [], paths: [{ id: 'imp-path', title: '가져온 경로', courses: '"start"' }] } });
  const impPath = (await A.get()).json.paths.find((p) => p.id === 'imp-path');
  check('콘텐츠 가져오기: 경로의 과정 목록이 배열이 아니면 빈 목록으로', r.status === 200 && Array.isArray(impPath?.courses) && impPath.courses.length === 0);
  await A.call('path_delete', { id: 'imp-path' });
  // 내보내기 → 가져오기 왕복: 순차 학습·수료 조건·자막이 유지되어야 한다
  r = await A.call('content_import', { data: { courses: [{ id: 'imp-seq', title: '가져온 순차 과정', published: 0, sequential: 1, require_assignments: 1 }], lessons: [{ id: 'imp-seq-1', course_id: 'imp-seq', title: '가져온 강의', questions: [], captions: 'https://example.com/ko.vtt' }] } });
  let imp = (await A.get()).json;
  check('콘텐츠 가져오기: 순차 학습·수료 조건·자막 유지', r.status === 200 && imp.courses.find((x) => x.id === 'imp-seq')?.sequential === 1 && imp.courses.find((x) => x.id === 'imp-seq')?.require_assignments === 1 && imp.lessons.find((x) => x.id === 'imp-seq-1')?.captions === 'https://example.com/ko.vtt', r.json.error);
  r = await A.call('content_import', { data: { courses: [{ id: 'imp-seq', title: '가져온 순차 과정(예전 파일)', published: 0 }], lessons: [{ id: 'imp-seq-1', course_id: 'imp-seq', title: '가져온 강의', questions: [] }] } });
  imp = (await A.get()).json;
  check('콘텐츠 가져오기: 예전 파일(항목 없음)은 기존 설정을 지우지 않음', r.status === 200 && imp.courses.find((x) => x.id === 'imp-seq')?.sequential === 1 && imp.lessons.find((x) => x.id === 'imp-seq-1')?.captions === 'https://example.com/ko.vtt' && imp.courses.find((x) => x.id === 'imp-seq')?.title.includes('예전 파일'));
  r = await A.call('content_import', { data: { courses: [], assignments: [{ id: 'imp-orphan', course_id: 'no-such-course', title: '고아 과제' }] } });
  check('콘텐츠 가져오기: 없는 과정의 과제 400', r.status === 400, r.json.error);
  r = await A.call('content_import', { data: { courses: [{ id: 'imp-blank', title: ' ' }] } });
  check('콘텐츠 가져오기: 제목 없는 과정 400', r.status === 400);
  await A.call('course_delete', { id: 'imp-seq' });
  r = await A.call('settings', { banner_link: '//evil.example.com' });
  check('배너 링크 //외부주소 거부', r.status === 400);
  r = await fetch(BASE + '/');
  check('HSTS 헤더', (r.headers.get('strict-transport-security') || '').includes('max-age='));

  // 정리: 점검용 계정 삭제
  for (const u of (await A.get()).json.users.filter((x) => [MGR.email, inv, `pii2-${stampNow}@test.local`].includes(x.email))) await A.call('member_delete', { id: u.id });
}

// ── v6 점검: 체험 관리자의 남의 콘텐츠 관리 차단, 문제 없는 강의, 입력 검증
{
  // 실제 최고 관리자가 남긴 질문·게시글·댓글
  await A.call('question', { lessonId: 'start-1', body: 'v6 관리자 질문', isPublic: true });
  const q6 = (await A.get()).json.messages.find((m) => m.body === 'v6 관리자 질문');
  r = await A.call('post', { title: 'v6 관리자 글', body: '본문', category: '자유' });
  const p6 = r.json.id;
  await A.call('comment', { postId: p6, body: 'v6 관리자 댓글' });
  const c6 = (await A.get('?post=' + p6)).json.comments?.[0];
  r = await D.call('question_delete', { id: q6?.id });
  check('체험 관리자: 남의 질문 삭제 차단', r.status === 403);
  r = await D.call('post_delete', { id: p6 });
  check('체험 관리자: 남의 게시글 삭제 차단', r.status === 403);
  r = await D.call('post', { id: p6, title: '변조', body: '변조', category: '자유' });
  check('체험 관리자: 남의 게시글 수정 차단', r.status === 403);
  r = await D.call('comment_delete', { id: c6?.id });
  check('체험 관리자: 남의 댓글 삭제 차단', r.status === 403);
  r = await D.call('post_update', { id: p6, pinned: 1 });
  check('체험 관리자: 게시글 고정 차단', r.status === 403);
  r = await D.call('post', { title: '체험 공지', body: '본문', category: '공지' });
  check('체험 관리자: 라운지 공지 작성 차단', r.status === 403);
  r = await A.call('post_update', { id: 'no-such-post', pinned: 1 });
  check('없는 게시글 고정 404', r.status === 404);
  await A.call('question_delete', { id: q6?.id }); await A.call('post_delete', { id: p6 });

  // 확인 문제가 없는 강의: 영상은 기준 시청률만 채우면, 읽기 강의는 완료 버튼으로 완료
  r = await A.call('course', { title: 'v6 문제 없는 과정', category: '입문', level: '입문', image: 9, position: 98, published: 1 });
  const cid = r.json.id;
  check('과정 대표 이미지 번호를 준비된 범위로 보정', (await A.get()).json.courses.find((c) => c.id === cid)?.image === 3);
  r = await A.call('lesson', { course_id: cid, title: 'v6 영상(문제 없음)', duration: 4, position: 1, video: 'https://example.com/v6.mp4', questions: '[]', chapters: '[]' });
  check('문제 없는 강의 저장 허용', r.status === 200, r.json.error);
  r = await A.call('lesson', { course_id: cid, title: 'v6 읽기(문제 없음)', duration: 60, position: 2, video: '', questions: [], chapters: [] });
  const lessons6 = (await A.get()).json.lessons.filter((l) => l.course_id === cid);
  const lv = lessons6.find((l) => l.video), lr = lessons6.find((l) => !l.video);
  await S.call('progress', { lessonId: lv.id, position: 3, delta: 3 });
  await new Promise((res) => setTimeout(res, 1200));
  r = await S.call('progress', { lessonId: lv.id, position: 4, delta: 3 });
  check('문제 없는 영상 강의: 기준 시청률 도달 시 완료', r.json.complete === 1, JSON.stringify(r.json));
  r = await S.call('quiz', { lessonId: lr.id, answers: [] });
  check('문제 없는 읽기 강의: 완료 처리', r.status === 200 && r.json.passed === true);
  const sp = (await S.get()).json;
  check('두 강의 모두 완료 → 수료증 발급', sp.progress.filter((p) => [lv.id, lr.id].includes(p.lesson_id) && p.complete).length === 2 && sp.certificates.some((c) => c.course_id === cid));
  r = await A.call('lesson', { course_id: cid, title: 'v6 빈 보기', duration: 60, position: 3, questions: [{ question: '문제', options: ['가', ' '], answer: 0 }] });
  check('빈 보기가 있는 확인 문제 400', r.status === 400);
  r = await A.call('lesson', { course_id: cid, title: 'v6 빈 문제', duration: 60, position: 3, questions: [{ question: ' ', options: ['가', '나'], answer: 0 }] });
  check('내용 없는 확인 문제 400', r.status === 400);
  await A.call('course_delete', { id: cid });
}

// ── v6.1: 방문자 IP 판별과 공유 IP 완화
{
  const W = (h) => fetch(BASE + '/api/edu?netcheck=1', { headers: { cookie: jar.admin, ...h } }).then((r) => r.json());
  let j = await W({ 'cf-connecting-ip': '203.0.113.7' });
  check('IP 진단: CF-Connecting-IP 우선', j.ip === '203.0.113.7' && j.source === 'cf-connecting-ip', JSON.stringify(j));
  j = await W({ 'cf-connecting-ip': '2a06:98c0:3600::103', 'x-real-ip': '198.51.100.9' });
  check('IP 진단: Worker 출발 주소면 플랫폼 헤더(X-Real-IP) 사용', j.ip === '198.51.100.9' && j.source === 'x-real-ip', JSON.stringify(j));
  j = await W({ 'cf-connecting-ip': '2a06:98c0:3600::103' });
  check('IP 진단: 방문자 구분 불가 → 공유 프록시로 판단, 제한 배수 최대', j.source === 'worker-egress' && j.factor === 10, JSON.stringify(j));
  r = await S.get('?netcheck=1');
  check('IP 진단은 최고 관리자 전용', r.status === 403);
  r = await D.get('?netcheck=1');
  check('IP 진단: 체험 관리자 차단', r.status === 403);
  // 같은 IP에서 여러 회원이 로그인하면 IP 단위 제한이 늘어난다
  const ip = '192.0.2.' + (Date.now() % 200 + 20);
  const H = { 'Content-Type': 'application/json', 'cf-connecting-ip': ip };
  const created = [];
  for (let i = 0; i < 3; i++) {
    const em = `shared-${Date.now()}-${i}@test.local`;
    await fetch(BASE + '/api/edu', { method: 'POST', headers: H, body: JSON.stringify({ action: 'register', name: '공유' + i, email: em, password: 'sharedpass123', agree: true }) });
    const u = (await A.get()).json.users.find((x) => x.email === em);
    await A.call('member', { id: u.id, status: 'active' }); created.push(u.id);
    await fetch(BASE + '/api/edu', { method: 'POST', headers: H, body: JSON.stringify({ action: 'login', email: em, password: 'sharedpass123' }) });
  }
  j = await W({ 'cf-connecting-ip': ip });
  check('같은 IP에서 로그인한 회원 수만큼 제한 배수 증가', j.peers === 3 && j.factor === 3, JSON.stringify(j));
  // 실패 61회(기본 IP 한도 60 초과)에도 공유 IP 배수 덕분에 다른 회원은 로그인 가능
  for (let i = 0; i < 61; i++) await fetch(BASE + '/api/edu', { method: 'POST', headers: H, body: JSON.stringify({ action: 'login', email: `nobody${i}@test.local`, password: 'wrongpass' }) });
  const okLogin = await fetch(BASE + '/api/edu', { method: 'POST', headers: H, body: JSON.stringify({ action: 'login', email: (await A.get()).json.users.find((x) => x.id === created[0]).email, password: 'sharedpass123' }) });
  check('공유 IP: 기본 한도를 넘는 실패가 있어도 다른 회원 로그인 가능', okLogin.status === 200, String(okLogin.status));
  const solo = '192.0.2.' + (Date.now() % 10 + 5);
  const HS = { 'Content-Type': 'application/json', 'cf-connecting-ip': solo };
  for (let i = 0; i < 60; i++) await fetch(BASE + '/api/edu', { method: 'POST', headers: HS, body: JSON.stringify({ action: 'login', email: `solo${i}@test.local`, password: 'wrongpass' }) });
  const blocked = await fetch(BASE + '/api/edu', { method: 'POST', headers: HS, body: JSON.stringify({ action: 'login', email: 'solo-x@test.local', password: 'wrongpass' }) });
  check('단독 IP: 실패 60회 후 IP 제한 유지', blocked.status === 429, String(blocked.status));
  for (const id of created) await A.call('member_delete', { id });
}

// ── 동시 요청·경계값
{ const cid = (await A.get()).json.courses[0].id;
  const U = [];
  for (let i = 0; i < 4; i++) {
    const inv = await A.call('invite', { name: '동시' + i, email: `race${i}-${Date.now()}@test.com` });
    const c = client('race' + i); c.uid = inv.json.userId;
    await c.call('reset', { token: inv.json.link.split('/reset/')[1], password: 'racepass12345' });
    U.push(c);
  }
  const evR = (await A.call('event', { title: '정원 1명', starts: '2099-12-01T10:00', capacity: 1, notify: false })).json.id;
  let rs = await Promise.all(U.map((u) => u.call('rsvp', { eventId: evR })));
  let going = (await A.get()).json.events.find((e) => e.id === evR).going;
  check('정원 1명 일정에 4명 동시 신청 → 1명만', rs.filter((x) => x.status === 200).length === 1 && going === 1, rs.map((x) => x.status).join());
  await A.call('event_delete', { id: evR });

  const pid = (await U[0].call('post', { title: '동시 공감', body: '본문', category: '자유' })).json.id;
  rs = await Promise.all(Array.from({ length: 6 }, () => U[1].call('like', { id: pid })));
  check('공감 연속 클릭에 서버 오류 없음', rs.every((x) => x.status === 200), rs.map((x) => x.status).join());
  await A.call('post_delete', { id: pid });

  await A.call('assignment', { courseId: cid, title: '동시 제출 점검', published: 1 });
  const aid = (await A.get()).json.assignments.find((a) => a.title === '동시 제출 점검').id;
  rs = await Promise.all(Array.from({ length: 5 }, () => U[1].call('submit', { assignmentId: aid, body: '제출' })));
  const rows = (await A.get()).json.submissions.filter((x) => x.assignment_id === aid).length;
  check('과제 동시 제출 → 제출물 1건', rs.every((x) => x.status === 200) && rows === 1, `${rs.map((x) => x.status).join()} · ${rows}건`);
  await A.call('assignment_delete', { id: aid });

  // 노트·책갈피를 저장하며 시청해도 시청 시간이 깎이지 않는다
  const L = (await A.get()).json.lessons.find((l) => l.course_id === cid && l.duration > 60);
  let w = (await U[2].call('progress', { lessonId: L.id, position: 5, delta: 5 })).json.watched;
  for (let i = 0; i < 2; i++) {
    await new Promise((ok) => setTimeout(ok, 3000));
    await U[2].call('note', { lessonId: L.id, note: 'n' + i });
    await U[2].call('bookmark', { lessonId: L.id });
    await U[2].call('progress', { lessonId: L.id, position: 5, delta: 0 });
    w = (await U[2].call('progress', { lessonId: L.id, position: 5, delta: 5 })).json.watched;
  }
  check('노트·책갈피·챕터 이동을 해도 시청 시간 유지', w >= 13 && w < 13.5, String(w));
  w = (await U[2].call('progress', { lessonId: L.id, position: 5, delta: 15 })).json.watched;
  check('시청 시간 부풀리기 제한 유지', w < 18, String(w));

  // 확인 문제가 없는 강의
  const nl = (await A.call('lesson', { course_id: cid, title: '문제 없는 강의', duration: 60, video: '', questions: '[]', chapters: '[]', position: 99 })).json.id
    || (await A.get()).json.lessons.find((l) => l.title === '문제 없는 강의').id;
  r = await U[3].call('quiz', { lessonId: nl, answers: [] });
  const np = (await U[3].get()).json.progress.find((p) => p.lesson_id === nl);
  check('문제 없는 강의 완료: 완료되지만 응시·점수로 집계 안 함', r.status === 200 && np.complete === 1 && np.attempts === 0 && np.best_score === null && !(await A.get()).json.quizStats[nl], JSON.stringify([r.status, np.complete, np.attempts, np.best_score]));
  await A.call('lesson_delete', { id: nl });

  // 잘못된 가져오기 파일은 이유를 알려준다
  const bad = [
    await A.call('lessons_import', { course_id: cid, items: [null] }),
    await A.call('content_import', { data: { courses: [null] } }),
    await A.call('content_import', { data: { courses: [], lessons: 'abc' } }),
    await A.call('content_import', { data: { courses: [], faqs: [null] } }),
    await A.call('content_import', { data: { courses: [], paths: [{ description: 'x' }] } }),
    await A.call('lessons_import', { course_id: cid, items: Array.from({ length: 101 }, (_, i) => ({ title: 't' + i })) }),
  ];
  check('형식이 잘못된 가져오기 → 400 안내', bad.every((x) => x.status === 400), bad.map((x) => x.status).join());
  r = await A.call('member', { id: 'no-such-user', status: 'active' });
  check('없는 회원 상태 변경 → 400', r.status === 400, String(r.status));

  // 진행 중인 일정(종료 시각 없음 → 시작 후 1시간까지)은 늦게라도 신청할 수 있다
  const kstAt = (min) => new Date(Date.now() + 9 * 3600000 + min * 60000).toISOString().slice(0, 16);
  const mk = async (d) => (await A.call('event', { title: '진행 점검', notify: false, ...d })).json.id;
  const evs = [await mk({ starts: kstAt(-10) }), await mk({ starts: kstAt(-70) }), await mk({ starts: kstAt(-90), ends: kstAt(-10) })];
  const late = []; for (const e of evs) late.push((await U[0].call('rsvp', { eventId: e })).status);
  check('시작 10분 뒤 참석 신청 가능 · 끝난 일정은 불가', late.join() === '200,400,400', late.join());
  for (const e of evs) await A.call('event_delete', { id: e });

  // 과정 복제: 첨부 자료도 복제되고, 한쪽을 지워도 다른 쪽 파일은 남는다
  await fetch(`${BASE}/api/upload?lessonId=${L.id}&kind=file&name=dup.txt`, { method: 'POST', headers: { 'Content-Type': 'text/plain', cookie: jar.admin }, body: 'hello-file' });
  const dup = (await A.call('course_duplicate', { id: cid })).json.id;
  const gd = (await A.get()).json, dupLessons = new Set(gd.lessons.filter((l) => l.course_id === dup).map((l) => l.id));
  const copy = gd.lessonFiles.find((f) => dupLessons.has(f.lesson_id) && f.name === 'dup.txt'), orig = gd.lessonFiles.find((f) => f.lesson_id === L.id && f.name === 'dup.txt');
  const file = (f, h = {}) => fetch(BASE + '/api/media/' + f?.id, { headers: { cookie: jar.admin, ...h } });
  check('과정 복제: 첨부 자료도 복제', !!copy && (await (await file(copy)).text()) === 'hello-file');
  const tail = await file(orig, { range: 'bytes=-4' });
  check('파일 끝부분 요청(bytes=-4)', tail.status === 206 && (await tail.text()) === 'file', String(tail.status));
  await A.call('course_delete', { id: dup });
  check('복제본을 지워도 원본 첨부 자료 유지', (await file(orig)).status === 200);
  await A.call('lesson_file_delete', { id: orig.id });
  r = await fetch(BASE + '/api/auth/kakao/callback?error=access_denied&state=x', { redirect: 'manual' });
  check('소셜 로그인 취소 → 취소 안내', /oauth=cancelled/.test(r.headers.get('location') || ''));

  // 비공개 과정
  const pc = (await A.call('course', { title: '비공개 점검 과정', published: 0 })).json.id || (await A.get()).json.courses.find((c) => c.title === '비공개 점검 과정').id;
  await A.call('lesson', { course_id: pc, title: '비공개 강의', duration: 60, video: '', questions: '[]', chapters: '[]', position: 1 });
  const pl = (await A.get()).json.lessons.find((l) => l.course_id === pc).id;
  r = await U[0].call('question', { lessonId: pl, body: '질문' });
  check('교육생은 비공개 강의에 질문 불가', r.status === 404, String(r.status));
  await A.call('course', { id: pc, title: '비공개 점검 과정', published: 1 });
  await U[0].call('quiz', { lessonId: pl, answers: [] });
  await U[0].call('review', { courseId: pc, rating: 5, body: '좋아요' });
  const seen = (await X.get()).json.reviews.some((v) => v.course_id === pc);
  await A.call('course', { id: pc, title: '비공개 점검 과정', published: 0 });
  check('비공개로 돌린 과정의 후기는 공개 화면에서 제외', seen && !(await X.get()).json.reviews.some((v) => v.course_id === pc), String(seen));
  await A.call('course_delete', { id: pc });
  for (const u of U) await A.call('member_delete', { id: u.uid }); }

// ── 정리
await A.call('event_delete', { id: evId });
await S.call('post_delete', { id: postId });
await S.call('progress_reset', { courseId: data.lessons[0].course_id });
const afterReset = (await S.get()).json.progress.filter((p) => data.lessons.some((l) => l.id === p.lesson_id && l.course_id === data.lessons[0].course_id));
check('진도 초기화(시청·점수·응시 횟수 0)', afterReset.every((p) => p.watched === 0 && p.attempts === 0 && p.best_score === null));

// ── 로그인 후 본인 확인(현재 비밀번호) 반복 실패 제한 — 계정별 15분 8회
{ const P = client('pwcheck');
  const inv = await A.call('invite', { name: '확인제한', email: `pw-${Date.now()}@test.com` });
  await P.call('reset', { token: inv.json.link.split('/reset/')[1], password: 'checkpass12345' });
  let st = 0;
  for (let i = 0; i < 8; i++) st = (await P.call('password', { currentPassword: 'wrong-' + i, newPassword: 'checkpass67890', confirmPassword: 'checkpass67890' })).status;
  r = await P.call('password', { currentPassword: 'checkpass12345', newPassword: 'checkpass67890', confirmPassword: 'checkpass67890' });
  check('현재 비밀번호 8회 실패 후에는 맞는 비밀번호도 429', st === 400 && r.status === 429, `${st}/${r.status}`);
  await A.call('member_delete', { id: inv.json.userId }); }

// ── 레이트리밋 (같은 IP 의 다른 테스트에 영향을 주므로 SMOKE_RATELIMIT=1 일 때만)
if (process.env.SMOKE_RATELIMIT === '1') {
  let last = 0;
  const em = `rl-${Date.now()}@x.com`;
  for (let i = 0; i < 11; i++) last = (await X.call('login', { email: em, password: 'bad' })).status;
  check('같은 이메일 11회 실패 → 429', last === 429);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
