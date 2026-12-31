'use client';
import { useEffect } from 'react';
import { EduProvider, useEdu } from '../lib/edu-store';
import MainIntroduction from './main-introduction';
import AccountSettings from './account-settings';
import { WithdrawSection } from '../components/edu/learn/Withdraw';
import { Button, Empty, ErrorBoundary, Logo, PageHead, Toast } from '../components/edu/ui';
import { PublicLayout, AuthLayout } from '../components/edu/shell/PublicLayout';
import { PortalLayout } from '../components/edu/shell/PortalLayout';
import { LoginPage, ResetPage, VerifyEmailPage } from '../components/edu/public/LoginPage';
import { NotificationsPage } from '../components/edu/learn/Notifications';
import { CatalogPage } from '../components/edu/public/CatalogPage';
import { CourseDetailPage } from '../components/edu/public/CourseDetailPage';
import { InfoPage, PolicyPage, VerifyPage } from '../components/edu/public/InfoPages';
import { LessonPage } from '../components/edu/learn/LessonPage';
import { Dashboard } from '../components/edu/learn/Dashboard';
import { SavedPage, AchievementsPage, CertificatesPage, QuestionsPage, NoticesPage, AssignmentsPage } from '../components/edu/learn/Pages';
import { CommunityPage } from '../components/edu/learn/Community';
import { LoungePage, PostPage } from '../components/edu/learn/Lounge';
import { EventsPage, PathsPage } from '../components/edu/learn/EventsPaths';
import { AdminFaqs, AdminQuiz } from '../components/edu/admin/Extras';
import { AdminDashboard } from '../components/edu/admin/Dashboard';
import { AdminCourses, AdminLessons } from '../components/edu/admin/Courses';
import { AdminMembers, AdminActivity } from '../components/edu/admin/Members';
import { AdminCohorts, AdminAnnouncements, AdminAssignments, AdminAi, AdminSettings } from '../components/edu/admin/Pages';
import { EduModals } from '../components/edu/admin/Modals';

/** 화면별 브라우저 탭 제목 */
function usePageTitle() {
  const { path: fullPath, data } = useEdu();
  const path = fullPath.split('?')[0];
  useEffect(() => {
    if (!data) return;
    const site = data.settings?.site_name || '셀러브릭스 캠퍼스';
    const seg = path.split('/').filter(Boolean);
    const map: Record<string, string> = { '/': '', '/courses': '교육 과정', '/guide': '학습 가이드', '/notices': '공지사항', '/faq': '자주 묻는 질문', '/terms': '이용약관', '/privacy': '개인정보처리방침', '/login': '로그인', '/learn': '학습 대시보드', '/learn/courses': '나의 강의실', '/admin': '운영 대시보드' };
    let t = map[path];
    if (t === undefined && seg[0] === 'course') t = data.courses.find((c) => c.id === decodeURIComponent(seg[1] || ''))?.title || '교육 과정';
    if (t === undefined && seg[0] === 'lesson') t = data.lessons.find((l) => l.id === decodeURIComponent(seg[1] || ''))?.title || '강의';
    if (t === undefined && seg[0] === 'verify') t = '수료증 확인';
    if (t === undefined) t = seg[0] === 'admin' ? '관리자 센터' : seg[0] === 'learn' ? '나의 학습' : '';
    document.title = t ? `${t} | ${site}` : `첫 라이브의 자신감 | ${site}`;
  }, [path, data]);
}

function Router() {
  // 화면은 ?mode=register 같은 쿼리를 뺀 주소로 고른다 (쿼리가 붙은 채 비교하면 '페이지를 찾을 수 없어요'가 된다)
  const { path: fullPath, data, error, load, user, admin, superAdmin, lessons, busy, perform, go } = useEdu();
  const path = fullPath.split('?')[0];
  const seg = path.split('/').filter(Boolean);
  usePageTitle();
  // 이미 로그인한 상태로 로그인 화면에 오면 대시보드로
  useEffect(() => {
    if (path === '/login' && user && !location.search.includes('mfa=')) {
      const to = new URLSearchParams(location.search).get('return_to') || '';
      go(/^\/(?![/\\])/.test(to) ? to : admin ? '/admin' : '/learn', { replace: true });
    }
  }, [path, user, admin, go]);

  if (error && !data) return <div className="error-page"><Logo /><h2>교육 정보를 불러오지 못했어요.</h2><p>{error}</p><Button onClick={() => load()}>다시 시도</Button></div>;
  if (!data) return <div className="loading"><Logo /><div className="spinner" /><p>셀러의 새로운 시작을 준비하고 있어요.</p></div>;

  // ── 공개 화면 ──
  if (seg[0] === 'reset' && seg[1]) return <AuthLayout><ResetPage token={seg[1]} /></AuthLayout>;
  if (seg[0] === 'verify-email' && seg[1]) return <AuthLayout><VerifyEmailPage token={seg[1]} /></AuthLayout>;
  if (seg[0] === 'verify') return <PublicLayout><VerifyPage code={seg[1]} /></PublicLayout>;
  if (path === '/courses') return <PublicLayout><CatalogPage /></PublicLayout>;
  if (seg[0] === 'course' && seg[1]) return <PublicLayout><CourseDetailPage id={decodeURIComponent(seg[1])} /></PublicLayout>;
  if (path === '/guide' || path === '/notices' || path === '/faq') return <PublicLayout><InfoPage kind={seg[0] as any} /></PublicLayout>;
  if (path === '/terms' || path === '/privacy') return <PublicLayout><PolicyPage kind={seg[0] as 'terms' | 'privacy'} /></PublicLayout>;

  const lesson = seg[0] === 'lesson' ? lessons.find((l) => l.id === decodeURIComponent(seg[1] || '')) : undefined;
  const protectedPath = seg[0] === 'learn' || seg[0] === 'admin' || seg[0] === 'lesson';

  // 비로그인 미리보기 강의
  if (seg[0] === 'lesson' && !user) {
    if (lesson?.preview) return <PublicLayout><main className="container section"><LessonPage key={lesson.id} lesson={lesson} /></main></PublicLayout>;
    return <AuthLayout><LoginPage redirectTo={path} /></AuthLayout>;
  }
  if (path === '/login' || (protectedPath && !user)) return <AuthLayout><LoginPage key={fullPath} redirectTo={protectedPath ? path : undefined} /></AuthLayout>;

  // ── 로그인 포털 ──
  if (protectedPath && user) {
    let body: React.ReactNode;
    const p = path;
    if (seg[0] === 'admin' && !admin) body = <Empty title="관리자 전용 화면입니다" description="나의 강의실에서 학습을 이어가세요." />;
    else if (seg[0] === 'lesson') body = lesson ? <LessonPage key={lesson.id} lesson={lesson} /> : <Empty title="강의를 찾을 수 없어요" description="나의 강의실에서 다시 선택해 주세요." />;
    else if (p === '/learn') body = <Dashboard />;
    else if (p === '/learn/courses') body = <CatalogPage learning />;
    else if (p === '/learn/bookmarks') body = <SavedPage kind="bookmarks" />;
    else if (p === '/learn/notes') body = <SavedPage kind="notes" />;
    else if (p === '/learn/achievements') body = <AchievementsPage />;
    else if (p === '/learn/certificates') body = <CertificatesPage />;
    else if (p === '/learn/assignments') body = <AssignmentsPage />;
    else if (p === '/learn/notices') body = <NoticesPage />;
    else if (p === '/learn/notifications' || p === '/admin/notifications') body = <NotificationsPage />;
    else if (p === '/learn/questions' || p === '/admin/questions') body = <QuestionsPage />;
    else if (p === '/learn/community' || p === '/admin/community') body = <CommunityPage />;
    else if (p === '/learn/lounge' || p === '/admin/lounge') body = <LoungePage />;
    else if (seg[0] === 'learn' && seg[1] === 'lounge' && seg[2]) body = <PostPage key={seg[2]} id={seg[2]} />;
    else if (p === '/learn/events') body = <EventsPage />;
    else if (p === '/learn/paths') body = <PathsPage />;
    else if (p === '/admin/events') body = <EventsPage adminView />;
    else if (p === '/admin/paths') body = <PathsPage adminView />;
    else if (p === '/admin/faqs') body = <AdminFaqs />;
    else if (p === '/admin/quiz') body = <AdminQuiz />;
    else if (['/learn/profile', '/admin/profile', '/learn/settings', '/admin/account-settings'].includes(p)) body = <><PageHead title="계정 설정" sub="프로필과 계정 보안을 한곳에서 관리하세요." /><AccountSettings key={user.id} user={user} busy={busy} save={perform} /><WithdrawSection /></>;
    else if (p === '/admin') body = <AdminDashboard />;
    else if (p === '/admin/courses') body = <AdminCourses />;
    else if (p.startsWith('/admin/videos')) body = <AdminLessons />;
    else if (p.startsWith('/admin/members')) body = <AdminMembers key={fullPath} />;
    else if (p === '/admin/activity') body = <AdminActivity />;
    else if (p === '/admin/progress') body = <AdminMembers report />;
    else if (p === '/admin/cohorts') body = <AdminCohorts />;
    else if (p === '/admin/announcements') body = <AdminAnnouncements />;
    else if (p === '/admin/assignments') body = <AdminAssignments />;
    else if (p === '/admin/ai') body = <AdminAi />;
    else if (p === '/admin/settings') body = superAdmin ? <AdminSettings /> : <Empty title="최고 관리자 전용 화면입니다" description="연동 설정은 최고 관리자만 변경할 수 있어요." />;
    else body = <Empty title="화면을 찾을 수 없어요" description="왼쪽 메뉴에서 필요한 기능을 선택해 주세요." />;
    return <PortalLayout><ErrorBoundary resetKey={fullPath}><div className="page-enter" key={fullPath}>{body}</div></ErrorBoundary></PortalLayout>;
  }

  return <PublicLayout><main className="container section"><Empty title="페이지를 찾을 수 없어요" description="주소를 확인하거나 홈으로 이동해 주세요." action={<Button onClick={() => go('/')}>홈으로</Button>} /></main></PublicLayout>;
}

function Home() {
  const { go, courses, data } = useEdu();
  // 소개 화면의 단계별 '과정 보기'는 기본 과정 주소로 연결된다 — 그 과정을 지웠거나 비공개로 돌렸으면 과정 목록으로 보낸다
  const safeGo = (p: string) => { const m = p.match(/^\/course\/([^/?]+)$/); go(m && data && !courses.some((c) => c.id === m[1]) ? '/courses' : p); };
  return <MainIntroduction go={safeGo} />;
}

export default function Edu() {
  return (
    <EduProvider>
      <ErrorBoundary><RouterWithHome /></ErrorBoundary>
      <Toast />
      <ErrorBoundary><EduModals /></ErrorBoundary>
    </EduProvider>
  );
}

function RouterWithHome() {
  const { path: fullPath, data } = useEdu();
  const path = fullPath.split('?')[0];
  // 이미 받은 데이터가 있으면 일시적인 동기화 오류가 나도 홈 화면을 유지한다
  if (path === '/' && data) return <PublicLayout className="introduction-page"><Home /></PublicLayout>;
  return <Router />;
}
