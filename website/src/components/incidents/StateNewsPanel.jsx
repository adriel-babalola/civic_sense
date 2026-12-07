import { Newspaper, ShieldCheck, X, ExternalLink, MapPin } from "lucide-react";
import { cn } from "../../utils/cn";
import { fromApiStateName } from "../../data/states";
import { relativeTime } from "../../utils/formatters";
import { TypeBadge } from "../shared/Badge";

/**
 * The panel that opens when a state is selected on the incident map.
 *
 * Two kinds of item, kept separate because they carry different weight:
 *   - Approved reports: filed anonymously and cleared by a moderator.
 *   - Verified reporting: headlines from monitored outlets, tagged by state.
 *
 * When the index has nothing for a state it says so plainly rather than showing
 * an empty box. Rendered as a dialog opened by an interaction, dismissable, and
 * a right-side drawer on wide screens.
 */
export function StateNewsPanel({ state, articles = [], reports = [], isLoading = false, onClose, className }) {
  if (!state) return null;

  const displayName = fromApiStateName(state);
  const total = articles.length + reports.length;

  return (
    <>
      <div
        className="fixed inset-0 z-[900] bg-black/50 backdrop-blur-[1px]"
        aria-hidden="true"
        onClick={onClose}
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Incidents in ${displayName}`}
        className={cn(
          "cs-enter fixed right-0 top-0 z-[1000] flex h-full w-full max-w-md flex-col border-l border-line bg-surface shadow-2xl",
          className,
        )}
      >
        <header className="flex items-start gap-3 border-b border-line p-4">
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold uppercase tracking-[0.08em] text-fg-faint">
              Incident map
            </p>
            <h2 className="mt-0.5 truncate text-lg font-semibold text-fg">{displayName}</h2>
            <p className="mt-0.5 text-xs text-fg-muted">
              {isLoading
                ? "Loading…"
                : total
                  ? `${reports.length} approved report${reports.length === 1 ? "" : "s"} · ${articles.length} ${articles.length === 1 ? "story" : "stories"}`
                  : "Nothing indexed for this state"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-control border border-line p-1.5 text-fg-muted transition-colors hover:text-fg"
            aria-label="Close state panel"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {isLoading ? (
            <div className="space-y-3" role="status" aria-live="polite">
              {[0, 1, 2].map((key) => (
                <div key={key} className="cs-skeleton h-16 w-full rounded-card" />
              ))}
            </div>
          ) : total ? (
            <div className="space-y-5">
              {reports.length ? (
                <section>
                  <h3 className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-[0.08em] text-brand-bright">
                    <ShieldCheck size={12} aria-hidden="true" />
                    Approved reports
                  </h3>
                  <ul className="mt-2.5 space-y-3">
                    {reports.map((report) => (
                      <li key={report.id} className="cs-card p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <TypeBadge type={report.type} size="sm" />
                          {report.lga ? (
                            <span className="inline-flex items-center gap-1 text-2xs text-fg-muted">
                              <MapPin size={10} className="text-fg-faint" aria-hidden="true" />
                              {report.lga}
                            </span>
                          ) : null}
                          <span className="ml-auto text-2xs text-fg-faint">
                            {relativeTime(report.timestamp)}
                          </span>
                        </div>
                        <p className="mt-2 text-sm leading-relaxed text-fg-secondary">
                          {report.description}
                        </p>
                        {report.evidenceImage ? (
                          <img
                            src={report.evidenceImage}
                            alt="Evidence attached to this report"
                            className="mt-2 max-h-40 w-full rounded-control border border-line object-cover"
                          />
                        ) : null}
                        {report.evidenceUrl ? (
                          <a
                            href={report.evidenceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-2 inline-flex items-center gap-1 text-xs text-brand-bright hover:underline"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                            Evidence link
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {articles.length ? (
                <section>
                  <h3 className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-[0.08em] text-fg-faint">
                    <Newspaper size={12} aria-hidden="true" />
                    Verified reporting
                  </h3>
                  <ul className="mt-2.5 space-y-3">
                    {articles.map((article) => (
                      <li key={article.id || article.link}>
                        <a
                          href={article.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cs-card cs-card-interactive block p-3"
                        >
                          <p className="text-sm font-medium leading-snug text-fg">{article.title}</p>
                          {article.snippet ? (
                            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-fg-muted">
                              {article.snippet}
                            </p>
                          ) : null}
                          <p className="mt-2 flex items-center gap-2 text-2xs text-fg-faint">
                            <span className="inline-flex items-center gap-1">
                              <Newspaper size={10} aria-hidden="true" />
                              {article.source || "Unknown source"}
                            </span>
                            {article.pubDate ? (
                              <time dateTime={article.pubDate}>{relativeTime(article.pubDate)}</time>
                            ) : null}
                          </p>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          ) : (
            <div className="cs-card flex flex-col items-center px-6 py-10 text-center">
              <Newspaper size={18} className="text-fg-faint" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-fg">Nothing indexed for {displayName}</p>
              <p className="mt-1 max-w-xs text-sm text-fg-muted">
                No recent story or approved report names this state. An empty panel means we have
                nothing, not that nothing happened.
              </p>
            </div>
          )}
        </div>

        <footer className="border-t border-line p-3">
          <p className="text-2xs leading-relaxed text-fg-faint">
            Approved reports are filed anonymously and cleared by a moderator. Headlines are from
            monitored Nigerian outlets, tagged to a state by where the copy says the story happened.
          </p>
        </footer>
      </aside>
    </>
  );
}

export default StateNewsPanel;
