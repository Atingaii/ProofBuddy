import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, ChevronDown, Eye, EyeOff, Globe, Lock, RefreshCw, User } from 'lucide-react';
import { BrandIcon } from '../components/BrandIcon';
import { api } from '../lib/api';
import type { UserAccount } from '../lib/types';
import type { Language, UIText } from '../lib/i18n';
import { Button, Input } from '../components/ui';

type AuthConfig = {
  registrationEnabled: boolean;
  turnstileSiteKey: string;
};

type TurnstileAPI = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileAPI;
  }
}

let turnstileScriptPromise: Promise<TurnstileAPI> | null = null;

function loadTurnstile(): Promise<TurnstileAPI> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-codex-bridge-turnstile]');
    const script = existing || document.createElement('script');
    const handleLoad = () => window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile unavailable'));
    script.addEventListener('load', handleLoad, { once: true });
    script.addEventListener('error', () => reject(new Error('Turnstile unavailable')), { once: true });
    if (!existing) {
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.dataset.codexBridgeTurnstile = 'true';
      document.head.appendChild(script);
    }
  }).catch((error) => {
    turnstileScriptPromise = null;
    throw error;
  });
  return turnstileScriptPromise;
}

export function LoginScreen({
  onLogin,
  language,
  setLanguage,
  t,
}: {
  onLogin: (user: UserAccount) => void;
  language: Language;
  setLanguage: (value: Language) => void;
  t: UIText;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetRef = useRef<string | null>(null);
  const requiresTurnstile = mode === 'register' && Boolean(authConfig?.turnstileSiteKey);

  const selectMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setError('');
    setPasswordVisible(false);
    setConfirmPasswordVisible(false);
  };

  useEffect(() => {
    let active = true;
    api<AuthConfig>('/api/auth/config')
      .then((config) => {
        if (active) setAuthConfig(config);
      })
      .catch(() => {
        if (active) setAuthConfig({ registrationEnabled: false, turnstileSiteKey: '' });
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (mode !== 'register' || !authConfig?.registrationEnabled || !authConfig.turnstileSiteKey || !turnstileContainerRef.current) return;
    let active = true;
    loadTurnstile()
      .then((turnstile) => {
        if (!active || !turnstileContainerRef.current) return;
        turnstileWidgetRef.current = turnstile.render(turnstileContainerRef.current, {
          sitekey: authConfig.turnstileSiteKey,
          action: 'register',
          theme: 'auto',
          callback: (token: string) => {
            setTurnstileToken(token);
            setError('');
          },
          'expired-callback': () => setTurnstileToken(''),
          'error-callback': () => {
            setTurnstileToken('');
            setError(t.securityVerificationFailed);
          },
        });
      })
      .catch(() => {
        if (active) setError(t.securityVerificationFailed);
      });
    return () => {
      active = false;
      if (turnstileWidgetRef.current && window.turnstile) {
        window.turnstile.remove(turnstileWidgetRef.current);
        turnstileWidgetRef.current = null;
      }
      setTurnstileToken('');
    };
  }, [authConfig, mode, t.securityVerificationFailed]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    const form = new FormData(e.currentTarget);
    const password = String(form.get('password') || '');
    if (mode === 'register' && password !== String(form.get('confirmPassword') || '')) {
      setError(t.passwordsDoNotMatch);
      setLoading(false);
      return;
    }
    if (requiresTurnstile && !turnstileToken) {
      setError(t.completeSecurityVerification);
      setLoading(false);
      return;
    }
    try {
      const data = await api<{ user: UserAccount }>(mode === 'register' ? '/api/register' : '/api/login', {
        method: 'POST',
        body: JSON.stringify({
          username: String(form.get('username') || ''),
          password,
          ...(requiresTurnstile ? { turnstileToken } : {}),
        }),
      });
      onLogin(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.connectionFailed);
      if (mode === 'register' && turnstileWidgetRef.current && window.turnstile) {
        window.turnstile.reset(turnstileWidgetRef.current);
        setTurnstileToken('');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="phone-page phone-auth proofbuddy-auth-backdrop min-h-screen w-full flex items-center justify-center text-foreground p-4 sm:p-6">
      <div className="w-full max-w-[400px] flex flex-col gap-5">
        <div className="proofbuddy-auth-card p-6 sm:p-7 flex flex-col gap-6">
          <div className="flex flex-col items-center gap-2 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-surface)] shadow-2xs mb-1">
              <BrandIcon size={40} />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">ProofBuddy</h1>
            <p className="text-xs leading-relaxed text-muted-foreground max-w-[280px]">
              {t.secureConnection}
            </p>
          </div>

          {authConfig?.registrationEnabled && (
            <div className="grid h-10 grid-cols-2 rounded-lg border border-border bg-muted p-1" role="tablist" aria-label="Authentication mode">
              <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => selectMode('login')} className={`rounded-md text-sm font-medium transition-colors ${mode === 'login' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'}`}>
                {t.signIn}
              </button>
              <button type="button" role="tab" aria-selected={mode === 'register'} onClick={() => selectMode('register')} className={`rounded-md text-sm font-medium transition-colors ${mode === 'register' ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'}`}>
                {t.createAccount}
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground/90 leading-none" htmlFor="username">
                  {t.username}
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input id="username" name="username" placeholder="admin" className="pl-9 bg-input-background border-input" autoComplete="username" required />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground/90 leading-none" htmlFor="password">
                  {t.password}
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input id="password" name="password" type={passwordVisible ? 'text' : 'password'} placeholder="••••••••••" className="pl-9 pr-10 bg-input-background border-input" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={mode === 'register' ? 10 : undefined} required />
                  <button
                    type="button"
                    className="absolute right-0 top-0 flex h-full w-10 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    aria-label={passwordVisible ? t.hidePassword : t.showPassword}
                    aria-pressed={passwordVisible}
                    onClick={() => setPasswordVisible((visible) => !visible)}
                  >
                    {passwordVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {mode === 'register' && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground/90 leading-none" htmlFor="confirmPassword">
                    {t.confirmPassword}
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input id="confirmPassword" name="confirmPassword" type={confirmPasswordVisible ? 'text' : 'password'} placeholder="••••••••••" className="pl-9 pr-10 bg-input-background border-input" autoComplete="new-password" minLength={10} required />
                    <button
                      type="button"
                      className="absolute right-0 top-0 flex h-full w-10 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={confirmPasswordVisible ? t.hidePassword : t.showPassword}
                      aria-pressed={confirmPasswordVisible}
                      onClick={() => setConfirmPasswordVisible((visible) => !visible)}
                    >
                      {confirmPasswordVisible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {requiresTurnstile && <div ref={turnstileContainerRef} className="min-h-[65px] w-full overflow-hidden flex justify-center" />}

            {error && (
              <div role="alert" data-testid="login-error-alert" className="p-3 text-xs leading-relaxed bg-destructive/10 text-destructive rounded-lg border border-destructive/25 flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <p>{error}</p>
              </div>
            )}

            <Button type="submit" className="w-full h-10 rounded-lg font-medium" disabled={loading}>
              {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : mode === 'register' ? t.createAccount : t.connectToWorkspace}
            </Button>
          </form>
        </div>

        <div className="flex justify-center">
          <div className="flex items-center gap-1 rounded-lg border border-border/80 bg-card/80 px-2 py-1 backdrop-blur-xs">
            <Button variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground gap-1.5" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}>
              <Globe className="h-3.5 w-3.5" />
              {language === 'zh' ? t.chinese : t.english}
              <ChevronDown className="h-3 w-3 opacity-50" />
            </Button>
            <div className="h-3.5 w-px bg-border" />
            <a href="/help" className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
              <BookOpen className="h-3.5 w-3.5" />{language === 'zh' ? '使用帮助' : 'Help'}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
