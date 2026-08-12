"use client";

import { useEffect, useRef, useState } from "react";

interface ShareIdea {
  date: string;
  ideaText: string;
  painPoint: string;
  targetUser: string;
  buildDifficulty: string;
  buildSummary: string;
  marketDemand: string;
  marketDemandSummary: string;
  sources: string;
}

type Provider = "chatgpt" | "claude";

const PROVIDERS: Record<Provider, { name: string; mark: string; baseUrl: string }> = {
  chatgpt: {
    name: "ChatGPT",
    mark: "GPT",
    baseUrl: "https://chatgpt.com/?q=",
  },
  claude: {
    name: "Claude",
    mark: "AI",
    baseUrl: "https://claude.ai/new?q=",
  },
};

function buildPrompt(idea: ShareIdea): string {
  return `I found this evidence-backed startup opportunity in my Painline briefing. Help me evaluate it and turn it into a practical execution plan.

STARTUP IDEA
${idea.ideaText}

OBSERVED PAIN POINT
${idea.painPoint}

TARGET AUDIENCE
${idea.targetUser}

BUILD DIFFICULTY
${idea.buildDifficulty}: ${idea.buildSummary}

MARKET DEMAND
${idea.marketDemand}: ${idea.marketDemandSummary}

SOURCE SIGNALS
${idea.sources || "Multiple internet communities"}

BRIEFING DATE
${idea.date}

Please respond with:
1. The strongest and weakest assumptions
2. A focused MVP scope
3. A 7-day customer validation plan
4. The first 10 potential customer profiles
5. Pricing options
6. The biggest execution risks`;
}

export default function ShareIdeaButton({ idea }: { idea: ShareIdea }) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<Provider>("chatgpt");
  const [status, setStatus] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  async function sendIdea() {
    const prompt = buildPrompt(idea);
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("Copied as a backup");
    } catch {
      setStatus("Opening your AI workspace");
    }

    const target = `${PROVIDERS[provider].baseUrl}${encodeURIComponent(prompt)}`;
    window.open(target, "_blank", "noopener,noreferrer");
    window.setTimeout(() => setOpen(false), 350);
  }

  return (
    <div className="idea-share" ref={containerRef}>
      <button
        type="button"
        className="idea-share-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
          setStatus("");
        }}
      >
        <span aria-hidden="true">↗</span> Send to AI
      </button>

      {open && (
        <div className="idea-share-popover" role="dialog" aria-label="Send this idea to an AI assistant">
          <div className="idea-share-heading">
            <div>
              <span>Explore further</span>
              <strong>Choose your AI workspace</strong>
            </div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close sharing menu">×</button>
          </div>

          <div className="idea-provider-list" role="radiogroup" aria-label="AI provider">
            {(Object.keys(PROVIDERS) as Provider[]).map((key) => (
              <button
                type="button"
                role="radio"
                aria-checked={provider === key}
                className={provider === key ? "selected" : ""}
                key={key}
                onClick={() => setProvider(key)}
              >
                <span>{PROVIDERS[key].mark}</span>
                <strong>{PROVIDERS[key].name}</strong>
                <i>{provider === key ? "●" : "○"}</i>
              </button>
            ))}
          </div>

          <p>The complete idea and an execution-planning prompt will be prefilled in a new chat.</p>
          <button type="button" className="idea-share-send" onClick={sendIdea}>
            Send to {PROVIDERS[provider].name} <span>→</span>
          </button>
          {status && <small role="status">{status}</small>}
        </div>
      )}
    </div>
  );
}
