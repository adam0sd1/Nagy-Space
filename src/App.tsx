import React from 'react';
import { Navbar } from './components/Navbar';
import { AccountPage } from './pages/AccountPage';
import { AccountStatusPage } from './pages/AccountStatusPage';
import { AdminDashboard } from './pages/AdminDashboard';
import { AuthPages } from './pages/AuthPages';
import { HomePage } from './pages/HomePage';
import { JoinPage } from './pages/JoinPage';
import { RoomPage } from './pages/RoomPage';
import { SettingsPage } from './pages/SettingsPage';
import { StudentDashboard } from './pages/StudentDashboard';
import { TeacherDashboard } from './pages/TeacherDashboard';
import { matchJoinPath, matchRoomPath, useRouter } from './router';
import { AuthProvider } from './state/auth';

const RouterView: React.FC = () => {
  const { pathname } = useRouter();
  const roomCode = matchRoomPath(pathname);
  const joinCode = matchJoinPath(pathname);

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
