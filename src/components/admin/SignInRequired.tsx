import AdminThemeToggle from "./AdminThemeToggle";

/**
 * Shown when an admin page has no valid Cloudflare Access session, for
 * example after it expired while the page was open. Reloading the page sends
 * the browser through Access, which shows its login screen. This never
 * reloads on its own, so a misconfigured Access application can't loop.
 */
const SignInRequired = ({ returnTo }: { returnTo: string }) => (
  <main className="adminAuth-shell">
    <section className="adminAuth-card">
      <header className="adminAuth-header">
        <div className="adminAuth-headerCopy">
          <h1 className="adminAuth-title">Sign in required</h1>
          <p className="adminAuth-subtitle">
            Your admin session has ended. Sign in again to continue.
          </p>
        </div>
        <div className="adminAuth-headerActions">
          <AdminThemeToggle />
        </div>
      </header>
      {/* A full page load, so Cloudflare Access can show its login. */}
      <a className="adminAuth-submit" href={returnTo}>
        Sign in
      </a>
    </section>
  </main>
);

export default SignInRequired;
