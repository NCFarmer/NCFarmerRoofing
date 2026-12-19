import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type { Bootstrap } from './types';
import { SessionCtx, useSession } from './session';
import { AccountMenu, ChooseOwnPassword, LoginPage } from './components/Account';
import { Layout } from './components/Layout';
import { ErrorBox, Spinner, useToast } from './components/ui';
import { BoardPage } from './pages/BoardPage';
import { MeasurePage } from './pages/MeasurePage';
import { ContactsPage } from './pages/ContactsPage';
import { ContactFormPage } from './pages/ContactFormPage';
import { ContactPage } from './pages/ContactPage';
import { JobPage } from './pages/JobPage';
import { ReportBuilderPage } from './pages/ReportBuilderPage';
import { FeedPage } from './pages/FeedPage';
import { RevenuePage } from './pages/RevenuePage';
import { MapPage } from './pages/MapPage';
import { RemindersPage } from './pages/RemindersPage';
import { InvoicePage } from './pages/InvoicePage';
import { EstimatePage } from './pages/EstimatePage';
import { SettingsPage } from './pages/SettingsPage';
import { ImportPage } from './pages/ImportPage';
import { PublicGallery } from './pages/PublicGallery';
import { AttentionPage, CrewBuildsPage } from './pages/CrewPages';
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
  const [accountOpen, setAccountOpen] = useState(false);

  // Back from Microsoft after "Connect Outlook": say how it went, then tidy the address.
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const outcome = p.get('outlook');
    if (!outcome) return;
    if (outcome === 'connected') toast(`Outlook connected (${p.get('email')}). Emails can now be sent from it.`);
    else toast(p.get('message') || 'Outlook could not be connected.', 'error');
    for (const k of ['outlook', 'email', 'message']) p.delete(k);
    navigate({ pathname: location.pathname, search: p.toString() ? `?${p}` : '' }, { replace: true });
    void qc.refetchQueries({ queryKey: ['bootstrap'] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  useEffect(() => {
    const onAuth = () => void qc.refetchQueries({ queryKey: ['bootstrap'] });
    window.addEventListener('crm:auth', onAuth);
    return () => window.removeEventListener('crm:auth', onAuth);
  }, [qc]);

  const user = boot.data?.user ?? null;
  const session = useMemo(
    () =>
      user
        ? {
            user,
            companyName: boot.data?.companyName || DEFAULT_COMPANY_NAME,
            logoUrl: boot.data?.logoUrl ?? null,
            mapsKey: boot.data?.mapsKey ?? null,
            roofMeasure: !!boot.data?.roofMeasure,
            mailFrom: boot.data?.mailFrom ?? null,
            outlook: boot.data?.outlook ?? null,
            openAccount: () => setAccountOpen(true),
          }
        : null,
    [user, boot.data?.companyName, boot.data?.logoUrl, boot.data?.mapsKey, boot.data?.roofMeasure, boot.data?.mailFrom, boot.data?.outlook],
  );

  if (boot.isLoading) return <Spinner />;
  if (boot.error && !boot.data) return <ErrorBox error={boot.error} />;
  if (!session) return <LoginPage companyName={boot.data?.companyName || DEFAULT_COMPANY_NAME} logoUrl={boot.data?.logoUrl ?? null} />;
  if (session.user.mustChangePassword) return <ChooseOwnPassword user={session.user} />;

  return (
    <SessionCtx.Provider value={session}>
      <Layout>
        {session.user.role === 'crew' ? (
          // Crew: their builds and Needs attention, and the jobs those open.
          <Routes>
            <Route path="/" element={<CrewBuildsPage />} />
            <Route path="/attention" element={<AttentionPage />} />
            <Route path="/jobs/:id" element={<JobPage />} />
            <Route path="/reminders" element={<RemindersPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        ) : (
        <Routes>
          <Route path="/" element={<BoardPage />} />
          <Route path="/attention" element={<AttentionPage />} />
          <Route path="/contacts" element={<ContactsPage />} />
          <Route path="/contacts/new" element={<ContactFormPage />} />
          <Route path="/contacts/:id" element={<ContactPage />} />
          <Route path="/contacts/:id/edit" element={<ContactFormPage />} />
          <Route path="/jobs/:id" element={<JobPage />} />
          <Route path="/jobs/:id/report" element={<ReportBuilderPage />} />
          <Route path="/jobs/:id/invoices/:invoiceId" element={<InvoicePage />} />
          <Route path="/jobs/:id/estimates/:estimateId" element={<EstimatePage />} />
          <Route path="/revenue" element={<RevenuePage />} />
          <Route path="/map" element={<MapPage />} />
          <Route path="/measure" element={<MeasurePage />} />
          <Route path="/reminders" element={<RemindersPage />} />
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
        )}
      </Layout>
      {accountOpen && <AccountMenu user={session.user} onClose={() => setAccountOpen(false)} />}
    </SessionCtx.Provider>
  );
}
