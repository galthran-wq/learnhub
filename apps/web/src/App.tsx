import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "@/lib/api";
import { shell } from "@/lib/host";
import { native } from "@/lib/nativeBridge";
import { go, useRoute } from "@/lib/router";
import { useStore } from "@/lib/store";
import { toastStore } from "@/lib/toast";
import { TooltipProvider, Spinner } from "@/components/ui";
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
      {toast && <div role="status" className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg bg-stone-900 px-4 py-2 text-[13px] text-white shadow-lg">{toast.text}</div>}
    </TooltipProvider>
  );
}
