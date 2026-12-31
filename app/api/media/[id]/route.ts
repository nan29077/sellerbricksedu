import { bucket, first } from '../../../../lib/server/db';
import { current, isStaff } from '../../../../lib/server/auth';
export const dynamic = 'force-dynamic';

/**
 * R2 영상·자막·강의 자료 스트리밍 — Range 요청 지원.
 * 운영진: 모두 열람. 교육생: 공개된 과정의 강의에 쓰이는 파일만. 비로그인: 공개 과정 미리보기 강의의 영상·자막만.
 * (저장 키를 알아도 비공개 과정의 파일은 받을 수 없다)
 */
export async function GET(req: Request, { params }: any) {
  const { id: rawId } = await params;
  const user = await current(req);
  const staff = isStaff(user?.role);
  const ref = '/api/media/' + rawId;
  // 강의 자료 파일: lesson_files.id 로 요청되면 R2 키와 파일명을 조회
  let id = rawId, downloadName = '';
  const lf = await first<any>('SELECT lesson_files.key, lesson_files.name, COALESCE(courses.published,0) AS published FROM lesson_files LEFT JOIN lessons ON lessons.id=lesson_files.lesson_id LEFT JOIN courses ON courses.id=lessons.course_id WHERE lesson_files.id=?', rawId);
  if (lf) { id = lf.key; downloadName = lf.name; }
  if (!staff) {
    if (lf) {
      if (!user) return new Response('로그인이 필요합니다.', { status: 401 });
      if (!lf.published) return new Response('파일을 찾을 수 없습니다.', { status: 404 });
    } else {
      // 영상·자막: 공개 과정의 강의가 참조하는 파일만 (비로그인은 미리보기 강의만)
      const use = await first<{ preview: number }>('SELECT MAX(lessons.preview) AS preview FROM lessons JOIN courses ON courses.id=lessons.course_id WHERE (lessons.video=? OR lessons.captions=?) AND courses.published=1', ref, ref);
      if (!user && !use?.preview) return new Response('로그인이 필요합니다.', { status: 401 });
      if (use?.preview == null) return new Response('영상을 찾을 수 없습니다.', { status: 404 });
    }
  }
  const b = bucket();
  if (!b) return new Response('영상 저장소가 연결되지 않았습니다.', { status: 503 });
  const head = await b.head(id);
  if (!head) return new Response('영상을 찾을 수 없습니다.', { status: 404 });
  const range = req.headers.get('range');
  // 'bytes=-500'(끝에서 500바이트) 형식은 시작·끝 위치로 바꿔 처리
  const suffix = Number(range?.match(/^bytes=-(\d+)$/)?.[1] || 0);
  const match = (suffix ? `bytes=${Math.max(0, head.size - suffix)}-${head.size - 1}` : range)?.match(/^bytes=(\d+)-(\d*)$/);
  if (range && !match) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
  let start = 0, end = head.size - 1;
  if (match) {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), end) : Math.min(start + 4 * 1024 * 1024 - 1, end); // 4MB 청크
    if (start > end || start >= head.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
  }
  const object = await b.get(id, match ? { range: { offset: start, length: end - start + 1 } } : undefined);
  if (!object) return new Response('영상을 찾을 수 없습니다.', { status: 404 });
  const headers = new Headers({
    'Content-Type': head.httpMetadata?.contentType || 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'private, max-age=300',
    ETag: head.httpEtag,
  });
  headers.set('X-Content-Type-Options', 'nosniff');
  const ctype = (head.httpMetadata?.contentType || 'video/mp4').toLowerCase();
  if (downloadName) headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
  // 영상·자막이 아닌 파일은 저장 키로 직접 요청해도 브라우저에서 열지 않고 내려받게 한다
  else if (!ctype.startsWith('video/') && !ctype.startsWith('text/vtt')) headers.set('Content-Disposition', 'attachment');
  if (match) headers.set('Content-Range', `bytes ${start}-${end}/${head.size}`);
  return new Response(object.body, { status: match ? 206 : 200, headers });
}
