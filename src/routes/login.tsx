import { Button, Field, Fieldset, Input, Label } from "@headlessui/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { SubmitEvent, useEffect, useMemo, useState } from "react";
import AdminThemeToggle from "@/components/admin/AdminThemeToggle";
import { getSupabaseBrowserClient } from "@/utils/supabase/browser";
import { queryClient } from "@/utils/trpc";
import { trpc } from "@/utils/trpc";

type LoginSearch = {
  redirect?: string;
};

function getSafeRedirect(path: string | undefined): string {
  if (!path || !path.startsWith("/") || path.startsWith("//")) {
    return "/admin/dashboard";
  }

  return path;
}

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { redirect } = Route.useSearch();
  const navigate = useNavigate();
  const redirectTo = useMemo(() => getSafeRedirect(redirect), [redirect]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const supabase = getSupabaseBrowserClient();

    supabase.auth.getUser().then(({ data: { user }, error }) => {
      if (!isMounted || error || !user) {
        return;
      }

      navigate({ to: redirectTo, replace: true });
    });

    return () => {
      isMounted = false;
    };
  }, [navigate, redirectTo]);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const supabase = getSupabaseBrowserClient();

      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        setErrorMessage(error.message);
        return;
      }

      queryClient.invalidateQueries({
        queryKey: trpc.auth.getCurrentUser.queryKey(),
      });

      await navigate({ to: redirectTo, replace: true });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="adminAuth-shell">
      <section className="adminAuth-card">
        <header className="adminAuth-header">
          <div className="adminAuth-headerCopy">
            <h1 className="adminAuth-title">Admin Login</h1>
            <p className="adminAuth-subtitle">
              Sign in to access your dashboard.
            </p>
          </div>
          <div className="adminAuth-headerActions">
            <AdminThemeToggle />
          </div>
        </header>

        <form className="adminAuth-form" onSubmit={handleSubmit}>
          <Fieldset className="adminAuth-fieldset" disabled={isSubmitting}>
            <Field className="adminAuth-field">
              <Label className="adminAuth-label">Email</Label>
              <Input
                type="email"
                name="email"
                className="adminAuth-input"
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
                required
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="email"
              />
            </Field>

            <Field className="adminAuth-field">
              <Label className="adminAuth-label">Password</Label>
              <Input
                type="password"
                name="password"
                className="adminAuth-input"
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
                required
                autoComplete="current-password"
              />
            </Field>
          </Fieldset>

          {errorMessage ? (
            <p role="alert" className="adminAuth-error">
              {errorMessage}
            </p>
          ) : null}

          <Button
            type="submit"
            className="adminAuth-submit"
            disabled={isSubmitting}
          >
            {isSubmitting ? "Signing in..." : "Sign in"}
          </Button>
        </form>
      </section>
    </main>
  );
}
