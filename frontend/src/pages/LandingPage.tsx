import { useEffect, useMemo } from "react";
import { useLiveResource } from "@/hooks/useLiveResource";
import { useLandingSummary } from "@/hooks/useLandingSummary";
import { useMarketQuotes } from "@/hooks/useMarketQuotes";
import {
  fetchAlphas,
  fetchAlphaReadiness,
  fetchCleanInstallState,
  fetchDataCapabilities,
  fetchDataSourceSettings,
  fetchDeskCatalog,
  type AlphaListResponse,
} from "@/lib/landingApi";
import "@/components/landing/landing.css";
import { LandingNav } from "@/components/landing/LandingNav";
import { LandingFooter } from "@/components/landing/LandingFooter";
import { ScrollProgress } from "@/components/landing/primitives/ScrollProgress";
import { Hero } from "@/components/landing/sections/Hero";
import { LiveQuoteTape } from "@/components/landing/sections/LiveQuoteTape";
import { EvidenceField } from "@/components/landing/sections/EvidenceField";
import { GroundTruth } from "@/components/landing/sections/GroundTruth";
import { DeskSection } from "@/components/landing/sections/DeskSection";
import { OptionsSection } from "@/components/landing/sections/OptionsSection";
import { CleanInstall } from "@/components/landing/sections/CleanInstall";
import { OpenSource } from "@/components/landing/sections/OpenSource";
import { Faq } from "@/components/landing/sections/Faq";
import { FinalCta } from "@/components/landing/sections/FinalCta";

const isAlphaPartial = (response: AlphaListResponse) => response.truncated;

export function LandingPage() {
  useEffect(() => {
    const root = document.documentElement;
    const hadDark = root.classList.contains("dark");
    root.classList.add("dark", "landing-active");
    return () => {
      root.classList.remove("landing-active");
      if (!hadDark) root.classList.remove("dark");
    };
  }, []);

  const summary = useLandingSummary();
  const quotes = useMarketQuotes();
  const alphas = useLiveResource(fetchAlphas, {
    timeoutMs: 15000,
    refreshMs: 300000,
    isPartial: isAlphaPartial,
  });
  const readiness = useLiveResource(fetchAlphaReadiness, { timeoutMs: 15000, refreshMs: 300000 });
  const catalog = useLiveResource(fetchDeskCatalog, { timeoutMs: 15000, refreshMs: 300000 });
  const capabilities = useLiveResource(fetchDataCapabilities, { timeoutMs: 15000, refreshMs: 600000 });
  const dataSources = useLiveResource(fetchDataSourceSettings, { timeoutMs: 15000, refreshMs: 600000 });
  const cleanInstall = useLiveResource(fetchCleanInstallState, { timeoutMs: 12000, refreshMs: 60000 });

  const templates = useMemo(() => catalog.data?.templates ?? [], [catalog.data]);

  return (
    <div className="landing-root">
      <ScrollProgress />
      <a href="#main" className="landing-skip">
        Skip to main content
      </a>
      <LandingNav />
      <main id="main">
        <Hero summary={summary} quotes={quotes} />
        <LiveQuoteTape quotes={quotes} />
        <EvidenceField alphas={alphas} readiness={readiness} templates={templates} />
        <GroundTruth capabilities={capabilities} dataSources={dataSources} readiness={readiness} />
        <DeskSection catalog={catalog} />
        <OptionsSection />
        <CleanInstall state={cleanInstall} />
        <OpenSource summary={summary} />
        <Faq summary={summary} />
        <FinalCta />
      </main>
      <LandingFooter />
    </div>
  );
}
