/**
 * Report submission.
 *
 * Reports are POSTed to /api/reports and written to the moderation queue. A
 * report is anonymous: the server stores the description, the state and LGA, and
 * any evidence (an optional photo and/or a link) and nothing that identifies the
 * reporter. Nothing reaches the public map until a moderator approves it.
 */

import { useCallback, useState } from "react";
import CONFIG from "../config/config";

/** Create an anonymous report against the live moderation queue. */
export function useSubmitReport() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const submit = useCallback(async (values) => {
    setIsSubmitting(true);
    setError(null);

    try {
      const form = new FormData();
      form.append("type", values.type);
      form.append("description", values.description.trim());
      form.append("state", values.state);
      form.append("lga", values.lga.trim());
      if (values.evidence) form.append("evidence", values.evidence.trim());
      if (values.evidenceUrl) form.append("evidenceUrl", values.evidenceUrl.trim());
      // The image is already re-encoded and metadata-stripped by FileUpload.
      if (values.image instanceof File) form.append("image", values.image);

      const res = await fetch(`${CONFIG.API_BASE_URL}/api/reports`, {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || "The report could not be sent. Please try again.");
      }
      return data.data;
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setIsSubmitting(false);
    }
  }, []);

  return { submit, isSubmitting, error };
}

export default useSubmitReport;
