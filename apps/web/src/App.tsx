import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { isIpad } from "@/lib/host";
import { go, useRoute } from "@/lib/router";
import { useStore } from "@/lib/store";
import { dismissToast, toastStore } from "@/lib/toast";
import { Dialogs, TooltipProvider, Spinner } from "@/components/ui";
import { Login } from "@/components/Login";
import { Projects } from "@/components/Projects";
import { Workspace } from "@/components/Workspace";
import { Panel } from "@/components/Panel";
import { Settings } from "@/components/Settings";

export function App() {
  const route = useRoute();
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setAuthed(false));
    api.me().then((m) => setAuthed(!!m)).catch(() => setAuthed(false));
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
  else body = isIpad ? <Panel route={route} /> : <Workspace route={route} />;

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
