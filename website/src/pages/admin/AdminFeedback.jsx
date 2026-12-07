import { useEffect, useState } from "react";
import { MessageSquare, Mail, Inbox } from "lucide-react";
import { Button } from "../../components/shared/Button";
import { fetchAdminFeedback, updateAdminFeedbackStatus } from "../../services/adminApi";
import { cn } from "../../utils/cn";

const TABS = [
  { key: "new", label: "New" },
  { key: "reviewed", label: "Reviewed" },
  { key: "archived", label: "Archived" },
  { key: "", label: "All" },
];

/**
 * Feedback inbox.
 *
 * The public form writes to /api/feedback with the message, an optional email,
 * the page it came from and an optional rating. This is the console side: read
 * each item and move it through new -> reviewed -> archived.
 */
export function AdminFeedback() {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("new");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchAdminFeedback({ status, limit: 50 });
      setItems(Array.isArray(res.data) ? res.data : []);
    } catch (e) {
      setError(e.message || "Could not load feedback.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const setItemStatus = async (id, next) => {
    setBusyId(id);
    try {
      await updateAdminFeedbackStatus(id, next);
      await load();
    } catch (e) {
      setError(e.message || "Could not update this item.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-white">Feedback</h1>
          <p className="mt-1 text-xs text-fg-muted">
            What visitors told us. Email is shown when they left one; the page is where they were.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={load} disabled={loading}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {TABS.map((tab) => (
          <button
            key={tab.key || "all"}
            type="button"
            onClick={() => setStatus(tab.key)}
            aria-pressed={status === tab.key}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              status === tab.key ? "bg-white/10 text-white" : "text-fg-muted hover:bg-white/5",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-300">
          {error}
        </div>
      ) : null}

      <div className="rounded-xl border border-white/[0.08] bg-[#121212]">
        {loading ? (
          <div className="space-y-2 p-4" aria-busy="true">
            {[0, 1, 2].map((key) => (
              <div key={key} className="h-14 w-full rounded-lg bg-white/[0.03]" />
            ))}
          </div>
        ) : items.length ? (
          items.map((item) => (
            <div key={item._id} className="border-b border-white/[0.06] p-4 last:border-0">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="whitespace-pre-wrap text-sm text-white">{item.message}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-fg-muted">
                    {item.email ? (
                      <span className="inline-flex items-center gap-1">
                        <Mail size={11} className="text-fg-faint" aria-hidden="true" />
                        <a href={`mailto:${item.email}`} className="hover:text-fg">
                          {item.email}
                        </a>
                      </span>
                    ) : (
                      <span className="text-fg-faint">No email</span>
                    )}
                    {item.page ? <span>on {item.page}</span> : null}
                    {item.rating ? <span>{item.rating}/5</span> : null}
                    <span>{new Date(item.timestamp).toLocaleString()}</span>
                  </div>
                </div>

                <div className="flex shrink-0 gap-2">
                  {status !== "reviewed" ? (
                    <Button size="sm" variant="secondary" disabled={busyId === item._id} onClick={() => setItemStatus(item._id, "reviewed")}>
                      Reviewed
                    </Button>
                  ) : null}
                  {status !== "archived" ? (
                    <Button size="sm" variant="secondary" disabled={busyId === item._id} onClick={() => setItemStatus(item._id, "archived")}>
                      Archive
                    </Button>
                  ) : null}
                  {status !== "new" ? (
                    <Button size="sm" variant="ghost" disabled={busyId === item._id} onClick={() => setItemStatus(item._id, "new")}>
                      Reopen
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ))
        ) : (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <Inbox size={20} className="text-fg-faint" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-fg">No feedback here</p>
            <p className="mt-1 text-xs text-fg-muted">
              Nothing in this status. New submissions appear under “New”.
            </p>
          </div>
        )}
      </div>

      <p className="flex items-center gap-1.5 text-2xs text-fg-faint">
        <MessageSquare size={11} aria-hidden="true" />
        Feedback is public input, not a verified claim. Nothing here is published automatically.
      </p>
    </div>
  );
}

export default AdminFeedback;
