import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, Eye, EyeOff, LogOut, ArrowLeft, RefreshCw } from 'lucide-react';
import { accountRequest, type AccountUser } from './api';
import './account.css';

export function AccountGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  async function checkSession() {
    setLoading(true); setError(''); setSessionError(false);
    try { const data = await accountRequest<{ user: AccountUser | null }>('session'); setUser(data.user?.role === 'admin' ? data.user : null); }
    catch (e) { setError((e as Error).message); setSessionError(true); }
    finally { setLoading(false); }
  }
  useEffect(() => { void checkSession(); }, []);
  useEffect(() => {
    if (user && location.pathname !== '/admin') window.history.replaceState(null, '', '/admin');
  }, [user]);
  useEffect(() => {
    const onFocus = () => { void accountRequest<{user: AccountUser | null}>('session').then(data => { setUser(data.user?.role === 'admin' ? data.user : null); }).catch(() => {}); };
    window.addEventListener('focus', onFocus); window.addEventListener('seatflow:unauthorized', onFocus);
    return () => { window.removeEventListener('focus', onFocus); window.removeEventListener('seatflow:unauthorized', onFocus); };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true); setError('');
    try {
      const data = await accountRequest<{user: AccountUser}>('signin', { email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') });
      setUser(data.user);
    } catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  }
  async function signout() {
    if (pending) return; setPending(true); setError('');
    try { await accountRequest('signout', {}); window.location.assign('/'); }
    catch (e) { setError((e as Error).message); setPending(false); }
  }
  if (loading) return <main className="sf-auth-loading"><span className="sf-auth-spinner" aria-hidden="true" /><p role="status">Opening your workspace…</p></main>;
  if (user) return <div className="sf-account-shell"><header className="sf-account-bar"><a href="/" className="sf-home-link"><ArrowLeft size={14} aria-hidden="true" /> View website</a><span className="sf-account-welcome"><strong>Admin dashboard</strong> · {user.email}</span><button type="button" onClick={() => window.dispatchEvent(new Event('seatflow:refresh'))}><RefreshCw size={14} aria-hidden="true" /> Refresh</button><button type="button" onClick={signout} disabled={pending}><LogOut size={14} aria-hidden="true" />{pending ? 'Signing out…' : 'Sign out'}</button></header>{error && <p className="sf-account-error" role="alert">{error}</p>}{children}</div>;
  return <main className="sf-auth-page"><section className="sf-auth-story"><a className="sf-auth-brand" href="/">seatflow<span>.</span></a><div className="sf-auth-story-copy"><span className="sf-auth-kicker">YOUR RESTAURANT. IN RHYTHM.</span><h1>A full house.<br />A clear head.<br /><em>A great service.</em></h1><p>The private workspace for your restaurant. Every reservation, every arrival, every table.</p><div className="sf-auth-mini-room" aria-hidden="true">{['01','02','03','04','05','06'].map(t => <span key={t} className={t === '05' ? 'is-picked' : ''}>{t}</span>)}</div></div><span className="sf-auth-caption">Thoughtfully seated. Warmly welcomed.</span></section><section className="sf-auth-form-side"><a href="/" className="sf-auth-back"><ArrowLeft size={15} aria-hidden="true" /> Back to website</a><div className="sf-auth-form-wrap"><span className="sf-auth-kicker">RESTAURANT TEAM ACCESS</span><h2>Welcome back.</h2><p className="sf-auth-intro">Sign in as an admin to view guest bookings and manage your dining room.</p>{sessionError ? <div className="sf-auth-service-error"><p role="alert">{error}</p><button className="sf-auth-submit" onClick={() => void checkSession()}>Retry connection</button></div> : <form onSubmit={submit}><div className="sf-auth-field"><label htmlFor="account-email">Admin email</label><input id="account-email" name="email" type="email" autoComplete="username" placeholder="admin@seatflow.local" maxLength={254} required disabled={pending} /></div><div className="sf-auth-field"><label htmlFor="account-password">Password</label><div className="sf-auth-password"><input id="account-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" minLength={1} maxLength={128} required disabled={pending} /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(v => !v)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></div>{error && <div className="sf-auth-error" role="alert">{error}</div>}<button className="sf-auth-submit" type="submit" disabled={pending}><span>{pending ? 'Signing in…' : 'Sign in to dashboard'}</span>{pending ? <span className="sf-auth-spinner" /> : <ArrowUpRight size={19} aria-hidden="true" />}</button></form>}<p className="sf-auth-footnote">Looking for a table? <a href="/reserve">Reserve as a guest</a>.<br />No account needed for customer reservations.</p></div><span className="sf-auth-bottom">The Olive Room · Pune · Dinner, thoughtfully arranged.</span></section></main>;
}
