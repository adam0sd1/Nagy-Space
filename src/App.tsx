import React, { useEffect } from 'react';
import { Navbar } from './components/Navbar';
import { AccountPage } from './pages/AccountPage';
import { AccountStatusPage } from './pages/AccountStatusPage';
import { AdminDashboard } from './pages/AdminDashboard';
import { AuthPages } from './pages/AuthPages';
import { HomePage } from './pages/HomePage';
import { JoinPage } from './pages/JoinPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { RoomPage } from './pages/RoomPage';
import { SettingsPage } from './pages/SettingsPage';
import { StudentDashboard } from './pages/StudentDashboard';
import { TeacherDashboard } from './pages/TeacherDashboard';
import {
  dashboardPathForRole,
  isRedirectAllowedForRole,
  matchJoinPath,
  matchRoomPath,
  navigate,
  useRouter
} from './router';
import { AuthProvider, useAuth } from './state/auth';

const RouterView: React.FC = () => {
  const { pathname, query } = useRouter();
  const { user, profile, loading: authLoading } = useAuth();
  const roomCode = matchRoomPath(pathname);
  const joinCode = matchJoinPath(pathname);

  // A stale #/auth?redirect=/admin (e.g. left behind by a previous logout)
  // must not send a freshly signed-in non-admin to the admin-denied screen.
  // Drop role-inappropriate redirects here, before AuthPages can follow
  // them, and land the user on their own dashboard instead.
  const rawRedirect = query.get('redirect') || '';
  const onAuthPage = pathname === '/auth' || pathname === '/auth/login' || pathname === '/auth/register';
  const inappropriateAuthRedirect =
    onAuthPage &&
    !authLoading &&
    Boolean(user) &&
    Boolean(profile) &&
    profile?.account_status === 'approved' &&
    rawRedirect.length > 0 &&
    !isRedirectAllowedForRole(rawRedirect, profile!.role);

  useEffect(() => {
    if (inappropriateAuthRedirect && profile) {
      navigate(dashboardPathForRole(profile.role), true);
    }
  }, [inappropriateAuthRedirect, profile]);

  if (inappropriateAuthRedirect) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#050A18] text-[#F4F7FF]" dir="rtl">
        <div className="text-sm font-bold">بنودّيك لمساحتك…</div>
      </div>
    );
  }

  if (pathname === '/privacy') {
    return <PrivacyPage />;
  }

  if (roomCode) {
    return <RoomPage roomCode={roomCode} />;
  }

  /* Home is a full-viewport scene experience: no header/footer chrome. */
  if (pathname === '/' || (joinCode === null && !['/auth', '/auth/login', '/auth/register', '/pending', '/account', '/admin', '/teacher', '/student', '/join', '/settings'].includes(pathname))) {
    return <HomePage />;
  }

  let page: React.ReactNode;
  if (joinCode !== null) {
    page = <JoinPage code={joinCode} />;
  } else {
    switch (pathname) {
      case '/auth':
      case '/auth/login':
        page = <AuthPages />;
        break;
      case '/auth/register':
        page = <AuthPages forcedMode="register" />;
        break;
      case '/pending':
        page = <AccountStatusPage />;
        break;
      case '/account':
        page = <AccountPage />;
        break;
      case '/admin':
        page = <AdminDashboard />;
        break;
      case '/teacher':
        page = <TeacherDashboard />;
        break;
      case '/student':
        page = <StudentDashboard />;
        break;
      case '/join':
        page = <JoinPage />;
        break;
      case '/settings':
        page = <SettingsPage />;
        break;
      default:
        page = <HomePage />;
        break;
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#070B16] text-[#EEF2FF]">
      <Navbar />
      <div className="flex-1">{page}</div>
    </div>
  );
};

export const App: React.FC = () => (
  <AuthProvider>
    <RouterView />
  </AuthProvider>
);

export default App;
