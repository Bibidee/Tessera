import "./shim";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./app.css";
createRoot(document.getElementById("root")!).render(<App />);
if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("./sw.js").catch(() => { /* offline shell is an enhancement; the app works online without it */ });
