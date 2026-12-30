"use client";

import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";
import Select from "@/components/ui/Select";
import type { Voice } from "@/lib/marketing/types";

interface Props {
  ready: boolean;
  voices: Voice[];
  chosen: string | null;
  busy: boolean;
  onChoose: (id: string) => void;
}

/** Whose voice narrates the videos. Listening comes before choosing. */
export default function VoicePicker({ ready, voices, chosen, busy, onChoose }: Props) {
  const [picked, setPicked] = useState(chosen ?? "");
  const [playing, setPlaying] = useState(false);
  const [silent, setSilent] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => audio.current?.pause(), []);

  function stop() {
    audio.current?.pause();
    setPlaying(false);
  }

  function listen() {
    if (playing) return stop();
    setSilent(false);
    audio.current = new Audio(`/api/marketing/voice?id=${encodeURIComponent(picked)}`);
    audio.current.onended = () => setPlaying(false);
    setPlaying(true);
    audio.current.play().catch((err: Error) => {
      // Stopping it before it has loaded isn't a fault.
      if (err.name !== "AbortError") setSilent(true);
      setPlaying(false);
    });
  }

  return (
    <div className="card mb-4 p-4 text-[13px]">
      <p className="font-medium text-fg">Video voice</p>
      {!ready ? (
        <p className="mt-0.5 text-fg-muted">Videos are silent for now. Add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to the site&apos;s settings to give them a voice.</p>
      ) : voices.length === 0 ? (
        <p className="mt-0.5 text-fg-muted">Google didn&apos;t list any voices. Refresh to try again.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Select
              className="w-full sm:w-80" value={picked} placeholder="Choose a voice"
              options={voices.map((v) => ({ value: v.id, label: v.about ? `${v.name} (${v.about})` : v.name }))}
              onChange={(id) => { stop(); setPicked(id); }}
            />
            <button type="button" className="btn btn-secondary btn-sm" disabled={!picked} onClick={listen}>
              {playing ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}{playing ? "Stop" : "Listen"}
            </button>
            {picked && picked !== chosen && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onChoose(picked)}>Use this voice</button>
            )}
          </div>
          {silent && <p role="alert" className="mt-2 text-ink-rose">That voice couldn&apos;t be played. Try again.</p>}
          {!chosen && <p className="mt-2 text-ink-amber">Choose a voice before approving a video.</p>}
        </>
      )}
    </div>
  );
}
