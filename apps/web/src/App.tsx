import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { isIpad } from "@/lib/host";
import { go, useRoute } from "@/lib/router";
import { useStore } from "@/lib/store";
import { toastStore } from "@/lib/toast";
import { TooltipProvider, Spinner } from "@/components/ui";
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
      {toast && <div role="status" className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-[13px] text-white shadow-lg">{toast.text}</div>}
    </TooltipProvider>
  );
}
