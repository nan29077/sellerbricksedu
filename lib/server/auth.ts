import { all, first, run, batch, stmt, now, uid, HttpError } from './db';
import { cookie, setCookie, clientIp } from './http';

export const SESSION_COOKIE = 'edu_session';
const SESSION_DAYS = 14;
const SESSION_MS = SESSION_DAYS * 86400000;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'admin' | 'manager';
  status: string;
  created: string;
  avatar: number;
  name_changes: number;
  weekly_goal: number;
  bio: string;
  has_password: number;
  email_verified: number;
  mfa: number;
  notify_prefs: string;
};

/** 공유 체험 계정 */
export const isDemo = (u?: { id: string } | null) => !!u && u.id.startsWith('demo-');

export async function hash(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return Array.from(new Uint8Array(bits)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
export async function encodePassword(password: string) {
  const salt = uid();
  return salt + ':' + (await hash(password, salt));
}
export async function verifyPassword(stored: string | null | undefined, password: string) {
  if (!stored) {
    // 없는 계정도 같은 시간이 걸리게 해 응답 시간으로 가입 여부를 추정하지 못하게 한다
    await hash(password, 'timing-equalizer');
    return false;
  }
  const [salt, pw] = stored.split(':');
  const h = await hash(password, salt);
  if (h.length !== (pw || '').length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ pw.charCodeAt(i);
  return diff === 0;
}

export function sessionToken(req: Request) {
  return cookie(req, SESSION_COOKIE) || '';
}

export async function current(req: Request): Promise<SessionUser | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const user = await first<SessionUser & { expires: number }>(
    `SELECT users.id,users.email,users.name,users.role,users.status,users.created,
            COALESCE(user_profiles.avatar,0) AS avatar,COALESCE(user_profiles.name_changes,0) AS name_changes,
            COALESCE(user_profiles.weekly_goal,3) AS weekly_goal,COALESCE(user_profiles.bio,'') AS bio,
            CASE WHEN users.password IS NULL THEN 0 ELSE 1 END AS has_password, COALESCE(users.email_verified,0) AS email_verified,
            COALESCE(user_profiles.totp_enabled,0) AS mfa, COALESCE(user_profiles.notify_prefs,'') AS notify_prefs, sessions.expires
     FROM sessions JOIN users ON users.id=sessions.user_id LEFT JOIN user_profiles ON user_profiles.user_id=users.id
     WHERE sessions.id=? AND sessions.expires>? AND users.status='active'`,
    token,
    Date.now(),
  );
  if (!user) return null;
  // 슬라이딩 만료: 남은 기간이 절반 이하면 연장
  if (user.expires - Date.now() < SESSION_MS / 2) {
    await run('UPDATE sessions SET expires=? WHERE id=?', Date.now() + SESSION_MS, token).catch(() => {});
  }
  const { expires: _e, ...rest } = user;
  return rest;
}

export async function requireUser(req: Request) {
  const u = await current(req);
  if (!u) throw new HttpError(401, '로그인이 필요합니다.');
  return u;
}
export const isStaff = (role?: string | null) => role === 'admin' || role === 'manager';
/** 다른 사람의 글·질문·댓글을 관리(삭제·수정·잠금 무시)할 수 있는지 — 공유 체험 계정은 운영진 역할이어도 불가 */
export const canModerate = (u: { id: string; role: string }) => isStaff(u.role) && !isDemo(u);
export async function requireStaff(req: Request) {
  const u = await requireUser(req);
  if (!isStaff(u.role)) throw new HttpError(403, '관리자 권한이 필요합니다.');
  return u;
}
export async function requireAdmin(req: Request) {
  const u = await requireUser(req);
  if (u.role !== 'admin') throw new HttpError(403, '최고 관리자 권한이 필요합니다.');
  return u;
}

export async function createSession(req: Request, user: { id: string; name: string; email: string; role: string }) {
  await run('INSERT OR IGNORE INTO user_profiles (user_id,avatar) VALUES (?,?)', user.id, crypto.getRandomValues(new Uint32Array(1))[0] % 30);
  const token = uid() + uid();
  await batch([
    stmt('INSERT INTO sessions (id,user_id,expires) VALUES (?,?,?)', token, user.id, Date.now() + SESSION_MS),
    stmt('DELETE FROM sessions WHERE expires<?', Date.now()),
    stmt('INSERT INTO activity_log (id,user_id,kind,detail,created) VALUES (?,?,?,?,?)', uid(), user.id, 'login', '', now()),
  ]);
  if (!isDemo(user)) await markSeen(req, user.id).catch(() => {});
  return { token, header: setCookie(SESSION_COOKIE, token, SESSION_MS / 1000, req) };
}

export async function destroySession(req: Request) {
  const token = sessionToken(req);
  if (token) await run('DELETE FROM sessions WHERE id=?', token);
  return setCookie(SESSION_COOKIE, '', 0, req);
}

/** 로그인 시도 제한: 15분 내 이메일 기준 10회, IP 기준 60회 × 공유 IP 배수 */
const WINDOW = 15 * 60 * 1000;
const LIMIT = 10;
const SHARED_MAX = 10;

/**
 * 같은 IP에서 최근 24시간 동안 로그인에 성공한 서로 다른 회원 수(1~10).
 * 회사·교육장 공유기나 배포 플랫폼 프록시 뒤처럼 여러 사람이 한 IP로 보이면 IP 단위 제한을 그만큼 늘려
 * 한 사람의 실패가 다른 사람의 로그인·가입을 막지 않게 한다. (이메일 단위 제한은 그대로)
 */
export async function sharedFactor(ip: string) {
  if (ip === 'shared-proxy') return SHARED_MAX; // 방문자를 구분할 수 없는 환경: 최대 배수
  const r = await first<{ n: number }>("SELECT COUNT(*) AS n FROM login_attempts WHERE key>=? AND key<? AND first>?", `seen:${ip}:`, `seen:${ip};`, Date.now() - 86400000);
  return Math.min(SHARED_MAX, Math.max(1, r?.n || 0));
}
/** 로그인 성공 기록(공유 IP 판별용, 24시간 뒤 정리 작업이 삭제) */
async function markSeen(req: Request, userId: string) {
  const ip = clientIp(req);
  if (ip === 'local' || ip === 'shared-proxy') return;
  await run('INSERT INTO login_attempts (key,count,first) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET first=excluded.first', `seen:${ip}:${userId}`, Date.now());
}

export async function checkRateLimit(req: Request, email: string) {
  const ip = clientIp(req);
  const keys = ['ip:' + ip, 'email:' + email];
  const rows = await all<{ key: string; count: number; first: number }>(`SELECT * FROM login_attempts WHERE key IN (?,?)`, ...keys);
  const factor = rows.some((r) => r.key.startsWith('ip:') && r.count >= LIMIT * 6) ? await sharedFactor(ip) : 1;
  for (const r of rows) {
    const limit = r.key.startsWith('ip:') ? LIMIT * 6 * factor : LIMIT;
    if (Date.now() - r.first < WINDOW && r.count >= limit) {
      throw new HttpError(429, '로그인 시도가 너무 많습니다. 15분 후 다시 시도해 주세요.');
    }
  }
}
export async function recordFailure(req: Request, email: string) {
  const keys = ['ip:' + clientIp(req), 'email:' + email];
  const t = Date.now();
  await batch(
    keys.map((k) =>
      stmt(
        `INSERT INTO login_attempts (key,count,first) VALUES (?,1,?)
         ON CONFLICT(key) DO UPDATE SET count=CASE WHEN ?-login_attempts.first>? THEN 1 ELSE login_attempts.count+1 END,
                                        first=CASE WHEN ?-login_attempts.first>? THEN ? ELSE login_attempts.first END`,
        k, t, t, WINDOW, t, WINDOW, t,
      ),
    ),
  );
}
/** IP 단위 간단 제한(가입·재설정 요청 등): 15분 내 limit 회 */
export async function ipLimit(req: Request, bucket: string, limit = 10) {
  const ip = clientIp(req);
  const key = `${bucket}:${ip}`;
  const t = Date.now();
  const r = await first<{ count: number; first: number }>('SELECT count, first FROM login_attempts WHERE key=?', key);
  if (r && t - r.first < WINDOW && r.count >= limit && r.count >= limit * (await sharedFactor(ip))) throw new HttpError(429, '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  await run(
    `INSERT INTO login_attempts (key,count,first) VALUES (?,1,?)
     ON CONFLICT(key) DO UPDATE SET count=CASE WHEN ?-login_attempts.first>? THEN 1 ELSE login_attempts.count+1 END,
                                    first=CASE WHEN ?-login_attempts.first>? THEN ? ELSE login_attempts.first END`,
    key, t, t, WINDOW, t, WINDOW, t,
  );
}
/** 로그인 성공 시 해당 이메일 카운터만 초기화 (IP 카운터는 유지해 다른 계정 대입을 막는다) */
export async function clearFailures(_req: Request, email: string) {
  await run(`DELETE FROM login_attempts WHERE key=?`, 'email:' + email);
}

/** 사용자 단위 작성 빈도 제한(도배 방지) — 운영진은 제외 */
export async function userLimit(user: { id: string; role: string }, bucket: string, limit: number, windowMs = WINDOW) {
  if (isStaff(user.role) && !isDemo(user)) return; // 체험 계정은 누구나 쓰므로 빈도 제한 적용
  const key = `${bucket}:u:${user.id}`;
  const t = Date.now();
  const r = await first<{ count: number; first: number }>('SELECT count, first FROM login_attempts WHERE key=?', key);
  if (r && t - r.first < windowMs && r.count >= limit) throw new HttpError(429, '짧은 시간에 너무 많이 작성했어요. 잠시 후 다시 시도해 주세요.');
  await run(
    `INSERT INTO login_attempts (key,count,first) VALUES (?,1,?)
     ON CONFLICT(key) DO UPDATE SET count=CASE WHEN ?-login_attempts.first>? THEN 1 ELSE login_attempts.count+1 END,
                                    first=CASE WHEN ?-login_attempts.first>? THEN ? ELSE login_attempts.first END`,
    key, t, t, windowMs, t, windowMs, t,
  );
}

/**
 * 로그인한 뒤의 본인 확인(현재 비밀번호·2단계 인증 코드) 실패 횟수 제한 — 15분 내 limit 회.
 * 세션이 탈취되었을 때 비밀번호나 6자리 코드를 무한히 대입해 보는 것을 막는다. 운영진도 예외 없음.
 */
export async function guardAttempts(userId: string, bucket: string, limit = 8) {
  const r = await first<{ count: number; first: number }>('SELECT count, first FROM login_attempts WHERE key=?', `${bucket}:u:${userId}`);
  if (r && Date.now() - r.first < WINDOW && r.count >= limit) throw new HttpError(429, '확인에 여러 번 실패했습니다. 15분 후 다시 시도해 주세요.');
}
export async function failAttempt(userId: string, bucket: string) {
  const t = Date.now();
  await run(
    `INSERT INTO login_attempts (key,count,first) VALUES (?,1,?)
     ON CONFLICT(key) DO UPDATE SET count=CASE WHEN ?-login_attempts.first>? THEN 1 ELSE login_attempts.count+1 END,
                                    first=CASE WHEN ?-login_attempts.first>? THEN ? ELSE login_attempts.first END`,
    `${bucket}:u:${userId}`, t, t, WINDOW, t, WINDOW, t,
  );
}
export async function clearAttempts(userId: string, bucket: string) {
  await run('DELETE FROM login_attempts WHERE key=?', `${bucket}:u:${userId}`);
}

export const randomAvatar = () => crypto.getRandomValues(new Uint32Array(1))[0] % 30;
