// @file apps/web/src/App.tsx

import { Bell } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router-dom";

import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { profileChanges } from "./features/profile-presentation/changes";
import {
  CatalogueHandoff,
  type CatalogueLease,
} from "./features/profile-presentation/personal";
import { useShellSession } from "./hooks/useShellSession";
import { cn } from "./lib/cn";
import {
  profilesPath,
  profilesSignIn,
  routerPath,
  routerSignIn,
  signInDestination,
} from "./lib/sign-in-destination";

const projectsEnabled =
  import.meta.env["VITE_NOLIA_PROJECT_QUALIFICATION"] === "1";
const WorkspaceProjectsPage = lazy(
  () => import("./features/private-projects/PrivateProjectsPage"),
);
const ManagementPage = lazy(
  () => import("./features/agent-profiles/MyProfiles"),
);
const RouterPage = lazy(() => import("./features/agent-routing/RouterPage"));

const HomePage = lazy(() =>
  import("./pages/HomePage").then((mod) => ({ default: mod.HomePage })),
);
const SignInPage = lazy(() =>
  import("./pages/SignInPage").then((mod) => ({ default: mod.SignInPage })),
);
const SignUpPage = lazy(() =>
  import("./pages/SignUpPage").then((mod) => ({ default: mod.SignUpPage })),
);
const VerifyEmailPage = lazy(() =>
  import("./pages/VerifyEmailPage").then((mod) => ({
    default: mod.VerifyEmailPage,
  })),
);
const RecoveryPage = lazy(() =>
  import("./pages/RecoveryPage").then((mod) => ({
    default: mod.RecoveryPage,
  })),
);
const CancelDeletionPage = lazy(() =>
  import("./pages/CancelDeletionPage").then((mod) => ({
    default: mod.CancelDeletionPage,
  })),
);
const ProfilePage = lazy(() =>
  import("./pages/ProfilePage").then((mod) => ({ default: mod.ProfilePage })),
);
const AccountDeletionPage = lazy(() =>
  import("./pages/AccountDeletionPage").then((mod) => ({
    default: mod.AccountDeletionPage,
  })),
);
const AdminPage = lazy(() =>
  import("./pages/AdminPage").then((mod) => ({ default: mod.AdminPage })),
);
const NotificationsPage = lazy(() =>
  import("./pages/NotificationsPage").then((mod) => ({
    default: mod.NotificationsPage,
  })),
);
const OAuthConsentPage = lazy(() =>
  import("./pages/OAuthConsentPage").then((mod) => ({
    default: mod.OAuthConsentPage,
  })),
);
const ConnectedApplications = lazy(() =>
  import("./components/ConnectedApplications").then((mod) => ({
    default: mod.ConnectedApplications,
  })),
);

function App() {
  const location = useLocation();
  const {
    identity,
    user,
    unread,
    suspended,
    lifetime,
    onPrivateEditor,
    retire,
  } = useShellSession(location);
  const { isLoading, isPending } = identity;
  // A paused background identity read can resume fetching with stale, previously
  // successful data. Do not expose a suspended private view until that read settles.
  const [waitForResumedRead, setWaitForResumedRead] = useState(false);
  if (!identity.isFetching && waitForResumedRead !== identity.isPaused) {
    setWaitForResumedRead(identity.isPaused);
  }
  const [handoff] = useState(() => new CatalogueHandoff());
  const go = useNavigate(),
    navigation = useNavigationType();
  const subject = user?.userId;
  const changes = useRef<ReturnType<typeof profileChanges> | null>(null);
  useEffect(() => {
    if (!subject) {
      return;
    }
    const bus = profileChanges(subject, (id) => handoff.notify(subject, id));
    changes.current = bus;
    return () => {
      bus.close();
      changes.current = null;
    };
  }, [subject, handoff]);
  useLayoutEffect(
    () => () => handoff.clear(),
    [handoff, subject, user?.sessionView, lifetime],
  );
  useLayoutEffect(() => {
    if (!onPrivateEditor) {
      handoff.clear();
    }
  }, [location.key, onPrivateEditor, handoff]);
  function receive(lease: CatalogueLease | null) {
    if (lease) {
      handoff.stage(lease);
    } else {
      handoff.clear();
    }
    go(routerPath);
  }
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {renderHeader()}

      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <Suspense
          fallback={
            <div className="rounded-3xl border border-slate-800/90 bg-slate-900/80 p-10 text-center text-slate-300">
              {t("common.loading")}
            </div>
          }
        >
          <Routes location={location}>
            <Route
              path="/"
              element={<HomePage user={user} loading={isLoading} />}
            />
            <Route
              path="/admin"
              element={
                user?.role === "admin" ? (
                  <AdminPage currentUserId={user.userId} />
                ) : (
                  <Navigate to="/" replace />
                )
              }
            />
            <Route
              path="/signin"
              element={
                user ? (
                  <Navigate
                    to={signInDestination(location.search, location.hash)}
                    replace
                  />
                ) : (
                  <SignInPage />
                )
              }
            />
            <Route path={routerPath} element={renderRouter(false)} />
            <Route
              path="/ai/projects"
              element={
                !projectsEnabled ? (
                  <Navigate to="/" replace />
                ) : (
                  (identityNotice() ??
                  (user && !suspended ? (
                    <WorkspaceProjectsPage
                      key={user.sessionView}
                      sessionView={user.sessionView}
                      subject={user.userId}
                    />
                  ) : (
                    <Navigate to="/signin" replace />
                  )))
                )
              }
            />
            <Route path={profilesPath} element={renderRouter(true)} />
            <Route path="/oauth/consent/:uid" element={<OAuthConsentPage />} />
            <Route
              path="/signup"
              element={
                user ? <Navigate to="/profile" replace /> : <SignUpPage />
              }
            />
            <Route path="/verify" element={<VerifyEmailPage />} />
            <Route path="/recovery" element={<RecoveryPage />} />
            <Route path="/cancel-deletion" element={<CancelDeletionPage />} />
            <Route
              path="/profile"
              element={
                user ? (
                  <ProfilePage user={user} />
                ) : (
                  <Navigate to="/signin" replace />
                )
              }
            />
            <Route
              path="/profile/deletion"
              element={
                user ? (
                  <AccountDeletionPage />
                ) : (
                  <Navigate to="/signin" replace />
                )
              }
            />
            <Route
              path="/profile/connected-applications"
              element={
                !isLoading &&
                (user ? (
                  <ConnectedApplications
                    key={user.userId}
                    userId={user.userId}
                  />
                ) : (
                  <Navigate to="/signin" replace />
                ))
              }
            />
            <Route
              path="/notifications"
              element={
                !isPending &&
                (user ? (
                  <NotificationsPage />
                ) : (
                  <Navigate to="/signin" replace />
                ))
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
  function identityNotice() {
    if (
      suspended ||
      identity.isPending ||
      identity.isPaused ||
      waitForResumedRead
    ) {
      return <output className="block">{t("common.loading")}</output>;
    }
    if (identity.isError) {
      return <p role="alert">{t("router.identityUnavailable")}</p>;
    }
    return null;
  }
  function renderRouter(manager: boolean) {
    const notice = identityNotice();
    if (suspended || !user) {
      return (
        notice ?? (
          <Navigate to={manager ? profilesSignIn : routerSignIn} replace />
        )
      );
    }
    if (location.search || location.hash) {
      return (
        notice ?? <Navigate to={manager ? profilesPath : routerPath} replace />
      );
    }
    // The catalogue and its consumer must agree on the actual authenticated session,
    // including a new sign-in for the same account, before any private view is rendered.
    const privateKey = JSON.stringify([
      user.userId,
      user.sessionView,
      lifetime,
    ]);
    if (manager && user.sessionView) {
      return (
        <ManagementPage
          key={privateKey + ":" + location.key}
          sessionView={user.sessionView}
          sessionKey={privateKey}
          identityNotice={notice}
          retire={retire}
          handoff={handoff}
          owner={user.userId}
          open={receive}
          materialChange={(id) => changes.current?.publish(id)}
        />
      );
    }
    if (manager || notice) {
      return notice ?? <p role="alert">{t("router.identityUnavailable")}</p>;
    }
    return (
      <RouterPage
        key={privateKey + ":" + location.key}
        subject={user.userId}
        lease={handoff.forRouter(
          location.key,
          user.userId,
          privateKey,
          navigation === "PUSH",
        )}
        manage={() => go(profilesPath)}
      />
    );
  }
  function renderHeader() {
    return (
      <header className="border-b border-slate-800 bg-slate-950/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-3xl bg-gradient-to-br from-violet-500 via-indigo-500 to-sky-500 shadow-lg shadow-violet-500/20">
              <span className="text-xl font-semibold text-white">A</span>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.28em] text-slate-400">
                Architecture
              </p>
              <h1 className="text-lg font-semibold text-white">IAM Studio</h1>
            </div>
          </Link>

          <nav className="flex flex-wrap items-center gap-2">
            <LanguageSwitcher />
            <Link
              to="/"
              className={cn(
                "rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                activeNavigationClass("/"),
              )}
            >
              {t("nav.home")}
            </Link>
            {user ? (
              <>
                <Link
                  to="/profile"
                  className={cn(
                    "rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                    activeNavigationClass("/profile"),
                  )}
                >
                  {t("nav.profile")}
                </Link>
                <Link
                  to="/notifications"
                  className={cn(
                    "relative inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                    activeNavigationClass("/notifications"),
                  )}
                >
                  <Bell className="h-4 w-4" />
                  {t("nav.notifications")}
                  {(unread.data?.count ?? 0) > 0 ? (
                    <span className="rounded-full bg-rose-500 px-2 py-0.5 text-xs font-semibold text-white">
                      {unread.data?.count}
                    </span>
                  ) : null}
                </Link>
                <Link
                  to={routerPath}
                  className={cn(
                    "rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                    activeNavigationClass(routerPath),
                  )}
                >
                  {t("router.title")}
                </Link>
                {projectsEnabled && (
                  <Link
                    className="rounded-full px-4 py-2 text-sm font-medium hover:bg-slate-800"
                    to="/ai/projects"
                  >
                    {t("securityCenter.managePrivateProjects")}
                  </Link>
                )}
                {!onPrivateEditor && (
                  <Link
                    className="rounded-full px-4 py-2 text-sm font-medium hover:bg-slate-800"
                    to={profilesPath}
                  >
                    {t("profiles.title")}
                  </Link>
                )}
                {user.role === "admin" ? (
                  <Link
                    to="/admin"
                    className={cn(
                      "rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                      activeNavigationClass("/admin"),
                    )}
                  >
                    {t("nav.admin")}
                  </Link>
                ) : null}
              </>
            ) : (
              <>
                <Link
                  to="/signin"
                  className={cn(
                    "rounded-full px-4 py-2 text-sm font-medium transition hover:bg-slate-800/80",
                    activeNavigationClass("/signin"),
                  )}
                >
                  {t("nav.signIn")}
                </Link>
                <Link
                  to="/signup"
                  className={cn(
                    "rounded-full border border-slate-700 bg-slate-950/80 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-900",
                    activeNavigationClass("/signup", "text-slate-200"),
                  )}
                >
                  {t("nav.signUp")}
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>
    );
  }
  function activeNavigationClass(path: string, inactive = "text-slate-400") {
    return location.pathname === path ? "bg-slate-800 text-white" : inactive;
  }
}

export default App;
