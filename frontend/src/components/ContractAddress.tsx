import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ApiConfig } from '../../../src/client';

type Placement = 'landing' | 'hero' | 'menu' | 'console';

export function formatContractAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 13) return trimmed;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

async function writeClipboard(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to selection-based fallback below.
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}

// Use the same configured address in the hero and compact navigation controls.
export function ContractAddress({ config, placement }: { config?: ApiConfig | null; placement: Placement }) {
  const address = config?.tokenCa?.trim();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  if (!address) return null;

  async function onCopy() {
    if (!address) return;
    if (await writeClipboard(address)) {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <button
      type="button"
      className={`kerb-ca-pill kerb-ca-pill--${placement}`}
      data-copied={copied ? 'true' : 'false'}
      data-ca={address}
      onClick={() => void onCopy()}
      title={`Copy contract address: ${address}`}
      aria-label={copied ? localize("Contract address copied") : `Copy contract address ${address}`}
    >
      <span className="kerb-ca-label">{localize("CA")}</span>
      <code className="kerb-ca-value">{placement === 'hero' ? address : copied ? 'Copied' : formatContractAddress(address)}</code>
      <span className="kerb-ca-icon" aria-hidden="true">
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </span>
      <span className="sr-only" aria-live="polite">{copied ? localize("Copied contract address to clipboard") : ''}</span>
    </button>
  );
}
