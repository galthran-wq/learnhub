import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Button } from "./ui";

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password, totp.replace(/\s/g, ""));
      onDone();
    } catch (err) {
      const s = err instanceof ApiError ? err.status : 0;
      setError(s === 401 ? "Wrong password or code." : s === 429 ? "Too many attempts. Try again in a few minutes." : "Could not log in. Check the connection.");
    } finally { setBusy(false); }
  };

  return (
    <div className="flex h-full items-center justify-center bg-stone-50 px-4">
      <form onSubmit={submit} className="w-full max-w-[340px] rounded-2xl border border-stone-200 bg-white p-7 shadow-sm" id="login-form">
        <h1 className="text-xl font-semibold tracking-tight">learnhub</h1>
        <p className="mb-6 mt-1 text-[13px] text-stone-500">Log in to continue.</p>
        <label className="mb-1 block text-[12.5px] font-medium text-stone-600" htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)}
          className="mb-4 h-10 w-full rounded-lg border border-stone-200 px-3 text-[14px] focus:border-indigo-400 focus:outline-none" />
        <label className="mb-1 block text-[12.5px] font-medium text-stone-600" htmlFor="totp">Code from the authenticator app</label>
        <input id="totp" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={totp} onChange={(e) => setTotp(e.target.value)}
          className="mb-5 h-10 w-full rounded-lg border border-stone-200 px-3 text-[14px] tracking-widest tabular-nums focus:border-indigo-400 focus:outline-none" />
        {error && <p className="mb-3 text-[13px] text-red-600" role="alert">{error}</p>}
        <Button type="submit" variant="default" className="h-10 w-full" disabled={busy || !password}>{busy ? "Logging in…" : "Log in"}</Button>
      </form>
    </div>
  );
}
