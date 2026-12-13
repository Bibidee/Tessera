import { useEffect, useState } from "react";
import { NET } from "./config";
import { status } from "./chain";
import { NetBadge, useHash, useOnline } from "./ui";
import { Home, Explore, ProgrammePage, Help, Verify } from "./pages/public";
import { IdentityPage } from "./pages/identity";
import { ClaimPage, SponsorPage } from "./pages/claim";
import { BenefitsPage } from "./pages/benefits";
import { ProviderPage } from "./pages/provider";

const NAV: [string, string][] = [["/", "Home"], ["/explore", "Explore"], ["/benefits", "My benefits"], ["/provider", "Provider"], ["/sponsor", "Sponsor"], ["/verify", "Verify"], ["/help", "Help"]];

export function App() {
  const h = useHash(); const online = useOnline();
  const [chain, setChain] = useState<string>("checking…");
  useEffect(() => { status().then((s) => setChain(s.ok ? (s.stale ? `chain data stale (block ${s.height})` : `block ${s.height}`) : s.code === "NOT_DEPLOYED" ? "not deployed" : "unreachable")); }, [online]);
  const [, route, a, b] = h.split("/"); const r = "/" + (route ?? "");
  let page;
  if (r === "/") page = <Home />;
  else if (r === "/explore") page = <Explore />;
  else if (r === "/programme") page = <ProgrammePage id={a ?? ""} />;
  else if (r === "/identity") page = <IdentityPage />;
  else if (r === "/claim") page = <ClaimPage programme={a} />;
  else if (r === "/benefits") page = <BenefitsPage reserveFor={a} />;
  else if (r === "/provider") page = <ProviderPage />;
  else if (r === "/sponsor") page = <SponsorPage />;
  else if (r === "/verify") page = <Verify id={a} />;
  else if (r === "/help") page = <Help />;
  else page = <main><h1>Page not found</h1><a href="#/">Go home</a></main>;
  void b;
  const cur = (p: string) => (p === "/" ? r === "/" : r === p || (p === "/explore" && r === "/programme")) ? "page" : undefined;
  return <>
    <a className="skip" href="#content" onClick={(e) => { e.preventDefault(); document.getElementById("content")?.focus(); }}>Skip to content</a>
    <header className="top">
      <a className="word" href="#/">TESSERA</a><NetBadge />
      <span className="small muted" role="status">{online ? "Online" : "Offline"} · {chain}</span>
      <nav className="main" aria-label="Main">{NAV.map(([p, l]) => <a key={p} href={"#" + p} aria-current={cur(p)}>{l}</a>)}</nav>
    </header>
    {NET.test && <div className="banner warn">{NET.name === "local" ? "Local development chain." : "Test network."} Tokens here have no value. Nothing on this page is real money.</div>}
    {!online && <div className="banner warn">You are offline. Provider terminals can still accept previously synchronised vouchers; everything else waits for a connection. Nothing offline has been paid.</div>}
    <div id="content" tabIndex={-1}>{page}</div>
    <nav className="bottom" aria-label="Main (mobile)">{NAV.filter(([p]) => ["/", "/explore", "/benefits", "/provider", "/help"].includes(p)).map(([p, l]) => <a key={p} href={"#" + p} aria-current={cur(p)}>{l}</a>)}</nav>
  </>;
}
