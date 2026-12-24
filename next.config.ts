import type { NextConfig } from "next";

/** 모든 응답에 붙는 기본 보안 헤더 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  // HTTPS 로 접속한 브라우저는 이후에도 HTTPS 만 쓰도록 (로컬 http 개발 환경에서는 브라우저가 무시한다)
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  // 최소 CSP: 다른 사이트의 프레임 삽입·<base> 바꿔치기·플러그인·외부로의 폼 전송 차단 (스크립트·스타일 출처는 제한하지 않아 화면 동작에 영향 없음)
  { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/", headers: securityHeaders }, { source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
