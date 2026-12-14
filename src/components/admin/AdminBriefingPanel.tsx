"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { candidateIdFromContent } from "@/lib/agent/briefing-content";
import { getAuthHeaders } from "@/lib/supabase/auth-headers";

type BriefingContent = {
  faultLines?: Array<{ title: string; detail: string }>;
  threads?: Array<{ prompt: string; why: string }>;
  guidance?: string;
};

type Briefing = {
  id: string;
  audience: "CURATOR" | "APPLICANT";
  content: unknown;
  candidateId?: string | null;
  matchId: string | null;
  model: string | null;
  createdAt: string;
  agentProfile: { id: string; version: number; depth: string } | null;
};

function describedCandidate(briefing: Briefing): string | null {
  if (typeof briefing.candidateId === "string" && briefing.candidateId) {
    return briefing.candidateId;
  }
  return candidateIdFromContent(briefing.content);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function renderContent(content: unknown) {
  const c = (content ?? {}) as BriefingContent;
  const hasStructured =
    (c.faultLines?.length ?? 0) > 0 ||
    (c.threads?.length ?? 0) > 0 ||
    !!c.guidance;

  if (!hasStructured) {
    return (
      <pre className="whitespace-pre-wrap text-xs text-navy-soft">
        {JSON.stringify(content, null, 2)}
      </pre>
    );
  }

  return (
    <div className="space-y-3 text-sm">
      {c.guidance && (
        <p className="text-navy-soft">
          <span className="font-medium text-navy">Guidance: </span>
          {c.guidance}
        </p>
      )}
      {c.faultLines && c.faultLines.length > 0 && (
        <div>
          <p className="font-medium text-navy">Fault lines</p>
          <ul className="mt-1 list-inside list-disc space-y-1 text-navy-soft">
            {c.faultLines.map((f, i) => (
              <li key={i}>
                <span className="font-medium text-navy">{f.title}:</span>{" "}
                {f.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
      {c.threads && c.threads.length > 0 && (
        <div>
          <p className="font-medium text-navy">Conversation threads</p>
          <ul className="mt-1 list-inside list-disc space-y-1 text-navy-soft">
            {c.threads.map((t, i) => (
              <li key={i}>
                <span className="font-medium text-navy">{t.prompt}</span>
                {t.why && <span> — {t.why}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Curator-facing panel on the application detail page. Lists agent
 * briefings for this applicant and can generate one against a candidate.
 */
export default function AdminBriefingPanel({
  applicantId,
}: {
  applicantId: string;
}) {
  const [briefings, setBriefings] = useState<Briefing[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [candidateId, setCandidateId] = useState("");
  const [audience, setAudience] = useState<"CURATOR" | "APPLICANT">("CURATOR");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [activeApplicantId, setActiveApplicantId] = useState(applicantId);
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const generateSeq = useRef(0);

  // Clear during render so the first paint for a new applicant never shows
  // the previous applicant's briefings or error.
  if (activeApplicantId !== applicantId) {
    setActiveApplicantId(applicantId);
    setBriefings(null);
    setError(null);
    setGenerateError(null);
    setGenerating(false);
    setCandidateId("");
  }

  const run = useCallback(
    async (id: string, signal: AbortSignal, seq: number) => {
      setError(null);
      try {
        const headers = await getAuthHeaders();
        if (signal.aborted || seq !== requestSeq.current) return;
        if (!headers) return;
        const res = await fetch(`/api/admin/applicants/${id}/briefings`, {
          headers,
          signal,
        });
        if (signal.aborted || seq !== requestSeq.current) return;
        if (!res.ok) throw new Error("Failed to load briefings");
        const json = (await res.json()) as { briefings?: Briefing[] };
        if (signal.aborted || seq !== requestSeq.current) return;
        setBriefings(json.briefings ?? []);
      } catch (e) {
        if (signal.aborted || seq !== requestSeq.current || isAbortError(e)) {
          return;
        }
        setError(e instanceof Error ? e.message : "Failed to load briefings");
      }
    },
    [],
  );

  const start = useCallback(
    (id: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++requestSeq.current;
      void run(id, controller.signal, seq);
    },
    [run],
  );

  useLayoutEffect(() => {
    start(applicantId);
    return () => {
      // Invalidate in-flight work before the next applicant's request starts
      // and before already-queued responses can apply. generateSeq is bumped
      // here rather than during render: react-hooks/refs forbids reading or
      // writing a ref while rendering, and this cleanup still runs before
      // paint and before a late generate() response can commit.
      requestSeq.current += 1;
      generateSeq.current += 1;
      abortRef.current?.abort();
    };
  }, [applicantId, start]);

  async function generate() {
    const trimmed = candidateId.trim();
    if (!trimmed || generating) return;
    const id = applicantId;
    const seq = ++generateSeq.current;
    setGenerating(true);
    setGenerateError(null);
    const controller = new AbortController();
    try {
      const headers = await getAuthHeaders();
      if (!headers || seq !== generateSeq.current) return;
      const res = await fetch(
        `/api/admin/applicants/${id}/briefings/generate`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ candidateId: trimmed, audience }),
          signal: controller.signal,
        },
      );
      if (seq !== generateSeq.current) return;
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(json?.error?.message ?? "Failed to generate briefing");
      }
      setCandidateId("");
      start(id);
    } catch (e) {
      if (seq !== generateSeq.current || isAbortError(e)) return;
      setGenerateError(
        e instanceof Error ? e.message : "Failed to generate briefing",
      );
    } finally {
      if (seq === generateSeq.current) setGenerating(false);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-navy">Agent Briefings</h2>
          <p className="mt-1 text-sm text-navy-soft">
            Compatibility briefings generated by the applicant&apos;s agent.
          </p>
        </div>
        <Button variant="outline" onClick={() => start(applicantId)}>
          Refresh
        </Button>
      </div>

      <div className="mt-4">
        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-md bg-slate-50 p-3">
          <div>
            <label
              htmlFor="briefing-candidate"
              className="text-xs font-medium text-navy-soft"
            >
              Candidate applicant ID
            </label>
            <input
              id="briefing-candidate"
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
              placeholder="applicant id"
              className="mt-1 block w-64 rounded-md border border-stone-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="briefing-audience"
              className="text-xs font-medium text-navy-soft"
            >
              Audience
            </label>
            <select
              id="briefing-audience"
              value={audience}
              onChange={(e) =>
                setAudience(e.target.value as "CURATOR" | "APPLICANT")
              }
              className="mt-1 block rounded-md border border-stone-300 px-3 py-2 text-sm"
            >
              <option value="CURATOR">Curator</option>
              <option value="APPLICANT">Applicant</option>
            </select>
          </div>
          <Button
            variant="outline"
            disabled={generating || !candidateId.trim()}
            onClick={() => void generate()}
          >
            {generating ? "Generating…" : "Generate briefing"}
          </Button>
        </div>
        {generateError && (
          <p className="mb-4 text-sm text-red-600">{generateError}</p>
        )}

        {!error && briefings === null && (
          <p className="text-sm text-navy-soft">Loading…</p>
        )}
        {!error && briefings !== null && briefings.length === 0 && (
          <p className="text-sm text-navy-soft">No briefings yet.</p>
        )}
        {!error &&
          briefings !== null &&
          briefings.map((b) => {
            const described = describedCandidate(b);
            return (
              <div key={b.id} className="border-t py-4 first:border-t-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-navy-soft">
                  <span className="font-medium text-navy">{b.audience}</span>
                  {described && <span>Candidate {described}</span>}
                  {b.matchId && <span>Match {b.matchId.slice(0, 8)}</span>}
                  {b.agentProfile && (
                    <span>
                      Profile v{b.agentProfile.version} · {b.agentProfile.depth}
                    </span>
                  )}
                  {b.model && <span>{b.model}</span>}
                  <span>{new Date(b.createdAt).toLocaleString()}</span>
                </div>
                <div className="mt-2">{renderContent(b.content)}</div>
              </div>
            );
          })}
      </div>
    </Card>
  );
}
