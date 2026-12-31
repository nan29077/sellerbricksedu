import { all, first, kstDay, dataVersion } from './db';
import { isDemo, type SessionUser } from './auth';
import { getSettings, publicSettings, adminSettingsView, mailReady } from './settings';
import { EMAIL_TYPES } from './notify';

/** 체험 관리자에게는 실제 회원의 이메일을 가린다 */
const mask = (email: string) => { const [a, d] = String(email || '').split('@'); return d ? `${a.slice(0, 1)}***@${d}` : '***'; };

const parseJson = (s: string, fallback: any) => {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};
/** JSON 배열 컬럼 — 형식이 깨졌거나 배열이 아니면 빈 배열(화면·응답 전체가 멈추지 않게) */
const parseList = (s: string | null | undefined): any[] => {
  const v = parseJson(s || '[]', []);
  return Array.isArray(v) ? v : [];
};
/** 본문 속 이메일 주소 가리기 (체험 관리자용) */
const maskEmails = (text: string) => String(text || '').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => mask(m));

/** 클라이언트가 한 번에 받는 전체 상태. 역할별로 노출 범위를 다르게 한다. */
export async function buildPayload(user: SessionUser | null) {
  const admin = user?.role === 'admin' || user?.role === 'manager';
  const demo = isDemo(user);
  const superAdmin = user?.role === 'admin' && !demo;
  const settingsMap = await getSettings();
  const stamp = await dataVersion();
  const settings = publicSettings(settingsMap);
  const oauth = {
    kakao: !!(settingsMap.kakao_client && settingsMap.kakao_secret),
    naver: !!(settingsMap.naver_client && settingsMap.naver_secret),
  };

  const courses = await all(admin ? 'SELECT * FROM courses ORDER BY position' : 'SELECT * FROM courses WHERE published=1 ORDER BY position');
  const rawLessons = await all(
    admin
      ? 'SELECT * FROM lessons ORDER BY position'
      : 'SELECT lessons.* FROM lessons JOIN courses ON courses.id=lessons.course_id WHERE courses.published=1 ORDER BY lessons.position',
  );
  const lessons = rawLessons.map((l: any) => {
    const base = { ...l, questions: parseList(l.questions).filter((q) => q && typeof q === 'object').map(({ answer: _a, explanation: _e, ...q }: any) => ({ ...q, options: Array.isArray(q.options) ? q.options : [] })), chapters: parseList(l.chapters).filter((c) => c && typeof c === 'object') };
    // 비로그인: 미리보기 강의가 아니면 본문(영상·대본·자료·확인 문제 내용)은 내려보내지 않는다 (문항 수만 유지)
    if (!user && !l.preview) return { ...base, video: l.video ? 'locked' : '', transcript: '', resource: '', chapters: [], captions: '', questions: base.questions.map(() => ({ question: '', options: [] })) };
    return base;
  });
  const ratings = await all<{ course_id: string; avg: number; count: number }>('SELECT course_id, AVG(rating) AS avg, COUNT(*) AS count FROM reviews GROUP BY course_id');
  const enrolled = await all<{ course_id: string; count: number }>(
    'SELECT lessons.course_id, COUNT(DISTINCT progress.user_id) AS count FROM progress JOIN lessons ON lessons.id=progress.lesson_id GROUP BY lessons.course_id',
  );
  const coursesOut = courses.map((c: any) => ({
    ...c,
    rating: Number(ratings.find((r) => r.course_id === c.id)?.avg || 0),
    reviewCount: Number(ratings.find((r) => r.course_id === c.id)?.count || 0),
    learners: Number(enrolled.find((r) => r.course_id === c.id)?.count || 0),
  }));
  const reviews = await all(
    'SELECT reviews.*, users.name, COALESCE(user_profiles.avatar,0) AS avatar FROM reviews JOIN users ON users.id=reviews.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id' + (admin ? '' : ' JOIN courses ON courses.id=reviews.course_id AND courses.published=1') + ' ORDER BY reviews.created DESC LIMIT 200',
  );
  const announcements = user
    ? await all(
        admin
          ? `SELECT announcements.*, cohorts.name AS cohort_name, (SELECT COUNT(*) FROM announcement_reads WHERE announcement_id=announcements.id) AS reads,
             EXISTS(SELECT 1 FROM announcement_reads WHERE announcement_id=announcements.id AND user_id=?) AS read
             FROM announcements LEFT JOIN cohorts ON cohorts.id=announcements.cohort_id ORDER BY pinned DESC, created DESC`
          : `SELECT announcements.*, cohorts.name AS cohort_name, EXISTS(SELECT 1 FROM announcement_reads WHERE announcement_id=announcements.id AND user_id=?) AS read
             FROM announcements LEFT JOIN cohorts ON cohorts.id=announcements.cohort_id
             WHERE announcements.cohort_id IS NULL OR announcements.cohort_id IN (SELECT cohort_id FROM memberships WHERE user_id=?) ORDER BY pinned DESC, created DESC LIMIT 100`,
        ...(admin ? [user.id] : [user.id, user.id]),
      )
    : await all('SELECT *, NULL AS cohort_name FROM announcements WHERE cohort_id IS NULL AND public=1 ORDER BY pinned DESC, created DESC LIMIT 20');
  const cohorts = await all('SELECT * FROM cohorts ORDER BY starts DESC, name');

  // 운영진은 비공개 FAQ도 받는다(관리 화면에서 다시 공개·삭제). 공개 화면은 published 로 걸러 보여준다
  const faqs = await all(admin ? 'SELECT * FROM faqs ORDER BY position' : 'SELECT * FROM faqs WHERE published=1 ORDER BY position');
  const paths = (await all(admin ? 'SELECT * FROM paths ORDER BY position' : 'SELECT * FROM paths WHERE published=1 ORDER BY position')).map((p: any) => ({ ...p, courses: parseList(p.courses).map(String) }));
  const lessonFiles = user ? await all(admin ? 'SELECT id,lesson_id,name,size,type,created FROM lesson_files ORDER BY created' : 'SELECT lesson_files.id,lesson_files.lesson_id,lesson_files.name,lesson_files.size,lesson_files.type,lesson_files.created FROM lesson_files JOIN lessons ON lessons.id=lesson_files.lesson_id JOIN courses ON courses.id=lessons.course_id WHERE courses.published=1 ORDER BY lesson_files.created') : [];
  const base: any = { stamp, user, settings, oauth, courses: coursesOut, lessons, reviews, announcements, cohorts, faqs, paths, lessonFiles };
  if (!user) return { ...base, progress: [], messages: [], memberships: [], channels: [], visits: [], notifications: [], notes: [], learningDays: [], certificates: [], assignments: [], submissions: [], events: [], posts: [] };

  const [progress, notes, learningDays, certificates, memberships, channels, visits, notifications, assignments, submissions] = await Promise.all([
    all('SELECT * FROM progress WHERE user_id=?', user.id),
    all('SELECT * FROM lesson_notes WHERE user_id=? ORDER BY at', user.id),
    all('SELECT day, seconds, completed FROM learning_days WHERE user_id=? ORDER BY day DESC LIMIT 400', user.id),
    all("SELECT certificates.*, COALESCE(courses.title, certificates.course_title) AS course_title FROM certificates LEFT JOIN courses ON courses.id=certificates.course_id WHERE user_id=? ORDER BY issued DESC", user.id),
    admin ? all('SELECT * FROM memberships') : all('SELECT * FROM memberships WHERE user_id=?', user.id),
    all(
      `SELECT channels.*, users.name, users.created AS joined, COALESCE(user_profiles.avatar,0) AS avatar, memberships.cohort_id
       FROM channels JOIN users ON users.id=channels.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id LEFT JOIN memberships ON memberships.user_id=users.id
       WHERE users.status='active' AND (channels.shared=1 OR channels.user_id=?) ORDER BY channels.created DESC`,
      user.id,
    ),
    all('SELECT * FROM channel_visits WHERE user_id=?', user.id),
    all('SELECT * FROM notifications WHERE user_id=? ORDER BY created DESC LIMIT 100', user.id),
    all(admin ? 'SELECT * FROM assignments ORDER BY position' : 'SELECT assignments.* FROM assignments JOIN courses ON courses.id=assignments.course_id WHERE assignments.published=1 AND courses.published=1 ORDER BY assignments.position'),
    admin
      ? all('SELECT submissions.*, users.name, users.email FROM submissions JOIN users ON users.id=submissions.user_id ORDER BY submissions.created DESC')
      : all('SELECT * FROM submissions WHERE user_id=? ORDER BY created DESC', user.id),
  ]);

  // Q&A: 본인 질문 + 공개 질문(이름·추천수 포함)
  const messages = await all(
    admin
      ? `SELECT messages.*, users.name, users.email, COALESCE(user_profiles.avatar,0) AS avatar,
         (SELECT COUNT(*) FROM question_votes WHERE message_id=messages.id) AS votes,
         EXISTS(SELECT 1 FROM question_votes WHERE message_id=messages.id AND user_id=?) AS voted
         FROM messages JOIN users ON users.id=messages.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id ORDER BY messages.pinned DESC, messages.created DESC`
      : `SELECT messages.*, users.name, COALESCE(user_profiles.avatar,0) AS avatar,
         (SELECT COUNT(*) FROM question_votes WHERE message_id=messages.id) AS votes,
         EXISTS(SELECT 1 FROM question_votes WHERE message_id=messages.id AND user_id=?) AS voted
         FROM messages JOIN users ON users.id=messages.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id
         WHERE messages.user_id=? OR messages.public=1 ORDER BY messages.pinned DESC, messages.created DESC LIMIT 300`,
    ...(admin ? [user.id] : [user.id, user.id]),
  );

  const myCohort = admin ? null : (await first<{ cohort_id: string }>('SELECT cohort_id FROM memberships WHERE user_id=?', user.id))?.cohort_id || null;
  const eventsRaw = await all<any>(
    `SELECT events.*, cohorts.name AS cohort_name, (SELECT COUNT(*) FROM event_rsvps WHERE event_id=events.id) AS going,
            EXISTS(SELECT 1 FROM event_rsvps WHERE event_id=events.id AND user_id=?) AS mine
     FROM events LEFT JOIN cohorts ON cohorts.id=events.cohort_id
     ${admin ? '' : 'WHERE events.cohort_id IS NULL OR events.cohort_id=?'} ORDER BY events.starts DESC LIMIT 100`,
    user.id, ...(admin ? [] : [myCohort || '']),
  );
  // 세션 입장 링크는 참석 신청자와 운영진에게만
  const events = admin ? eventsRaw : eventsRaw.map((e) => (e.mine ? e : { ...e, link: e.link ? 'rsvp' : '' }));
  const posts = await all(
    `SELECT posts.id, posts.user_id, posts.category, posts.title, substr(posts.body,1,200) AS excerpt, posts.pinned, posts.locked, posts.created, posts.updated,
            users.name, users.role AS author_role, COALESCE(user_profiles.avatar,0) AS avatar, memberships.cohort_id,
            (SELECT COUNT(*) FROM comments WHERE post_id=posts.id) AS comments,
            (SELECT COUNT(*) FROM post_likes WHERE post_id=posts.id) AS likes,
            EXISTS(SELECT 1 FROM post_likes WHERE post_id=posts.id AND user_id=?) AS liked
     FROM posts JOIN users ON users.id=posts.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id LEFT JOIN memberships ON memberships.user_id=users.id
     ORDER BY posts.pinned DESC, posts.created DESC LIMIT 300`,
    user.id,
  );
  const quizAttempts = await all('SELECT lesson_id, score, passed, created FROM quiz_attempts WHERE user_id=? ORDER BY created DESC LIMIT 200', user.id);
  const result: any = { ...base, progress, notes, learningDays, certificates, memberships, channels, visits, notifications, assignments, submissions, messages, events, posts, quizAttempts, emailTypes: EMAIL_TYPES, mailReady: mailReady(settingsMap) };

  if (admin) {
    const [users, allProgress, questions, activity, daily, resets, oauthAccounts, allCertificates] = await Promise.all([
      all(
        // 마지막 활동 = 활동 로그·시청 진도 중 최신 (시청만 하는 교육생도 '활동 중'으로 판정)
        `SELECT users.id,users.name,users.email,users.role,users.status,users.created, COALESCE(user_profiles.avatar,0) AS avatar, COALESCE(user_profiles.memo,'') AS memo, memberships.cohort_id,
         CASE WHEN users.password IS NULL THEN 0 ELSE 1 END AS has_password, COALESCE(users.email_verified,0) AS email_verified, COALESCE(user_profiles.totp_enabled,0) AS mfa,
         NULLIF(MAX(COALESCE(al.last,''), COALESCE(pg.last,'')),'') AS last_active,
         COALESCE(pg.completed,0) AS completed, COALESCE(pg.watched,0) AS watched
         FROM users LEFT JOIN user_profiles ON user_profiles.user_id=users.id LEFT JOIN memberships ON memberships.user_id=users.id
         LEFT JOIN (SELECT user_id, MAX(created) AS last FROM activity_log GROUP BY user_id) al ON al.user_id=users.id
         LEFT JOIN (SELECT user_id, MAX(updated) AS last, SUM(complete) AS completed, SUM(watched) AS watched FROM progress GROUP BY user_id) pg ON pg.user_id=users.id
         ORDER BY users.created DESC`,
      ),
      // 교육생 개인 노트(note)는 관리자에게 보내지 않는다
      all('SELECT user_id,lesson_id,position,watched,complete,score,bookmark,updated,attempts,best_score,completed_at FROM progress'),
      all('SELECT id,questions FROM lessons'),
      all('SELECT activity_log.*, users.name FROM activity_log JOIN users ON users.id=activity_log.user_id ORDER BY activity_log.created DESC LIMIT 400'),
      all(`SELECT day, COUNT(DISTINCT user_id) AS learners, SUM(seconds) AS seconds, SUM(completed) AS completed FROM learning_days WHERE day>=? GROUP BY day ORDER BY day`, kstDay(new Date(Date.now() - 29 * 86400000))),
      superAdmin ? all('SELECT password_resets.token, password_resets.user_id, password_resets.expires, password_resets.kind, users.name FROM password_resets JOIN users ON users.id=password_resets.user_id WHERE expires>? ORDER BY password_resets.created DESC', Date.now()) : Promise.resolve([]),
      all('SELECT provider, user_id FROM oauth_accounts'),
      all('SELECT certificates.*, users.name, COALESCE(courses.title, certificates.course_title) AS course_title FROM certificates JOIN users ON users.id=certificates.user_id LEFT JOIN courses ON courses.id=certificates.course_id ORDER BY issued DESC LIMIT 200'),
    ]);
    const hasAiKey = !!settingsMap.ai_key;
    const needsAdmin = !(await first("SELECT 1 FROM users WHERE role='admin' AND status='active' AND id NOT LIKE 'demo-%'"));
    // 퀴즈 분석: 강의별 응시·통과율 + 문항별 정답률 (최근 3000건)
    const attempts = await all<any>('SELECT lesson_id, answers, score, passed FROM quiz_attempts ORDER BY created DESC LIMIT 3000');
    const quizStats: Record<string, { attempts: number; passed: number; avg: number; perQuestion: { correct: number; total: number }[] }> = {};
    for (const a of attempts) {
      const qdef = questions.find((l: any) => l.id === a.lesson_id);
      const answersArr = parseList(a.answers);
      const qs = parseList(qdef?.questions);
      const st = (quizStats[a.lesson_id] ||= { attempts: 0, passed: 0, avg: 0, perQuestion: qs.map(() => ({ correct: 0, total: 0 })) });
      st.attempts++; st.passed += a.passed ? 1 : 0; st.avg += a.score;
      qs.forEach((q: any, i: number) => { if (!st.perQuestion[i]) st.perQuestion[i] = { correct: 0, total: 0 }; st.perQuestion[i].total++; if (answersArr[i] === q.answer) st.perQuestion[i].correct++; });
    }
    for (const k of Object.keys(quizStats)) quizStats[k].avg = quizStats[k].attempts ? Math.round(quizStats[k].avg / quizStats[k].attempts) : 0;
    const rsvps = await all('SELECT event_rsvps.event_id, event_rsvps.user_id, users.name, users.email FROM event_rsvps JOIN users ON users.id=event_rsvps.user_id');
    // 수료 후 강의가 추가된 과정: 교육생에게 '추가 강의' 안내용

    if (demo) {
      for (const u of users as any[]) if (!String(u.id).startsWith('demo-')) { u.email = mask(u.email); u.memo = ''; }
      for (const s of result.submissions as any[]) if (s.email) s.email = mask(s.email);
      for (const m of result.messages as any[]) if (m.email) m.email = mask(m.email);
      for (const r of rsvps as any[]) r.email = mask(r.email);
      // 활동 로그·알림 본문에 남은 이메일(초대·가입 신청 등)도 가린다
      for (const a of activity as any[]) a.detail = maskEmails(a.detail);
      for (const n of result.notifications as any[]) { n.title = maskEmails(n.title); n.body = maskEmails(n.body); }
    }
    Object.assign(result, {
      demo,
      needsAdmin,
      users,
      allProgress,
      questions: questions.map((l: any) => ({ ...l, questions: parseList(l.questions) })),
      activity,
      daily,
      resets,
      oauthAccounts,
      allCertificates,
      hasAiKey,
      quizStats,
      rsvps,
      adminSettings: superAdmin ? adminSettingsView(settingsMap) : undefined,
      superAdmin,
    });
  }
  return result;
}
