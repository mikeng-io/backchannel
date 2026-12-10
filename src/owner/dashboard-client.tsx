// Browser entry, bundled by scripts/build-ui.ts and inlined into the dashboard page. The page
// script fetches /owner/api/overview and calls `bcCharts.render(overview)`; the three charts are
// stock shadcn/ui chart components (Recharts), client-rendered into empty mount points. Charts
// take their colours from the theme's CSS variables, so they follow the light/dark switch.
// ChartConfig entries carry labels only: giving them colours would make the stock ChartStyle
// emit a <style> element, which the page's CSP (nonce-only styles) would block.

import { createRoot, type Root } from "react-dom/client";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "../html/ui/chart.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../html/ui/empty.tsx";
import type { Overview } from "./overview-routes.ts";

// The project compiles against Worker types, which have no DOM; these are the calls used.
declare const document: { getElementById(id: string): Element | null };

const DAY_MS = 86_400_000;
const roots = new Map<string, Root>();

function mount(id: string, node: React.ReactNode) {
  const el = document.getElementById(id);
  if (!el) return;
  let root = roots.get(id);
  if (!root) {
    root = createRoot(el);
    roots.set(id, root);
  }
  root.render(node);
}

const nothing = (text: string) => (
  <Empty className="h-56 border">
    <EmptyHeader>
      <EmptyTitle>No data</EmptyTitle>
      <EmptyDescription>{text}</EmptyDescription>
    </EmptyHeader>
  </Empty>
);

function days(at: number) {
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(at - (6 - i) * DAY_MS);
    return {
      day: date.toLocaleDateString(undefined, { weekday: "short" }),
      full: date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }),
    };
  });
}

const postsConfig = { posts: { label: "Posts" } } satisfies ChartConfig;

function PostsChart({ overview }: { overview: Overview }) {
  const labels = days(overview.at);
  const data = overview.posts.perDay.map((posts, i) => ({ ...labels[i], posts }));
  return (
    <ChartContainer config={postsConfig} className="h-56 w-full">
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={(_, items) => String(items[0]?.payload?.full ?? "")}
            />
          }
        />
        <Bar
          dataKey="posts"
          fill="var(--primary)"
          radius={[4, 4, 0, 0]}
          maxBarSize={40}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );
}

// The stock theme's chart tokens are greys, so groups differ by lightness (rejections use the
// destructive token); the legend and the tooltip name each group, and a 2px surface-coloured
// stroke separates the stacked segments. Stack order keeps the two lightest groups apart.
const GROUPS = [
  { key: "pairing", label: "Bots", fill: "var(--chart-1)", test: /^bot\./ },
  { key: "rejections", label: "Rejections", fill: "var(--destructive)", test: /rejected$/ },
  { key: "webhooks", label: "Webhooks", fill: "var(--chart-2)", test: /^webhook\./ },
  { key: "owner", label: "Owner", fill: "var(--primary)", test: /^owner\./ },
] as const;

const eventsConfig = Object.fromEntries(
  GROUPS.map((g) => [g.key, { label: g.label }]),
) satisfies ChartConfig;

function groupOf(evt: string) {
  // Rejections are checked first: "owner.session_rejected" is a rejection, not an owner event.
  return (
    GROUPS.find((g) => g.key === "rejections" && g.test.test(evt)) ??
    GROUPS.find((g) => g.test.test(evt))
  );
}

function EventsChart({ overview }: { overview: Overview }) {
  const labels = days(overview.at);
  const data = overview.eventsPerDay.map((counts, i) => {
    const row: Record<string, number | string | undefined> = { ...labels[i] };
    for (const g of GROUPS) row[g.key] = 0;
    for (const [evt, n] of Object.entries(counts)) {
      const g = groupOf(evt);
      if (g) row[g.key] = Number(row[g.key]) + n;
    }
    return row;
  });
  return (
    <ChartContainer config={eventsConfig} className="h-56 w-full">
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              labelFormatter={(_, items) => String(items[0]?.payload?.full ?? "")}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        {GROUPS.map((g) => (
          <Bar
            key={g.key}
            dataKey={g.key}
            stackId="events"
            fill={g.fill}
            stroke="var(--card)"
            strokeWidth={2}
            maxBarSize={40}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}

const mentionsConfig = { count: { label: "Mentions" } } satisfies ChartConfig;

function MentionsChart({ overview }: { overview: Overview }) {
  const { acked, seenNotAcked, unseen } = overview.mentions;
  const data = [
    { outcome: "Acked", count: acked, fill: "var(--primary)" },
    { outcome: "Seen, not acked", count: seenNotAcked, fill: "var(--chart-2)" },
    { outcome: "Unseen", count: unseen, fill: "var(--chart-1)" },
  ];
  return (
    <ChartContainer config={mentionsConfig} className="h-56 w-full">
      <BarChart data={data} layout="vertical" margin={{ left: 0, right: 32, top: 8 }}>
        <CartesianGrid horizontal={false} />
        <XAxis type="number" hide />
        <YAxis dataKey="outcome" type="category" tickLine={false} axisLine={false} width={104} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideIndicator />} />
        <Bar dataKey="count" radius={4} maxBarSize={32} isAnimationActive={false}>
          {data.map((d) => (
            <Cell key={d.outcome} fill={d.fill} />
          ))}
          <LabelList dataKey="count" position="right" className="fill-foreground" fontSize={12} />
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// The page script calls this; globalThis has no `bcCharts` in the Worker types, hence the cast.
(globalThis as unknown as { bcCharts: { render(overview: Overview): void } }).bcCharts = {
  render(overview) {
    mount(
      "chart-posts",
      overview.posts.last7d === 0 ? (
        nothing("No live posts in the last 7 days.")
      ) : (
        <PostsChart overview={overview} />
      ),
    );
    mount(
      "chart-events",
      overview.eventsPerDay.every((d) => sum(Object.values(d)) === 0) ? (
        nothing("No activity events in the last 7 days.")
      ) : (
        <EventsChart overview={overview} />
      ),
    );
    const m = overview.mentions;
    mount(
      "chart-mentions",
      m.acked + m.seenNotAcked + m.unseen === 0 ? (
        nothing("No mentions in live posts from the last 7 days.")
      ) : (
        <MentionsChart overview={overview} />
      ),
    );
  },
};
