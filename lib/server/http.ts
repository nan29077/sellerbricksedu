import { HttpError } from './db';

const baseHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export const out = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { ...baseHeaders, ...extra } });

export const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

export function cookie(req: Request, name: string) {
  return req.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
}

export function setCookie(name: string, value: string, maxAge: number, req: Request) {
  const secure = publicOrigin(req).startsWith('https:') ? ' Secure;' : '';
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge};${secure}`;
}

/**
 * Cloudflare Workers 가 다른 사이트로 보낸 요청의 출발 주소(2a06:98c0::/29).
 * 배포 플랫폼이 앞단 Worker 에서 이 앱으로 요청을 다시 보내면 CF-Connecting-IP 가 모든 방문자에게 이 값으로 같아진다.
 */
const WORKER_EGRESS = /^2a06:98c[0-7]:/i;
const IP_RE = /^[0-9a-f.:]{2,45}$/i;
const ipOf = (v: string | null | undefined) => { const t = (v || '').trim().replace(/^\[|\]$/g, ''); return IP_RE.test(t) && !WORKER_EGRESS.test(t) ? t.toLowerCase() : ''; };

/**
 * 방문자 IP와 출처 헤더. CF-Connecting-IP(Cloudflare 가 덮어써 위조 불가)를 우선하고,
 * 그 값이 Worker 출발 주소라 쓸 수 없을 때만 앞단 플랫폼이 넘긴 X-Real-IP·X-Forwarded-For 를 쓴다.
 */
export function clientIpInfo(req: Request): { ip: string; source: string; rawConnecting: string } {
  const rawConnecting = req.headers.get('cf-connecting-ip') || '';
  const cf = ipOf(rawConnecting);
  if (cf) return { ip: cf, source: 'cf-connecting-ip', rawConnecting };
  const real = ipOf(req.headers.get('x-real-ip'));
  if (real) return { ip: real, source: 'x-real-ip', rawConnecting };
  const xff = (req.headers.get('x-forwarded-for') || '').split(',').map(ipOf).find(Boolean);
  if (xff) return { ip: xff, source: 'x-forwarded-for', rawConnecting };
  return { ip: rawConnecting ? 'shared-proxy' : 'local', source: rawConnecting ? 'worker-egress' : 'none', rawConnecting };
}
export function clientIp(req: Request) {
  return clientIpInfo(req).ip;
}

const firstHeader = (req: Request, name: string) => req.headers.get(name)?.split(',')[0]?.trim() || '';

/**
 * 방문자가 실제로 보고 있는 사이트 주소.
 * 배포 플랫폼(ChatGPT Sites 등)은 앞단 프록시를 거쳐 req.url 이 내부 주소(예: https://app.local)로 들어오므로
 * 전달 헤더(X-Forwarded-Host/Proto, Host)를 우선한다.
 * 전달 헤더는 요청자가 임의로 보낼 수 있으므로 형식을 검증하고, 메일 링크처럼 다른 사람에게 전달되는 주소에는
 * 이 값 대신 canonicalOrigin() 을 쓴다.
 */
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?$/i;
export function publicOrigin(req: Request) {
  const u = new URL(req.url);
  const forwarded = firstHeader(req, 'x-forwarded-host') || firstHeader(req, 'host');
  const host = HOST_RE.test(forwarded) ? forwarded.toLowerCase() : u.host;
  const fp = firstHeader(req, 'x-forwarded-proto').toLowerCase();
  const proto = fp === 'https' || fp === 'http' ? fp : req.headers.get('cf-visitor')?.includes('"https"') ? 'https' : u.protocol.replace(':', '');
  return `${proto}://${host}`;
}

/**
 * 다른 사람에게 전달되는 링크(비밀번호 재설정·이메일 인증·초대 메일, 사이트맵)에 쓰는 대표 주소.
 * 관리자가 지정했거나 최고 관리자 접속으로 기록된 주소(site_origin)가 있으면 그것만 쓴다 —
 * 요청 헤더를 조작해 메일 속 링크를 다른 사이트로 바꾸는 공격(Host 헤더 주입)을 막기 위함.
 */
export function canonicalOrigin(req: Request, settings: Record<string, string>) {
  const saved = (settings.site_origin || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^/\s]+$/.test(saved) && !saved.includes('app.local')) return saved;
  return publicOrigin(req);
}

/** CSRF 방지: 다른 사이트에서 보낸 요청만 막는다 (프록시 뒤에서도 동작하도록 호스트 기준 비교) */
export function sameOrigin(req: Request) {
  const site = req.headers.get('sec-fetch-site');
  if (site === 'same-origin' || site === 'none') return true;
  if (site === 'cross-site') return false;
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return !origin;
  let host: string;
  try { host = new URL(origin).host; } catch { return false; }
  const allowed = [new URL(req.url).host, firstHeader(req, 'x-forwarded-host'), firstHeader(req, 'host')].filter(Boolean);
  return allowed.includes(host);
}

export function siteUrl(req: Request) {
  return publicOrigin(req);
}

export const str = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max);
export const num = (v: unknown, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
export const bool = (v: unknown) => (v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0);
