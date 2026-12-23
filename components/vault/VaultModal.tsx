"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

interface VaultModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: "md" | "lg";
}

// Same prop shape as the shared Drawer component, but centered on screen
// instead of sliding in from the right, used only by the Vault feature
// (Add/Edit Key, Key details, Manage Access) per an explicit request to
// keep every other drawer in the app as-is.
export default function VaultModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = "md",
}: VaultModalProps) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    if (open) document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/20 backdrop-blur-[2px]"
        onClick={onClose}
      />

      {/* Panel */}
      <div
        className={`relative w-full bg-white border border-[#eaeaea] rounded-2xl shadow-2xl flex flex-col max-h-[85vh] ${
          width === "lg" ? "max-w-5xl" : "max-w-2xl"
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-5 border-b border-[#eaeaea] shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[#0a0a0a]">{title}</h2>
            {subtitle && <p className="text-[12.5px] text-[#999] mt-0.5">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#999] hover:bg-[#f1f1f1] hover:text-[#0a0a0a] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {/* Footer */}
        {footer && (
          <div className="shrink-0 border-t border-[#eaeaea] px-6 py-4 flex items-center justify-end gap-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
