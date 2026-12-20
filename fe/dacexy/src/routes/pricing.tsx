import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Check } from "lucide-react";
import { startRazorpaySubscription } from "@/lib/api";

const TITLE = "Pricing — Dacexy AI, Your AI Employee";
const DESCRIPTION =
  "Instead of hiring another employee, hire DACEXY. Free to start, with predictable monthly AI-usage protection on every plan.";

export const Route = createFileRoute("/pricing")({
  component: PricingPage,
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: "/pricing" },
    ],
    links: [{ rel: "canonical", href: "/pricing" }],
  }),
});

const plans = [
  {
    name: "Free",
    price: "₹0",
    cadence: "forever",
    blurb: "For individuals trying DACEXY AI Business Advisor.",
    features: ["Up to 20 AI usage units / month", "₹20 monthly AI-usage protection budget", "Web-based business advisor", "Account management"],
    cta: "Start free",
    featured: false,
  },
  {
    name: "Pro",
    price: "₹2,000",
    cadence: "per month",
    blurb: "For small businesses and professionals needing advanced guidance.",
    features: [
      "Up to 200 AI usage units / month",
      "₹200 monthly AI-usage protection budget",
      "Priority response times",
      "Advanced strategy recommendations",
      "Desktop automation capabilities",
      "Email support",
    ],
    cta: "Subscribe",
    featured: true,
  },
  {
    name: "Enterprise",
    price: "₹10,000",
    cadence: "per month",
    blurb: "For teams and organizations with extensive AI needs.",
    features: [
      "Up to 1,000 AI usage units / month",
      "₹1,000 monthly AI-usage protection budget",
      "All Pro features",
      "Custom integrations",
      "Dedicated support",
      "Priority feature access",
    ],
    cta: "Subscribe",
    featured: false,
  },
];

const faqs = [
  ["What counts as a task?", "One instruction taken from goal to finished deliverable, however many research, browser and desktop steps it takes."],
  ["Do you train on our data?", "Never. Your files, documents and business data are never used for training, on any plan."],
  ["Which AI model is configured?", "DeepSeek is the configured provider in the shipped runtime. Additional OpenClaw-supported providers require their own configuration and credentials."],
  ["Cheaper than hiring?", "A full-time assistant costs thousands a month. DACEXY works 24/7 for a fraction of one salary."],
];

function PricingPage() {
  const [billingPlan, setBillingPlan] = useState<"business" | "enterprise" | null>(null);
  const [billingError, setBillingError] = useState("");

  async function beginBilling(plan: "business" | "enterprise") {
    setBillingPlan(plan);
    setBillingError("");
    try {
      await startRazorpaySubscription(plan);
    } catch (error) {
      setBillingError(error instanceof Error ? error.message : "Unable to start checkout.");
    } finally {
      setBillingPlan(null);
    }
  }

  return (
    <>
      <section className="relative overflow-hidden border-b border-border">
        <div className="aurora-backdrop pointer-events-none absolute inset-x-0 top-0 h-[380px]" aria-hidden="true" />
        <div className="relative mx-auto max-w-3xl px-6 py-20 text-center">
          <h1 className="text-5xl font-semibold md:text-6xl">
            Hire an employee, not another <span className="text-cinematic">AI tool</span>.
          </h1>
          <p className="mt-6 text-lg text-muted-foreground">
            Works 24/7. Never gets tired. Plans include explicit AI-usage cost protection so inference spend stays bounded.
          </p>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-6 lg:grid-cols-3">
          {plans.map((p) => (
            <div
              key={p.name}
              className={
                p.featured
                  ? "gradient-border surface-card relative p-8 shadow-[var(--shadow-float)]"
                  : "surface-card lift p-8"
              }
            >
              {p.featured && (
                <span
                  className="flow-gradient absolute -top-3 left-8 rounded-full px-3 py-1 text-[11px] font-medium text-primary-foreground"
                  style={{ backgroundImage: "var(--gradient-cinematic)" }}
                >
                  Most popular
                </span>
              )}
              <h2 className="text-lg font-semibold">{p.name}</h2>
              <p className="mt-2 text-sm text-muted-foreground">{p.blurb}</p>
              <div className="mt-6 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold">{p.price}</span>
                <span className="text-sm text-muted-foreground">{p.cadence}</span>
              </div>
              <ul className="mt-7 space-y-3 text-sm">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2.5">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <span className="text-muted-foreground">{f}</span>
                  </li>
                ))}
              </ul>
              {p.name === "Free" ? (
                <Link
                  to="/signup"
                  className="mt-8 block rounded-xl border border-border px-5 py-3 text-center text-sm font-medium transition-colors hover:bg-secondary"
                >
                  {p.cta}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => beginBilling(p.name === "Pro" ? "business" : "enterprise")}
                  disabled={billingPlan !== null}
                  className={
                    p.featured
                      ? "flow-gradient mt-8 block w-full rounded-xl px-5 py-3 text-center text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
                      : "mt-8 block w-full rounded-xl border border-border px-5 py-3 text-center text-sm font-medium transition-colors hover:bg-secondary disabled:cursor-wait disabled:opacity-60"
                  }
                  style={p.featured ? { backgroundImage: "var(--gradient-cinematic)" } : undefined}
                >
                  {billingPlan === (p.name === "Pro" ? "business" : "enterprise") ? "Opening checkout…" : p.cta}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {billingError && (
        <div className="mx-auto max-w-6xl px-6 pb-8">
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{billingError}</div>
        </div>
      )}

      <section className="border-t border-border bg-secondary/30">
        <div className="mx-auto max-w-4xl px-6 py-20">
          <h2 className="text-3xl font-semibold">Frequently asked</h2>
          <div className="mt-8 grid gap-6 md:grid-cols-2">
            {faqs.map(([q, a]) => (
              <div key={q} className="surface-card lift p-6">
                <h3 className="text-base font-semibold">{q}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}