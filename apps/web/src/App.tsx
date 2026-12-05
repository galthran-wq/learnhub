import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { shell } from "@/lib/host";
import { native } from "@/lib/nativeBridge";
import { go, useRoute } from "@/lib/router";
import { useStore } from "@/lib/store";
import { dismissToast, toastStore } from "@/lib/toast";
import { Dialogs, TooltipProvider, Spinner } from "@/components/ui";
import { Login } from "@/components/Login";
import { Projects } from "@/components/Projects";
import { Workspace } from "@/components/Workspace";
import { Settings } from "@/components/Settings";

export function App() {
  const route = useRoute();
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    // in the iPad app the shell owns the login (its device token is the session): it shows its own login screen
    const lost = () => { if (shell && native.available) native.send("auth_required", {}); setAuthed(false); };
    setUnauthorizedHandler(lost);
    api.me().then((m) => (m ? setAuthed(true) : lost())).catch(lost);
  }, []);

  useEffect(() => {
    if (authed === false && route.name !== "login") go({ name: "login" }, { replace: true });
  }, [authed, route.name]);

  const toast = useStore(toastStore);

  let body: React.ReactNode;
  if (authed === null) body = <div className="flex h-full items-center justify-center"><Spinner /></div>;
  else if (route.name === "login" || !authed) body = <Login onDone={() => { setAuthed(true); go("/", { replace: true }); }} />;
  else if (route.name === "projects") body = <Projects />;
  else if (route.name === "settings") body = <Settings />;
  else body = <Workspace route={route} />;

  return (
    <TooltipProvider>
      {body}
      {toast && (
        <div role="status" key={toast.id} data-toast className="card-in fixed left-1/2 top-[54px] z-[96] flex -translate-x-1/2 items-center gap-3.5 rounded-full bg-stone-800 px-4 py-2 text-ui text-stone-50 shadow-[var(--sh-lg)]">
          <span>{toast.text}</span>
          {toast.action && <button data-toast-action className="font-semibold text-accent-line hover:text-white" onClick={() => { const a = toast.action!; dismissToast(); a.run(); }}>{toast.action.label}</button>}
        </div>
      )}
      <Dialogs />
    </TooltipProvider>
  );
}
