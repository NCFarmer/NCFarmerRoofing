import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type { Bootstrap } from './types';
import { SessionCtx, useSession } from './session';
import { UserPicker } from './components/UserPicker';
import { SitePassword } from './components/SitePassword';
import { Layout } from './components/Layout';
import { ErrorBox, Spinner } from './components/ui';
import { BoardPage } from './pages/BoardPage';
import { ContactsPage } from './pages/ContactsPage';
import { ContactFormPage } from './pages/ContactFormPage';
import { ContactPage } from './pages/ContactPage';
import { JobPage } from './pages/JobPage';
import { ReportBuilderPage } from './pages/ReportBuilderPage';
import { FeedPage } from './pages/FeedPage';
import { SettingsPage } from './pages/SettingsPage';
import { ImportPage } from './pages/ImportPage';
import { PublicGallery } from './pages/PublicGallery';
import { DEFAULT_COMPANY_NAME } from '../../shared/constants';

function OwnerOnly({ children }: { children: ReactNode }) {
  const { user } = useSession();
  if (user.role !== 'owner') return <div className="p-6 text-sm text-slate-600">Only owners can open this page.</div>;
  return <>{children}</>;
}

function NotFound() {
  return <div className="p-6 text-sm text-slate-600">Page not found.</div>;
}

export function App() {
  const location = useLocation();
  if (location.pathname.startsWith('/s/')) {
    return (
      <Routes>
        <Route path="/s/:token" element={<PublicGallery />} />
      </Routes>
    );
  }
  return <SignedInApp />;
}

function SignedInApp() {
  const qc = useQueryClient();
  const boot = useQuery({ queryKey: ['bootstrap'], queryFn: () => api.get<Bootstrap>('/api/bootstrap'), staleTime: 60_000 });
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    const onAuth = () => void qc.refetchQueries({ queryKey: ['bootstrap'] });
    window.addEventListener('crm:auth', onAuth);
    return () => window.removeEventListener('crm:auth', onAuth);
  }, [qc]);

  const user = boot.data?.user ?? null;
  const session = useMemo(
    () => (user ? { user, companyName: boot.data?.companyName || DEFAULT_COMPANY_NAME, openPicker: () => setPickerOpen(true) } : null),
    [user, boot.data?.companyName],
  );

  if (boot.isLoading) return <Spinner />;
  if (boot.error && !boot.data) return <ErrorBox error={boot.error} />;
  if (boot.data?.needSitePassword) return <SitePassword />;
  if (!session) return <UserPicker current={null} />;

  return (
    <SessionCtx.Provider value={session}>
      <Layout>
        <Routes>
          <Route path="/" element={<BoardPage />} />
          <Route path="/contacts" element={<ContactsPage />} />
          <Route path="/contacts/new" element={<ContactFormPage />} />
          <Route path="/contacts/:id" element={<ContactPage />} />
          <Route path="/contacts/:id/edit" element={<ContactFormPage />} />
          <Route path="/jobs/:id" element={<JobPage />} />
          <Route path="/jobs/:id/report" element={<ReportBuilderPage />} />
          <Route
            path="/feed"
            element={
              <OwnerOnly>
                <FeedPage />
              </OwnerOnly>
            }
          />
          <Route
            path="/settings"
            element={
              <OwnerOnly>
                <SettingsPage />
              </OwnerOnly>
            }
          />
          <Route
            path="/settings/import"
            element={
              <OwnerOnly>
                <ImportPage />
              </OwnerOnly>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Layout>
      {pickerOpen && <UserPicker current={session.user} onClose={() => setPickerOpen(false)} />}
    </SessionCtx.Provider>
  );
}
