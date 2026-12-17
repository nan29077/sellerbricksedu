/**
 * 핵심 흐름 브라우저 점검: 가입(UI) → 관리자 승인(UI) → 순차 학습 → 퀴즈 오답·정답 → 문제 없는 강의 완료
 * → 과제 제출(UI) → 관리자 검토(UI) → 수료증·알림, 강의 편집기 숨은 탭, 라운지 글 수정 반영, 빈 과정 상세.
 * 사용: corepack pnpm start 후 node scripts/smoke-test.mjs(관리자 생성) → 프로젝트 밖 폴더에 playwright 를 설치하고
 *       이 파일을 복사해 node flow-sim.mjs (PW_CHROME 으로 크롬 경로 지정 가능). 실패가 있으면 종료 코드 1.
 */
import { chromium } from 'playwright';
const B = process.env.BASE || 'http://127.0.0.1:3040';
const b = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {});
const ok = [], bad = [], errs = [];
const pass = (m) => ok.push(m), fail = (m) => bad.push(m);
const t = (ms) => new Promise(r => setTimeout(r, ms));
const watch = (p, tag) => { p.on('pageerror', e => errs.push(`[${tag}] ${e.message}`)); p.on('response', r => { if (r.status() >= 500) errs.push(`[${tag}] ${r.status()} ${r.url()}`); }); };
const ADMIN = { email: 'smoke-admin@test.local', password: 'smokeadmin1234' };
async function api(ctx, action, extra = {}) { const r = await ctx.request.post(B + '/api/edu', { data: { action, ...extra } }); return { status: r.status(), json: await r.json().catch(() => ({})) }; }
const toastText = async (p) => (await p.locator('.toast').last().textContent({ timeout: 3000 }).catch(() => '')) || '';

const actx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
await api(actx, 'login', ADMIN);
const ap = await actx.newPage(); watch(ap, 'admin');
// 준비: 과정 + 읽기 강의 2개 + 과제(수료 조건)
let r = await api(actx, 'course', { title: '흐름 점검 과정', category: '입문', level: '입문', image: 2, position: 97, published: 1, require_assignments: 1, sequential: 1, objectives: '흐름 점검' });
const cid = r.json.id;
await api(actx, 'lesson', { course_id: cid, title: '흐름 1강', duration: 60, position: 1, questions: [{ question: '1+1?', options: ['1', '2'], answer: 1, explanation: '2입니다' }] });
await api(actx, 'lesson', { course_id: cid, title: '흐름 2강', duration: 60, position: 2, questions: [] });
await api(actx, 'assignment', { title: '흐름 과제', description: '한 줄 회고를 적어주세요.', courseId: cid, position: 1, published: 1 });
let data = await (await actx.request.get(B + '/api/edu')).json();
const [l1, l2] = data.lessons.filter(l => l.course_id === cid).sort((a, b) => a.position - b.position);

// 1) 가입(UI) → 관리자 승인(UI)
const email = `flow-${Date.now()}@test.com`;
const sctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
const sp = await sctx.newPage(); watch(sp, 'student');
await sp.goto(B + '/login?mode=register', { waitUntil: 'networkidle' });
await sp.fill('input[autocomplete=name]', '흐름셀러'); await sp.fill('input[type=email]', email); await sp.fill('input[type=password]', 'flowpass1234');
await sp.locator('.consent-all input').check();
await sp.getByRole('button', { name: '교육 가입 신청' }).last().click(); await t(800);
await ap.goto(B + '/admin/members?status=pending', { waitUntil: 'networkidle' }); await t(500);
const card = ap.locator('.member-card, .panel').filter({ hasText: email }).first();
const approve = card.getByRole('button', { name: '승인' });
if (await approve.count()) { await approve.first().click(); await t(800); pass('관리자: 교육생 관리 화면에서 승인 버튼'); } else fail('승인 버튼 없음');
data = await (await actx.request.get(B + '/api/edu')).json();
data.users.find(u => u.email === email)?.status === 'active' ? pass('승인 반영') : fail('승인 미반영');

// 2) 로그인 → 순차 잠금 확인 → 1강 퀴즈(오답→정답) → 2강(문제 없음) 완료
await sp.goto(B + '/login', { waitUntil: 'networkidle' });
await sp.fill('input[type=email]', email); await sp.fill('input[type=password]', 'flowpass1234');
await sp.getByRole('button', { name: '이메일로 로그인' }).click(); await sp.waitForURL('**/learn', { timeout: 8000 }).catch(() => {});
await sp.goto(B + '/lesson/' + l2.id, { waitUntil: 'networkidle' }); await t(400);
(await sp.locator('text=이전 강의를 먼저 완료해 주세요').count()) ? pass('순차 학습: 2강 잠금 표시') : fail('순차 잠금 표시 없음');
await sp.goto(B + '/lesson/' + l1.id, { waitUntil: 'networkidle' }); await t(400);
await sp.locator('.quiz-option', { hasText: /^1$/ }).first().click();
await sp.getByRole('button', { name: '확인 문제 제출' }).click(); await t(800);
(await sp.locator('.quiz-total').textContent() || '').includes('0점') ? pass('오답 제출 0점') : fail('오답 결과 이상');
await sp.locator('.quiz-option', { hasText: /^2$/ }).first().click();
await sp.getByRole('button', { name: /확인 문제 제출|다시 제출/ }).click(); await t(900);
(await sp.locator('.quiz-total').textContent() || '').includes('100점') ? pass('정답 제출 100점·완료') : fail('정답 결과 이상');
await sp.goto(B + '/lesson/' + l2.id, { waitUntil: 'networkidle' }); await t(400);
(await sp.locator('text=학습을 마무리해 볼까요?').count()) ? pass('문제 없는 강의 안내 문구') : fail('문제 없는 강의 문구 없음');
await sp.getByRole('button', { name: '학습 완료하기' }).click(); await t(900);
(await sp.locator('.quiz-total').textContent().catch(() => '') || '').includes('학습 완료') ? pass('문제 없는 강의 완료') : fail('문제 없는 강의 완료 실패');
data = await (await sctx.request.get(B + '/api/edu')).json();
data.certificates.some(c => c.course_id === cid) ? fail('과제 통과 전에 수료증 발급됨') : pass('과제 통과 전 수료증 미발급(수료 조건)');

// 3) 과제 제출(UI) → 관리자 검토(UI) → 수료증
await sp.goto(B + '/learn/assignments', { waitUntil: 'networkidle' }); await t(400);
const acard = sp.locator('.assignment-card').filter({ hasText: '흐름 과제' }).first();
await acard.getByRole('button', { name: /제출하기|과제 제출/ }).first().click(); await t(200);
await acard.locator('textarea').fill('첫 방송 회고: 오프닝을 더 짧게.');
await acard.getByRole('button', { name: '제출하기' }).click(); await t(900);
(await acard.textContent() || '').includes('검토 중') ? pass('과제 제출 → 검토 중 표시') : fail('과제 제출 상태 이상: ' + (await acard.textContent()).slice(0, 300) + ' | toast=' + await toastText(sp));
await ap.goto(B + '/admin/assignments', { waitUntil: 'networkidle' }); await t(500);
const tabs = ap.locator('.tabs button', { hasText: '검토 대기' }); if (await tabs.count()) await tabs.first().click();
await t(300);
const sub = ap.locator('.assignment-card').filter({ hasText: '흐름셀러' }).filter({ hasText: '흐름 과제' }).first();
await sub.getByRole('button', { name: '검토하기' }).click(); await t(300);
await ap.locator('.modal textarea').first().fill('좋아요. 통과입니다.');
await ap.locator('.modal').getByRole('button', { name: /저장|검토 완료|완료/ }).last().click(); await t(1000);
data = await (await sctx.request.get(B + '/api/edu')).json();
data.submissions.find(s => s.user_id === data.user.id)?.status === 'passed' ? pass('관리자 검토 → 통과') : fail('검토 결과 미반영');
data.certificates.some(c => c.course_id === cid) ? pass('과제 통과 후 수료증 자동 발급') : fail('수료증 미발급');
await sp.goto(B + '/learn/certificates', { waitUntil: 'networkidle' }); await t(500);
(await sp.locator('body').textContent() || '').includes('흐름 점검 과정') ? pass('수료증 화면 표시') : fail('수료증 화면 미표시');
const notifCount = data.notifications.filter(n => /과제|수료/.test(n.title)).length;
notifCount >= 2 ? pass(`교육생 알림 수신(${notifCount}건: 과제 피드백·수료)`) : fail('알림 부족 ' + notifCount);

// 4) 강의 편집기: 숨은 탭에서 저장 시 기본 정보 탭으로 이동
await ap.goto(B + '/admin/videos?course=' + cid, { waitUntil: 'networkidle' }); await t(400);
await ap.getByRole('button', { name: '이 과정에 강의 추가' }).first().click(); await t(300);
await ap.locator('.modal [role=tab]', { hasText: '확인 문제' }).click(); await t(150);
await ap.locator('.modal').getByRole('button', { name: /^저장/ }).last().click(); await t(400);
(await ap.locator('.modal [role=tab][aria-selected=true]').textContent() || '').includes('기본 정보') ? pass('숨은 탭 필수 입력 → 기본 정보 탭 자동 이동') : fail('숨은 탭 저장 시 탭 이동 없음');
await ap.keyboard.press('Escape'); await t(200); const conf = ap.locator('.confirm-modal button.danger'); if (await conf.count()) await conf.click();

// 5) 라운지 글 수정 → 상세 즉시 반영
await sp.goto(B + '/learn/lounge', { waitUntil: 'networkidle' });
r = await api(sctx, 'post', { title: '흐름 글', body: '원래 내용', category: '자유' });
await sp.goto(B + '/learn/lounge/' + r.json.id, { waitUntil: 'networkidle' }); await t(400);
await sp.getByRole('button', { name: '수정' }).click(); await t(200);
await sp.locator('.modal textarea').first().fill('수정된 내용');
await sp.locator('.modal').getByRole('button', { name: /저장|등록/ }).last().click(); await t(1200);
(await sp.locator('.post-body').textContent() || '').includes('수정된 내용') ? pass('게시글 수정 후 상세 즉시 반영') : fail('게시글 수정 후 상세 미반영: ' + await sp.locator('.post-body').textContent());
await api(sctx, 'post_delete', { id: r.json.id });

// 6) 강의 없는 과정 상세
r = await api(actx, 'course', { title: '빈 과정', category: '입문', level: '입문', image: 1, position: 96, published: 1 });
await sp.goto(B + '/course/' + r.json.id, { waitUntil: 'networkidle' }); await t(300);
(await sp.getByRole('button', { name: '강의 준비 중' }).isDisabled().catch(() => false)) ? pass('강의 없는 과정: 시작 버튼 비활성') : fail('빈 과정 버튼 처리 없음');
await api(actx, 'course_delete', { id: r.json.id });

// 정리
await api(actx, 'course_delete', { id: cid });
data = await (await actx.request.get(B + '/api/edu')).json();
for (const u of data.users.filter(u => u.email === email)) await api(actx, 'member_delete', { id: u.id });
console.log('PASS ' + ok.length + '\n' + ok.map(x => '  ✓ ' + x).join('\n'));
console.log('FAIL ' + bad.length + '\n' + bad.map(x => '  ✗ ' + x).join('\n'));
console.log(errs.length ? 'ERRORS\n' + [...new Set(errs)].join('\n') : 'NO PAGE ERRORS');
await b.close();

if (bad.length || errs.length) process.exit(1);
