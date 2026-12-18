"use client";

/** Small shared UI primitives: spinner, error banner, empty state. */

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-8 text-sm text-ink/60">
      <span
        className="h-4 w-4 animate-spin rounded-full border-2 border-ink/20 border-t-ink"
        aria-hidden
      />
      {label ?? "Loading…"}
    </div>
  );
}

export function ErrorBanner({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-2xl border border-priority-do/30 bg-priority-do/5 p-4 text-sm"
    >
      <div className="font-medium text-priority-do">{message}</div>
      {detail ? <div className="text-ink/60">{detail}</div> : null}
      {onRetry ? (
        <button className="btn-ghost mt-1 self-start" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-ink/50">
      {children}
    </div>
  );
}

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function relativeTime(iso?: string | null): string {
  if (!iso) return "never";
  const diffMs = new Date(iso).getTime() - Date.now();
  const min = Math.round(diffMs / 60000);
  if (Math.abs(min) < 1) return "just now";
  if (Math.abs(min) < 60) return RELATIVE.format(min, "minute");
  const hr = Math.round(min / 60);
  if (Math.abs(hr) < 24) return RELATIVE.format(hr, "hour");
  return RELATIVE.format(Math.round(hr / 24), "day");
}
