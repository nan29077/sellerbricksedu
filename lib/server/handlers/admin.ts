import { first, all, run, batch, stmt, now, uid, chunks, bucket, HttpError } from '../db';
import { out, str, num, bool, canonicalOrigin } from '../http';
import { SETTING_DEFAULTS, setSetting, envManaged, mailReady } from '../settings';
import { notify, logActivity } from '../notify';
import { isDemo } from '../auth';
import { sendMailBatch } from '../mail';
import { maybeIssueCertificate, reconcileCertificates, eventEnded } from './learning';
import type { AuthedCtx } from './types';

/** 대상 id 목록 — 문자열만, 중복 제거, 한 번에 최대 1000명 */
const ids = (v: unknown, single?: unknown): string[] => Array.from(new Set((Array.isArray(v) ? v : [single]).filter((x) => typeof x === 'string' && x).map((x) => String(x).slice(0, 100)))).slice(0, 1000);
const VIDEO_URL = (v: string) => !v || v === '/sample-intro.mp4' || v.startsWith('/api/media/') || /^https:\/\/[^\s]+$/.test(v);

/** 더 이상 어떤 강의도 참조하지 않는 업로드 파일(영상·자막)을 R2 에서 지운다 — 과정 복제로 공유된 파일 보호 */
export async function releaseMedia(url: string | null | undefined) {
  if (!url || !url.startsWith('/api/media/')) return;
  const used = await first('SELECT 1 FROM lessons WHERE video=? OR captions=? LIMIT 1', url, url);
  if (used) return;
  try { await bucket()?.delete(url.slice('/api/media/'.length)); } catch (e) { console.warn('media delete failed', e); }
}

/** 초대·비밀번호 설정 링크 (메일로 보냈으면 kind=invite_mail → 설정 완료 시 이메일 인증으로 간주) */
async function inviteToken(userId: string, kind: 'invite' | 'invite_mail') {
  const token = uid() + uid();
  await batch([stmt('DELETE FROM password_resets WHERE user_id=?', userId), stmt('INSERT INTO password_resets (token,user_id,expires,created,kind) VALUES (?,?,?,?,?)', token, userId, Date.now() + 7 * 86400000, now(), kind)]);
  return token;
}
function inviteMail(site: string, origin: string, name: string, token: string) {
  return { subject: `[${site}] 교육 계정이 준비되었습니다`, text: `${name}님, ${site} 교육 계정이 만들어졌습니다.\n아래 링크에서 7일 안에 비밀번호를 설정하고 학습을 시작하세요.\n\n${origin}/reset/${token}\n\n문의가 있으면 이 메일에 회신하거나 운영팀에 연락해 주세요.` };
}

import { CATEGORY_META, LEVELS } from '../../constants';
const CATEGORIES = CATEGORY_META.map((c) => c.name);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 과정 대표 이미지 번호 — 준비된 배너(1~3)만 */
const bannerIndex = (v: unknown) => Math.min(3, Math.max(1, Math.round(num(v, 1)) || 1));

// ───────── 기수 ─────────
export async function cohort({ body }: AuthedCtx) {
  const name = str(body.name, 60);
  if (!name) throw new HttpError(400, '기수명을 입력해 주세요.');
  const starts = str(body.starts, 10), ends = str(body.ends, 10);
  if ((starts && !DAY.test(starts)) || (ends && !DAY.test(ends))) throw new HttpError(400, '교육 기간의 날짜 형식을 확인해 주세요.');
  if (starts && ends && starts > ends) throw new HttpError(400, '종료일은 시작일 이후로 설정해 주세요.');
  if (!['recruiting', 'active', 'completed'].includes(body.status)) throw new HttpError(400, '기수 상태를 확인해 주세요.');
  await run(
    'INSERT INTO cohorts (id,name,starts,ends,description,status) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,starts=excluded.starts,ends=excluded.ends,description=excluded.description,status=excluded.status',
    body.id ? str(body.id, 100) : uid(), name, starts, ends, str(body.description, 1000), body.status,
  );
  return out({ ok: true });
}
export async function cohortDelete({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  // 기수에 묶인 공지·일정은 전체 대상으로 전환 (사라지거나 관리자만 보이는 일 방지)
  await batch([stmt('DELETE FROM memberships WHERE cohort_id=?', id), stmt('UPDATE announcements SET cohort_id=NULL WHERE cohort_id=?', id), stmt('UPDATE events SET cohort_id=NULL WHERE cohort_id=?', id), stmt('DELETE FROM cohorts WHERE id=?', id)]);
  return out({ ok: true });
}
export async function assignCohort({ body }: AuthedCtx) {
  const list = ids(body.userIds, body.userId);
  const cohortId = body.cohortId ? str(body.cohortId, 100) : '';
  if (cohortId && !(await first('SELECT id FROM cohorts WHERE id=?', cohortId))) throw new HttpError(404, '기수를 찾을 수 없습니다.');
  await batch(
    list.map((u) =>
      cohortId
        ? stmt('INSERT INTO memberships (user_id,cohort_id) SELECT id,? FROM users WHERE id=? ON CONFLICT(user_id) DO UPDATE SET cohort_id=excluded.cohort_id', cohortId, u)
        : stmt('DELETE FROM memberships WHERE user_id=?', u),
    ),
  );
  return out({ ok: true });
}

// ───────── 교육생 ─────────
export async function member({ body, user }: AuthedCtx) {
  const targets = ids(body.ids, body.id);
  if (!targets.length) throw new HttpError(400, '대상을 선택해 주세요.');
  if (targets.includes(user.id)) throw new HttpError(400, '현재 관리자 계정은 변경할 수 없습니다.');
  if (body.status) {
    if (!['active', 'pending', 'suspended'].includes(body.status)) throw new HttpError(400, '잘못된 상태입니다.');
    const before = (await Promise.all(chunks(targets).map((part) => all<any>(`SELECT id,status,role FROM users WHERE id IN (${part.map(() => '?').join(',')})`, ...part)))).flat().filter((u) => u.role === 'student');
    if (!before.length) throw new HttpError(400, '상태를 바꿀 교육생이 없습니다. 운영진의 상태는 바꿀 수 없어요.');
    await batch(before.map(({ id }) => stmt("UPDATE users SET status=? WHERE id=? AND role='student'", body.status, id)));
    const approved = before.filter((u) => u.status === 'pending' && body.status === 'active').map((u) => u.id);
    if (approved.length) await notify(approved, 'approval', '교육 계정이 승인되었습니다', '지금 바로 나의 강의실에서 학습을 시작하세요.', '/learn');
    await logActivity(user.id, 'member_status', `${before.length}명 → ${body.status}`);
  }
  if (body.role) {
    if (!['student', 'admin', 'manager'].includes(body.role)) throw new HttpError(400, '잘못된 역할입니다.');
    if (targets.length > 90) throw new HttpError(400, '역할 변경은 한 번에 90명까지 할 수 있어요.');
    if (body.role !== 'admin') {
      const left = await first<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE role='admin' AND status='active' AND id NOT LIKE 'demo-%' AND id NOT IN (${targets.map(() => '?').join(',')})`, ...targets);
      const touchesAdmin = await first(`SELECT 1 FROM users WHERE role='admin' AND id NOT LIKE 'demo-%' AND id IN (${targets.map(() => '?').join(',')})`, ...targets);
      if (touchesAdmin && !left?.n) throw new HttpError(400, '마지막 최고 관리자의 역할은 바꿀 수 없습니다.');
    }
    // 승인 대기 회원을 운영진으로 지정하면 바로 로그인할 수 있게 승인까지 함께 처리 (운영진 상태는 교육생 상태 변경 대상이 아님)
    await batch(targets.map((id) => stmt("UPDATE users SET role=?, status=CASE WHEN ?!='student' AND status='pending' THEN 'active' ELSE status END WHERE id=?", body.role, body.role, id)));
    await logActivity(user.id, 'member_role', `${targets.length}명 → ${body.role}`);
  }
  return out({ ok: true });
}
/** 회원과 연관 데이터를 모두 삭제 (관리자 삭제·본인 탈퇴 공용) */
export async function purgeUser(id: string) {
  await run('DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE user_id=?)', id);
  await run('DELETE FROM post_likes WHERE post_id IN (SELECT id FROM posts WHERE user_id=?)', id);
  await batch(['sessions:user_id', 'user_profiles:user_id', 'progress:user_id', 'lesson_notes:user_id', 'learning_days:user_id', 'memberships:user_id', 'channels:user_id', 'channel_visits:user_id', 'channel_visits:target_id', 'notifications:user_id', 'submissions:user_id', 'reviews:user_id', 'question_votes:user_id', 'oauth_accounts:user_id', 'password_resets:user_id', 'email_verifications:user_id', 'mfa_challenges:user_id', 'certificates:user_id', 'messages:user_id', 'activity_log:user_id', 'quiz_attempts:user_id', 'event_rsvps:user_id', 'announcement_reads:user_id', 'comments:user_id', 'post_likes:user_id', 'posts:user_id', 'users:id'].map((t) => {
    const [table, col] = t.split(':');
    return stmt(`DELETE FROM ${table} WHERE ${col}=?`, id);
  }));
}

export async function memberDelete({ body, user }: AuthedCtx) {
  const id = str(body.id, 100);
  if (id === user.id) throw new HttpError(400, '현재 계정은 삭제할 수 없습니다.');
  const target = await first<any>('SELECT role FROM users WHERE id=?', id);
  if (!target) throw new HttpError(404, '교육생을 찾을 수 없습니다.');
  if (target.role === 'admin' && !id.startsWith('demo-')) {
    const left = await first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND status='active' AND id NOT LIKE 'demo-%' AND id!=?", id);
    if (!left?.n) throw new HttpError(400, '마지막 최고 관리자는 삭제할 수 없습니다.');
  }
  await purgeUser(id);
  await logActivity(user.id, 'member_delete', id);
  return out({ ok: true });
}
/** 관리자가 재설정 링크를 생성해 교육생에게 직접 전달 */
export async function resetLink({ req, body, settings }: AuthedCtx) {
  const id = str(body.userId, 100);
  const u = await first<any>('SELECT id FROM users WHERE id=?', id);
  if (!u) throw new HttpError(404, '교육생을 찾을 수 없습니다.');
  const token = uid() + uid();
  await batch([stmt('DELETE FROM password_resets WHERE user_id=?', id), stmt("INSERT INTO password_resets (token,user_id,expires,created,kind) VALUES (?,?,?,?,'admin')", token, id, Date.now() + 24 * 3600000, now())]);
  return out({ ok: true, link: `${canonicalOrigin(req, settings)}/reset/${token}` });
}
export async function invite({ req, body, settings, user }: AuthedCtx) {
  const email = str(body.email, 200).toLowerCase(), name = str(body.name, 30) || '새 교육생';
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, '이메일을 확인해 주세요.');
  if (await first('SELECT id FROM users WHERE email=?', email)) throw new HttpError(400, '이미 등록된 이메일입니다.');
  const cohortId = body.cohortId ? str(body.cohortId, 100) : '';
  if (cohortId && !(await first('SELECT id FROM cohorts WHERE id=?', cohortId))) throw new HttpError(404, '기수를 찾을 수 없습니다.');
  const id = uid();
  await batch([
    stmt('INSERT INTO users (id,email,name,role,password,status,created) VALUES (?,?,?,?,NULL,?,?)', id, email, name, 'student', 'active', now()),
    stmt('INSERT INTO user_profiles (user_id,avatar) VALUES (?,?)', id, crypto.getRandomValues(new Uint32Array(1))[0] % 30),
    ...(cohortId ? [stmt('INSERT INTO memberships (user_id,cohort_id) VALUES (?,?)', id, cohortId)] : []),
  ]);
  // 메일 설정이 있으면 초대 메일 발송, 없으면 운영진(운영 관리자 포함)에게 설정 링크를 돌려준다 — 새로 만든 계정 전용이라 안전
  const mail = mailReady(settings) && body.sendMail !== false;
  const token = await inviteToken(id, mail ? 'invite_mail' : 'invite');
  const site = settings.site_name || '셀러브릭스 캠퍼스';
  const mailed = mail ? (await sendMailBatch(settings, [{ to: email, ...inviteMail(site, canonicalOrigin(req, settings), name, token) }])) > 0 : false;
  if (mail && !mailed) await run("UPDATE password_resets SET kind='invite' WHERE token=?", token);
  await logActivity(user.id, 'invite', email);
  return out({ ok: true, userId: id, mailed, link: `${canonicalOrigin(req, settings)}/reset/${token}` });
}

/** 교육생별 관리자 메모 */
export async function memo({ body }: AuthedCtx) {
  const id = str(body.userId, 100);
  if (!(await first('SELECT id FROM users WHERE id=?', id))) throw new HttpError(404, '교육생을 찾을 수 없습니다.');
  await run('INSERT INTO user_profiles (user_id,avatar,memo) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET memo=excluded.memo', id, crypto.getRandomValues(new Uint32Array(1))[0] % 30, str(body.memo, 2000));
  return out({ ok: true });
}
/** 학습 독려·안내 알림을 선택 교육생에게 발송 */
export async function nudge({ body, user }: AuthedCtx) {
  const targets = ids(body.ids, body.id);
  const title = str(body.title, 120), text = str(body.body, 500), link = str(body.link, 200) || '/learn';
  if (!targets.length || !title) throw new HttpError(400, '대상과 제목을 입력해 주세요.');
  if (!link.startsWith('/') || link.startsWith('//')) throw new HttpError(400, '링크는 / 로 시작하는 내부 경로여야 합니다.');
  await notify(targets, 'system', title, text, link);
  await logActivity(user.id, 'nudge', `${targets.length}명 · ${title}`);
  return out({ ok: true, count: targets.length });
}

// ───────── 과정 ─────────
export async function course({ body }: AuthedCtx) {
  const title = str(body.title, 120);
  if (!title) throw new HttpError(400, '과정명을 입력해 주세요.');
  const id = body.id ? str(body.id, 100) : uid();
  await run(
    `INSERT INTO courses (id,title,description,category,image,position,published,level,objectives,instructor,sequential,require_assignments) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,category=excluded.category,image=excluded.image,position=excluded.position,published=excluded.published,level=excluded.level,objectives=excluded.objectives,instructor=excluded.instructor,sequential=excluded.sequential,require_assignments=excluded.require_assignments`,
    id, title, str(body.description, 2000), CATEGORIES.includes(body.category) ? body.category : '입문', bannerIndex(body.image), num(body.position, 1) || 1, bool(body.published), LEVELS.includes(body.level) ? body.level : '입문', str(body.objectives, 2000), str(body.instructor, 60), bool(body.sequential), bool(body.require_assignments),
  );
  // 수료 조건을 완화한 경우 이미 조건을 채운 교육생에게 수료증 발급
  if (body.id) await reconcileCertificates(id);
  return out({ ok: true, id });
}
export async function courseDelete({ body, user }: AuthedCtx) {
  const id = str(body.id, 100);
  const lessons = await all<{ id: string; video: string; captions: string }>('SELECT id, video, captions FROM lessons WHERE course_id=?', id);
  const lids = lessons.map((l) => l.id);
  await purgeLessonFiles(lids);
  const perLesson = (table: string) => chunks(lids).map((part) => stmt(`DELETE FROM ${table} WHERE lesson_id IN (${part.map(() => '?').join(',')})`, ...part));
  await batch([
    ...perLesson('progress'), ...perLesson('lesson_notes'), ...perLesson('quiz_attempts'),
    ...chunks(lids).map((part) => stmt(`UPDATE messages SET lesson_id=NULL WHERE lesson_id IN (${part.map(() => '?').join(',')})`, ...part)),
    stmt('DELETE FROM submissions WHERE assignment_id IN (SELECT id FROM assignments WHERE course_id=?)', id),
    stmt('DELETE FROM assignments WHERE course_id=?', id),
    stmt('DELETE FROM reviews WHERE course_id=?', id),
    stmt('DELETE FROM lessons WHERE course_id=?', id),
    stmt('DELETE FROM courses WHERE id=?', id),
  ]);
  for (const l of lessons) { await releaseMedia(l.video); await releaseMedia(l.captions); }
  // 학습 경로에서 삭제된 과정 제거
  const paths = await all<{ id: string; courses: string }>('SELECT id, courses FROM paths WHERE courses LIKE ?', '%' + id + '%');
  for (const p of paths) {
    let list: string[] = [];
    try { list = JSON.parse(p.courses); } catch {}
    await run('UPDATE paths SET courses=? WHERE id=?', JSON.stringify(list.filter((c) => c !== id)), p.id);
  }
  await logActivity(user.id, 'course_delete', id);
  return out({ ok: true });
}
export async function courseDuplicate({ body }: AuthedCtx) {
  const c = await first<any>('SELECT * FROM courses WHERE id=?', str(body.id, 100));
  if (!c) throw new HttpError(404, '과정을 찾을 수 없습니다.');
  const nid = uid();
  const maxPos = await first<{ m: number }>('SELECT COALESCE(MAX(position),0) AS m FROM courses');
  const lessons = await all<any>('SELECT * FROM lessons WHERE course_id=? ORDER BY position', c.id);
  const newId = new Map<string, string>(lessons.map((l) => [l.id, uid()]));
  const files = await all<any>('SELECT lesson_files.* FROM lesson_files JOIN lessons ON lessons.id=lesson_files.lesson_id WHERE lessons.course_id=? ORDER BY lesson_files.created', c.id);
  await batch([
    stmt('INSERT INTO courses (id,title,description,category,image,position,published,level,objectives,instructor,sequential,require_assignments) VALUES (?,?,?,?,?,?,0,?,?,?,?,?)', nid, (c.title + ' (복사본)').slice(0, 120), c.description, c.category, c.image, (maxPos?.m || 0) + 1, c.level, c.objectives, c.instructor, c.sequential || 0, c.require_assignments || 0),
    // 영상·자막 파일은 원본과 공유한다(releaseMedia 가 다른 강의의 참조를 확인한 뒤에만 지운다)
    ...lessons.map((l) => stmt('INSERT INTO lessons (id,course_id,title,summary,duration,position,video,questions,resource,section,chapters,objectives,transcript,preview,captions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', newId.get(l.id)!, nid, l.title, l.summary, l.duration, l.position, l.video, l.questions, l.resource, l.section, l.chapters, l.objectives, l.transcript, l.preview, l.captions || '')),
    // 첨부 자료도 파일은 공유하고 목록만 복제한다(releaseFile 이 마지막 참조가 사라질 때만 지운다)
    ...files.map((f) => stmt('INSERT INTO lesson_files (id,lesson_id,name,key,size,type,created) VALUES (?,?,?,?,?,?,?)', uid(), newId.get(f.lesson_id)!, f.name, f.key, f.size, f.type, now())),
  ]);
  return out({ ok: true, id: nid });
}
export async function reorder({ body }: AuthedCtx) {
  const table = body.table === 'lessons' ? 'lessons' : body.table === 'assignments' ? 'assignments' : 'courses';
  const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === 'string' && x).map((x: string) => x.slice(0, 100)) : [];
  if (!ids.length) throw new HttpError(400, '순서 정보가 없습니다.');
  if (ids.length > 500) throw new HttpError(400, '한 번에 500개까지만 순서를 바꿀 수 있어요.');
  await batch(ids.map((id, i) => stmt(`UPDATE ${table} SET position=? WHERE id=?`, i + 1, id)));
  return out({ ok: true });
}

// ───────── 강의 ─────────
/** 확인 문제 검증 — 빈 배열이면 '문제 없는 강의'(영상은 기준 시청률, 읽기 강의는 완료 버튼으로 완료) */
function parseQuestions(raw: unknown) {
  let qs: any;
  try {
    qs = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw ?? [];
    const filled = (v: unknown) => typeof v === 'string' ? v.trim() !== '' : typeof v === 'number';
    if (!Array.isArray(qs) || qs.length > 50 || qs.some((q: any) => !q || typeof q !== 'object' || !filled(q.question) || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 10 || !q.options.every(filled) || !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length)) throw 0;
  } catch {
    throw new HttpError(400, '확인 문제와 정답을 확인해 주세요. 문제마다 내용, 빈칸 없는 보기 2~10개와 정답이 필요합니다(최대 50문항, 문제가 없으면 []).');
  }
  return qs.map((q: any) => ({ question: str(q.question, 500), options: q.options.map((o: any) => str(o, 300)), answer: q.answer, explanation: str(q.explanation, 1000) }));
}
function parseChapters(raw: unknown, duration: number) {
  let ch: any;
  try {
    ch = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw || [];
    if (!Array.isArray(ch)) throw 0;
  } catch {
    throw new HttpError(400, '챕터 형식을 확인해 주세요.');
  }
  return ch
    .map((c: any) => ({ at: Math.max(0, Math.min(num(c.at), duration)), title: str(c.title, 100) }))
    .filter((c: any) => c.title)
    .sort((a: any, b: any) => a.at - b.at);
}
export async function lesson({ body }: AuthedCtx) {
  const title = str(body.title, 120);
  const courseId = str(body.course_id, 100);
  if (!title || !courseId) throw new HttpError(400, '과정과 영상 제목을 입력해 주세요.');
  if (!(await first('SELECT id FROM courses WHERE id=?', courseId))) throw new HttpError(404, '과정을 찾을 수 없습니다.');
  const video = str(body.video, 1000);
  if (!VIDEO_URL(video)) throw new HttpError(400, 'HTTPS 영상 주소를 입력해 주세요.');
  const captions = str(body.captions, 1000);
  if (captions && !captions.startsWith('/api/media/') && !/^https:\/\/[^\s]+$/.test(captions)) throw new HttpError(400, '자막은 https:// 로 시작하는 VTT 파일 주소여야 합니다.');
  const id = body.id ? str(body.id, 100) : uid();
  const prev = body.id ? await first<{ video: string; captions: string }>('SELECT video, captions FROM lessons WHERE id=?', id) : null;
  const duration = Math.max(1, num(body.duration, 600) || 600);
  const qs = parseQuestions(body.questions);
  const chapters = parseChapters(body.chapters, duration);
  await run(
    `INSERT INTO lessons (id,course_id,title,summary,duration,position,video,questions,resource,section,chapters,objectives,transcript,preview,captions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id,title=excluded.title,summary=excluded.summary,duration=excluded.duration,position=excluded.position,video=excluded.video,questions=excluded.questions,resource=excluded.resource,section=excluded.section,chapters=excluded.chapters,objectives=excluded.objectives,transcript=excluded.transcript,preview=excluded.preview,captions=excluded.captions`,
    id, courseId, title, str(body.summary, 2000), duration, num(body.position, 1) || 1, video, JSON.stringify(qs), str(body.resource, 20000), str(body.section, 60), JSON.stringify(chapters), str(body.objectives, 2000), str(body.transcript, 50000), bool(body.preview), captions,
  );
  if (prev && prev.video !== video) await releaseMedia(prev.video);
  if (prev && prev.captions !== captions) await releaseMedia(prev.captions);
  return out({ ok: true, id });
}
export async function lessonDelete({ body, user }: AuthedCtx) {
  const id = str(body.id, 100);
  const l = await first<{ course_id: string; video: string; captions: string }>('SELECT course_id, video, captions FROM lessons WHERE id=?', id);
  await purgeLessonFiles([id]);
  await batch([stmt('DELETE FROM progress WHERE lesson_id=?', id), stmt('DELETE FROM lesson_notes WHERE lesson_id=?', id), stmt('DELETE FROM quiz_attempts WHERE lesson_id=?', id), stmt('UPDATE messages SET lesson_id=NULL WHERE lesson_id=?', id), stmt('UPDATE assignments SET lesson_id=NULL WHERE lesson_id=?', id), stmt('DELETE FROM lessons WHERE id=?', id)]);
  if (l) {
    await releaseMedia(l.video); await releaseMedia(l.captions);
    // 남은 강의를 모두 마친 교육생에게 빠진 수료증 발급
    await reconcileCertificates(l.course_id);
  }
  await logActivity(user.id, 'lesson_delete', id);
  return out({ ok: true });
}
/** JSON 배열로 강의 일괄 등록 */
/** 가져오기 JSON 의 목록을 확인한다 — 배열이 아니거나 빈 항목(null 등)이 섞이거나 한도를 넘으면 어디가 문제인지 알려준다 */
function importList(v: unknown, label: string, max: number): any[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new HttpError(400, `${label} 목록이 배열 형식이 아닙니다.`);
  if (v.length > max) throw new HttpError(400, `${label}은(는) 한 번에 ${max}개까지 가져올 수 있어요. 나눠서 가져와 주세요.`);
  v.forEach((x, i) => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw new HttpError(400, `${label} ${i + 1}번 항목의 형식을 확인해 주세요.`); });
  return v;
}

export async function lessonsImport({ body }: AuthedCtx) {
  const courseId = str(body.course_id, 100);
  if (!(await first('SELECT id FROM courses WHERE id=?', courseId))) throw new HttpError(404, '과정을 찾을 수 없습니다.');
  let items: any[];
  try {
    items = typeof body.items === 'string' ? JSON.parse(body.items) : body.items;
    if (!Array.isArray(items) || !items.length) throw 0;
  } catch {
    throw new HttpError(400, '강의 목록 JSON 배열을 확인해 주세요.');
  }
  const start = (await first<{ m: number }>('SELECT COALESCE(MAX(position),0) AS m FROM lessons WHERE course_id=?', courseId))?.m || 0;
  const statements = importList(items, '강의', 100).map((it, i) => {
    const title = str(it.title, 120);
    if (!title) throw new HttpError(400, `${i + 1}번째 항목에 제목이 없습니다.`);
    const duration = Math.max(1, num(it.duration, 600) || 600);
    if (!VIDEO_URL(str(it.video, 1000))) throw new HttpError(400, `${i + 1}번째 항목의 영상 주소는 https:// 로 시작해야 합니다.`);
    const qs = it.questions ? parseQuestions(it.questions) : [{ question: `${title}의 핵심 내용은 무엇인가요?`, options: ['강의에서 설명한 핵심 원칙', '관련 없는 내용'], answer: 0, explanation: '강의 내용을 다시 확인해 보세요.' }];
    return stmt('INSERT INTO lessons (id,course_id,title,summary,duration,position,video,questions,resource,section,chapters,objectives) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', uid(), courseId, title, str(it.summary, 2000), duration, start + i + 1, str(it.video, 1000), JSON.stringify(qs), str(it.resource, 20000), str(it.section, 60), JSON.stringify(parseChapters(it.chapters, duration)), str(it.objectives, 2000));
  });
  await batch(statements);
  return out({ ok: true, count: statements.length });
}

// ───────── Q&A ─────────
export async function reply({ body, user }: AuthedCtx) {
  const id = str(body.id, 100), text = str(body.reply, 5000);
  const m = await first<any>('SELECT user_id, lesson_id FROM messages WHERE id=?', id);
  if (!m) throw new HttpError(404, '질문을 찾을 수 없습니다.');
  // 빈 답변은 '답변 취소' — 답변 완료·답변 시각을 기록하지 않아 통계가 왜곡되지 않게 한다
  if (text) await run("UPDATE messages SET reply=?, resolved=1, replied=CASE WHEN replied='' THEN ? ELSE replied END WHERE id=?", text, now(), id);
  else await run("UPDATE messages SET reply='', resolved=0, replied='' WHERE id=?", id);
  const lesson = m.lesson_id ? await first<any>('SELECT title FROM lessons WHERE id=?', m.lesson_id) : null;
  if (text) await notify([m.user_id], 'reply', '질문에 답변이 등록되었습니다', lesson?.title || '학습 문의', m.lesson_id ? `/lesson/${m.lesson_id}` : '/learn/questions');
  await logActivity(user.id, 'reply', id);
  return out({ ok: true });
}
export async function questionUpdate({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  const sets: string[] = [], vals: unknown[] = [];
  for (const k of ['pinned', 'resolved', 'public']) if (body[k] !== undefined) { sets.push(`${k}=?`); vals.push(bool(body[k])); }
  if (!sets.length) throw new HttpError(400, '변경할 항목이 없습니다.');
  await run(`UPDATE messages SET ${sets.join(',')} WHERE id=?`, ...vals, id);
  return out({ ok: true });
}

// ───────── 공지 ─────────
export async function announcement({ body, user }: AuthedCtx) {
  const title = str(body.title, 120), text = str(body.body, 10000);
  if (!title || !text) throw new HttpError(400, '제목과 내용을 입력해 주세요.');
  const cohortId = body.cohortId ? str(body.cohortId, 100) : null;
  if (cohortId && !(await first('SELECT id FROM cohorts WHERE id=?', cohortId))) throw new HttpError(404, '기수를 찾을 수 없습니다.');
  const id = body.id ? str(body.id, 100) : uid();
  const isNew = !body.id;
  // public: 비로그인 공지사항 페이지에도 표시 (기수 공지는 항상 비공개)
  const isPublic = cohortId ? 0 : body.public === undefined ? 1 : bool(body.public);
  await run(
    'INSERT INTO announcements (id,title,body,cohort_id,pinned,author_id,created,public) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,cohort_id=excluded.cohort_id,pinned=excluded.pinned,public=excluded.public',
    id, title, text, cohortId, bool(body.pinned), user.id, now(), isPublic,
  );
  if (isNew && body.notify !== false) {
    const targets = await all<{ id: string }>(
      cohortId ? `SELECT users.id FROM users JOIN memberships ON memberships.user_id=users.id WHERE users.status='active' AND users.role='student' AND memberships.cohort_id=?` : `SELECT id FROM users WHERE status='active' AND role='student'`,
      ...(cohortId ? [cohortId] : []),
    );
    await notify(targets.map((t) => t.id), 'announcement', title, text.slice(0, 120), '/learn/notices');
  }
  return out({ ok: true });
}
export async function announcementDelete({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  await batch([stmt('DELETE FROM announcement_reads WHERE announcement_id=?', id), stmt('DELETE FROM announcements WHERE id=?', id)]);
  return out({ ok: true });
}

// ───────── 과제 ─────────
export async function assignment({ body }: AuthedCtx) {
  const title = str(body.title, 120);
  if (!title || !body.courseId) throw new HttpError(400, '과정과 과제 제목을 입력해 주세요.');
  const due = str(body.due, 10);
  if (due && !DAY.test(due)) throw new HttpError(400, '마감일 형식을 확인해 주세요.');
  if (!(await first('SELECT id FROM courses WHERE id=?', str(body.courseId, 100)))) throw new HttpError(404, '과정을 찾을 수 없습니다.');
  await run(
    `INSERT INTO assignments (id,course_id,lesson_id,title,description,due,position,published,created) VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id,lesson_id=excluded.lesson_id,title=excluded.title,description=excluded.description,due=excluded.due,position=excluded.position,published=excluded.published,
       due_reminded=CASE WHEN assignments.due!=excluded.due THEN '' ELSE assignments.due_reminded END`,
    body.id ? str(body.id, 100) : uid(), str(body.courseId, 100), body.lessonId ? str(body.lessonId, 100) : null, title, str(body.description, 10000), str(body.due, 10), num(body.position, 1) || 1, bool(body.published), now(),
  );
  return out({ ok: true });
}
export async function assignmentDelete({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  await batch([stmt('DELETE FROM submissions WHERE assignment_id=?', id), stmt('DELETE FROM assignments WHERE id=?', id)]);
  return out({ ok: true });
}
/** 과제 미제출 교육생에게 리마인드 알림 (과정 진도를 시작한 승인 교육생 대상, cohortId로 좁힐 수 있음) */
export async function assignmentRemind({ body, user }: AuthedCtx) {
  const a = await first<any>('SELECT assignments.*, courses.published AS cp FROM assignments JOIN courses ON courses.id=assignments.course_id WHERE assignments.id=?', str(body.id, 100));
  if (!a) throw new HttpError(404, '과제를 찾을 수 없습니다.');
  if (!a.published || !a.cp) throw new HttpError(400, '교육생에게 공개된 과제만 안내할 수 있어요.');
  const cohortId = body.cohortId ? str(body.cohortId, 100) : '';
  // 대상: 해당 과정 학습을 시작한 승인 교육생 중 미제출(또는 보완 요청) 상태
  const targets = await all<{ id: string }>(
    `SELECT users.id FROM users ${cohortId ? 'JOIN memberships ON memberships.user_id=users.id AND memberships.cohort_id=?' : ''}
     WHERE users.status='active' AND users.role='student'
       AND EXISTS (SELECT 1 FROM progress JOIN lessons ON lessons.id=progress.lesson_id WHERE progress.user_id=users.id AND lessons.course_id=?)
       AND NOT EXISTS (SELECT 1 FROM submissions WHERE submissions.assignment_id=? AND submissions.user_id=users.id AND submissions.status!='revise')`,
    ...(cohortId ? [cohortId, a.course_id, a.id] : [a.course_id, a.id]),
  );
  const due = a.due ? ` 마감일은 ${String(a.due).replace(/-/g, '.')}입니다.` : '';
  await notify(targets.map((t) => t.id), 'assignment', `과제 제출 안내: ${a.title}`, `아직 제출하지 않은 실습 과제가 있어요.${due}`, '/learn/assignments');
  await logActivity(user.id, 'nudge', `과제 리마인드 ${targets.length}명 · ${a.title}`);
  return out({ ok: true, count: targets.length });
}
export async function reviewSubmission({ body, user }: AuthedCtx) {
  const id = str(body.id, 100);
  if (!['passed', 'revise', 'submitted'].includes(body.status)) throw new HttpError(400, '검토 상태를 확인해 주세요.');
  const s = await first<any>('SELECT submissions.user_id, assignments.title, assignments.course_id FROM submissions JOIN assignments ON assignments.id=submissions.assignment_id WHERE submissions.id=?', id);
  if (!s) throw new HttpError(404, '제출물을 찾을 수 없습니다.');
  const score = body.score === '' || body.score === null || body.score === undefined ? null : Math.max(0, Math.min(100, num(body.score)));
  await run('UPDATE submissions SET status=?,feedback=?,score=?,reviewed=? WHERE id=?', body.status, str(body.feedback, 5000), score, now(), id);
  await notify([s.user_id], 'assignment', body.status === 'passed' ? `과제 통과: ${s.title}` : `과제 피드백: ${s.title}`, str(body.feedback, 120), '/learn/assignments');
  // 과제 통과가 수료 조건인 과정은 통과 시점에 수료증 발급
  if (body.status === 'passed') await maybeIssueCertificate(s.user_id, s.course_id);
  await logActivity(user.id, 'review_submission', s.title);
  return out({ ok: true });
}

// ───────── 설정 ─────────
export async function settings({ body, user, settings: current }: AuthedCtx) {
  const pending: [string, string][] = [];
  const locked = envManaged();
  for (const id of Object.keys(SETTING_DEFAULTS)) {
    if (body[id] === undefined || locked.includes(id)) continue;
    let v = str(body[id], ['terms_text', 'privacy_text'].includes(id) ? 30000 : 500);
    if (id === 'banner_text') v = v.slice(0, 200);
    if (id === 'banner_tone') v = ['info', 'warn', 'good'].includes(v) ? v : 'info';
    if (id === 'banner_link' && v && (!/^(\/|https?:\/\/)/.test(v) || v.startsWith('//'))) throw new HttpError(400, '배너 링크는 / 로 시작하는 내부 주소나 http(s) 주소만 입력할 수 있어요.');
    if (id === 'policy_date' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, '시행일은 YYYY-MM-DD 형식으로 입력해 주세요.');
    if (id === 'pass_score') v = String(Math.min(100, Math.max(1, num(v, 80) || 80)));
    if (id === 'watch_ratio') v = String(Math.min(100, Math.max(10, num(v, 90) || 90)));
    // Cloudflare 요청 본문 한도(100MB) 안쪽으로 제한
    if (id === 'max_video_mb') v = String(Math.min(95, Math.max(5, num(v, 50) || 50)));
    if (['auto_approve', 'oauth_auto_approve', 'demo_mode', 'banner_on', 'auto_reminders', 'mail_notify'].includes(id)) v = v === '1' ? '1' : '0';
    if (id === 'quiz_reveal') v = v === 'always' ? 'always' : 'pass';
    if (id === 'site_origin' && v && !/^https?:\/\/[^/\s]+$/.test(v)) throw new HttpError(400, '사이트 주소는 https://example.com 형식(끝에 / 없이)으로 입력해 주세요.');
    // 비밀 값은 빈 문자열이면 유지
    if (['kakao_secret', 'naver_secret', 'resend_key'].includes(id) && !v) continue;
    pending.push([id, v]);
  }
  // 검증을 모두 통과한 뒤 한 번에 저장 (일부만 저장되는 일 방지)
  for (const [id, v] of pending) await setSetting(id, v);
  if (body.ai_key && !locked.includes('ai_key')) await setSetting('ai_key', str(body.ai_key, 500));
  const cleared = ['ai_key', 'kakao_secret', 'naver_secret', 'resend_key'].filter((k) => body['clear_' + k] && !locked.includes(k));
  for (const k of cleared) await run('DELETE FROM settings WHERE id=?', k);
  // 감사 기록: 바뀐 항목 이름만 남긴다(비밀 값 내용은 기록하지 않음)
  const changed = pending.filter(([id, v]) => current[id] !== v).map(([id]) => id).concat(body.ai_key ? ['ai_key'] : [], cleared.map((k) => k + '(삭제)'));
  if (changed.length) await logActivity(user.id, 'settings', changed.join(', '));
  return out({ ok: true });
}

// ───────── 학습 경로 ─────────
export async function path({ body }: AuthedCtx) {
  const title = str(body.title, 120);
  if (!title) throw new HttpError(400, '경로 이름을 입력해 주세요.');
  let courses: string[] = [];
  try { const raw = typeof body.courses === 'string' ? JSON.parse(body.courses) : body.courses || []; if (!Array.isArray(raw)) throw 0; courses = Array.from(new Set(raw.map(String))); } catch { throw new HttpError(400, '과정 목록을 확인해 주세요.'); }
  const valid = await all<{ id: string }>('SELECT id FROM courses');
  courses = courses.filter((c) => valid.some((v) => v.id === c));
  if (!courses.length) throw new HttpError(400, '과정을 1개 이상 선택해 주세요.');
  await run('INSERT INTO paths (id,title,description,courses,position,published,created) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,courses=excluded.courses,position=excluded.position,published=excluded.published',
    body.id ? str(body.id, 100) : uid(), title, str(body.description, 2000), JSON.stringify(courses), num(body.position, 1) || 1, bool(body.published), now());
  return out({ ok: true });
}
export async function pathDelete({ body }: AuthedCtx) {
  await run('DELETE FROM paths WHERE id=?', str(body.id, 100));
  return out({ ok: true });
}

// ───────── 라이브 세션·일정 ─────────
export async function event({ body, user }: AuthedCtx) {
  const title = str(body.title, 120), starts = str(body.starts, 30);
  if (!title || !starts) throw new HttpError(400, '제목과 시작 일시를 입력해 주세요.');
  const link = str(body.link, 500);
  if (link && !/^https?:\/\//.test(link)) throw new HttpError(400, '세션 링크는 http(s):// 로 시작해야 합니다.');
  const cohortId = body.cohortId ? str(body.cohortId, 100) : null;
  const replay = str(body.replay, 500);
  if (replay && !/^https:\/\//.test(replay)) throw new HttpError(400, '다시보기 링크는 https:// 로 시작해야 합니다.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(starts)) throw new HttpError(400, '시작 일시 형식을 확인해 주세요.');
  const ends = str(body.ends, 30);
  if (ends && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(ends)) throw new HttpError(400, '종료 일시 형식을 확인해 주세요.');
  if (ends && ends < starts) throw new HttpError(400, '종료 일시는 시작 일시 이후로 설정해 주세요.');
  if (cohortId && !(await first('SELECT id FROM cohorts WHERE id=?', cohortId))) throw new HttpError(404, '기수를 찾을 수 없습니다.');
  const id = body.id ? str(body.id, 100) : uid();
  const isNew = !body.id;
  const prev = isNew ? null : await first<{ replay: string }>('SELECT replay FROM events WHERE id=?', id);
  // 시작 시각이 바뀌면 자동 시작 알림을 다시 보낼 수 있게 초기화
  await run('INSERT INTO events (id,title,description,starts,ends,link,location,cohort_id,capacity,created_by,created,replay) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,starts=excluded.starts,ends=excluded.ends,link=excluded.link,location=excluded.location,cohort_id=excluded.cohort_id,capacity=excluded.capacity,replay=excluded.replay,reminded=CASE WHEN events.starts!=excluded.starts THEN 0 ELSE events.reminded END',
    id, title, str(body.description, 5000), starts, ends, link, str(body.location, 200), cohortId, Math.max(0, Math.floor(num(body.capacity, 0))), user.id, now(), replay);
  // 다시보기 링크가 새로 등록되면 참석 신청자에게 알림
  if (replay && !prev?.replay) {
    const going = await all<{ user_id: string }>('SELECT user_id FROM event_rsvps WHERE event_id=?', id);
    await notify(going.map((g) => g.user_id), 'event', `다시보기 등록: ${title}`, '참석한 라이브 세션의 다시보기가 올라왔어요.', '/learn/events');
  }
  if (isNew && body.notify !== false) {
    const targets = await all<{ id: string }>(cohortId ? `SELECT users.id FROM users JOIN memberships ON memberships.user_id=users.id WHERE users.status='active' AND users.role='student' AND memberships.cohort_id=?` : `SELECT id FROM users WHERE status='active' AND role='student'`, ...(cohortId ? [cohortId] : []));
    await notify(targets.map((t) => t.id), 'event', `새 일정: ${title}`, `${starts.replace('T', ' ')} · 일정 메뉴에서 참석 신청하세요.`, '/learn/events');
  }
  return out({ ok: true, id });
}
export async function eventDelete({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  await batch([stmt('DELETE FROM event_rsvps WHERE event_id=?', id), stmt('DELETE FROM events WHERE id=?', id)]);
  return out({ ok: true });
}
/** 참석 신청자에게 리마인드 */
export async function eventRemind({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  const ev = await first<any>('SELECT * FROM events WHERE id=?', id);
  if (!ev) throw new HttpError(404, '일정을 찾을 수 없습니다.');
  if (eventEnded(ev)) throw new HttpError(400, '이미 끝난 일정에는 시작 알림을 보낼 수 없어요.');
  const ids = (await all<{ user_id: string }>('SELECT user_id FROM event_rsvps WHERE event_id=?', id)).map((r) => r.user_id);
  await notify(ids, 'event', `곧 시작: ${ev.title}`, `${ev.starts.replace('T', ' ')}${ev.link ? ' · 링크: ' + ev.link : ''}`, '/learn/events');
  return out({ ok: true, count: ids.length });
}

// ───────── FAQ ─────────
export async function faq({ body }: AuthedCtx) {
  const q = str(body.question, 300), a = str(body.answer, 3000);
  if (!q || !a) throw new HttpError(400, '질문과 답변을 입력해 주세요.');
  await run('INSERT INTO faqs (id,question,answer,position,published) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET question=excluded.question,answer=excluded.answer,position=excluded.position,published=excluded.published', body.id ? str(body.id, 100) : uid(), q, a, num(body.position, 1) || 1, body.published === undefined ? 1 : bool(body.published));
  return out({ ok: true });
}
export async function faqDelete({ body }: AuthedCtx) {
  await run('DELETE FROM faqs WHERE id=?', str(body.id, 100));
  return out({ ok: true });
}

// ───────── 교육생 CSV 일괄 등록 ─────────
export async function inviteBulk({ req, body, settings, user }: AuthedCtx) {
  const lines = String(body.csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 300);
  const cohorts = await all<{ id: string; name: string }>('SELECT id,name FROM cohorts');
  const defaultCohort = body.cohortId ? str(body.cohortId, 100) : '';
  const results: { email: string; ok: boolean; reason?: string }[] = [];
  const statements: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  const cells = (l: string) => l.split(/[,\t;]/).map((x) => (x || '').trim().replace(/^"|"$/g, ''));
  // 첫 줄이 '이름,이메일,기수' 같은 머리글이면 건너뛴다
  if (lines.length && !lines[0].includes('@') && /이름|이메일|성명|name|e-?mail/i.test(lines[0])) lines.shift();
  const candidates = lines.map((l) => (cells(l).find((c) => c.includes('@')) || '').toLowerCase()).filter(Boolean);
  const existingEmails = new Set((await Promise.all(chunks(candidates).map((part) => all<{ email: string }>(`SELECT email FROM users WHERE email IN (${part.map(() => '?').join(',')})`, ...part)))).flat().map((r) => r.email));
  for (const line of lines) {
    // 이메일 칸은 @ 가 들어 있는 칸으로 찾는다 — '이메일, 이름' 순서나 이메일만 적은 줄도 처리
    const parts = cells(line);
    const at = parts.findIndex((c) => c.includes('@'));
    const email = (at >= 0 ? parts[at] : parts[1] || parts[0] || '').toLowerCase();
    const rest = parts.filter((_, i) => i !== at);
    const name = rest[0] || email.split('@')[0];
    const rawCohort = rest[1] || '';
    if (!/^\S+@\S+\.\S+$/.test(email)) { results.push({ email: line, ok: false, reason: '이메일 형식' }); continue; }
    if (seen.has(email)) { results.push({ email, ok: false, reason: '중복' }); continue; }
    seen.add(email);
    if (existingEmails.has(email)) { results.push({ email, ok: false, reason: '이미 등록됨' }); continue; }
    const cohortId = cohorts.find((c) => c.name === rawCohort || c.id === rawCohort)?.id || defaultCohort;
    const id = uid();
    statements.push(stmt('INSERT INTO users (id,email,name,role,password,status,created) VALUES (?,?,?,?,NULL,?,?)', id, email, (name || '새 교육생').slice(0, 30), 'student', 'active', now())); // 비밀번호는 설정 링크로
    statements.push(stmt('INSERT INTO user_profiles (user_id,avatar) VALUES (?,?)', id, crypto.getRandomValues(new Uint32Array(1))[0] % 30));
    if (cohortId && cohorts.some((c) => c.id === cohortId)) statements.push(stmt('INSERT INTO memberships (user_id,cohort_id) VALUES (?,?)', id, cohortId));
    results.push({ email, ok: true, id, name: (name || '새 교육생').slice(0, 30) } as any);
  }
  await batch(statements);
  // 비밀번호 설정 링크 발급 + (메일 설정이 있으면) 초대 메일
  const created = results.filter((r: any) => r.ok) as any[];
  const mail = mailReady(settings) && body.sendMail !== false;
  const site = settings.site_name || '셀러브릭스 캠퍼스', origin = canonicalOrigin(req, settings);
  const mails: { to: string; subject: string; text: string }[] = [];
  for (const r of created) {
    const token = await inviteToken(r.id, mail ? 'invite_mail' : 'invite');
    r.link = `${origin}/reset/${token}`;
    if (mail) mails.push({ to: r.email, ...inviteMail(site, origin, r.name, token) });
  }
  const mailed = mail ? await sendMailBatch(settings, mails) : 0;
  if (created.length) await logActivity(user.id, 'invite', `CSV ${created.length}명`);
  return out({ ok: true, created: created.length, mailed, results: results.map((r: any) => ({ email: r.email, ok: r.ok, reason: r.reason, link: r.link })) });
}

// ───────── 초기 설정·보안·수료 점검 ─────────
/** 실제 최고 관리자가 없을 때만, 체험 최고 관리자가 기존 회원 1명을 최고 관리자로 지정 (최초 설치용) */
export async function bootstrapAdmin({ body, user }: AuthedCtx) {
  const real = await first("SELECT 1 FROM users WHERE role='admin' AND status='active' AND id NOT LIKE 'demo-%'");
  if (real) throw new HttpError(403, '이미 최고 관리자가 있습니다. 최고 관리자 계정으로 로그인해 역할을 변경해 주세요.');
  const id = str(body.id, 100);
  const target = await first<any>('SELECT id, name FROM users WHERE id=?', id);
  if (!target || id.startsWith('demo-')) throw new HttpError(404, '회원을 찾을 수 없습니다.');
  await run("UPDATE users SET role='admin', status='active' WHERE id=?", id);
  await logActivity(user.id, 'member_role', `${target.name} → 최고 관리자(초기 지정)`);
  await notify([id], 'approval', '최고 관리자로 지정되었습니다', '이제 관리자 센터에서 캠퍼스를 운영할 수 있어요. 연동 설정에서 체험 계정을 꺼 주세요.', '/admin/settings');
  return out({ ok: true });
}
/** 다른 운영진의 2단계 인증 초기화(인증 앱 분실 시) */
export async function mfaReset({ body, user }: AuthedCtx) {
  const id = str(body.userId, 100);
  if (id === user.id) throw new HttpError(400, '본인 계정은 계정 설정에서 해제해 주세요.');
  await batch([stmt("UPDATE user_profiles SET totp_enabled=0, totp_secret='' WHERE user_id=?", id), stmt('DELETE FROM sessions WHERE user_id=?', id)]);
  await logActivity(user.id, 'mfa_reset', id);
  return out({ ok: true });
}
/** 수료 조건을 충족했지만 수료증이 없는 교육생 일괄 발급 */
export async function certificateReconcile({ body, user }: AuthedCtx) {
  const list = body.courseId ? [str(body.courseId, 100)] : (await all<{ id: string }>('SELECT id FROM courses')).map((c) => c.id);
  let n = 0;
  for (const c of list) n += await reconcileCertificates(c);
  await logActivity(user.id, 'certificate_reconcile', `${n}건`);
  return out({ ok: true, count: n });
}
/** 자동 알림·정리 작업 즉시 실행 */
export async function maintenanceRun({ settings, user }: AuthedCtx) {
  const { maintain } = await import('../maintenance');
  const report = await maintain(settings);
  await logActivity(user.id, 'maintenance', `일정 알림 ${report.event || 0}명 · 마감 알림 ${report.assignment || 0}명 · 독려 ${report.nudge || 0}명 · 수료증 ${report.certificate || 0}건`);
  return out({ ok: true, report });
}
export { isDemo };

// ───────── 강의 자료 파일 ─────────
/** 다른 강의(과정 복제본)가 같이 쓰지 않는 첨부 파일만 R2 에서 지운다 */
async function releaseFile(key: string) {
  if (await first('SELECT 1 FROM lesson_files WHERE key=? LIMIT 1', key)) return;
  try { await bucket()?.delete(key); } catch (e) { console.warn('file delete failed', e); }
}
/** 강의 삭제 시 첨부 파일 레코드와 R2 객체 정리 */
async function purgeLessonFiles(lessonIds: string[]) {
  if (!lessonIds.length) return;
  const files = (await Promise.all(chunks(lessonIds).map((part) => all<{ id: string; key: string }>(`SELECT id,key FROM lesson_files WHERE lesson_id IN (${part.map(() => '?').join(',')})`, ...part)))).flat();
  await batch(chunks(lessonIds).map((part) => stmt(`DELETE FROM lesson_files WHERE lesson_id IN (${part.map(() => '?').join(',')})`, ...part)));
  for (const f of files) await releaseFile(f.key);
}
export async function lessonFileDelete({ body }: AuthedCtx) {
  const id = str(body.id, 100);
  const f = await first<any>('SELECT key FROM lesson_files WHERE id=?', id);
  if (!f) throw new HttpError(404, '파일을 찾을 수 없습니다.');
  await run('DELETE FROM lesson_files WHERE id=?', id);
  await releaseFile(f.key);
  return out({ ok: true });
}

// ───────── 콘텐츠 내보내기/가져오기 (최고 관리자) ─────────
export async function exportContent() {
  const [courses, lessons, assignments, faqs, paths] = await Promise.all([all('SELECT * FROM courses ORDER BY position'), all('SELECT * FROM lessons ORDER BY course_id, position'), all('SELECT * FROM assignments ORDER BY position'), all('SELECT * FROM faqs ORDER BY position'), all('SELECT * FROM paths ORDER BY position')]);
  return { version: 1, exported: now(), courses, lessons, assignments, faqs, paths };
}
/** 가져오기 데이터의 학습 경로 과정 목록 — 배열(또는 배열 JSON 문자열)만 인정 */
function pathCourses(raw: unknown): string[] {
  try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(v) ? v.map((x) => str(x, 100)).filter(Boolean) : []; } catch { return []; }
}
export async function importContent({ body, user }: AuthedCtx) {
  let data: any;
  try { data = typeof body.data === 'string' ? JSON.parse(body.data) : body.data; if (!data || !Array.isArray(data.courses)) throw 0; } catch { throw new HttpError(400, '내보내기 JSON 형식을 확인해 주세요.'); }
  data = { ...data, courses: importList(data.courses, '과정', 200), lessons: importList(data.lessons, '강의', 1000), assignments: importList(data.assignments, '과제', 300), faqs: importList(data.faqs, 'FAQ', 200), paths: importList(data.paths, '학습 경로', 100) };
  data.faqs.forEach((f: any, i: number) => { if (!str(f.question, 300)) throw new HttpError(400, `FAQ ${i + 1}번에 질문이 없습니다.`); });
  data.paths.forEach((p: any, i: number) => { if (!str(p.title, 120)) throw new HttpError(400, `학습 경로 ${i + 1}번에 제목이 없습니다.`); });
  const sts: D1PreparedStatement[] = [];
  // 검증: 강의의 과정이 가져오는 데이터 또는 기존 DB에 있어야 하고, 확인 문제·영상 주소 형식이 맞아야 한다
  const known = new Set<string>([...data.courses.map((c: any) => String(c.id || '')), ...(await all<{ id: string }>('SELECT id FROM courses')).map((c) => c.id)]);
  data.courses.slice(0, 200).forEach((c: any, i: number) => { if (!str(c?.title, 120)) throw new HttpError(400, `과정 ${i + 1}번에 과정명이 없습니다.`); });
  (data.assignments || []).slice(0, 300).forEach((a: any, i: number) => {
    if (!str(a?.title, 120)) throw new HttpError(400, `과제 ${i + 1}번에 제목이 없습니다.`);
    if (!known.has(String(a.course_id))) throw new HttpError(400, `과제 ${i + 1}번(${str(a.title, 40)})의 과정(${str(a.course_id, 40)})을 찾을 수 없습니다.`);
  });
  const captionsOk = (v: string) => !v || v.startsWith('/api/media/') || /^https:\/\/[^\s]+$/.test(v);
  // 예전 내보내기 파일에는 없는 항목(순차 학습·수료 조건·자막)은 null 로 넘겨 기존 값을 유지한다
  const optBool = (v: unknown) => (v === undefined || v === null ? null : bool(v));
  (data.lessons || []).slice(0, 1000).forEach((l: any, i: number) => {
    if (!str(l?.title, 120)) throw new HttpError(400, `강의 ${i + 1}번에 제목이 없습니다.`);
    if (l.captions != null && !captionsOk(str(l.captions, 1000))) throw new HttpError(400, `강의 ${i + 1}번의 자막 주소는 https:// 로 시작해야 합니다.`);
    if (!known.has(String(l.course_id))) throw new HttpError(400, `강의 ${i + 1}번(${str(l.title, 40)})의 과정(${str(l.course_id, 40)})을 찾을 수 없습니다.`);
    if (!VIDEO_URL(str(l.video, 1000))) throw new HttpError(400, `강의 ${i + 1}번의 영상 주소는 https:// 로 시작해야 합니다.`);
    try { l.questions = JSON.stringify(parseQuestions(l.questions)); } catch { throw new HttpError(400, `강의 ${i + 1}번(${str(l.title, 40)})의 확인 문제 형식을 확인해 주세요.`); }
    try { l.chapters = JSON.stringify(parseChapters(l.chapters, Math.max(1, num(l.duration, 600)))); } catch { throw new HttpError(400, `강의 ${i + 1}번(${str(l.title, 40)})의 챕터 형식을 확인해 주세요.`); }
  });
  for (const c of data.courses.slice(0, 200)) {
    const seq = optBool(c.sequential), req = optBool(c.require_assignments);
    sts.push(stmt('INSERT INTO courses (id,title,description,category,image,position,published,level,objectives,instructor,sequential,require_assignments) VALUES (?,?,?,?,?,?,?,?,?,?,COALESCE(?,0),COALESCE(?,0)) ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,category=excluded.category,image=excluded.image,position=excluded.position,published=excluded.published,level=excluded.level,objectives=excluded.objectives,instructor=excluded.instructor,sequential=COALESCE(?,courses.sequential),require_assignments=COALESCE(?,courses.require_assignments)', str(c.id, 100) || uid(), str(c.title, 120), str(c.description, 2000), CATEGORIES.includes(c.category) ? c.category : '입문', bannerIndex(c.image), num(c.position, 1) || 1, bool(c.published ?? 1), LEVELS.includes(c.level) ? c.level : '입문', str(c.objectives, 2000), str(c.instructor, 60), seq, req, seq, req));
  }
  for (const l of (data.lessons || []).slice(0, 1000)) {
    const cap = l.captions == null ? null : str(l.captions, 1000);
    sts.push(stmt("INSERT INTO lessons (id,course_id,title,summary,duration,position,video,questions,resource,section,chapters,objectives,transcript,preview,captions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE(?,'')) ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id,title=excluded.title,summary=excluded.summary,duration=excluded.duration,position=excluded.position,video=excluded.video,questions=excluded.questions,resource=excluded.resource,section=excluded.section,chapters=excluded.chapters,objectives=excluded.objectives,transcript=excluded.transcript,preview=excluded.preview,captions=COALESCE(?,lessons.captions)", str(l.id, 100) || uid(), str(l.course_id, 100), str(l.title, 120), str(l.summary, 2000), Math.max(1, num(l.duration, 600)), num(l.position, 1) || 1, str(l.video, 1000), String(l.questions), str(l.resource, 20000), str(l.section, 60), String(l.chapters), str(l.objectives, 2000), str(l.transcript, 50000), bool(l.preview), cap, cap));
  }
  for (const a of (data.assignments || []).slice(0, 300)) sts.push(stmt('INSERT INTO assignments (id,course_id,lesson_id,title,description,due,position,published,created) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id,lesson_id=excluded.lesson_id,title=excluded.title,description=excluded.description,due=excluded.due,position=excluded.position,published=excluded.published', str(a.id, 100) || uid(), str(a.course_id, 100), a.lesson_id ? str(a.lesson_id, 100) : null, str(a.title, 120), str(a.description, 10000), DAY.test(str(a.due, 10)) ? str(a.due, 10) : '', num(a.position, 1) || 1, bool(a.published ?? 1), str(a.created, 40) || now()));
  for (const f of (data.faqs || []).slice(0, 200)) sts.push(stmt('INSERT INTO faqs (id,question,answer,position,published) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET question=excluded.question,answer=excluded.answer,position=excluded.position,published=excluded.published', str(f.id, 100) || uid(), str(f.question, 300), str(f.answer, 3000), num(f.position, 1) || 1, bool(f.published ?? 1)));
  for (const p of (data.paths || []).slice(0, 100)) sts.push(stmt('INSERT INTO paths (id,title,description,courses,position,published,created) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,courses=excluded.courses,position=excluded.position,published=excluded.published', str(p.id, 100) || uid(), str(p.title, 120), str(p.description, 2000), JSON.stringify(pathCourses(p.courses)), num(p.position, 1) || 1, bool(p.published ?? 1), str(p.created, 40) || now()));
  for (let i = 0; i < sts.length; i += 60) await batch(sts.slice(i, i + 60));
  await logActivity(user.id, 'content_import', `${sts.length}건`);
  return out({ ok: true, count: sts.length });
}
