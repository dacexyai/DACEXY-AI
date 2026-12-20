import { createFileRoute, Link } from "@tanstack/react-router";

const TITLE = "Customers — DACEXY AI Early Access";
const DESCRIPTION =
  "Learn about the DACEXY AI early access program and how teams are using AI agents for business automation.";

export const Route = createFileRoute("/customers")({
  component: CustomersPage,
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: "/customers" },
    ],
    links: [{ rel: "canonical", href: "/customers" }],
  }),
});

const stories = [
  {
    company: "Early Access Program",
    sector: "Various industries",
    metric: "Coming soon",
    metricLabel: "customer stories",
    quote:
      "We're currently working with select customers during our early access program. Real customer stories will be shared here.",
    person: "DACEXY Team",
  },
];

function CustomersPage() {
  return (
    <>
      <section className="relative overflow-hidden border-b border-border">
        <div className="aurora-backdrop pointer-events-none absolute inset-x-0 top-0 h-[380px]" aria-hidden="true" />
        <div className="relative mx-auto max-w-3xl px-6 py-20 text-center">
          <h1 className="text-5xl font-semibold md:text-6xl">
            Teams that already <span className="text-cinematic">delegate</span>.
          </h1>
          <p className="mt-6 text-lg text-muted-foreground">
            From seed-stage teams to regulated banks, engineers use Dacexy to spend their hours on
            the decisions that matter.
          </p>
        </div>
      </section>

      <section className="mx-auto max-w-6xl space-y-6 px-6 py-16">
        {stories.map((s) => (
          <article key={s.company} className="surface-card grid gap-8 p-8 md:grid-cols-[220px_1fr] md:p-10">
            <div>
              <div className="font-display text-4xl font-semibold text-cinematic">{s.metric}</div>
              <div className="mt-2 text-sm text-muted-foreground">{s.metricLabel}</div>
              <div className="mt-6 text-xs tracking-[0.18em] text-muted-foreground uppercase">
                {s.sector}
              </div>
              <div className="mt-1 font-display text-lg font-semibold">{s.company}</div>
            </div>
            <blockquote className="border-l border-border pl-8">
              <p className="text-xl leading-relaxed">“{s.quote}”</p>
              <footer className="mt-5 text-sm text-muted-foreground">{s.person}</footer>
            </blockquote>
          </article>
        ))}
      </section>

      <section className="border-t border-border bg-secondary/30">
        <div className="mx-auto max-w-3xl px-6 py-20 text-center">
          <h2 className="text-3xl font-semibold md:text-4xl">Your team could be next</h2>
          <Link
            to="/contact"
            className="flow-gradient mt-8 inline-block rounded-xl px-6 py-3 text-sm font-medium text-primary-foreground shadow-[var(--shadow-float)] transition-opacity hover:opacity-90"
            style={{ backgroundImage: "var(--gradient-cinematic)" }}
          >
            Talk to sales
          </Link>
        </div>
      </section>
    </>
  );
}