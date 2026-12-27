import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import logoDark from '../assets/dnasset-logo.png';
import logoWhite from '../assets/dnasset-logo-white.png';
import { useAuth } from '../hooks/auth';
import { ApiError, get, isDevAuthEnabled } from '../services/api';
import { safeRedirectTarget } from '../services/authAdapter';
import type { DevPersonaOption } from '../types/auth';

function BrandLogo() {
  return (
    <span className="login-logo">
      <img className="logo-for-light" src={logoDark} alt="DNAsset" />
      <img className="logo-for-dark" src={logoWhite} alt="DNAsset" />
    </span>
  );
}

function DevPersonaSignIn({ nextPath }: { readonly nextPath: string }) {
  const { switchDevPersona } = useAuth();
  const navigate = useNavigate();
  const [selectedUserId, setSelectedUserId] = useState('');
  const [mfaVerified, setMfaVerified] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const personasQuery = useQuery<DevPersonaOption[]>({
    queryKey: ['auth', 'dev-personas'],
    queryFn: () => get<DevPersonaOption[]>('/auth/dev-personas'),
    retry: false,
  });

  const personas = personasQuery.data ?? [];
  const activePersona = personas.find((p) => p.user_id === selectedUserId) ?? personas[0] ?? null;

  useEffect(() => {
    if (!selectedUserId && personas.length > 0 && personas[0]) {
      setSelectedUserId(personas[0].user_id);
    }
  }, [personas, selectedUserId]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activePersona) return;
    setErrorMessage('');
    setSubmitting(true);
    try {
      await switchDevPersona({
        user_id: activePersona.user_id,
        company_id: activePersona.company_id,
        roles: activePersona.roles,
        mfa_verified: mfaVerified,
      });
      navigate(nextPath, { replace: true });
    } catch (error: unknown) {
      setErrorMessage(error instanceof ApiError ? error.message : 'Could not start development session.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <fieldset className="fld" disabled={personasQuery.isLoading || submitting}>
        <legend>Select a development persona</legend>
        {personasQuery.isLoading && <p className="muted">Loading seeded personas…</p>}
        {personasQuery.isError && (
          <div className="form-err" role="alert">
            Could not load seeded personas from FastAPI.
          </div>
        )}
        {personas.map((persona) => (
          <label key={persona.user_id} className="fld" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <input
              type="radio"
              name="dev-persona"
              value={persona.user_id}
              checked={activePersona?.user_id === persona.user_id}
              onChange={() => setSelectedUserId(persona.user_id)}
            />
            <span>
              <strong>{persona.display_name}</strong>
              {persona.designation_title ? ` — ${persona.designation_title}` : ''}
              {' '}
              ({persona.roles.join(', ')})
            </span>
          </label>
        ))}
      </fieldset>
      <div className="fld">
        <label htmlFor="dev-mfa" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input
            id="dev-mfa"
            type="checkbox"
            checked={mfaVerified}
            onChange={(e) => setMfaVerified(e.target.checked)}
          />
          <span>Verify MFA step-up claim</span>
        </label>
      </div>
      {errorMessage && (
        <div className="form-err" role="alert">
          {errorMessage}
        </div>
      )}
      <button className="btn primary" type="submit" disabled={!activePersona || submitting}>
        {submitting ? 'Signing in…' : 'Continue with selected persona'}
      </button>
    </form>
  );
}

export function Login() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextPath = safeRedirectTarget(searchParams.get('next'));
  const devMode = isDevAuthEnabled();
  const [retrying, setRetrying] = useState(false);

  return (
    <div className="login-wrap">
      <div className="login-l">
        <main className="login-card">
          <BrandLogo />
          <div>
            <h1>Sign in</h1>
            <p className="muted">DNAsset HRMS · People &amp; HR</p>
          </div>
          {devMode ? (
            <DevPersonaSignIn nextPath={nextPath} />
          ) : (
            <div>
              <p className="muted">
                Authentication is managed by your BTP Enterprise Single Sign-On gateway.
              </p>
              <button
                className="btn primary"
                type="button"
                disabled={retrying}
                onClick={async () => {
                  setRetrying(true);
                  try {
                    await refresh();
                    navigate(nextPath, { replace: true });
                  } finally {
                    setRetrying(false);
                  }
                }}
              >
                {retrying ? 'Checking SSO session…' : 'Retry SSO session'}
              </button>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

export function SetupPassword() {
  return (
    <div className="login-wrap">
      <div className="login-l">
        <main className="login-card">
          <BrandLogo />
          <h1>Account provisioning</h1>
          <p className="muted">
            Credentials and password resets are managed centrally by Microsoft Entra ID and the BTP Shared Platform.
          </p>
          <Link className="btn primary" to="/login">
            Return to sign in
          </Link>
        </main>
      </div>
    </div>
  );
}
