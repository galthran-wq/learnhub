import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { isIpad } from "./lib/host";
import "./lib/nativeBridge";
import { App } from "./App";

if (isIpad) document.documentElement.classList.add("host-ipad");
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
