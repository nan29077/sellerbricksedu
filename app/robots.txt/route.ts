import { publicOrigin, canonicalOrigin } from '../../lib/server/http';
import { seed } from '../../lib/server/db';
import { getSettings } from '../../lib/server/settings';
/** 검색엔진 수집 규칙: 공개 페이지만 허용 */
export async function GET(req: Request) {
  let origin = publicOrigin(req);
  // 캐시되는 응답이므로 요청 헤더 대신 저장된 대표 주소를 우선한다
  try { await seed(); origin = canonicalOrigin(req, await getSettings()); } catch { /* DB 오류 시 요청 주소 */ }
  const body = ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /learn', 'Disallow: /lesson', 'Disallow: /reset', 'Disallow: /verify-email', 'Disallow: /api/', '', `Sitemap: ${origin}/sitemap.xml`, ''].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
}
