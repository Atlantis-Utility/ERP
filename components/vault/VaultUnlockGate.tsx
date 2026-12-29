"use client";

import { useEffect, useState } from "react";
import { KeyRound, ShieldCheck, Lock } from "lucide-react";
import FormField, { inputClass } from "@/components/ui/FormField";
import { useAuth } from "@/lib/auth-context";
import {
  getVaultPasskeyStatus, sendVaultCode, setVaultPasskey, unlockVault, verifyVaultCode,
} from "@/lib/db/vault";
import type { VaultPasskeyStatus } from "@/lib/vault-types";

interface Props {
  onUnlocked: () => void;
}

// Whole-screen gate that stands in for the vault's contents until the
// employee's own passkey is unlocked for this session. Handles first-time
// setup and the "forgot passkey" reset, both of which require a
// one-time code sent to the employee's login email, since neither can be gated by "knows the current passkey".
export default function VaultUnlockGate({ onUnlocked }: Props) {
  const { authUser } = useAuth();

  const [status, setStatus] = useState<VaultPasskeyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [forgotMode, setForgotMode] = useState(false);
  const [passkey, setPasskey] = useState("");
  const [confirmPasskey, setConfirmPasskey] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const s = await getVaultPasskeyStatus();
      setStatus(s);
      if (s.isUnlocked) onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load vault status");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSendCode() {
    setBusy(true);
    setError("");
    try {
      await sendVaultCode();
      setCode("");
      setCodeSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send the code");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyCode() {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      await verifyVaultCode(code);
      setCodeSent(false);
      setCode("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to check the code");
    } finally {
      setBusy(false);
    }
  }

  function cancelReset() {
    setForgotMode(false);
    setCodeSent(false);
    setCode("");
    setError("");
  }

  async function handleCreatePasskey() {
    setError("");
    if (passkey.length < 6) return setError("Passkey must be at least 6 characters");
    if (passkey !== confirmPasskey) return setError("Passkeys don't match");
    setBusy(true);
    try {
      await setVaultPasskey(passkey);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to set passkey");
      // The verification may have run out; this goes back to that step if so.
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlock() {
    setError("");
    if (!passkey) return;
    setBusy(true);
    try {
      await unlockVault(passkey);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect passkey");
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (loading || !status) {
    return (
      <div className="flex items-center justify-center py-24">
        <div className="w-5 h-5 border-2 border-[#0a0a0a] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // First-time setup or an explicit "forgot passkey" both need an emailed
  // code before they can create/reset a passkey. The verification is stamped
  // server-side and only true for a few minutes after a correct code, so
  // status.identityVerified is sufficient on its own to show the form.
  const needsVerify = !status.identityVerified && (!status.hasPasskey || forgotMode);
  const showCreateForm = status.identityVerified;

  if (needsVerify) {
    return (
      <div className="flex flex-col items-center justify-center text-center border border-dashed border-[#eaeaea] rounded-xl py-20 max-w-md mx-auto">
        <ShieldCheck className="w-8 h-8 text-[#0070f3] mb-3" />
        <p className="text-sm font-medium text-[#0a0a0a]">
          {status.hasPasskey ? "Verify your email to reset your passkey" : "Verify your email to set up your vault"}
        </p>
        <p className="text-[12.5px] text-[#999] mt-1 max-w-xs">
          {codeSent ? "Enter the code we sent to " : "To confirm it's really you, we'll send a code to "}
          <span className="font-medium text-[#666]">{authUser?.email || "your login email"}</span>.
        </p>
        {codeSent && (
          <div className="w-full max-w-[240px] mt-4 text-left">
            <FormField label="Verification code">
              <input
                className={inputClass}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleVerifyCode(); }}
              />
            </FormField>
          </div>
        )}
        {error && <p className="text-[12.5px] text-[#f31260] mt-3">{error}</p>}
        <button
          onClick={codeSent ? handleVerifyCode : handleSendCode}
          disabled={busy || (codeSent && !code.trim())}
          className="btn btn-primary btn-sm mt-4"
        >
          {codeSent ? (busy ? "Please wait…" : "Verify") : (busy ? "Sending…" : "Email me a code")}
        </button>
        {codeSent && (
          <button onClick={handleSendCode} disabled={busy} className="mt-3 text-[12.5px] text-[#0070f3] hover:underline">
            Send a new code
          </button>
        )}
        {forgotMode && (
          <button onClick={cancelReset} className="mt-3 text-[12.5px] text-[#999] hover:text-[#666] underline">
            Cancel
          </button>
        )}
      </div>
    );
  }

  if (showCreateForm) {
    return (
      <div className="max-w-sm mx-auto border border-[#eaeaea] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-1">
          <KeyRound className="w-4 h-4 text-[#0070f3]" />
          <p className="text-sm font-semibold text-[#0a0a0a]">{status.hasPasskey ? "Set a new passkey" : "Create your vault passkey"}</p>
        </div>
        <p className="text-[12.5px] text-[#999] mb-4">
          {status.hasPasskey
            ? "This replaces your old passkey, you'll use it to unlock your vault from now on."
            : "Only you know this, it unlocks your vault and can't be recovered by anyone else without verifying your email."}
        </p>
        <div className="space-y-3">
          <FormField label="New passkey">
            <input
              className={inputClass}
              type="password"
              value={passkey}
              onChange={(e) => setPasskey(e.target.value)}
              autoComplete="new-password"
            />
          </FormField>
          <FormField label="Confirm passkey">
            <input
              className={inputClass}
              type="password"
              value={confirmPasskey}
              onChange={(e) => setConfirmPasskey(e.target.value)}
              autoComplete="new-password"
              onKeyDown={(e) => { if (e.key === "Enter") handleCreatePasskey(); }}
            />
          </FormField>
          {error && <p className="text-[12.5px] text-[#f31260]">{error}</p>}
          <button
            onClick={handleCreatePasskey}
            disabled={busy}
            className="btn btn-primary btn-sm w-full"
          >
            {busy ? "Saving…" : "Save Passkey"}
          </button>
        </div>
      </div>
    );
  }

  // Locked out from repeated failed attempts.
  if (status.lockedUntil) {
    return (
      <div className="flex flex-col items-center justify-center text-center border border-dashed border-[#eaeaea] rounded-xl py-20 max-w-md mx-auto">
        <Lock className="w-8 h-8 text-[#f31260] mb-3" />
        <p className="text-sm font-medium text-[#0a0a0a]">Vault temporarily locked</p>
        <p className="text-[12.5px] text-[#999] mt-1">Too many incorrect attempts. Try again shortly, or reset your passkey below.</p>
        <button onClick={() => setForgotMode(true)} className="mt-4 text-[12.5px] text-[#0070f3] hover:underline">
          Forgot your passkey?
        </button>
      </div>
    );
  }

  // Normal unlock screen.
  return (
    <div className="max-w-sm mx-auto border border-[#eaeaea] rounded-xl p-6">
      <div className="flex items-center gap-2 mb-1">
        <Lock className="w-4 h-4 text-[#666]" />
        <p className="text-sm font-semibold text-[#0a0a0a]">Enter your vault passkey</p>
      </div>
      <p className="text-[12.5px] text-[#999] mb-4">Unlock to view your stored credentials for this session.</p>
      <div className="space-y-3">
        <FormField label="Passkey">
          <input
            className={inputClass}
            type="password"
            value={passkey}
            onChange={(e) => setPasskey(e.target.value)}
            autoComplete="current-password"
            autoFocus
            onKeyDown={(e) => { if (e.key === "Enter") handleUnlock(); }}
          />
        </FormField>
        {error && <p className="text-[12.5px] text-[#f31260]">{error}</p>}
        <button
          onClick={handleUnlock}
          disabled={busy}
          className="btn btn-primary btn-sm w-full"
        >
          {busy ? "Unlocking…" : "Unlock"}
        </button>
        <button onClick={() => setForgotMode(true)} className="w-full text-[12.5px] text-[#999] hover:text-[#666] underline">
          Forgot your passkey?
        </button>
      </div>
    </div>
  );
}
