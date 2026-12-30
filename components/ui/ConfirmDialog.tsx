"use client";

import { AlertTriangle, Trash2 } from "lucide-react";
import Overlay from "@/components/ui/Overlay";

interface Props {
  open:        boolean;
  title:       string;
  description: string;
  confirmLabel?: string;
  onConfirm:   () => void;
  onCancel:    () => void;
  loading?:    boolean;
  variant?:    "danger" | "warning";
}

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Delete",
  onConfirm,
  onCancel,
  loading = false,
  variant = "danger",
}: Props) {
  if (!open) return null;

  const isDanger = variant === "danger";

  return (
    // Escape and the backdrop are Overlay's job, in one place rather than
    // one implementation per dialog. Not dismissable mid-action, so a click
    // can't leave the caller waiting on an answer that never comes.
    <Overlay
      onDismiss={onCancel}
      dismissable={!loading}
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
    >
      <div className="card shadow-2xl w-full max-w-sm p-6">
        {/* Icon */}
        <div className={`w-11 h-11 rounded-xl flex items-center justify-center mb-4 ${
          isDanger ? "bg-[#fff0f0] border border-[#fecaca]" : "bg-[#fffbeb] border border-[#fde68a]"
        }`}>
          {isDanger
            ? <Trash2 className="w-5 h-5 text-[#dc2626]" />
            : <AlertTriangle className="w-5 h-5 text-[#b45309]" />
          }
        </div>

        <h2 className="text-base font-semibold text-[#0a0a0a] mb-1.5">{title}</h2>
        <p className="text-sm text-[#666] leading-relaxed mb-6">{description}</p>

        {/* Both buttons are .btn, so they are the same height. They used not
            to be: Cancel took btn-sm's 30px while confirm was hand-rolled
            with py-2.5, which left one visibly smaller than the other. */}
        <div className="flex gap-2">
          <button onClick={onCancel} disabled={loading} className="btn btn-secondary flex-1">
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className={`btn flex-1 ${isDanger ? "btn-danger" : "btn-tinted"}`}
          >
            {loading ? "Please wait…" : confirmLabel}
          </button>
        </div>
      </div>
    </Overlay>
  );
}
